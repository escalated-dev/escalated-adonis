import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { InertiaClient, testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'
import { getConfig } from '../../src/helpers/config.js'
import type { TicketMail } from '../../src/services/ticket_mail_notifier.js'

/*
|--------------------------------------------------------------------------
| Ticket notification email
|--------------------------------------------------------------------------
|
| Agents and requesters are emailed about ticket activity, after
| escalated-laravel's notifications, once `notify_agents_by_email` /
| `notify_requesters_by_email` (or the config fallback) switch it on. Every
| recipient gets a message of their own carrying the ticket's threading
| headers and, with a reply secret, the signed Reply-To. Both switches are
| off by default, so an install that upgrades sends nothing new.
|
| Mail is captured through `notifications.sendMail`, the hook a host uses to
| route ticket email through its own mailer.
|
*/

const ADMIN = TEST_USERS.admin
const AGENT = TEST_USERS.agent
const CUSTOMER = TEST_USERS.customer
const SECRET = 'ticket-mail-secret'
const DOMAIN = 'reply.example.com'
const SETTINGS = ['notify_agents_by_email', 'notify_requesters_by_email']

test.group('Ticket notification email', (group) => {
  let running: TestApp
  let sent: TicketMail[]
  let saved: { notifications: unknown; inboundEmail: unknown; appUrl: unknown }

  group.setup(async () => {
    running = await testApp()
  })

  group.each.setup(async () => {
    const config = getConfig() as any
    saved = {
      notifications: config.notifications,
      inboundEmail: config.inboundEmail,
      appUrl: config.appUrl,
    }
    sent = []
    config.notifications = {
      ...(config.notifications ?? {}),
      mailDomain: DOMAIN,
      sendMail: (mail: TicketMail) => {
        sent.push(mail)
      },
    }
    config.appUrl = 'https://help.example.com'
    await running.db.from('escalated_settings').whereIn('key', SETTINGS).delete()

    return async () => {
      await settle()
      config.notifications = saved.notifications
      config.inboundEmail = saved.inboundEmail
      config.appUrl = saved.appUrl
      await running.db.from('escalated_settings').whereIn('key', SETTINGS).delete()
      await running.db.from('escalated_ticket_followers').delete()
      await running.db.from('escalated_department_agent').delete()
    }
  })

  group.each.timeout(30_000)

  async function settle() {
    const { settleTicketMail } = await import('../../src/services/ticket_mail_notifier.js')
    await settleTicketMail()
  }

  async function enable(options: { agents?: boolean; requesters?: boolean }) {
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    if (options.agents !== undefined) {
      await EscalatedSetting.set('notify_agents_by_email', options.agents ? '1' : '0')
    }
    if (options.requesters !== undefined) {
      await EscalatedSetting.set('notify_requesters_by_email', options.requesters ? '1' : '0')
    }
  }

  function useReplySecret() {
    const config = getConfig() as any
    config.inboundEmail = { ...(config.inboundEmail ?? {}), replySecret: SECRET }
  }

  async function services() {
    const { default: TicketService } = await import('../../src/services/ticket_service.js')
    const { default: AssignmentService } = await import('../../src/services/assignment_service.js')
    return { tickets: new TicketService(), assignments: new AssignmentService() }
  }

  /** A customer's ticket, opened through TicketService (emits ticket.created). */
  async function openTicket(fields: { departmentId?: number | null; description?: string } = {}) {
    const { tickets } = await services()
    const ticket = await tickets.create(CUSTOMER as any, {
      subject: 'Printer on fire',
      description: fields.description ?? 'Smoke is coming out of the tray.',
      priority: 'high',
      departmentId: fields.departmentId ?? null,
    })
    await settle()
    return ticket
  }

  /** Sent mail since the last call, then forgets it. */
  function take(): TicketMail[] {
    const mails = sent
    sent = []
    return mails
  }

  function emails(mails: TicketMail[]): string[] {
    return mails.map((mail) => mail.to.email).sort()
  }

  async function department(agentIds: number[]) {
    const { default: Department } = await import('../../src/models/department.js')
    const created = await Department.create({
      name: 'Hardware',
      slug: `hardware-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      isActive: true,
    })
    for (const id of agentIds) await created.attachAgent(id)
    return created
  }

  // ---- Off by default ------------------------------------------------------

  test('nothing is emailed while both switches are off, the default', async ({ assert }) => {
    const { tickets, assignments } = await services()
    const ticket = await openTicket()
    await tickets.reply(ticket, AGENT as any, 'We are on it.')
    await tickets.reply(ticket, CUSTOMER as any, 'Thanks')
    await assignments.assign(ticket, AGENT.id, ADMIN as any)
    await tickets.changeStatus(ticket, 'resolved', AGENT as any)
    await settle()

    assert.lengthOf(sent, 0)
  })

  test('a saved switch overrides the config fallback', async ({ assert }) => {
    const config = getConfig() as any
    config.notifications.notifyAgentsByEmail = true
    config.notifications.notifyRequestersByEmail = true

    await openTicket()
    assert.isAbove(take().length, 0, 'the config switches mail when nothing is saved')

    await enable({ agents: false, requesters: false })
    await openTicket()
    assert.lengthOf(take(), 0)
  })

  // ---- New ticket ----------------------------------------------------------

  test('an unassigned new ticket emails the requester and no agent', async ({ assert }) => {
    await enable({ agents: true, requesters: true })

    const ticket = await openTicket()
    const mails = take()

    assert.deepEqual(emails(mails), ['user3@example.test'])
    const [requester] = mails
    assert.equal(requester.kind, 'new_ticket')
    assert.equal(requester.subject, `[${ticket.reference}] New Ticket: Printer on fire`)
    assert.include(requester.text, 'Smoke is coming out of the tray.')
    assert.isTrue(requester.to.isRequester)
    assert.isFalse(requester.to.isAgent)
    assert.equal(requester.to.userId, CUSTOMER.id)
    assert.include(requester.text, `https://help.example.com/support/${ticket.reference}`)
  })

  test("an unassigned new ticket in a department emails none of the department's agents", async ({
    assert,
  }) => {
    await enable({ agents: true })
    const hardware = await department([AGENT.id])

    await openTicket({ departmentId: hardware.id })

    assert.lengthOf(take(), 0)
  })

  test('a new ticket that starts assigned emails the requester and the assignee', async ({
    assert,
  }) => {
    await enable({ agents: true, requesters: true })
    const { default: Ticket } = await import('../../src/models/ticket.js')
    const { default: TicketMailNotifier } =
      await import('../../src/services/ticket_mail_notifier.js')
    const ticket = await Ticket.create({
      reference: `MAIL-${Date.now()}`,
      requesterType: 'User',
      requesterId: CUSTOMER.id,
      assignedTo: AGENT.id,
      subject: 'Assigned from the start',
      description: 'Body',
      status: 'open',
      priority: 'low',
      ticketType: 'question',
      channel: 'web',
      slaFirstResponseBreached: false,
      slaResolutionBreached: false,
    } as any)

    const mails = await new TicketMailNotifier().ticketCreated({ ticket })

    assert.deepEqual(emails(mails), ['user2@example.test', 'user3@example.test'])
    const agent = mails.find((mail) => mail.to.email === 'user2@example.test')!
    assert.equal(agent.kind, 'new_ticket')
    assert.isTrue(agent.to.isAgent)
    assert.isFalse(agent.to.isRequester)
    assert.equal(agent.to.userId, AGENT.id)
    assert.include(agent.text, `https://help.example.com/support/agent/tickets/${ticket.reference}`)
  })

  test("a guest's ticket emails the guest address", async ({ assert }) => {
    await enable({ requesters: true })
    useReplySecret()
    const { tickets } = await services()

    const ticket = await tickets.createGuest({
      name: 'Alice',
      email: 'alice@example.com',
      subject: 'Guest question',
      description: 'Hello',
      channel: 'web',
    })
    await settle()
    const mails = take()

    assert.lengthOf(mails, 1)
    assert.equal(mails[0].to.email, 'alice@example.com')
    assert.equal(mails[0].to.name, 'Alice')
    assert.isNull(mails[0].to.userId)
    assert.isTrue(mails[0].to.isRequester)
    const { verifyReplyTo } = await import('../../src/services/email/message_id_util.js')
    assert.equal(verifyReplyTo(mails[0].replyTo, SECRET), ticket.id)
  })

  // ---- Threading -------------------------------------------------------------

  test('every email carries the threading headers and the signed Reply-To', async ({ assert }) => {
    await enable({ agents: true, requesters: true })
    useReplySecret()
    const { buildReplyTo } = await import('../../src/services/email/message_id_util.js')
    const { tickets, assignments } = await services()

    const ticket = await openTicket()
    const root = `<ticket-${ticket.id}@${DOMAIN}>`
    const signed = buildReplyTo(ticket.id, SECRET, DOMAIN)
    for (const mail of take()) {
      assert.equal(mail.headers['Message-ID'], root)
      assert.notProperty(mail.headers, 'In-Reply-To')
      assert.equal(mail.headers['Auto-Submitted'], 'auto-generated')
      assert.equal(mail.replyTo, signed)
    }

    const reply = await tickets.reply(ticket, AGENT as any, 'We are on it.')
    await settle()
    const replies = take()
    assert.isAbove(replies.length, 0)
    for (const mail of replies) {
      assert.equal(mail.headers['Message-ID'], `<ticket-${ticket.id}-reply-${reply.id}@${DOMAIN}>`)
      assert.equal(mail.headers['In-Reply-To'], root)
      assert.equal(mail.headers['References'], root)
      // An agent's words, not a machine's.
      assert.notProperty(mail.headers, 'Auto-Submitted')
      assert.equal(mail.replyTo, signed)
    }

    await assignments.assign(ticket, AGENT.id, ADMIN as any)
    await settle()
    const [assigned] = take()
    assert.notProperty(assigned.headers, 'Message-ID')
    assert.equal(assigned.headers['In-Reply-To'], root)
    assert.equal(assigned.headers['References'], root)
    assert.equal(assigned.replyTo, signed)
  })

  test('without a reply secret no Reply-To is set', async ({ assert }) => {
    await enable({ requesters: true })

    await openTicket()
    const mails = take()

    assert.lengthOf(mails, 1)
    assert.isNull(mails[0].replyTo)
  })

  // ---- Replies ---------------------------------------------------------------

  test('reply mail resumes on a reopened chat ticket after the session ends', async ({
    assert,
  }) => {
    await enable({ agents: true, requesters: true })
    const { tickets } = await services()
    const ticket = await openTicket()
    take()
    ticket.channel = 'chat'
    await ticket.save()
    await tickets.reply(ticket, AGENT as any, 'In chat')
    await settle()
    assert.deepEqual(take(), [])

    ticket.chatEndedAt = DateTime.now()
    ticket.status = 'open'
    await ticket.save()
    await tickets.reply(ticket, AGENT as any, 'Following up')
    await settle()
    assert.deepEqual(emails(take()), ['user3@example.test'])
  })

  test("an agent's reply goes to the requester with the agent's words", async ({ assert }) => {
    await enable({ agents: true, requesters: true })
    const { tickets } = await services()
    const ticket = await openTicket()
    take()

    await tickets.reply(ticket, AGENT as any, '<p>Try <b>unplugging</b> it.</p><script>x</script>')
    await settle()
    const mails = take()

    assert.deepEqual(emails(mails), ['user3@example.test'])
    assert.equal(mails[0].kind, 'ticket_reply')
    assert.equal(mails[0].subject, `Re: [${ticket.reference}] Printer on fire`)
    assert.include(mails[0].text, 'Try unplugging it.')
    assert.notInclude(mails[0].html, '<script>')
    assert.notInclude(mails[0].html, '<b>unplugging</b>')
  })

  test("a customer's reply goes to the assignee and followers, not back to the customer", async ({
    assert,
  }) => {
    await enable({ agents: true, requesters: true })
    const { tickets, assignments } = await services()
    const ticket = await openTicket()
    await assignments.assign(ticket, AGENT.id, ADMIN as any)
    await ticket.follow(ADMIN.id)
    await settle()
    take()

    await tickets.reply(ticket, CUSTOMER as any, 'Still smoking.')
    await settle()
    const mails = take()

    assert.deepEqual(emails(mails), ['user1@example.test', 'user2@example.test'])
    for (const mail of mails) {
      assert.equal(mail.kind, 'ticket_reply')
      assert.include(mail.text, 'Still smoking.')
      assert.isTrue(mail.to.isAgent)
    }
  })

  test("a customer's reply on an unassigned ticket emails only its followers", async ({
    assert,
  }) => {
    await enable({ agents: true, requesters: true })
    const { tickets } = await services()
    const hardware = await department([AGENT.id])
    const ticket = await openTicket({ departmentId: hardware.id })
    take()

    await tickets.reply(ticket, CUSTOMER as any, 'Any news?')
    await settle()
    assert.lengthOf(take(), 0, 'no follower: nobody is emailed')

    await ticket.follow(ADMIN.id)
    await tickets.reply(ticket, CUSTOMER as any, 'Hello?')
    await settle()
    assert.deepEqual(emails(take()), ['user1@example.test'])
  })

  test('an internal note is never emailed', async ({ assert }) => {
    await enable({ agents: true, requesters: true })
    const { tickets, assignments } = await services()
    const ticket = await openTicket()
    await assignments.assign(ticket, AGENT.id, ADMIN as any)
    await settle()
    take()

    await tickets.addNote(ticket, ADMIN as any, 'Customer is on the old plan.')
    await settle()

    assert.lengthOf(sent, 0)
  })

  // ---- Assignment and status -------------------------------------------------

  test('assignment emails the new assignee, but not when they assign themselves', async ({
    assert,
  }) => {
    await enable({ agents: true })
    const { assignments } = await services()
    const ticket = await openTicket()
    take()

    await assignments.assign(ticket, AGENT.id, ADMIN as any)
    await settle()
    const mails = take()
    assert.deepEqual(emails(mails), ['user2@example.test'])
    assert.equal(mails[0].kind, 'ticket_assigned')
    assert.equal(mails[0].subject, `[${ticket.reference}] Ticket Assigned to You`)
    assert.include(mails[0].text, 'Smoke is coming out of the tray.')

    await assignments.assign(ticket, ADMIN.id, ADMIN as any)
    await settle()
    assert.lengthOf(take(), 0)
  })

  test('a status change emails the requester and followers, not the causer', async ({ assert }) => {
    await enable({ agents: true, requesters: true })
    const { tickets } = await services()
    const ticket = await openTicket()
    await ticket.follow(ADMIN.id)
    await ticket.follow(AGENT.id)
    take()

    await tickets.changeStatus(ticket, 'resolved', AGENT as any)
    await settle()
    const mails = take()

    assert.deepEqual(emails(mails), ['user1@example.test', 'user3@example.test'])
    for (const mail of mails) {
      assert.equal(mail.kind, 'status_changed')
      assert.equal(mail.subject, `[${ticket.reference}] Status Updated: Resolved`)
    }
  })

  test('the requester switch alone sends no agent email', async ({ assert }) => {
    await enable({ requesters: true })
    const { tickets, assignments } = await services()
    const ticket = await openTicket()
    assert.deepEqual(emails(take()), ['user3@example.test'])

    await assignments.assign(ticket, AGENT.id, ADMIN as any)
    await tickets.reply(ticket, CUSTOMER as any, 'Hello?')
    await settle()

    assert.lengthOf(take(), 0)
  })

  // ---- Delivery --------------------------------------------------------------

  test('one message per recipient, and one failure does not stop the others', async ({
    assert,
  }) => {
    await enable({ agents: true, requesters: true })
    const config = getConfig() as any
    const attempted: string[] = []
    config.notifications.sendMail = (mail: TicketMail) => {
      attempted.push(mail.to.email)
      if (attempted.length === 1) throw new Error('mailbox full')
    }

    const { tickets, assignments } = await services()
    const ticket = await openTicket()
    await assignments.assign(ticket, AGENT.id, ADMIN as any)
    await ticket.follow(ADMIN.id)
    await settle()
    attempted.length = 0

    await tickets.reply(ticket, CUSTOMER as any, 'Still smoking.')
    await settle()

    assert.lengthOf(attempted, 2)
    assert.lengthOf(new Set(attempted), 2)
  })

  test('a ticket email fills an @adonisjs/mail message', async ({ assert }) => {
    const { Message } = await import('@adonisjs/mail')
    const { applyTicketMail } = await import('../../src/services/ticket_mail_notifier.js')
    const message = new Message()

    applyTicketMail(message, {
      kind: 'ticket_reply',
      ticketId: 7,
      reference: 'ESC-00007',
      to: {
        email: 'agent@example.test',
        name: 'Agent',
        userId: 2,
        isAgent: true,
        isRequester: false,
      },
      subject: 'Re: [ESC-00007] Printer',
      text: 'Plain',
      html: '<p>Html</p>',
      replyTo: 'reply+7.abcdef12@reply.example.com',
      headers: {
        'Message-ID': '<ticket-7-reply-3@reply.example.com>',
        'In-Reply-To': '<ticket-7@reply.example.com>',
        'References': '<ticket-7@reply.example.com>',
        'Auto-Submitted': 'auto-generated',
      },
    })
    const built = message.toObject().message as any

    assert.deepEqual(built.to, [{ address: 'agent@example.test', name: 'Agent' }])
    assert.equal(built.text, 'Plain')
    assert.equal(built.html, '<p>Html</p>')
    assert.equal(built.subject, 'Re: [ESC-00007] Printer')
    assert.deepEqual(built.replyTo, ['reply+7.abcdef12@reply.example.com'])
    assert.equal(built.messageId, '<ticket-7-reply-3@reply.example.com>')
    assert.equal(built.inReplyTo, '<ticket-7@reply.example.com>')
    assert.deepEqual(built.references, ['<ticket-7@reply.example.com>'])
    assert.equal(built.headers['Auto-Submitted'], 'auto-generated')
  })

  // ---- Admin settings --------------------------------------------------------

  test('the email settings page shows and saves the switches', async ({ assert }) => {
    const client = new InertiaClient(running.baseUrl, { user: ADMIN })
    const prefix = '/support/admin/settings/email'

    let page = await client.visit('GET', prefix)
    assert.isFalse(page.body.props.notifyAgentsByEmail)
    assert.isFalse(page.body.props.notifyRequestersByEmail)

    const posted = await client.visit('POST', prefix, {
      data: { addresses: [], notify_agents_by_email: true, notify_requesters_by_email: false },
      referer: prefix,
    })
    assert.equal(posted.status, 302, JSON.stringify(posted.body))

    page = await client.visit('GET', prefix)
    assert.isTrue(page.body.props.notifyAgentsByEmail)
    assert.isFalse(page.body.props.notifyRequestersByEmail)

    // A form that does not post the switches leaves them alone.
    await client.visit('POST', prefix, { data: { addresses: [] }, referer: prefix })
    page = await client.visit('GET', prefix)
    assert.isTrue(page.body.props.notifyAgentsByEmail)
  })
})
