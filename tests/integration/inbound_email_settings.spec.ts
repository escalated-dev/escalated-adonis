import { test } from '@japa/runner'
import { createHmac } from 'node:crypto'
import { InertiaClient, sqlTimestamp, testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'

/*
|--------------------------------------------------------------------------
| Inbound email: saved settings are the ones the webhook uses
|--------------------------------------------------------------------------
|
| Admin > Settings saves the inbound email switch and provider keys. The
| webhook reads each one from the saved setting first and from
| `config.inboundEmail` when none is saved (or the saved value is empty), the
| same values the settings page shows. With nothing saved it behaves exactly
| as the config says.
|
*/

const INBOUND_KEYS = [
  'inbound_email_enabled',
  'inbound_email_adapter',
  'inbound_email_address',
  'mailgun_signing_key',
  'postmark_inbound_token',
  'ses_region',
  'ses_topic_arn',
]

const TOPIC_ARN = 'arn:aws:sns:us-east-1:123456789012:escalated-inbound'

test.group('Inbound email settings at runtime', (group) => {
  let running: TestApp
  let savedInbound: unknown
  let sequence = 0

  group.setup(async () => {
    running = await testApp()
    // The settings the migrations seed carry numeric timestamps on SQLite,
    // which the model cannot read back; the settings page reads them.
    await running.db
      .from('escalated_settings')
      .update({ created_at: sqlTimestamp(), updated_at: sqlTimestamp() })
  })

  group.each.setup(async () => {
    const config = (globalThis as any).__escalated_config
    savedInbound = config.inboundEmail
    await running.db.from('escalated_settings').whereIn('key', INBOUND_KEYS).delete()
    return async () => {
      config.inboundEmail = savedInbound
      await running.db.from('escalated_settings').whereIn('key', INBOUND_KEYS).delete()
    }
  })

  group.each.timeout(30_000)

  function useConfig(inbound: Record<string, unknown>) {
    ;(globalThis as any).__escalated_config.inboundEmail = inbound
  }

  async function save(key: string, value: string) {
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    await EscalatedSetting.set(key, value)
  }

  function postmarkBody() {
    sequence++
    return {
      MessageID: `pm-${Date.now()}-${sequence}`,
      FromFull: { Email: `sender${sequence}@example.com`, Name: 'Sender' },
      ToFull: [{ Email: 'support@example.com' }],
      Subject: `Inbound settings ${sequence}`,
      TextBody: 'Hello from Postmark',
      Headers: [],
      Attachments: [],
    }
  }

  /** The webhook's response status. */
  async function postPostmark(token: string) {
    const response = await fetch(`${running.baseUrl}/support/inbound/postmark`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Basic ${Buffer.from(`postmark:${token}`).toString('base64')}`,
      },
      body: JSON.stringify(postmarkBody()),
    })
    return response.status
  }

  async function postMailgun(signingKey: string) {
    sequence++
    const timestamp = String(Math.floor(Date.now() / 1000))
    const token = `token-${sequence}`
    const signature = createHmac('sha256', signingKey).update(`${timestamp}${token}`).digest('hex')
    const response = await fetch(`${running.baseUrl}/support/inbound/mailgun`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        timestamp,
        token,
        signature,
        'sender': `mg${sequence}@example.com`,
        'recipient': 'support@example.com',
        'subject': `Mailgun settings ${sequence}`,
        'body-plain': 'Hello from Mailgun',
      }).toString(),
    })
    return response.status
  }

  async function postSes(topicArn: string) {
    sequence++
    const response = await fetch(`${running.baseUrl}/support/inbound/ses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        Type: 'Notification',
        TopicArn: topicArn,
        Message: JSON.stringify({
          mail: {
            messageId: `ses-${Date.now()}-${sequence}`,
            source: `ses${sequence}@example.com`,
            destination: ['support@example.com'],
            commonHeaders: { subject: `SES settings ${sequence}` },
          },
          content: { textBody: 'Hello from SES' },
        }),
      }),
    })
    return response.status
  }

  test('with nothing saved and inbound email off in config, the webhook answers 404', async ({
    assert,
  }) => {
    useConfig({ enabled: false, postmark: { token: 'config-token' } })

    assert.equal(await postPostmark('config-token'), 404)
  })

  test('with nothing saved, the config switch and token are used as before', async ({ assert }) => {
    useConfig({ enabled: true, postmark: { token: 'config-token' } })

    assert.equal(await postPostmark('config-token'), 200)
    assert.equal(await postPostmark('wrong-token'), 403)
  })

  test('inbound email switched on in settings works while config has it off', async ({
    assert,
  }) => {
    useConfig({ enabled: false, postmark: { token: 'config-token' } })
    await save('inbound_email_enabled', '1')

    assert.equal(await postPostmark('config-token'), 200)
  })

  test('inbound email switched off in settings wins over config', async ({ assert }) => {
    useConfig({ enabled: true, postmark: { token: 'config-token' } })
    await save('inbound_email_enabled', '0')

    assert.equal(await postPostmark('config-token'), 404)
  })

  test('a saved Postmark token replaces the config token', async ({ assert }) => {
    useConfig({ enabled: true, postmark: { token: 'config-token' } })
    await save('postmark_inbound_token', 'saved-token')

    assert.equal(await postPostmark('saved-token'), 200)
    assert.equal(await postPostmark('config-token'), 403)
  })

  test('a saved empty token falls back to the config token', async ({ assert }) => {
    useConfig({ enabled: true, postmark: { token: 'config-token' } })
    await save('postmark_inbound_token', '')

    assert.equal(await postPostmark('config-token'), 200)
  })

  test('a saved Mailgun signing key is the one signatures are checked against', async ({
    assert,
  }) => {
    useConfig({ enabled: true, mailgun: { signingKey: 'config-key' } })
    await save('mailgun_signing_key', 'saved-key')

    assert.equal(await postMailgun('saved-key'), 200)
    assert.equal(await postMailgun('config-key'), 403)
  })

  test('with nothing saved, the config Mailgun signing key verifies', async ({ assert }) => {
    useConfig({ enabled: true, mailgun: { signingKey: 'config-key' } })

    assert.equal(await postMailgun('config-key'), 200)
  })

  test('a saved SES topic ARN is the one notifications must come from', async ({ assert }) => {
    // These posts are not signed by AWS; the SNS signature check has its own
    // tests (ses_inbound_signature.spec.ts). The topic ARN is checked first.
    useConfig({
      enabled: true,
      ses: { region: 'us-east-1', topicArn: 'arn:config', verifySignature: false },
    })
    await save('ses_topic_arn', TOPIC_ARN)

    assert.equal(await postSes(TOPIC_ARN), 200)
    assert.equal(await postSes('arn:config'), 403)
  })

  test('the settings page shows the values the webhook uses', async ({ assert }) => {
    useConfig({
      enabled: false,
      adapter: 'mailgun',
      address: 'config@example.com',
      postmark: { token: 'config-token' },
      ses: { region: 'us-east-1', topicArn: 'arn:config' },
    })
    await save('inbound_email_enabled', '1')
    await save('ses_topic_arn', TOPIC_ARN)
    await save('inbound_email_address', '')

    const client = new InertiaClient(running.baseUrl, { user: TEST_USERS.admin })
    const page = await client.visit('GET', '/support/admin/settings')
    assert.equal(page.status, 200, JSON.stringify(page.body))
    const settings = page.body.props.settings

    assert.isTrue(settings.inbound_email_enabled)
    assert.equal(settings.ses_topic_arn, TOPIC_ARN)
    assert.equal(settings.inbound_email_address, 'config@example.com')
    assert.equal(settings.postmark_inbound_token, '********')
  })
})
