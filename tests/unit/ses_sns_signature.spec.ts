import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createSign, generateKeyPairSync } from 'node:crypto'
import {
  confirmSnsSubscription,
  isSnsCertificateUrl,
  isSnsUrl,
  setSnsCertificateFetcher,
  setSnsSubscriptionConfirmer,
  snsStringToSign,
  verifySnsSignature,
} from '../../src/support/sns_signature.ts'

/**
 * Every SES webhook request is an Amazon SNS message, and it counts only once
 * its signature verifies against the X.509 certificate at its SigningCertURL.
 * The certificate here is the throwaway one under
 * tests/integration/fixtures/saml, served by a stand-in fetcher, so nothing
 * goes over the network.
 */
const FIXTURES = new URL('../integration/fixtures/saml/', import.meta.url)
const KEY = readFileSync(new URL('idp-test-key.pem', FIXTURES), 'utf-8')
const CERT = readFileSync(new URL('idp-test-cert.pem', FIXTURES), 'utf-8')
const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem'
const SUBSCRIBE_URL =
  'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=arn:aws:sns:us-east-1:123456789012:inbound&Token=t'

function sign(envelope: Record<string, any>, key: string = KEY) {
  const signer = createSign(envelope.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1')
  signer.update(snsStringToSign(envelope))
  return { ...envelope, Signature: signer.sign(key, 'base64') }
}

function notification(version: '1' | '2' = '1', fields: Record<string, unknown> = {}) {
  return sign({
    Type: 'Notification',
    MessageId: 'm-1',
    TopicArn: 'arn:aws:sns:us-east-1:123456789012:inbound',
    Subject: 'Amazon SES Email Receipt Notification',
    Message: '{"receipt":{"dmarcVerdict":{"status":"PASS"}}}',
    Timestamp: '2026-12-10T10:00:00.000Z',
    SignatureVersion: version,
    SigningCertURL: CERT_URL,
    ...fields,
  })
}

function subscription(type = 'SubscriptionConfirmation', fields: Record<string, unknown> = {}) {
  return sign({
    Type: type,
    MessageId: 's-1',
    Token: 'token-1',
    TopicArn: 'arn:aws:sns:us-east-1:123456789012:inbound',
    Message: 'You have chosen to subscribe to the topic.',
    SubscribeURL: SUBSCRIBE_URL,
    Timestamp: '2026-12-10T10:00:00.000Z',
    SignatureVersion: '1',
    SigningCertURL: CERT_URL,
    ...fields,
  })
}

describe('SNS signatures on SES webhook requests', () => {
  afterEach(() => {
    setSnsCertificateFetcher()
    setSnsSubscriptionConfirmer()
  })

  it('accepts notifications signed with SignatureVersion 1 (SHA1) and 2 (SHA256)', async () => {
    setSnsCertificateFetcher(async () => CERT)
    assert.equal(await verifySnsSignature(notification('1')), true)
    assert.equal(await verifySnsSignature(notification('2')), true)
  })

  it('accepts signed subscription and unsubscribe confirmations', async () => {
    setSnsCertificateFetcher(async () => CERT)
    assert.equal(await verifySnsSignature(subscription()), true)
    assert.equal(await verifySnsSignature(subscription('UnsubscribeConfirmation')), true)
  })

  it('fetches a certificate once per URL', async () => {
    const fetched: string[] = []
    setSnsCertificateFetcher(async (url) => {
      fetched.push(url)
      return CERT
    })
    await verifySnsSignature(notification('1'))
    await verifySnsSignature(notification('2'))
    await verifySnsSignature(subscription())
    assert.deepEqual(fetched, [CERT_URL])
  })

  it('does not cache a certificate that could not be fetched', async () => {
    let calls = 0
    setSnsCertificateFetcher(async () => {
      calls++
      if (calls === 1) throw new Error('offline')
      return CERT
    })
    assert.equal(await verifySnsSignature(notification()), false)
    assert.equal(await verifySnsSignature(notification()), true)
    assert.equal(calls, 2)
  })

  it('rejects a changed message, subject, topic or SubscribeURL', async () => {
    setSnsCertificateFetcher(async () => CERT)
    const signed = notification()
    for (const change of [
      { Message: '{"receipt":{"dmarcVerdict":{"status":"FAIL"}}}' },
      { Subject: 'Other' },
      { TopicArn: 'arn:aws:sns:us-east-1:123456789012:other' },
      { Type: 'SubscriptionConfirmation' },
    ]) {
      assert.equal(await verifySnsSignature({ ...signed, ...change }), false)
    }
    assert.equal(
      await verifySnsSignature({ ...subscription(), SubscribeURL: SUBSCRIBE_URL + 'x' }),
      false
    )
  })

  it('rejects a signature from another key', async () => {
    setSnsCertificateFetcher(async () => CERT)
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const forged = sign(
      { ...notification(), Signature: undefined },
      other.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    )
    assert.equal(await verifySnsSignature(forged), false)
  })

  it('rejects a missing or garbled signature and an unknown SignatureVersion', async () => {
    setSnsCertificateFetcher(async () => CERT)
    assert.equal(await verifySnsSignature({ ...notification(), Signature: undefined }), false)
    assert.equal(await verifySnsSignature({ ...notification(), Signature: 'bm9wZQ==' }), false)
    assert.equal(await verifySnsSignature({ ...notification(), SignatureVersion: '3' }), false)
    assert.equal(await verifySnsSignature(null), false)
    assert.equal(await verifySnsSignature('{}'), false)
  })

  it('never fetches a certificate from outside Amazon SNS', async () => {
    const fetched: string[] = []
    setSnsCertificateFetcher(async (url) => {
      fetched.push(url)
      return CERT
    })
    for (const url of [
      'https://evil.test/cert.pem',
      'http://sns.us-east-1.amazonaws.com/cert.pem',
      'https://sns.us-east-1.amazonaws.com.evil.test/cert.pem',
      'https://sns.us-east-1.amazonaws.com/cert.txt',
      'https://user@sns.us-east-1.amazonaws.com/cert.pem',
      'https://sns.us-east-1.amazonaws.com:8443/cert.pem',
      undefined,
    ]) {
      assert.equal(await verifySnsSignature({ ...notification(), SigningCertURL: url }), false)
    }
    assert.deepEqual(fetched, [])
  })

  it('knows Amazon SNS URLs', () => {
    assert.equal(isSnsCertificateUrl(CERT_URL), true)
    assert.equal(isSnsCertificateUrl('https://sns.cn-north-1.amazonaws.com.cn/x.pem'), true)
    assert.equal(isSnsCertificateUrl(SUBSCRIBE_URL), false)
    assert.equal(isSnsUrl(SUBSCRIBE_URL), true)
    assert.equal(isSnsUrl('https://sqs.us-east-1.amazonaws.com/'), false)
    assert.equal(isSnsUrl('not a url'), false)
    assert.equal(isSnsUrl(42), false)
  })

  it('confirms a subscription by visiting an Amazon SNS SubscribeURL only', async () => {
    const visited: string[] = []
    setSnsSubscriptionConfirmer(async (url) => {
      visited.push(url)
    })
    assert.equal(await confirmSnsSubscription(subscription()), true)
    assert.equal(
      await confirmSnsSubscription({ ...subscription(), SubscribeURL: 'https://evil.test/' }),
      false
    )
    assert.equal(
      await confirmSnsSubscription({ ...subscription(), SubscribeURL: undefined }),
      false
    )
    assert.deepEqual(visited, [SUBSCRIBE_URL])
  })

  it('reports a failed confirmation instead of throwing', async () => {
    setSnsSubscriptionConfirmer(async () => {
      throw new Error('offline')
    })
    assert.equal(await confirmSnsSubscription(subscription()), false)
  })
})
