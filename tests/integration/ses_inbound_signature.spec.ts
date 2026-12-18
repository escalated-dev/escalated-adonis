import { test } from '@japa/runner'
import { readFileSync } from 'node:fs'
import { createHmac, createSign, generateKeyPairSync } from 'node:crypto'
import { testApp, type TestApp } from './helpers/app.js'
import { getConfig } from '../../src/helpers/config.js'

/*
|--------------------------------------------------------------------------
| SES inbound webhook: Amazon SNS signatures
|--------------------------------------------------------------------------
|
| SES hands inbound mail to the webhook as an Amazon SNS message. The topic
| ARN is not a secret, so each message (notification, subscription and
| unsubscribe confirmation) must be signed by AWS, as escalated-laravel's
| SesAdapter requires; anything else is refused with 403 before it is logged.
| The "AWS certificate" is the throwaway X.509 certificate under
| fixtures/saml, served by a stand-in fetcher, so nothing goes over the
| network.
|
*/

const TOPIC_ARN = 'arn:aws:sns:us-east-1:123456789012:escalated-inbound'
const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-test.pem'
const FIXTURES = new URL('./fixtures/saml/', import.meta.url)
const KEY = readFileSync(new URL('idp-test-key.pem', FIXTURES), 'utf-8')
const CERT = readFileSync(new URL('idp-test-cert.pem', FIXTURES), 'utf-8')

type Result = { status: number; body: any }

test.group('SES inbound webhook signatures', (group) => {
  let running: TestApp
  let saved: unknown
  let sequence = 0
  let fetchedCertificates: string[]
  let visitedSubscribeUrls: string[]

  group.setup(async () => {
    running = await testApp()
  })

  group.each.setup(async () => {
    const config = getConfig() as any
    saved = config.inboundEmail
    config.inboundEmail = {
      ...(config.inboundEmail ?? {}),
      enabled: true,
      ses: { region: 'us-east-1', topicArn: TOPIC_ARN },
    }
    fetchedCertificates = []
    visitedSubscribeUrls = []
    const { setSnsCertificateFetcher, setSnsSubscriptionConfirmer } =
      await import('../../src/support/sns_signature.js')
    setSnsCertificateFetcher(async (url) => {
      fetchedCertificates.push(url)
      return CERT
    })
    setSnsSubscriptionConfirmer(async (url) => {
      visitedSubscribeUrls.push(url)
    })
    await running.db.from('escalated_settings').where('key', 'inbound_email_enabled').delete()

    return async () => {
      config.inboundEmail = saved
      const restore = await import('../../src/support/sns_signature.js')
      restore.setSnsCertificateFetcher()
      restore.setSnsSubscriptionConfirmer()
    }
  })

  group.each.timeout(30_000)

  // ---- Helpers ---------------------------------------------------------------

  function setSes(changes: Record<string, unknown>) {
    const config = getConfig() as any
    config.inboundEmail.ses = { ...config.inboundEmail.ses, ...changes }
  }

  async function sign(envelope: Record<string, any>, key: string = KEY) {
    const { snsStringToSign } = await import('../../src/support/sns_signature.js')
    const signer = createSign(envelope.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1')
    signer.update(snsStringToSign(envelope))
    return { ...envelope, Signature: signer.sign(key, 'base64') }
  }

  function sesMessageId() {
    sequence++
    return `ses-sig-${Date.now()}-${sequence}`
  }

  async function notification(
    sesId: string,
    fields: Record<string, unknown> = {},
    key: string = KEY
  ) {
    return sign(
      {
        Type: 'Notification',
        MessageId: `sns-${sesId}`,
        TopicArn: TOPIC_ARN,
        Subject: 'Amazon SES Email Receipt Notification',
        Timestamp: new Date().toISOString(),
        SignatureVersion: '1',
        SigningCertURL: CERT_URL,
        Message: JSON.stringify({
          mail: {
            messageId: sesId,
            source: 'alice@example.com',
            destination: ['support@example.com'],
            commonHeaders: {
              from: ['alice@example.com'],
              to: ['support@example.com'],
              subject: 'Printer on fire',
            },
          },
          receipt: { dmarcVerdict: { status: 'PASS' } },
          content: { textBody: 'Please help.' },
        }),
        ...fields,
      },
      key
    )
  }

  async function confirmation(type: string, fields: Record<string, unknown> = {}) {
    sequence++
    return sign({
      Type: type,
      MessageId: `sns-confirm-${Date.now()}-${sequence}`,
      Token: 'token',
      TopicArn: TOPIC_ARN,
      Message: `You have chosen to ${type === 'SubscriptionConfirmation' ? 'subscribe to' : 'deactivate subscription of'} the topic.`,
      SubscribeURL: `https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${TOPIC_ARN}&Token=token`,
      Timestamp: new Date().toISOString(),
      SignatureVersion: '1',
      SigningCertURL: CERT_URL,
      ...fields,
    })
  }

  /**
   * Calls the webhook as the router would. `text` posts the envelope the way
   * SNS does (Content-Type text/plain), which the body parser keeps as the raw
   * body and leaves the parsed body empty.
   */
  async function webhook(
    adapter: string,
    request: { body?: unknown; raw?: string | null; input?: Record<string, string> }
  ): Promise<Result> {
    const { default: InboundEmailController } =
      await import('../../src/controllers/inbound_email_controller.js')
    const reply = (status: number) => (body: unknown) => ({ status, body })
    return (await new InboundEmailController().webhook({
      params: { adapter },
      request: {
        body: () => request.body ?? {},
        raw: () => request.raw ?? null,
        input: (key: string, fallback?: unknown) => request.input?.[key] ?? fallback,
        header: () => undefined,
      },
      response: {
        json: reply(200),
        forbidden: reply(403),
        notFound: reply(404),
        internalServerError: reply(500),
      },
    } as any)) as Result
  }

  function postSes(envelope: Record<string, unknown>, as: 'json' | 'text' = 'text') {
    return as === 'json'
      ? webhook('ses', { body: envelope, raw: JSON.stringify(envelope) })
      : webhook('ses', { body: {}, raw: JSON.stringify(envelope) })
  }

  async function statusOf(pending: Promise<Result>) {
    const result = await pending
    return result.status
  }

  async function logged(sesId: string) {
    return running.db.from('escalated_inbound_emails').where('message_id', sesId)
  }

  async function loggedConfirmations() {
    const rows = await running.db
      .from('escalated_inbound_emails')
      .where('from_email', 'sns-confirmation@amazonaws.com')
      .count('* as total')
    return Number(rows[0].total)
  }

  // ---- Notifications -----------------------------------------------------------

  test('an incomplete stored message is retried before a ticket is recorded', async ({
    assert,
  }) => {
    const id = sesMessageId()
    const signed = await notification(id)
    const message = JSON.parse((signed as any).Message)
    delete message.content
    message.receipt = {
      action: { type: 'S3', bucketName: 'mail.example.org', objectKey: 'mail/a +b' },
    }
    const stored = await sign({ ...signed, Message: JSON.stringify(message) })
    const originalEnv = process.env
    process.env = {
      ...saved,
      ESCALATED_SES_S3_BUCKET: 'mail.example.org',
      ESCALATED_SES_S3_REGION: 'us-east-1',
      ESCALATED_SES_S3_KEY: 'testkey',
      ESCALATED_SES_S3_SECRET: 'testsecret',
    }
    const original = globalThis.fetch
    const reads: string[] = []
    globalThis.fetch = async (url, init) => {
      reads.push(String(url))
      assert.equal(init?.redirect, 'error')
      return new Response('partial', { status: 206 })
    }
    try {
      assert.equal(await statusOf(postSes(stored)), 500)
      assert.deepEqual(reads, ['https://s3.us-east-1.amazonaws.com/mail.example.org/mail/a%20%2Bb'])
      assert.lengthOf(await logged(id), 0)
      globalThis.fetch = async () => new Response('Content-Type: text/plain\r\n\r\nHello')
      assert.equal(await statusOf(postSes(stored)), 200)
      assert.lengthOf(await logged(id), 1)
    } finally {
      globalThis.fetch = original
      process.env = originalEnv
    }
  })

  test('a notification signed by AWS is processed (SNS text/plain body)', async ({ assert }) => {
    const id = sesMessageId()
    const result = await postSes(await notification(id))

    assert.equal(result.status, 200)
    assert.equal(result.body.status, 'ok')
    const rows = await logged(id)
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].status, 'processed')
    assert.isNotNull(rows[0].ticket_id)
    assert.deepEqual(fetchedCertificates, [CERT_URL])
  })

  test('SignatureVersion 2 (SHA256) and a JSON body are accepted', async ({ assert }) => {
    const id = sesMessageId()
    const result = await postSes(await notification(id, { SignatureVersion: '2' }), 'json')

    assert.equal(result.status, 200)
    assert.lengthOf(await logged(id), 1)
  })

  test('a forged notification is refused with 403 and not logged', async ({ assert }) => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const otherKey = other.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

    const forgedKey = sesMessageId()
    const unsigned = sesMessageId()
    const tampered = sesMessageId()
    const signed = await notification(tampered)

    for (const envelope of [
      await notification(forgedKey, {}, otherKey),
      { ...(await notification(unsigned)), Signature: undefined },
      { ...signed, Message: signed.Message.replace('Please help.', 'Pay this invoice.') },
    ]) {
      const result = await postSes(envelope)
      assert.equal(result.status, 403)
    }

    for (const id of [forgedKey, unsigned, tampered]) {
      assert.lengthOf(await logged(id), 0)
    }
  })

  test('a SigningCertURL outside Amazon SNS is refused without fetching it', async ({ assert }) => {
    const id = sesMessageId()
    for (const url of [
      'https://evil.test/SimpleNotificationService.pem',
      'http://sns.us-east-1.amazonaws.com/SimpleNotificationService.pem',
      undefined,
    ]) {
      const result = await postSes(await notification(id, { SigningCertURL: url }))
      assert.equal(result.status, 403)
    }
    assert.deepEqual(fetchedCertificates, [])
    assert.lengthOf(await logged(id), 0)
  })

  test('the topic ARN must still match, and must be configured', async ({ assert }) => {
    const id = sesMessageId()
    const other = await notification(id, { TopicArn: 'arn:aws:sns:us-east-1:123456789012:other' })
    assert.equal(await statusOf(postSes(other)), 403)

    setSes({ topicArn: undefined })
    assert.equal(await statusOf(postSes(await notification(id))), 403)
    assert.lengthOf(await logged(id), 0)
  })

  test('a body that is not an SNS message is refused', async ({ assert }) => {
    assert.equal(await statusOf(webhook('ses', { body: {}, raw: 'not json' })), 403)
    assert.equal(await statusOf(webhook('ses', { body: {}, raw: null })), 403)
  })

  test('a certificate that cannot be fetched means 403', async ({ assert }) => {
    const { setSnsCertificateFetcher } = await import('../../src/support/sns_signature.js')
    setSnsCertificateFetcher(async () => {
      throw new Error('offline')
    })
    const id = sesMessageId()
    assert.equal(await statusOf(postSes(await notification(id))), 403)
    assert.lengthOf(await logged(id), 0)
  })

  // ---- Subscription confirmations -----------------------------------------------

  test('a signed SubscriptionConfirmation is confirmed by visiting its SubscribeURL', async ({
    assert,
  }) => {
    const before = await loggedConfirmations()
    const envelope = await confirmation('SubscriptionConfirmation')
    const result = await postSes(envelope)

    assert.equal(result.status, 200)
    assert.deepEqual(visitedSubscribeUrls, [envelope.SubscribeURL])
    assert.equal(await loggedConfirmations(), before + 1)
  })

  test('an unsigned SubscriptionConfirmation is refused and its URL not visited', async ({
    assert,
  }) => {
    const before = await loggedConfirmations()
    const envelope = { ...(await confirmation('SubscriptionConfirmation')), Signature: 'bm9wZQ==' }

    assert.equal(await statusOf(postSes(envelope)), 403)
    assert.deepEqual(visitedSubscribeUrls, [])
    assert.equal(await loggedConfirmations(), before)
  })

  test('a signed SubscribeURL outside Amazon SNS is not visited', async ({ assert }) => {
    const envelope = await confirmation('SubscriptionConfirmation', {
      SubscribeURL: 'https://evil.test/confirm',
    })

    assert.equal(await statusOf(postSes(envelope)), 200)
    assert.deepEqual(visitedSubscribeUrls, [])
  })

  test('a signed UnsubscribeConfirmation is logged without a ticket or a callback', async ({
    assert,
  }) => {
    const before = await loggedConfirmations()
    const tickets = await running.db.from('escalated_tickets').count('* as total')

    const result = await postSes(await confirmation('UnsubscribeConfirmation'))

    assert.equal(result.status, 200)
    assert.deepEqual(visitedSubscribeUrls, [])
    assert.equal(await loggedConfirmations(), before + 1)
    const after = await running.db.from('escalated_tickets').count('* as total')
    assert.equal(Number(after[0].total), Number(tickets[0].total))
  })

  test('an unsigned UnsubscribeConfirmation is refused', async ({ assert }) => {
    const envelope = {
      ...(await confirmation('UnsubscribeConfirmation')),
      Signature: undefined,
    }
    assert.equal(await statusOf(postSes(envelope)), 403)
  })

  // ---- Opt-out -------------------------------------------------------------------

  test('ses.verifySignature false skips the signature check, as before', async ({ assert }) => {
    setSes({ verifySignature: false })

    const id = sesMessageId()
    const unsigned = { ...(await notification(id)), Signature: undefined }
    assert.equal(await statusOf(postSes(unsigned)), 200)
    assert.lengthOf(await logged(id), 1)
    assert.deepEqual(fetchedCertificates, [])

    // The certificate host is still checked, and no SubscribeURL is visited.
    const offHost = await notification(sesMessageId(), {
      SigningCertURL: 'https://evil.test/cert.pem',
    })
    assert.equal(await statusOf(postSes(offHost)), 403)
    assert.equal(await statusOf(postSes(await confirmation('SubscriptionConfirmation'))), 200)
    assert.deepEqual(visitedSubscribeUrls, [])
  })

  // ---- Mailgun ---------------------------------------------------------------------

  test('a correctly signed Mailgun webhook is accepted', async ({ assert }) => {
    const config = getConfig() as any
    config.inboundEmail.mailgun = { signingKey: 'mailgun-key' }
    const timestamp = String(Math.floor(Date.now() / 1000))
    const token = `token-${sesMessageId()}`
    const messageId = `<${token}@mail.example.com>`
    const fields = {
      'timestamp': timestamp,
      'token': token,
      'signature': createHmac('sha256', 'mailgun-key').update(`${timestamp}${token}`).digest('hex'),
      'Message-Id': messageId,
      'sender': 'alice@example.com',
      'recipient': 'support@example.com',
      'subject': 'Printer on fire',
      'body-plain': 'Please help.',
    }

    const accepted = await webhook('mailgun', { input: fields })
    assert.equal(accepted.status, 200)
    assert.lengthOf(await logged(messageId), 1)

    const forged = await webhook('mailgun', { input: { ...fields, signature: 'f'.repeat(64) } })
    assert.equal(forged.status, 403)
  })
})
