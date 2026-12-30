import { test } from '@japa/runner'
import { InertiaClient, testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'

/*
|--------------------------------------------------------------------------
| Customer ticket ownership
|--------------------------------------------------------------------------
|
| A customer reaching another customer's ticket was refused with a plain
| `throw new Error('Unauthorized')`, which carries no status and so answered
| 500. It answers 403, as the rating route already does.
|
*/

test.group('Customer ticket ownership', (group) => {
  let running: TestApp

  group.setup(async () => {
    running = await testApp()
  })

  group.each.timeout(30_000)

  let sequence = 0

  async function ticketFor(requesterId: number | string, status = 'open') {
    const { default: Ticket } = await import('../../src/models/ticket.js')
    return Ticket.create({
      reference: `OWN-${Date.now()}-${++sequence}`,
      requesterType: 'User',
      requesterId,
      subject: 'Customer ticket ownership',
      description: 'Opened by the ownership tests',
      status,
      priority: 'low',
      ticketType: 'question',
      channel: 'web',
      slaFirstResponseBreached: false,
      slaResolutionBreached: false,
    } as any)
  }

  for (const [method, action, status] of [
    ['GET', '', 'open'],
    ['POST', '/reply', 'open'],
    ['POST', '/close', 'open'],
    ['POST', '/reopen', 'closed'],
  ] as const) {
    test(`${method} ${action || 'show'} on someone else's ticket answers 403`, async ({
      assert,
    }) => {
      const ticket = await ticketFor(TEST_USERS.customer.id, status)
      const stranger = new InertiaClient(running.baseUrl, { user: TEST_USERS.otherCustomer })

      const visit = await stranger.visit(method, `/support/${ticket.reference}${action}`, {
        data: method === 'POST' ? { body: 'Not my ticket' } : undefined,
        referer: `/support/${ticket.reference}`,
      })

      assert.equal(visit.status, 403, JSON.stringify(visit.body))
    })
  }

  test('the requester still sees their own ticket when the key is stored as a string', async ({
    assert,
  }) => {
    const ticket = await ticketFor(String(TEST_USERS.customer.id))
    const owner = new InertiaClient(running.baseUrl, { user: TEST_USERS.customer })

    const visit = await owner.visit('GET', `/support/${ticket.reference}`)

    assert.equal(visit.status, 200, JSON.stringify(visit.body))
  })

  test("the requester's pages carry no staff data", async ({ assert }) => {
    const ticket = await ticketFor(TEST_USERS.customer.id)
    const { default: Reply } = await import('../../src/models/reply.js')
    ticket.merge({
      assignedTo: TEST_USERS.agent.id,
      metadata: { secret: 'host' },
      chatMetadata: { secret: 'chat' },
      snoozedBy: TEST_USERS.agent.id,
    } as any)
    await ticket.save()
    for (const author of [TEST_USERS.agent, TEST_USERS.customer]) {
      await Reply.create({
        ticketId: ticket.id,
        authorType: 'User',
        authorId: author.id,
        body: `From ${author.id}`,
        isInternalNote: false,
        isPinned: false,
        type: 'reply',
        metadata: { secret: 'reply' },
      } as any)
    }
    const owner = new InertiaClient(running.baseUrl, { user: TEST_USERS.customer })

    const show = await owner.visit('GET', `/support/${ticket.reference}`)
    const shown = show.body.props.ticket
    const index = await owner.visit('GET', '/support')
    const listed = index.body.props.tickets.data.find((row: any) => row.id === ticket.id)
    assert.isNumber(index.body.props.tickets.meta.total)

    for (const row of [shown, listed]) {
      assert.equal(row.subject, 'Customer ticket ownership')
      assert.notInclude(JSON.stringify(row), 'secret')
      assert.equal(row.ticketType, 'question')
      assert.isString(row.createdAt)
      for (const field of [
        'assignedTo',
        'metadata',
        'chatMetadata',
        'snoozedBy',
        'snoozedUntil',
        'statusBeforeSnooze',
        'slaPolicyId',
        'contactId',
        'guestToken',
      ]) {
        assert.notProperty(row, field)
      }
    }
    assert.deepEqual(shown.replies.map((reply: any) => [reply.body, reply.authorId]).sort(), [
      ['From 2', null],
      ['From 3', 3],
    ])
    await running.db.from('escalated_replies').where('ticket_id', ticket.id).delete()
  })

  test('a ticket is only assigned to staff', async ({ assert }) => {
    const ticket = await ticketFor(TEST_USERS.customer.id)
    const admin = new InertiaClient(running.baseUrl, { user: TEST_USERS.admin })
    const assign = async (area: string, agentId: unknown) => {
      const visit = await admin.visit(
        'POST',
        `/support/${area}/tickets/${ticket.reference}/assign`,
        { data: { agent_id: agentId } }
      )
      await ticket.refresh()
      return [visit.status, ticket.assignedTo]
    }
    for (const area of ['admin', 'agent']) {
      assert.deepEqual(await assign(area, TEST_USERS.customer.id), [403, null])
      assert.deepEqual(await assign(area, 999), [403, null])
      assert.deepEqual(await assign(area, TEST_USERS.agent.id), [302, TEST_USERS.agent.id])
      assert.deepEqual(await assign(area, null), [302, null])
    }
  })

  test('a note is only pinned through its own ticket', async ({ assert }) => {
    const { default: Reply } = await import('../../src/models/reply.js')
    const ticket = await ticketFor(TEST_USERS.customer.id)
    const other = await ticketFor(TEST_USERS.customer.id)
    const note = await Reply.create({
      ticketId: other.id,
      body: 'Note',
      isInternalNote: true,
      isPinned: false,
      type: 'note',
    } as any)
    const admin = new InertiaClient(running.baseUrl, { user: TEST_USERS.admin })
    for (const area of ['admin', 'agent']) {
      const pin = async (reference: string) => {
        const path = `/support/${area}/tickets/${reference}/replies/${note.id}/pin`
        const visit = await admin.visit('POST', path)
        return visit.status
      }
      assert.equal(await pin(ticket.reference), 404)
      await note.refresh()
      assert.isFalse(Boolean(note.isPinned))
      assert.equal(await pin(other.reference), 302)
      await note.refresh()
      assert.isTrue(Boolean(note.isPinned))
      await pin(other.reference)
    }
  })

  test('a CSV export keeps formulas as text', async ({ assert }) => {
    const { DateTime } = await import('luxon')
    const { default: ExportService } = await import('../../src/services/export_service.js')
    const service = new ExportService(DateTime.now(), DateTime.now()) as any
    assert.equal(
      service.generateCsv([
        { '=name': '=1+1', 'b': ' @x', 'c': -5, 'd': '-5', 'e': 'a\rb', 'f': '+a,"b"!' },
      ]),
      `'=name,b,c,d,e,f\n'=1+1,' @x,-5,-5,"a\rb","'+a,""b""!"`
    )
  })

  test('the payload follows a snake_case naming strategy', async ({ assert }) => {
    const { default: Reply } = await import('../../src/models/reply.js')
    const { customerTicket } = await import('../../src/support/customer_ticket.js')
    const ticket = await ticketFor(TEST_USERS.customer.id)
    await Reply.create({
      ticketId: ticket.id,
      authorType: 'User',
      authorId: TEST_USERS.customer.id,
      body: 'Mine',
      isInternalNote: false,
      isPinned: false,
      type: 'reply',
    } as any)
    await ticket.load('replies' as any)

    // What the strategy gives each definition when the models boot.
    const changed: Array<[{ serializeAs?: any }, any]> = []
    for (const Model of [ticket.constructor, Reply] as any[]) {
      for (const definitions of [Model.$columnsDefinitions, Model.$computedDefinitions]) {
        for (const [name, definition] of definitions) {
          if (definition.serializeAs !== name) continue
          changed.push([definition, name])
          definition.serializeAs = name.replace(/[A-Z]/g, (c: string) => `_${c.toLowerCase()}`)
        }
      }
    }
    try {
      const payload = customerTicket(ticket)
      assert.equal(payload.ticket_type, 'question')
      assert.exists(payload.created_at)
      assert.isFalse(payload.is_guest)
      assert.equal(payload.replies[0].author_id, TEST_USERS.customer.id)
      assert.equal(payload.replies[0].is_internal_note, false)
      assert.notProperty(payload, 'assigned_to')
    } finally {
      for (const [definition, name] of changed) definition.serializeAs = name
      await running.db.from('escalated_replies').where('ticket_id', ticket.id).delete()
    }
  })

  test('a failed staff lookup is an error, not an ineligible assignee', async ({ assert }) => {
    const { default: AssignmentService } = await import('../../src/services/assignment_service.js')
    const { getConfig } = await import('../../src/helpers/config.js')
    const ticket = await ticketFor(TEST_USERS.customer.id)
    const config = getConfig() as any
    const { userModel } = config
    config.userModel = class {
      static async find() {
        throw new Error('database is down')
      }
    }
    let error: any
    try {
      await new AssignmentService().assign(ticket, TEST_USERS.agent.id)
    } catch (thrown) {
      error = thrown
    } finally {
      config.userModel = userModel
    }
    assert.equal(error?.message, 'database is down')
  })

  test('checking an assignee reads the user once', async ({ assert }) => {
    const { agentCanTakeTicket } = await import('../../src/support/ticket_access.js')
    const { getConfig } = await import('../../src/helpers/config.js')
    const ticket = await ticketFor(TEST_USERS.customer.id)
    const config = getConfig() as any
    const { userModel, visibility } = config
    let reads = 0
    config.visibility = 'department'
    config.userModel = class {
      static async find() {
        reads++
        return TEST_USERS.agent
      }
    }
    try {
      assert.isFalse(await agentCanTakeTicket(TEST_USERS.agent.id, ticket))
      assert.equal(reads, 1)
    } finally {
      Object.assign(config, { userModel, visibility })
    }
  })
})
