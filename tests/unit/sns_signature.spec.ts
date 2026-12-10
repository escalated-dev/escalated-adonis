import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createSign, generateKeyPairSync } from 'node:crypto'
import {
  isSnsCertificateUrl,
  setSnsCertificateFetcher,
  snsStringToSign,
  verifySnsSignature,
} from '../../src/support/sns_signature.ts'

/**
 * SES verdicts count for an agent's emailed reply only once the SNS
 * notification carrying them verifies against the certificate at its
 * SigningCertURL.
 */
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString()
const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem'

function signed(version: '1' | '2' = '1', overrides: Record<string, unknown> = {}) {
  const envelope: Record<string, any> = {
    Type: 'Notification',
    MessageId: 'm-1',
    TopicArn: 'arn:aws:sns:us-east-1:123456789012:inbound',
    Message: '{"receipt":{"dmarcVerdict":{"status":"PASS"}}}',
    Timestamp: '2026-12-10T10:00:00.000Z',
    SignatureVersion: version,
    SigningCertURL: CERT_URL,
  }
  const signer = createSign(version === '2' ? 'RSA-SHA256' : 'RSA-SHA1')
  signer.update(snsStringToSign(envelope))
  envelope.Signature = signer.sign(privateKey, 'base64')
  return { ...envelope, ...overrides }
}

describe('SNS signatures', () => {
  afterEach(() => setSnsCertificateFetcher())

  it('accepts a notification signed with the certificate at its URL (versions 1 and 2)', async () => {
    const fetched: string[] = []
    setSnsCertificateFetcher(async (url) => {
      fetched.push(url)
      return PEM
    })
    assert.equal(await verifySnsSignature(signed('1')), true)
    assert.equal(await verifySnsSignature(signed('2')), true)
    assert.deepEqual(fetched, [CERT_URL], 'the certificate is fetched once')
  })

  it('rejects a changed message', async () => {
    setSnsCertificateFetcher(async () => PEM)
    assert.equal(
      await verifySnsSignature(
        signed('1', { Message: '{"receipt":{"dmarcVerdict":{"status":"FAIL"}}}' })
      ),
      false
    )
  })

  it('rejects a signature from another key', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
    setSnsCertificateFetcher(async () =>
      other.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    )
    assert.equal(await verifySnsSignature(signed('1')), false)
  })

  it('rejects a missing signature or a certificate URL off Amazon SNS', async () => {
    setSnsCertificateFetcher(async () => PEM)
    assert.equal(await verifySnsSignature(signed('1', { Signature: undefined })), false)
    assert.equal(
      await verifySnsSignature(signed('1', { SigningCertURL: 'https://evil.test/cert.pem' })),
      false
    )
    assert.equal(isSnsCertificateUrl('http://sns.us-east-1.amazonaws.com/x.pem'), false)
    assert.equal(isSnsCertificateUrl('https://sns.us-east-1.amazonaws.com.evil.test/x.pem'), false)
  })

  it('rejects when the certificate cannot be fetched', async () => {
    setSnsCertificateFetcher(async () => {
      throw new Error('offline')
    })
    assert.equal(await verifySnsSignature(signed('1')), false)
  })
})
