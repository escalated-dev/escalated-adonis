import { test } from '@japa/runner'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createSign, generateKeyPairSync } from 'node:crypto'
import { InertiaClient, sqlTimestamp, testApp, type TestApp } from './helpers/app.js'
import { setAccess } from './helpers/access.js'
import { TEST_USERS } from './fixtures/user.js'
import { getConfig } from '../../src/helpers/config.js'
import type { TicketMail } from '../../src/services/ticket_mail_notifier.js'

/*
|--------------------------------------------------------------------------
| Agent reply by email
|--------------------------------------------------------------------------
|
| A staff member answers a ticket email from their own mailbox and the reply
| posts on the ticket as them (escalated-laravel's AgentEmailReplyTest,
| ReopenOnEmailReplyTest, RequesterQuotedReplyTest, AgentReplySettingsTest and
| AgentReplyAddressNotificationTest, ported). Mail is captured through
| `notifications.sendMail`.
|
*/

const ADMIN = TEST_USERS.admin
const AGENT = TEST_USERS.agent
const CUSTOMER = TEST_USERS.customer
const SECRET = 'test-secret'
const DOMAIN = 'support.example.com'
const TRUSTED = 'mx.support.example.com'
const TOPIC_ARN = 'arn:aws:sns:us-east-1:123456789012:escalated-inbound'

const SETTING_KEYS = [
  'agent_replies_enabled',
  'agent_replies_require_authentication',
  'agent_replies_allowed_domains',
  'agent_replies_notify_on_rejection',
  'agent_replies_trusted_authserv_ids',
  'reopen_on_requester_reply',
  'reopen_on_agent_reply',
  'strip_quoted_requester_replies',
  'notify_agents_by_email',
  'notify_requesters_by_email',
  'inbound_email_enabled',
  'ses_topic_arn',
]
const AGENT_REPLY_KEYS = SETTING_KEYS.slice(0, 5)
const REPLY_HANDLING_KEYS = SETTING_KEYS.slice(5, 8)

function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../fixtures/email-replies/${name}`, import.meta.url)),
    'utf8'
  )
}

test.group('Agent reply by email', (group) => {
  let running: TestApp
  let sent: TicketMail[]
  let saved: Record<string, unknown>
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
    const config = getConfig() as any
    saved = {
      inboundEmail: config.inboundEmail,
      notifications: config.notifications,
      appUrl: config.appUrl,
      visibility: config.visibility,
    }
    sent = []
    config.inboundEmail = {
      ...(config.inboundEmail ?? {}),
      replySecret: SECRET,
      agentReplies: { enabled: true, trustedAuthservIds: [TRUSTED] },
    }
    config.notifications = {
      ...(config.notifications ?? {}),
      mailDomain: DOMAIN,
      sendMail: (mail: TicketMail) => {
        sent.push(mail)
      },
    }
    config.appUrl = 'https://help.example.com'
    await running.db.from('escalated_settings').whereIn('key', SETTING_KEYS).delete()
    const { resetAgentReplyNoticeLimits } =
      await import('../../src/services/inbound_email_service.js')
    resetAgentReplyNoticeLimits()

    return async () => {
      await settle()
      config.inboundEmail = saved.inboundEmail
      config.notifications = saved.notifications
      config.appUrl = saved.appUrl
      config.visibility = saved.visibility
      setAccess(undefined)
      const { setSnsCertificateFetcher } = await import('../../src/support/sns_signature.js')
      setSnsCertificateFetcher()
      await running.db.from('escalated_settings').whereIn('key', SETTING_KEYS).delete()
      await running.db.from('escalated_ticket_followers').delete()
      await running.db.from('escalated_department_agent').delete()
    }
  })

  group.each.timeout(60_000)

  // ---- Helpers ---------------------------------------------------------------

  async function settle() {
    const { settleTicketMail } = await import('../../src/services/ticket_mail_notifier.js')
    await settleTicketMail()
  }

  function inbound(changes: Record<string, unknown>) {
    const config = getConfig() as any
    config.inboundEmail = { ...config.inboundEmail, ...changes }
  }

  function agentRepliesConfig(changes: Record<string, unknown>) {
    const config = getConfig() as any
    config.inboundEmail.agentReplies = { ...config.inboundEmail.agentReplies, ...changes }
  }

  async function save(key: string, value: string) {
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    await EscalatedSetting.set(key, value)
  }

  async function ticket(fields: Record<string, unknown> = {}) {
    const { default: Ticket } = await import('../../src/models/ticket.js')
    sequence++
    return Ticket.create({
      reference: `AGR-${Date.now()}-${sequence}`,
      requesterType: 'User',
      requesterId: CUSTOMER.id,
      subject: 'Printer on fire',
      description: 'The printer is on fire.',
      status: 'open',
      priority: 'medium',
      ticketType: 'question',
      channel: 'email',
      slaFirstResponseBreached: false,
      slaResolutionBreached: false,
      ...fields,
    } as any)
  }

  async function authResults(header: string) {
    const { fromAuthenticationResults } =
      await import('../../src/services/email/sender_authentication.js')
    return fromAuthenticationResults(header)
  }

  async function dmarcPass(domain = 'example.test') {
    return authResults(`${TRUSTED}; dmarc=pass header.from=${domain}`)
  }

  async function agentAddress(ticketId: number, userId: number | string = AGENT.id) {
    const { buildAgentReplyTo } = await import('../../src/services/email/message_id_util.js')
    return buildAgentReplyTo(ticketId, userId, SECRET, DOMAIN)!
  }

  async function requesterAddress(ticketId: number) {
    const { buildReplyTo } = await import('../../src/services/email/message_id_util.js')
    return buildReplyTo(ticketId, SECRET, DOMAIN)
  }

  async function agentEmail(to: string, overrides: Record<string, unknown> = {}) {
    sequence++
    return {
      messageId: `<agent-${Date.now()}-${sequence}@example.test>`,
      fromEmail: AGENT.email,
      fromName: 'Agent 2',
      toEmail: to,
      subject: 'RE: Printer on fire',
      bodyText: 'The replacement ships Monday.',
      rawHeaders: {},
      attachments: [],
      authentication: await dmarcPass(),
      ...overrides,
    }
  }

  async function processInbound(message: Record<string, unknown>, adapter = 'postmark') {
    const { default: InboundEmailService } =
      await import('../../src/services/inbound_email_service.js')
    const result = await new InboundEmailService().process(message as any, adapter)
    await settle()
    return result
  }

  async function replies(ticketId: number) {
    return running.db.from('escalated_replies').where('ticket_id', ticketId).orderBy('id')
  }

  async function ticketCount(): Promise<number> {
    const row = await running.db.from('escalated_tickets').count('* as n').first()
    return Number(row.n)
  }

  async function statusOf(ticketId: number): Promise<string> {
    const row = await running.db.from('escalated_tickets').where('id', ticketId).first()
    return row.status
  }

  function notices(to: string = AGENT.email): TicketMail[] {
    return sent.filter((mail) => mail.kind === 'agent_reply_rejected' && mail.to.email === to)
  }

  function allNotices(): TicketMail[] {
    return sent.filter((mail) => mail.kind === 'agent_reply_rejected')
  }

  // ---- Posting ---------------------------------------------------------------

  test('an agent reply posts on the ticket as the agent and emails the customer once', async ({
    assert,
  }) => {
    await save('notify_requesters_by_email', '1')
    const target = await ticket()
    const before = await ticketCount()

    const result = await processInbound(await agentEmail(await agentAddress(target.id)))

    assert.equal(result.status, 'processed')
    assert.equal(result.ticketId, target.id)
    const rows = await replies(target.id)
    assert.lengthOf(rows, 1)
    assert.equal(result.replyId, rows[0].id)
    assert.equal(String(rows[0].author_id), String(AGENT.id))
    assert.equal(rows[0].author_type, 'User')
    assert.isNotOk(rows[0].is_internal_note)
    assert.equal(rows[0].body, 'The replacement ships Monday.')
    assert.equal(await ticketCount(), before)

    const toCustomer = sent.filter((mail) => mail.to.email === CUSTOMER.email)
    assert.lengthOf(toCustomer, 1)
    assert.equal(toCustomer[0].kind, 'ticket_reply')
    assert.include(toCustomer[0].text, 'The replacement ships Monday.')
    assert.lengthOf(allNotices(), 0)
  })

  test('the agent address is found in Delivered-To when the provider reports another recipient', async ({
    assert,
  }) => {
    const target = await ticket()
    const result = await processInbound(
      await agentEmail(`support@${DOMAIN}`, {
        rawHeaders: { 'Delivered-To': await agentAddress(target.id) },
      })
    )

    assert.equal(result.status, 'processed')
    assert.lengthOf(await replies(target.id), 1)
  })

  test('the From header counts over an envelope sender', async ({ assert }) => {
    const target = await ticket()
    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), {
        fromEmail: 'bounces+123@esp.example.net',
        rawHeaders: { From: `Agent 2 <${AGENT.email}>` },
      })
    )

    assert.equal(result.status, 'processed')
  })

  test("an agent writing to the ticket's own address keeps today's behaviour", async ({
    assert,
  }) => {
    const target = await ticket()
    const before = await ticketCount()

    const result = await processInbound(await agentEmail(await requesterAddress(target.id)))

    assert.equal(result.status, 'processed')
    assert.notEqual(result.ticketId, target.id)
    assert.equal(await ticketCount(), before + 1)
    assert.lengthOf(await replies(target.id), 0)
  })

  // ---- Rejections --------------------------------------------------------------

  test('a reply from another From address is rejected and the agent is told at their stored address', async ({
    assert,
  }) => {
    await save('notify_requesters_by_email', '1')
    const target = await ticket()
    const before = await ticketCount()

    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), { fromEmail: 'attacker@evil.test' })
    )

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'sender_mismatch')
    assert.equal(await ticketCount(), before)
    assert.lengthOf(await replies(target.id), 0)
    assert.lengthOf(notices(AGENT.email), 1)
    assert.lengthOf(notices('attacker@evil.test'), 0)
    assert.lengthOf(
      sent.filter((mail) => mail.to.email === CUSTOMER.email),
      0
    )

    const [notice] = notices()
    assert.equal(notice.subject, `Your reply to ${target.reference} did not post`)
    assert.include(notice.text, 'does not match your account')
    assert.include(notice.text, `/support/agent/tickets/${target.reference}`)
    assert.isNull(notice.replyTo)
    assert.equal(notice.headers['Auto-Submitted'], 'auto-generated')
  })

  test('a reply that fails DMARC is rejected while authentication is required', async ({
    assert,
  }) => {
    const target = await ticket()
    const failed = await authResults(
      `${TRUSTED}; spf=fail smtp.mailfrom=example.test; dkim=none; dmarc=fail header.from=example.test`
    )

    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), { authentication: failed })
    )

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'not_authenticated')
    assert.lengthOf(await replies(target.id), 0)
    assert.lengthOf(notices(), 1)
  })

  test('a reply with no authentication results is rejected while authentication is required', async ({
    assert,
  }) => {
    const target = await ticket()
    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), { authentication: null })
    )

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'not_authenticated')
  })

  test('header results with no trusted authserv-id are rejected as setup unfinished', async ({
    assert,
  }) => {
    agentRepliesConfig({ trustedAuthservIds: [] })
    const target = await ticket()

    // A passing header, as the sender could have written it themselves.
    const result = await processInbound(await agentEmail(await agentAddress(target.id)))

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'authentication_not_configured')
    assert.lengthOf(await replies(target.id), 0)
    assert.include(notices()[0].text, 'An administrator needs to finish the setup')
  })

  test('header results from a trusted authserv-id saved on the settings page count', async ({
    assert,
  }) => {
    agentRepliesConfig({ trustedAuthservIds: [] })
    await save('agent_replies_trusted_authserv_ids', 'mx.other.test, MX.Support.Example.com')
    const target = await ticket()

    const result = await processInbound(await agentEmail(await agentAddress(target.id)))

    assert.equal(result.status, 'processed')
  })

  test('header results from an authserv-id that is not trusted are rejected', async ({
    assert,
  }) => {
    const target = await ticket()
    const forged = await authResults('mx.attacker.test; dmarc=pass header.from=example.test')

    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), { authentication: forged })
    )

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'not_authenticated')
  })

  test('missing SES verdicts are rejected as setup unfinished even with trusted header servers', async ({
    assert,
  }) => {
    const target = await ticket()
    const message = await agentEmail(await agentAddress(target.id), { authentication: null })
    const result = await processInbound(message, 'ses')
    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'authentication_not_configured')
    assert.lengthOf(await replies(target.id), 0)
  })

  test('SES verdicts count with no trusted authserv-id configured', async ({ assert }) => {
    agentRepliesConfig({ trustedAuthservIds: [] })
    const { fromSesReceipt } = await import('../../src/services/email/sender_authentication.js')
    const target = await ticket()

    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), {
        authentication: fromSesReceipt(
          {
            spfVerdict: { status: 'PASS' },
            dkimVerdict: { status: 'PASS' },
            dmarcVerdict: { status: 'PASS' },
          },
          AGENT.email
        ),
      })
    )

    assert.equal(result.status, 'processed')
  })

  test('an unauthenticated reply posts when authentication is not required', async ({ assert }) => {
    agentRepliesConfig({ requireAuthentication: false })
    const target = await ticket()

    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), { authentication: null })
    )

    assert.equal(result.status, 'processed')
  })

  test('a tampered or re-pointed address is rejected without a notice', async ({ assert }) => {
    const target = await ticket()
    const address = await agentAddress(target.id)
    const forged = [
      address.replace(/\.[a-f0-9]{16}@/, '.0123456789abcdef@'),
      address.replace(`.a${AGENT.id}.`, `.a${ADMIN.id}.`),
      address.replace(`reply+${target.id}.`, `reply+${target.id + 1}.`),
    ]
    const before = await ticketCount()

    for (const to of forged) {
      const result = await processInbound(await agentEmail(to))
      assert.equal(result.status, 'rejected', to)
      assert.equal(result.errorMessage, 'invalid_address', to)
    }

    assert.equal(await ticketCount(), before)
    assert.lengthOf(await replies(target.id), 0)
    assert.lengthOf(allNotices(), 0)
  })

  test('an address naming a user who does not exist is rejected without a notice', async ({
    assert,
  }) => {
    const target = await ticket()
    const result = await processInbound(await agentEmail(await agentAddress(target.id, 999)))

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'unknown_user')
    assert.lengthOf(allNotices(), 0)
  })

  test('a reply to a ticket that no longer exists is rejected with a notice', async ({
    assert,
  }) => {
    const result = await processInbound(await agentEmail(await agentAddress(987654)))

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'ticket_not_found')
    assert.lengthOf(notices(), 1)
    assert.include(notices()[0].subject, '#987654')
  })

  test("a reply from an agent outside the ticket's department is rejected", async ({ assert }) => {
    ;(getConfig() as any).visibility = 'department'
    const { default: Department } = await import('../../src/models/department.js')
    const hardware = await Department.create({
      name: 'Hardware',
      slug: `hardware-${Date.now()}-${++sequence}`,
      isActive: true,
    })
    const target = await ticket({ departmentId: hardware.id })

    const result = await processInbound(await agentEmail(await agentAddress(target.id)))

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'no_access')
    assert.lengthOf(await replies(target.id), 0)
    assert.lengthOf(notices(), 1)
    assert.notInclude(notices()[0].text, '/agent/tickets/', 'no link to a ticket they cannot open')

    // Back in the department, the same kind of reply posts.
    await hardware.attachAgent(AGENT.id)
    const again = await processInbound(await agentEmail(await agentAddress(target.id)))
    assert.equal(again.status, 'processed')
  })

  test('a reply from someone who is not staff is rejected', async ({ assert }) => {
    const target = await ticket({ requesterId: TEST_USERS.otherCustomer.id })
    const result = await processInbound(
      await agentEmail(await agentAddress(target.id, CUSTOMER.id), { fromEmail: CUSTOMER.email })
    )

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'no_access')
  })

  test('while roles and permissions is on, an agent without reply.create is refused', async ({
    assert,
  }) => {
    setAccess({ rolesPermissions: true })
    await running.db.from('escalated_role_users').where('user_id', AGENT.id).delete()
    const target = await ticket()

    const refused = await processInbound(await agentEmail(await agentAddress(target.id)))
    assert.equal(refused.status, 'rejected')
    assert.equal(refused.errorMessage, 'no_access')
    assert.lengthOf(await replies(target.id), 0)
  })

  test('a reply from a domain that is not allowed is rejected; a saved list wins over config', async ({
    assert,
  }) => {
    agentRepliesConfig({ allowedDomains: ['corp.example.net'] })
    const target = await ticket()

    const result = await processInbound(await agentEmail(await agentAddress(target.id)))
    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'domain_not_allowed')

    await save('agent_replies_allowed_domains', 'Example.test, corp.example.net')
    const again = await processInbound(await agentEmail(await agentAddress(target.id)))
    assert.equal(again.status, 'processed')
  })

  // ---- Body --------------------------------------------------------------------

  for (const [name, file, expected] of [
    [
      'Gmail',
      'gmail.txt',
      "I've reset the printer queue. Can you try again and let me know?\n\nDana",
    ],
    ['Outlook', 'outlook.txt', 'Hi Sam,\n\nThe replacement ships Monday.\n\nRegards,\nDana Agent'],
    ['Apple Mail', 'apple-macos.txt', "Will do, I'll send the label today."],
  ]) {
    test(`only the new text of an agent reply is saved: ${name}`, async ({ assert }) => {
      const target = await ticket()
      await processInbound(
        await agentEmail(await agentAddress(target.id), { bodyText: fixture(file) })
      )

      const rows = await replies(target.id)
      assert.lengthOf(rows, 1)
      assert.equal(rows[0].body, expected)
    })
  }

  test('only the new markup of an HTML-only agent reply is saved', async ({ assert }) => {
    const target = await ticket()
    await processInbound(
      await agentEmail(await agentAddress(target.id), {
        bodyText: undefined,
        bodyHtml: fixture('outlook.html'),
      })
    )

    const [row] = await replies(target.id)
    assert.include(row.body, '<i>Monday</i>')
    assert.notInclude(row.body, 'From:')
    assert.notInclude(row.body, 'Reply above this line')
  })

  test('an agent reply with nothing above the quote is rejected', async ({ assert }) => {
    const target = await ticket()
    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), {
        bodyText:
          'On Tue, Dec 9, 2026 at 10:15 AM Acme <x@y.test> wrote:\n> ##- Reply above this line -##\n> old',
      })
    )

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'empty_body')
    assert.lengthOf(await replies(target.id), 0)
  })

  test('a #note reply is saved as an internal note and the customer is not emailed', async ({
    assert,
  }) => {
    await save('notify_requesters_by_email', '1')
    const target = await ticket()

    await processInbound(
      await agentEmail(await agentAddress(target.id), {
        bodyText:
          '\n#note\nCustomer is on the legacy plan, check billing first.\n\nOn Tue, Dec 9, 2026 at 10:15 AM Acme <x@y.test> wrote:\n> old',
      })
    )

    const [row] = await replies(target.id)
    assert.isOk(row.is_internal_note)
    assert.equal(row.body, 'Customer is on the legacy plan, check billing first.')
    assert.equal(String(row.author_id), String(AGENT.id))
    assert.lengthOf(
      sent.filter((mail) => mail.to.email === CUSTOMER.email),
      0
    )
  })

  test('#note counts only as an exact first line', async ({ assert }) => {
    const target = await ticket()
    await processInbound(
      await agentEmail(await agentAddress(target.id), { bodyText: 'See #note below\n#note' })
    )

    const [row] = await replies(target.id)
    assert.isNotOk(row.is_internal_note)
  })

  test('a #note in an HTML-only reply makes an internal note', async ({ assert }) => {
    const target = await ticket()
    await processInbound(
      await agentEmail(await agentAddress(target.id), {
        bodyText: undefined,
        bodyHtml: '<div>#NOTE<br>Checked the <b>logs</b>.</div>',
      })
    )

    const [row] = await replies(target.id)
    assert.isOk(row.is_internal_note)
    assert.notInclude(row.body.toLowerCase(), '#note')
    assert.include(row.body, '<b>logs</b>')
  })

  test('attachments are stored on the agent reply', async ({ assert }) => {
    const target = await ticket()
    await processInbound(
      await agentEmail(await agentAddress(target.id), {
        attachments: [
          {
            filename: 'label.pdf',
            content: Buffer.from('pdf bytes'),
            contentType: 'application/pdf',
            size: 9,
          },
        ],
      })
    )

    const [row] = await replies(target.id)
    const attachments = await running.db
      .from('escalated_attachments')
      .where('attachable_type', 'Reply')
      .where('attachable_id', row.id)
    assert.lengthOf(attachments, 1)
  })

  // ---- Auto-replies, notices, the switch -----------------------------------------

  test("an agent's out-of-office reply is ignored without a notice", async ({ assert }) => {
    const target = await ticket()
    const before = await ticketCount()

    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), {
        rawHeaders: { 'Auto-Submitted': 'auto-replied' },
        bodyText: 'I am out of the office until Monday.',
        authentication: null,
      })
    )

    assert.equal(result.status, 'ignored')
    assert.lengthOf(await replies(target.id), 0)
    assert.equal(await ticketCount(), before)
    assert.lengthOf(allNotices(), 0)
  })

  test('rejection notices are limited to three an hour per person', async ({ assert }) => {
    const target = await ticket()

    for (let i = 1; i <= 5; i++) {
      const result = await processInbound(
        await agentEmail(await agentAddress(target.id), { fromEmail: `spoof${i}@evil.test` })
      )
      assert.equal(result.status, 'rejected')
    }

    assert.lengthOf(notices(), 3)
  })

  test('no rejection notice is sent while notices are turned off', async ({ assert }) => {
    await save('agent_replies_notify_on_rejection', '0')
    const target = await ticket()

    const result = await processInbound(
      await agentEmail(await agentAddress(target.id), { fromEmail: 'x@evil.test' })
    )

    assert.equal(result.status, 'rejected')
    assert.lengthOf(allNotices(), 0)
  })

  test('reserves agent addresses while the feature is off', async ({ assert }) => {
    agentRepliesConfig({ enabled: false })
    const target = await ticket()
    const before = await ticketCount()

    const result = await processInbound(await agentEmail(await agentAddress(target.id)))

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'invalid_address')
    assert.equal(await ticketCount(), before)
    assert.lengthOf(await replies(target.id), 0)
  })

  test('the saved setting switches agent replies on over config', async ({ assert }) => {
    agentRepliesConfig({ enabled: false })
    await save('agent_replies_enabled', '1')
    const target = await ticket()

    const result = await processInbound(await agentEmail(await agentAddress(target.id)))

    assert.equal(result.status, 'processed')
    assert.lengthOf(await replies(target.id), 1)
  })

  test('reserves agent addresses without a reply secret', async ({ assert }) => {
    const target = await ticket()
    const address = await agentAddress(target.id)
    inbound({ replySecret: undefined })
    const before = await ticketCount()

    const result = await processInbound(await agentEmail(address))

    assert.equal(result.status, 'rejected')
    assert.equal(result.errorMessage, 'invalid_address')
    assert.equal(await ticketCount(), before)
    assert.lengthOf(await replies(target.id), 0)
  })

  // ---- Reopening ------------------------------------------------------------------

  async function emailedReply(kind: 'requester' | 'agent', target: { id: number }) {
    const to = kind === 'agent' ? await agentAddress(target.id) : await requesterAddress(target.id)
    const result = await processInbound(
      await agentEmail(to, {
        fromEmail: kind === 'agent' ? AGENT.email : CUSTOMER.email,
        bodyText: 'One more thing.',
      })
    )
    return result
  }

  const reopenCases: Array<['requester' | 'agent', string, string, string]> = [
    ['requester', 'always', 'resolved', 'reopened'],
    ['requester', 'always', 'closed', 'reopened'],
    ['requester', 'resolved_only', 'resolved', 'reopened'],
    ['requester', 'resolved_only', 'closed', 'closed'],
    ['requester', 'never', 'resolved', 'resolved'],
    ['requester', 'never', 'closed', 'closed'],
    ['agent', 'always', 'resolved', 'reopened'],
    ['agent', 'always', 'closed', 'reopened'],
    ['agent', 'resolved_only', 'resolved', 'reopened'],
    ['agent', 'resolved_only', 'closed', 'closed'],
    ['agent', 'never', 'resolved', 'resolved'],
    ['agent', 'never', 'closed', 'closed'],
  ]

  for (const [kind, mode, from, expected] of reopenCases) {
    test(`reopen_on_${kind}_reply ${mode}: a ${from} ticket ends ${expected}`, async ({
      assert,
    }) => {
      inbound({ reopenOnReply: { [kind]: mode } })
      const target = await ticket({ status: from })

      const result = await emailedReply(kind, target)

      assert.equal(result.status, 'processed')
      assert.lengthOf(await replies(target.id), 1)
      assert.equal(await statusOf(target.id), expected)
    })
  }

  test('by default requester replies reopen and agent replies leave the status alone', async ({
    assert,
  }) => {
    const requesterTicket = await ticket({ status: 'closed' })
    const agentTicket = await ticket({ status: 'resolved' })

    await emailedReply('requester', requesterTicket)
    await emailedReply('agent', agentTicket)

    assert.equal(await statusOf(requesterTicket.id), 'reopened')
    assert.equal(await statusOf(agentTicket.id), 'resolved')
  })

  test('an unknown configured value falls back to the defaults', async ({ assert }) => {
    inbound({ reopenOnReply: { requester: 'sometimes' } })
    const requesterTicket = await ticket({ status: 'resolved' })
    const agentTicket = await ticket({ status: 'resolved' })

    await emailedReply('requester', requesterTicket)
    await emailedReply('agent', agentTicket)

    assert.equal(await statusOf(requesterTicket.id), 'reopened')
    assert.equal(await statusOf(agentTicket.id), 'resolved')
  })

  test('the saved setting overrides the configured reopen mode', async ({ assert }) => {
    inbound({ reopenOnReply: { requester: 'always', agent: 'never' } })
    await save('reopen_on_requester_reply', 'never')
    await save('reopen_on_agent_reply', 'always')
    const requesterTicket = await ticket({ status: 'resolved' })
    const agentTicket = await ticket({ status: 'resolved' })

    await emailedReply('requester', requesterTicket)
    await emailedReply('agent', agentTicket)

    assert.equal(await statusOf(requesterTicket.id), 'resolved')
    assert.equal(await statusOf(agentTicket.id), 'reopened')
  })

  test('an internal note sent by email never reopens', async ({ assert }) => {
    inbound({ reopenOnReply: { agent: 'always' } })
    const target = await ticket({ status: 'resolved' })

    await processInbound(
      await agentEmail(await agentAddress(target.id), { bodyText: '#note\nChecked the logs.' })
    )

    assert.equal(await statusOf(target.id), 'resolved')
    const [row] = await replies(target.id)
    assert.isOk(row.is_internal_note)
  })

  // ---- Requester quoted history ----------------------------------------------------

  async function requesterReply(body: string) {
    const target = await ticket()
    await processInbound(
      await agentEmail(await requesterAddress(target.id), {
        fromEmail: CUSTOMER.email,
        bodyText: body,
      })
    )
    const [row] = await replies(target.id)
    return row.body as string
  }

  test('a requester reply is kept whole by default, as before', async ({ assert }) => {
    assert.equal(await requesterReply(fixture('apple-ios.txt')), fixture('apple-ios.txt'))
  })

  test('quoted history is cut from a requester reply when switched on in config', async ({
    assert,
  }) => {
    inbound({ stripQuotedRequesterReplies: true })
    assert.equal(
      await requesterReply(fixture('apple-ios.txt')),
      'Thanks, that fixed it.\n\nSent from my iPhone'
    )
  })

  test('quoted history is cut from a requester reply when switched on in Settings', async ({
    assert,
  }) => {
    await save('strip_quoted_requester_replies', '1')
    assert.equal(
      await requesterReply(fixture('apple-ios.txt')),
      'Thanks, that fixed it.\n\nSent from my iPhone'
    )
  })

  test('a forwarded message opens a new ticket with its quoted history intact', async ({
    assert,
  }) => {
    inbound({ stripQuotedRequesterReplies: true })
    const body =
      'Please look at this.\n\n-----Original Message-----\nFrom: Vendor\nSent: Monday\n\nThe order is late.'

    const result = await processInbound(
      await agentEmail(`support@${DOMAIN}`, {
        fromEmail: CUSTOMER.email,
        subject: 'FW: late order',
        bodyText: body,
      })
    )

    const created = await running.db.from('escalated_tickets').where('id', result.ticketId!).first()
    assert.equal(created.description, body)
  })

  // ---- Outgoing mail -----------------------------------------------------------------

  /** One email of every kind, to the agent (assignee, follower) and the customer. */
  async function everyNotification(agentReplies: boolean) {
    if (!agentReplies) agentRepliesConfig({ enabled: false })
    await save('notify_agents_by_email', '1')
    await save('notify_requesters_by_email', '1')
    const { default: TicketMailNotifier } =
      await import('../../src/services/ticket_mail_notifier.js')
    const { default: Reply } = await import('../../src/models/reply.js')
    const notifier = new TicketMailNotifier()
    const target = await ticket({ assignedTo: AGENT.id })
    await target.follow(AGENT.id)

    const customerReply = await Reply.create({
      ticketId: target.id,
      authorType: 'User',
      authorId: CUSTOMER.id,
      body: 'It is still smoking.',
      isInternalNote: false,
      isPinned: false,
      type: 'reply',
    } as any)
    const adminReply = await Reply.create({
      ticketId: target.id,
      authorType: 'User',
      authorId: ADMIN.id,
      body: 'Sending a technician.',
      isInternalNote: false,
      isPinned: false,
      type: 'reply',
    } as any)

    const mails = [
      ...(await notifier.ticketCreated({ ticket: target })),
      ...(await notifier.replyCreated({ reply: customerReply })),
      ...(await notifier.replyCreated({ reply: adminReply })),
      ...(await notifier.ticketAssigned({ ticket: target, agentId: AGENT.id, causer: ADMIN })),
      ...(await notifier.statusChanged({
        ticket: target,
        oldStatus: 'open',
        newStatus: 'in_progress',
        causer: ADMIN,
      })),
    ]
    sent = []
    return { target, mails }
  }

  test("with agent replies off every recipient keeps today's Reply-To and body", async ({
    assert,
  }) => {
    const { target, mails } = await everyNotification(false)
    const expected = await requesterAddress(target.id)

    const kinds = new Set(mails.map((mail) => `${mail.kind}:${mail.to.email}`))
    for (const kind of ['new_ticket', 'ticket_reply', 'ticket_assigned', 'status_changed']) {
      assert.isTrue(kinds.has(`${kind}:${AGENT.email}`), `${kind} to the agent`)
    }
    for (const mail of mails) {
      assert.equal(mail.replyTo, expected, `${mail.kind} to ${mail.to.email}`)
      assert.notInclude(mail.text, '##-')
      assert.notInclude(mail.text, '#note')
      assert.notInclude(mail.html, '##-')
    }
  })

  test('with agent replies on, staff copies carry their own Reply-To, the marker and the hint', async ({
    assert,
  }) => {
    const { target, mails } = await everyNotification(true)
    const agentReplyTo = await agentAddress(target.id)
    const ticketReplyTo = await requesterAddress(target.id)

    const toAgent = mails.filter((mail) => mail.to.email === AGENT.email)
    const toCustomer = mails.filter((mail) => mail.to.email === CUSTOMER.email)
    assert.isAbove(toAgent.length, 3)
    assert.isAbove(toCustomer.length, 1)

    for (const mail of toAgent) {
      assert.equal(mail.replyTo, agentReplyTo, mail.kind)
      assert.isTrue(mail.text.startsWith('##- Reply above this line -##'), mail.kind)
      assert.include(
        mail.text,
        'Reply to this email to answer the customer, or start with #note for an internal note.'
      )
      assert.include(mail.html, '##- Reply above this line -##')
    }
    for (const mail of toCustomer) {
      assert.equal(mail.replyTo, ticketReplyTo, mail.kind)
      assert.include(mail.text, '##- Reply above this line -##')
      assert.notInclude(mail.text, '#note')
    }

    const reply = toAgent.find((mail) => mail.kind === 'ticket_reply')!
    assert.include(reply.text, 'It is still smoking.')
    const created = toAgent.find((mail) => mail.kind === 'new_ticket')!
    assert.include(created.text, 'The printer is on fire.')
  })

  test('a staff member who is the requester keeps the ticket Reply-To', async ({ assert }) => {
    await save('notify_requesters_by_email', '1')
    const { default: TicketMailNotifier } =
      await import('../../src/services/ticket_mail_notifier.js')
    const target = await ticket({ requesterId: AGENT.id })

    const mails = await new TicketMailNotifier().ticketCreated({ ticket: target })
    sent = []

    assert.lengthOf(mails, 1)
    assert.equal(mails[0].to.email, AGENT.email)
    assert.equal(mails[0].replyTo, await requesterAddress(target.id))
    assert.notInclude(mails[0].text, '#note')
  })

  test('no Reply-To is set without a reply secret, even with agent replies on', async ({
    assert,
  }) => {
    inbound({ replySecret: undefined })
    await save('notify_agents_by_email', '1')
    const { default: TicketMailNotifier } =
      await import('../../src/services/ticket_mail_notifier.js')
    const target = await ticket({ assignedTo: AGENT.id })

    const mails = await new TicketMailNotifier().ticketCreated({ ticket: target })
    sent = []

    assert.lengthOf(mails, 1)
    assert.isNull(mails[0].replyTo)
    assert.notInclude(mails[0].text, '#note')
  })

  test('only requester stripping on: the marker is added and no agent address is issued', async ({
    assert,
  }) => {
    agentRepliesConfig({ enabled: false })
    await save('strip_quoted_requester_replies', '1')
    await save('notify_requesters_by_email', '1')
    await save('notify_agents_by_email', '1')
    const { default: TicketMailNotifier } =
      await import('../../src/services/ticket_mail_notifier.js')
    const target = await ticket({ assignedTo: AGENT.id })

    const mails = await new TicketMailNotifier().ticketCreated({ ticket: target })
    sent = []

    assert.lengthOf(mails, 2)
    for (const mail of mails) {
      assert.isTrue(mail.text.startsWith('##- Reply above this line -##'))
      assert.equal(mail.replyTo, await requesterAddress(target.id))
      assert.notInclude(mail.text, '#note')
    }
  })

  // ---- Provider parsing ----------------------------------------------------------------

  async function controller() {
    const { default: InboundEmailController } =
      await import('../../src/controllers/inbound_email_controller.js')
    return new InboundEmailController() as any
  }

  test('each provider parser passes on real headers and trusts only the first Authentication-Results', async ({
    assert,
  }) => {
    const forged = 'attacker.test; dmarc=pass header.from=example.test'
    const real = 'mx.receiver.test; dmarc=fail header.from=example.test'
    const parser = await controller()

    const postmark = parser.parsePostmark({
      body: () => ({
        FromFull: { Email: AGENT.email },
        ToFull: [{ Email: 'support@d.test' }],
        Subject: 'x',
        TextBody: 'x',
        Headers: [
          { Name: 'Authentication-Results', Value: real },
          { Name: 'Authentication-Results', Value: forged },
          { Name: 'Delivered-To', Value: 'support@d.test' },
        ],
      }),
    })
    const mailgunFields: Record<string, string> = {
      'sender': AGENT.email,
      'recipient': 'support@d.test',
      'subject': 'x',
      'body-plain': 'x',
      'message-headers': JSON.stringify([
        ['Authentication-Results', real],
        ['Authentication-Results', forged],
        ['From', `Agent <${AGENT.email}>`],
      ]),
    }
    const mailgun = parser.parseMailgun({
      input: (key: string, fallback?: unknown) => mailgunFields[key] ?? fallback,
    })

    for (const message of [postmark, mailgun]) {
      assert.equal(message.authentication.dmarc, 'fail')
      assert.equal(message.authentication.authservId, 'mx.receiver.test')
      assert.include(message.rawHeaders['Authentication-Results'], 'attacker.test')
    }
    assert.equal(postmark.rawHeaders['Delivered-To'], 'support@d.test')
    assert.equal(mailgun.rawHeaders['From'], `Agent <${AGENT.email}>`)
  })

  test('the SES parser reads the receipt verdicts and ignores headers inside the message', async ({
    assert,
  }) => {
    const parser = await controller()
    const message = parser.parseSes({
      body: () => ({
        Type: 'Notification',
        Message: JSON.stringify({
          mail: {
            source: AGENT.email,
            destination: ['support@d.test'],
            headers: [
              {
                name: 'Authentication-Results',
                value: 'attacker.test; dmarc=pass header.from=example.test',
              },
              { name: 'To', value: 'support@d.test' },
            ],
            commonHeaders: { from: [AGENT.email], to: ['support@d.test'], subject: 'x' },
          },
          receipt: {
            spfVerdict: { status: 'PASS' },
            dkimVerdict: { status: 'FAIL' },
            dmarcVerdict: { status: 'FAIL' },
          },
          content: { textBody: 'x' },
        }),
      }),
    })

    assert.equal(message.authentication.source, 'ses')
    assert.equal(message.authentication.dmarc, 'fail')
    assert.equal(message.authentication.dkim, 'fail')
    assert.equal(message.authentication.spf, 'pass')
    assert.equal(message.rawHeaders['To'], 'support@d.test')
  })

  async function postSes(envelope: Record<string, unknown>) {
    const response = await fetch(`${running.baseUrl}/support/inbound/ses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope),
    })
    return { status: response.status, body: (await response.json()) as any }
  }

  async function sesEnvelope(target: { id: number }, sign: boolean) {
    const { snsStringToSign } = await import('../../src/support/sns_signature.js')
    const to = await agentAddress(target.id)
    sequence++
    const envelope: Record<string, any> = {
      Type: 'Notification',
      MessageId: `sns-${Date.now()}-${sequence}`,
      TopicArn: TOPIC_ARN,
      Timestamp: new Date().toISOString(),
      SignatureVersion: '1',
      SigningCertURL: 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-test.pem',
      Message: JSON.stringify({
        mail: {
          messageId: `ses-${Date.now()}-${sequence}`,
          source: AGENT.email,
          destination: [to],
          headers: [
            { name: 'From', value: `Agent 2 <${AGENT.email}>` },
            { name: 'To', value: to },
          ],
          commonHeaders: { from: [AGENT.email], to: [to], subject: 'RE: Printer' },
        },
        receipt: {
          spfVerdict: { status: 'PASS' },
          dkimVerdict: { status: 'PASS' },
          dmarcVerdict: { status: 'PASS' },
        },
        content: { textBody: 'Replied through SES.' },
      }),
    }
    const signer = createSign('RSA-SHA1')
    signer.update(snsStringToSign(envelope))
    envelope.Signature = sign ? signer.sign(keys.privateKey, 'base64') : 'bm90IGEgc2lnbmF0dXJl'
    return envelope
  }

  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })

  test('SES verdicts post an agent reply only when the SNS signature verifies', async ({
    assert,
  }) => {
    agentRepliesConfig({ trustedAuthservIds: [] })
    inbound({ enabled: true, ses: { region: 'us-east-1', topicArn: TOPIC_ARN } })
    const { setSnsCertificateFetcher } = await import('../../src/support/sns_signature.js')
    setSnsCertificateFetcher(async () =>
      keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    )
    const target = await ticket()

    const signed = await postSes(await sesEnvelope(target, true))
    assert.equal(signed.status, 200, JSON.stringify(signed.body))
    await settle()
    const accepted = await running.db
      .from('escalated_inbound_emails')
      .where('id', signed.body.id)
      .first()
    assert.equal(accepted.status, 'processed')
    const rows = await replies(target.id)
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].body, 'Replied through SES.')
    assert.include(accepted.raw_headers, 'Agent 2')

    // The webhook's SNS signature check turns a forged notification away
    // before it is logged.
    const turnedAway = await postSes(await sesEnvelope(target, false))
    assert.equal(turnedAway.status, 403, JSON.stringify(turnedAway.body))
    assert.lengthOf(await replies(target.id), 1)

    // With that check switched off, the forged verdicts still do not count
    // for an agent's reply.
    inbound({
      enabled: true,
      ses: { region: 'us-east-1', topicArn: TOPIC_ARN, verifySignature: false },
    })
    const forged = await postSes(await sesEnvelope(target, false))
    assert.equal(forged.status, 200, JSON.stringify(forged.body))
    await settle()
    const refused = await running.db
      .from('escalated_inbound_emails')
      .where('id', forged.body.id)
      .first()
    assert.equal(refused.status, 'rejected')
    assert.equal(refused.error_message, 'not_authenticated')
    assert.lengthOf(await replies(target.id), 1)
  })

  // ---- Settings page --------------------------------------------------------------------

  test('the settings page shows the options with config values until saved', async ({ assert }) => {
    agentRepliesConfig({
      enabled: true,
      allowedDomains: ['Example.com', 'corp.example.net'],
      trustedAuthservIds: ['mx.example.com'],
    })
    inbound({ reopenOnReply: { requester: 'resolved_only' } })

    const client = new InertiaClient(running.baseUrl, { user: ADMIN })
    const page = await client.visit('GET', '/support/admin/settings')
    assert.equal(page.status, 200, JSON.stringify(page.body))
    const {
      settings,
      supported_settings: supported,
      agent_replies_notice: notice,
    } = page.body.props

    assert.isTrue(settings.agent_replies_enabled)
    assert.isTrue(settings.agent_replies_require_authentication)
    assert.equal(settings.agent_replies_allowed_domains, 'example.com, corp.example.net')
    assert.isTrue(settings.agent_replies_notify_on_rejection)
    assert.equal(settings.agent_replies_trusted_authserv_ids, 'mx.example.com')
    assert.equal(settings.reopen_on_requester_reply, 'resolved_only')
    assert.equal(settings.reopen_on_agent_reply, 'never')
    assert.isFalse(settings.strip_quoted_requester_replies)
    assert.isNull(notice)
    for (const key of [...AGENT_REPLY_KEYS, ...REPLY_HANDLING_KEYS, 'inbound_email_enabled']) {
      assert.include(supported, key)
    }
  })

  test('the settings page saves the options, and saved values win over config', async ({
    assert,
  }) => {
    agentRepliesConfig({ enabled: false })
    const client = new InertiaClient(running.baseUrl, { user: ADMIN })
    await client.visit('GET', '/support/admin/settings')

    const visit = await client.visit('POST', '/support/admin/settings', {
      data: {
        agent_replies_enabled: true,
        agent_replies_require_authentication: false,
        agent_replies_allowed_domains: ' Example.com;\ncorp.example.net ',
        agent_replies_notify_on_rejection: false,
        agent_replies_trusted_authserv_ids: 'MX.Example.com,  mx2.example.com',
        reopen_on_requester_reply: 'never',
        reopen_on_agent_reply: 'resolved_only',
        strip_quoted_requester_replies: true,
      },
      referer: '/support/admin/settings',
    })
    assert.equal(visit.status, 302, JSON.stringify(visit.body))

    const settings = await import('../../src/support/inbound_email_settings.js')
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    assert.equal(
      await EscalatedSetting.get('agent_replies_allowed_domains'),
      'example.com, corp.example.net'
    )
    assert.isTrue(await settings.agentRepliesEnabled())
    assert.isFalse(await settings.agentRepliesRequireAuthentication())
    assert.isFalse(await settings.agentRepliesNotifyOnRejection())
    assert.deepEqual(await settings.agentRepliesAllowedDomains(), [
      'example.com',
      'corp.example.net',
    ])
    assert.equal(
      await EscalatedSetting.get('agent_replies_trusted_authserv_ids'),
      'mx.example.com, mx2.example.com'
    )
    assert.deepEqual(await settings.trustedAuthservIds(), ['mx.example.com', 'mx2.example.com'])
    assert.equal(await settings.reopenOnReply('requester'), 'never')
    assert.equal(await settings.reopenOnReply('agent'), 'resolved_only')
    assert.isTrue(await settings.stripQuotedRequesterReplies())
  })

  test('the settings page refuses an unknown reopen value or a malformed domain', async ({
    assert,
  }) => {
    const client = new InertiaClient(running.baseUrl, { user: ADMIN })
    await client.visit('GET', '/support/admin/settings')

    const visit = await client.visit('POST', '/support/admin/settings', {
      data: {
        reopen_on_agent_reply: 'sometimes',
        agent_replies_allowed_domains: 'example.com, not a domain',
        agent_replies_trusted_authserv_ids: 'mx.example.com, mx/evil',
        agent_replies_enabled: true,
      },
      referer: '/support/admin/settings',
    })
    assert.equal(visit.status, 302)

    const page = await client.visit('GET', '/support/admin/settings')
    const errors = page.body.flash?.errors ?? page.body.props?.errors ?? {}
    assert.properties(errors, [
      'reopen_on_agent_reply',
      'agent_replies_allowed_domains',
      'agent_replies_trusted_authserv_ids',
    ])
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    assert.isNull(await EscalatedSetting.get('reopen_on_agent_reply'))
    assert.isNull(await EscalatedSetting.get('agent_replies_enabled'), 'nothing is saved')
  })

  test('without a reply secret the agent reply switches are hidden with a notice', async ({
    assert,
  }) => {
    inbound({ replySecret: undefined })
    const client = new InertiaClient(running.baseUrl, { user: ADMIN })
    const page = await client.visit('GET', '/support/admin/settings')
    const { supported_settings: supported, agent_replies_notice: notice } = page.body.props

    assert.include(notice, 'ESCALATED_INBOUND_REPLY_SECRET')
    for (const key of AGENT_REPLY_KEYS) assert.notInclude(supported, key)
    for (const key of REPLY_HANDLING_KEYS) assert.include(supported, key)
  })
})
