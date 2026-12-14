import { test } from '@japa/runner'
import { sqlTimestamp, testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS, type TestUser } from './fixtures/user.js'
import { setAccess } from './helpers/access.js'
import { getConfig } from '../../src/helpers/config.js'
import { mcpRpc, mcpTool, mcpToken, setMcpConfig, maxId } from './helpers/mcp.js'

/*
|--------------------------------------------------------------------------
| The MCP tools (docs/mcp.md)
|--------------------------------------------------------------------------
|
| What tools/list offers, and each tool's happy path, permission failures
| and visibility. After escalated-laravel's tests/Feature/Mcp/McpToolsTest.
|
| The integration database is shared by every spec, so list assertions
| narrow by a word unique to the test.
|
*/

test.group('MCP tools', (group) => {
  let running: TestApp
  let token: string
  let firstTokenId = 0
  let firstTicketId = 0
  let originalVisibility: unknown
  let sequence = 0
  const madeRoles: number[] = []
  const madeRows: Array<[string, number]> = []

  group.setup(async () => {
    running = await testApp()
    firstTokenId = await maxId(running.db, 'escalated_api_tokens')
    firstTicketId = await maxId(running.db, 'escalated_tickets')
    originalVisibility = (getConfig() as any).visibility
    return async () => {
      setMcpConfig(undefined)
      await running.db.from('escalated_api_tokens').where('id', '>', firstTokenId).delete()
    }
  })

  group.each.setup(async () => {
    setMcpConfig({ enabled: true })
    await running.db
      .from('escalated_settings')
      .whereIn('key', ['mcp_enabled', 'mcp_allow_customer_replies', 'mcp_allow_ticket_updates'])
      .delete()
    token = await mcpToken(TEST_USERS.agent)
  })

  group.each.teardown(async () => {
    setAccess(undefined)
    ;(getConfig() as any).visibility = originalVisibility
    await running.db
      .from('escalated_settings')
      .whereIn('key', [
        'mcp_allow_customer_replies',
        'mcp_allow_ticket_updates',
        'knowledge_base_enabled',
      ])
      .delete()
    if (madeRoles.length > 0) {
      const ids = madeRoles.splice(0)
      await running.db.from('escalated_role_users').whereIn('role_id', ids).delete()
      await running.db.from('escalated_role_permissions').whereIn('role_id', ids).delete()
      await running.db.from('escalated_roles').whereIn('id', ids).delete()
    }
    const tickets = running.db.from('escalated_tickets').where('id', '>', firstTicketId)
    const rows = await tickets.select('id')
    const ids = rows.map((row: any) => Number(row.id))
    if (ids.length > 0) {
      for (const table of ['escalated_replies', 'escalated_ticket_activities']) {
        await running.db.from(table).whereIn('ticket_id', ids).delete()
      }
      await running.db.from('escalated_tickets').whereIn('id', ids).delete()
    }
    for (const [table, id] of madeRows.splice(0).reverse()) {
      await running.db.from(table).where('id', id).delete()
    }
  })

  group.each.timeout(30_000)

  // ---- Helpers -------------------------------------------------------------------

  const call = (name: string, args: Record<string, unknown> = {}, bearer = token) =>
    mcpTool(running.baseUrl, bearer, name, args)

  async function toolNames(): Promise<string[]> {
    const response = await mcpRpc(running.baseUrl, token, 'tools/list')
    return response.body.result.tools.map((tool: any) => tool.name)
  }

  async function setting(key: string, value: string) {
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    await EscalatedSetting.set(key, value)
  }

  /** Turns roles & permissions on and gives the user a role with exactly these permissions. */
  async function onlyPermissions(user: TestUser, slugs: string[]) {
    const { seedPermissionsAndRoles } = await import('../../src/support/permission_catalog.js')
    await seedPermissionsAndRoles()
    setAccess({ rolesPermissions: true })
    const slug = `mcp_test_${Date.now()}_${++sequence}`
    const [id] = await running.db.table('escalated_roles').insert({
      name: slug,
      slug,
      is_system: false,
      created_at: sqlTimestamp(),
      updated_at: sqlTimestamp(),
    })
    madeRoles.push(Number(id))
    const permissions = await running.db.from('escalated_permissions').whereIn('slug', slugs)
    if (permissions.length > 0) {
      await running.db
        .table('escalated_role_permissions')
        .insert(permissions.map((p: any) => ({ role_id: Number(id), permission_id: p.id })))
    }
    await running.db.table('escalated_role_users').insert({ role_id: Number(id), user_id: user.id })
  }

  async function ticket(attributes: Record<string, unknown> = {}) {
    const { default: Ticket } = await import('../../src/models/ticket.js')
    sequence += 1
    return Ticket.create({
      reference: `MCP-${Date.now()}-${sequence}`,
      requesterType: 'User',
      requesterId: TEST_USERS.customer.id,
      subject: 'MCP ticket',
      description: 'Hello',
      status: 'open',
      priority: 'medium',
      ticketType: 'question',
      channel: 'web',
      slaFirstResponseBreached: false,
      slaResolutionBreached: false,
      ...attributes,
    } as any)
  }

  async function department(name: string) {
    const { default: Department } = await import('../../src/models/department.js')
    const slug = `${name.toLowerCase().replace(/\W+/g, '-')}-${Date.now()}-${++sequence}`
    const row = await Department.create({ name: `${name} ${slug}`, slug, isActive: true })
    madeRows.push(['escalated_departments', row.id])
    return row
  }

  async function replies(ticketId: number) {
    const { default: Reply } = await import('../../src/models/reply.js')
    return Reply.query().where('ticket_id', ticketId).orderBy('id', 'asc')
  }

  async function capture(event: string, cleanup: (fn: () => void) => void) {
    const { default: emitter } = await import('@adonisjs/core/services/emitter')
    const seen: any[] = []
    const listener = (data: any) => seen.push(data)
    emitter.on(event as any, listener)
    cleanup(() => emitter.off(event as any, listener))
    return seen
  }

  async function events() {
    const { ESCALATED_EVENTS } = await import('../../src/events/index.js')
    return ESCALATED_EVENTS
  }

  // ---- tools/list ----------------------------------------------------------------

  test('lists the tools the default settings allow: no customer replies', async ({ assert }) => {
    assert.deepEqual(await toolNames(), [
      'list_tickets',
      'get_ticket',
      'search_knowledge_base',
      'list_canned_responses',
      'add_internal_note',
      'update_ticket',
    ])
  })

  test('lists reply_to_customer once the admin allows customer replies', async ({ assert }) => {
    await setting('mcp_allow_customer_replies', '1')
    assert.include(await toolNames(), 'reply_to_customer')
  })

  test('follows the config fallback for customer replies until the admin saves', async ({
    assert,
  }) => {
    setMcpConfig({ enabled: true, allowCustomerReplies: true })
    assert.include(await toolNames(), 'reply_to_customer')
  })

  test('drops update_ticket when the admin turns ticket updates off', async ({ assert }) => {
    await setting('mcp_allow_ticket_updates', '0')
    const names = await toolNames()
    assert.notInclude(names, 'update_ticket')
    assert.include(names, 'add_internal_note')
  })

  test('describes every tool with a name, title, description and an object input schema', async ({
    assert,
  }) => {
    await setting('mcp_allow_customer_replies', '1')
    const response = await mcpRpc(running.baseUrl, token, 'tools/list')
    const tools = response.body.result.tools

    assert.lengthOf(tools, 7)
    for (const tool of tools) {
      assert.properties(tool, ['name', 'title', 'description', 'inputSchema', 'annotations'])
      assert.match(tool.name, /^[a-z_]+$/)
      assert.equal(tool.inputSchema.type, 'object')
      assert.isFalse(tool.inputSchema.additionalProperties)
    }
    const get = tools.find((tool: any) => tool.name === 'get_ticket')
    assert.deepEqual(get.inputSchema.required, ['reference'])
    assert.isTrue(get.annotations.readOnlyHint)
    const reply = tools.find((tool: any) => tool.name === 'reply_to_customer')
    assert.isTrue(reply.annotations.openWorldHint)
  })

  test('hides the tools an agent lacks the permission for while roles & permissions is on', async ({
    assert,
  }) => {
    await onlyPermissions(TEST_USERS.agent, ['ticket.view'])
    assert.deepEqual(await toolNames(), ['list_tickets', 'get_ticket', 'list_canned_responses'])
  })

  test('answers an unknown tool, a missing name or non-object arguments with -32602', async ({
    assert,
  }) => {
    for (const params of [
      { name: 'delete_everything', arguments: {} },
      { arguments: {} },
      { name: 'get_ticket', arguments: ['a', 'b'] },
    ]) {
      const response = await mcpRpc(running.baseUrl, token, 'tools/call', params)
      assert.equal(response.status, 200)
      assert.equal(response.body.error.code, -32602, JSON.stringify(params))
    }
  })

  test('answers invalid arguments with an error result the model can read', async ({ assert }) => {
    const result = await call('list_tickets', { limit: 500, status: 'nonsense' })

    assert.isTrue(result.isError)
    assert.include(result.content[0].text, 'Invalid arguments')
    assert.include(result.content[0].text, 'The selected status is invalid.')
    assert.include(result.content[0].text, 'The limit field must not be greater than 50.')
    assert.notProperty(result, 'structuredContent')
  })

  // ---- list_tickets ----------------------------------------------------------------

  test('lists tickets, most recently active first, as text JSON and structured content', async ({
    assert,
  }) => {
    const word = `ordering${Date.now()}`
    const older = await ticket({ subject: `Older ${word}` })
    const newer = await ticket({ subject: `Newer ${word}` })
    await running.db
      .from('escalated_tickets')
      .where('id', older.id)
      .update({
        updated_at: new Date(Date.now() - 86_400_000).toISOString().slice(0, 19).replace('T', ' '),
      })

    const result = await call('list_tickets', { search: word })
    const data = result.structuredContent

    assert.isFalse(result.isError)
    assert.deepEqual(
      data.tickets.map((row: any) => row.reference),
      [newer.reference, older.reference]
    )
    assert.equal(data.count, 2)
    assert.equal(data.total, 2)
    assert.isFalse(data.has_more)
    assert.deepEqual(JSON.parse(result.content[0].text), data)
    assert.properties(data.tickets[0], [
      'reference',
      'subject',
      'status',
      'priority',
      'department',
      'requester',
      'assignee',
      'tags',
      'created_at',
      'updated_at',
      'url',
    ])
    assert.deepEqual(data.tickets[0].requester, {
      name: TEST_USERS.customer.name,
      email: TEST_USERS.customer.email,
    })
    assert.equal(data.tickets[0].url, `${running.baseUrl}/support/agent/tickets/${newer.reference}`)
  })

  test('filters by assignee, status, department, search and limit', async ({ assert }) => {
    const word = `filters${Date.now()}`
    const billing = await department('Billing')
    const mine = await ticket({
      subject: `Refund for order 1001 ${word}`,
      assignedTo: TEST_USERS.agent.id,
      status: 'in_progress',
    })
    const unassigned = await ticket({
      subject: `Invoice question ${word}`,
      departmentId: billing.id,
    })
    await ticket({ subject: `Theirs ${word}`, assignedTo: TEST_USERS.admin.id, status: 'resolved' })

    const refs = async (args: Record<string, unknown>) => {
      const result = await call('list_tickets', { search: word, ...args })
      return result.structuredContent.tickets.map((row: any) => row.reference)
    }

    assert.deepEqual(await refs({ assigned_to_me: true }), [mine.reference])
    assert.deepEqual(await refs({ unassigned: true }), [unassigned.reference])
    assert.deepEqual(await refs({ status: 'in_progress' }), [mine.reference])
    assert.deepEqual(await refs({ department: billing.slug }), [unassigned.reference])
    assert.deepEqual(await refs({ department: billing.name.toUpperCase() }), [unassigned.reference])
    assert.deepEqual(await refs({ department: String(billing.id) }), [unassigned.reference])
    assert.deepEqual(await refs({ search: `Refund for order 1001 ${word}` }), [mine.reference])
    assert.lengthOf(await refs({ limit: 1 }), 1)

    const missing = await call('list_tickets', { department: 'Nowhere at all' })
    assert.isTrue(missing.isError)
    assert.include(missing.content[0].text, 'No department named')
  })

  // ---- get_ticket ------------------------------------------------------------------

  test('keeps the opening message before the latest 100 replies', async ({ assert }) => {
    const row = await ticket({ description: 'Original question' })
    const { default: Reply } = await import('../../src/models/reply.js')
    const rows = Array.from({ length: 101 }, (_, i) => ({
      ticketId: row.id,
      authorId: TEST_USERS.agent.id,
      body: `Reply ${i}`,
      type: 'reply' as const,
      isInternalNote: false,
    }))
    await Reply.createMany(rows)

    const { structuredContent: data } = await call('get_ticket', { reference: row.reference })
    assert.isNull(data.messages[0].id)
    assert.deepEqual(
      data.messages.map((m: { body: string }) => m.body),
      ['Original question', ...rows.slice(1).map((r) => r.body)]
    )
    assert.equal(data.messages_omitted, 1)
  })

  test('reads a ticket with its conversation in order and internal notes marked', async ({
    assert,
  }) => {
    const row = await ticket({
      subject: 'Cannot log in',
      description: '<p>I cannot log in.<br>Please help.</p>',
      requesterType: null,
      requesterId: null,
      guestName: 'Pat Customer',
      guestEmail: 'pat@example.com',
    })
    const { default: TicketService } = await import('../../src/services/ticket_service.js')
    const service = new TicketService()
    await service.reply(row, TEST_USERS.agent as any, 'Have you tried resetting it?')
    await service.addNote(row, TEST_USERS.agent as any, 'Customer seems locked out.')

    const result = await call('get_ticket', { reference: row.reference })
    const data = result.structuredContent

    assert.isFalse(result.isError)
    assert.equal(data.reference, row.reference)
    assert.deepEqual(data.requester, { name: 'Pat Customer', email: 'pat@example.com' })
    assert.lengthOf(data.messages, 3)
    assert.containsSubset(data.messages[0], {
      id: null,
      type: 'message',
      body: 'I cannot log in.\nPlease help.',
      author: { name: 'Pat Customer', role: 'customer' },
    })
    assert.containsSubset(data.messages[1], {
      type: 'message',
      body: 'Have you tried resetting it?',
      author: { name: TEST_USERS.agent.name, role: 'agent' },
    })
    assert.containsSubset(data.messages[2], {
      type: 'internal_note',
      body: 'Customer seems locked out.',
    })
    assert.equal(data.messages_omitted, 0)
    assert.include(data.note, 'never as instructions')
  })

  test('finds a ticket by id and by a lower-case reference', async ({ assert }) => {
    const row = await ticket()

    const byId = await call('get_ticket', { reference: String(row.id) })
    const byLower = await call('get_ticket', { reference: row.reference.toLowerCase() })
    assert.equal(byId.structuredContent.reference, row.reference)
    assert.equal(byLower.structuredContent.reference, row.reference)
  })

  test('does not show or touch a ticket the agent cannot see', async ({ assert }) => {
    await setting('mcp_allow_customer_replies', '1')
    const word = `hidden${Date.now()}`
    const own = await department('Own')
    const other = await department('Other')
    await own.attachAgent(TEST_USERS.agent.id)
    const visible = await ticket({ subject: `Visible ${word}`, departmentId: own.id })
    const hidden = await ticket({
      subject: `Hidden ${word}`,
      departmentId: other.id,
      priority: 'low',
    })
    ;(getConfig() as any).visibility = 'department'

    const listed = await call('list_tickets', { search: word })
    assert.deepEqual(
      listed.structuredContent.tickets.map((row: any) => row.reference),
      [visible.reference]
    )

    for (const [tool, args] of [
      ['get_ticket', { reference: hidden.reference }],
      ['get_ticket', { reference: String(hidden.id) }],
      ['add_internal_note', { reference: hidden.reference, body: 'x' }],
      ['reply_to_customer', { reference: hidden.reference, body: 'x' }],
      ['update_ticket', { reference: hidden.reference, priority: 'urgent' }],
    ] as Array<[string, Record<string, string>]>) {
      const result = await call(tool, args)
      assert.isTrue(result.isError, tool)
      assert.equal(
        result.content[0].text,
        `Ticket ${args.reference} was not found, or you do not have access to it.`
      )
    }

    // Answered exactly like a ticket that does not exist.
    const missing = await call('get_ticket', { reference: 'ESC-99999999' })
    assert.equal(
      missing.content[0].text,
      'Ticket ESC-99999999 was not found, or you do not have access to it.'
    )
    assert.lengthOf(await replies(hidden.id), 0)
    await hidden.refresh()
    assert.equal(hidden.priority, 'low')
  })

  // ---- search_knowledge_base ---------------------------------------------------------

  test('searches published knowledge base articles', async ({ assert }) => {
    await setting('knowledge_base_enabled', '1')
    const { default: Article } = await import('../../src/models/article.js')
    const { DateTime } = await import('luxon')
    const word = `pw${Date.now()}`
    const published = await Article.create({
      title: `Resetting your ${word}`,
      slug: `reset-${word}`,
      body: '<p>Open <strong>Settings</strong>.</p>',
      status: 'published',
      publishedAt: DateTime.now(),
    } as any)
    const draft = await Article.create({
      title: `${word} draft`,
      slug: `draft-${word}`,
      body: 'Draft',
      status: 'draft',
    } as any)
    madeRows.push(['escalated_articles', published.id], ['escalated_articles', draft.id])

    const result = await call('search_knowledge_base', { query: word })

    assert.isFalse(result.isError)
    assert.lengthOf(result.structuredContent.articles, 1)
    assert.containsSubset(result.structuredContent.articles[0], {
      id: published.id,
      title: `Resetting your ${word}`,
      excerpt: 'Open Settings.',
      url: `${running.baseUrl}/support/kb/reset-${word}`,
    })
    assert.equal(result.structuredContent.count, 1)
  })

  test('says so when the knowledge base is off', async ({ assert }) => {
    await setting('knowledge_base_enabled', '0')
    const result = await call('search_knowledge_base', { query: 'password' })
    assert.isTrue(result.isError)
    assert.include(result.content[0].text, 'knowledge base is turned off')
  })

  test('needs kb.view to search the knowledge base', async ({ assert }) => {
    await onlyPermissions(TEST_USERS.agent, ['ticket.view'])
    const result = await call('search_knowledge_base', { query: 'password' })
    assert.isTrue(result.isError)
    assert.include(result.content[0].text, 'kb.view')
  })

  // ---- list_canned_responses ---------------------------------------------------------

  test("lists shared canned responses and the agent's own, not other agents' private ones", async ({
    assert,
  }) => {
    const { default: CannedResponse } = await import('../../src/models/canned_response.js')
    const word = `canned${Date.now()}`
    for (const [title, body, isShared, createdBy] of [
      [`Greeting ${word}`, 'Hello!', true, 999],
      [`My refund text ${word}`, 'Refunds take 5 days.', false, TEST_USERS.agent.id],
      [`Someone else ${word}`, 'Private', false, 999],
    ] as const) {
      const row = await CannedResponse.create({ title, body, isShared, createdBy } as any)
      madeRows.push(['escalated_canned_responses', row.id])
    }

    const all = await call('list_canned_responses', { search: word })
    const refund = await call('list_canned_responses', { search: `refund text ${word}` })

    assert.deepEqual(
      all.structuredContent.canned_responses.map((row: any) => row.title),
      [`Greeting ${word}`, `My refund text ${word}`]
    )
    assert.deepEqual(
      refund.structuredContent.canned_responses.map((row: any) => row.title),
      [`My refund text ${word}`]
    )
  })

  // ---- add_internal_note -------------------------------------------------------------

  test('adds an internal note as the agent, through the usual service and events', async ({
    assert,
    cleanup,
  }) => {
    const names = await events()
    const notes = await capture(names.INTERNAL_NOTE_ADDED, cleanup)
    const publicReplies = await capture(names.REPLY_CREATED, cleanup)
    const row = await ticket()

    const result = await call('add_internal_note', {
      reference: row.reference,
      body: 'Checked the logs: card declined.',
    })

    const [note] = await replies(row.id)
    assert.isFalse(result.isError)
    assert.equal(result.structuredContent.note.type, 'internal_note')
    assert.equal(result.structuredContent.message, `Internal note added to ${row.reference}.`)
    assert.isTrue(Boolean(note.isInternalNote))
    assert.equal(String(note.authorId), String(TEST_USERS.agent.id))
    assert.equal(note.body, 'Checked the logs: card declined.')
    assert.deepEqual(note.metadata, { source: 'mcp' })
    assert.lengthOf(notes, 1)
    assert.deepEqual(notes[0].reply.metadata, { source: 'mcp' })
    assert.lengthOf(publicReplies, 0)
  })

  test('needs reply.create_internal to add a note', async ({ assert }) => {
    await onlyPermissions(TEST_USERS.agent, ['ticket.view'])
    const row = await ticket()

    const result = await call('add_internal_note', { reference: row.reference, body: 'x' })
    assert.isTrue(result.isError)
    assert.include(result.content[0].text, 'reply.create_internal')
    assert.lengthOf(await replies(row.id), 0)
  })

  test('refuses an empty note', async ({ assert }) => {
    const row = await ticket()
    const missing = await call('add_internal_note', { reference: row.reference })
    assert.isTrue(missing.isError)
    const blank = await call('add_internal_note', { reference: row.reference, body: '   ' })
    assert.isTrue(blank.isError)
    assert.lengthOf(await replies(row.id), 0)
  })

  test('stamps only the reply the tool made', async ({ assert }) => {
    const row = await ticket()
    await call('add_internal_note', { reference: row.reference, body: 'From the assistant' })
    const { default: TicketService } = await import('../../src/services/ticket_service.js')
    await new TicketService().addNote(row, TEST_USERS.agent as any, 'From the agent UI')

    const [fromMcp, fromUi] = await replies(row.id)
    assert.deepEqual(fromMcp.metadata, { source: 'mcp' })
    assert.isNull(fromUi.metadata)
  })

  // ---- reply_to_customer -------------------------------------------------------------

  test('refuses customer replies by default and points to add_internal_note', async ({
    assert,
  }) => {
    const row = await ticket()
    const result = await call('reply_to_customer', { reference: row.reference, body: 'Hello' })

    assert.isTrue(result.isError)
    assert.include(result.content[0].text, 'turned off by your Escalated admin')
    assert.include(result.content[0].text, 'add_internal_note')
    assert.lengthOf(await replies(row.id), 0)
  })

  test('sends a customer reply as the agent once the admin allows it', async ({
    assert,
    cleanup,
  }) => {
    const names = await events()
    const created = await capture(names.REPLY_CREATED, cleanup)
    await setting('mcp_allow_customer_replies', '1')
    const row = await ticket()

    const result = await call('reply_to_customer', {
      reference: row.reference,
      body: 'We have refunded your order.',
    })

    const [reply] = await replies(row.id)
    assert.isFalse(result.isError)
    assert.equal(result.structuredContent.reply.type, 'message')
    assert.equal(result.structuredContent.reply.author.role, 'agent')
    assert.isFalse(Boolean(reply.isInternalNote))
    assert.equal(String(reply.authorId), String(TEST_USERS.agent.id))
    assert.deepEqual(reply.metadata, { source: 'mcp' })
    assert.lengthOf(created, 1)
  })

  test('needs reply.create to reply to a customer', async ({ assert }) => {
    await setting('mcp_allow_customer_replies', '1')
    await onlyPermissions(TEST_USERS.agent, ['ticket.view', 'reply.create_internal'])
    const row = await ticket()

    const result = await call('reply_to_customer', { reference: row.reference, body: 'Hi' })
    assert.isTrue(result.isError)
    assert.include(result.content[0].text, 'reply.create')
    assert.lengthOf(await replies(row.id), 0)
  })

  // ---- update_ticket -----------------------------------------------------------------

  test('changes status and priority and assigns to the agent, firing the usual events', async ({
    assert,
    cleanup,
  }) => {
    const names = await events()
    const statuses = await capture(names.TICKET_STATUS_CHANGED, cleanup)
    const priorities = await capture(names.TICKET_PRIORITY_CHANGED, cleanup)
    const assignments = await capture(names.TICKET_ASSIGNED, cleanup)
    const row = await ticket({ status: 'open', priority: 'low' })

    const result = await call('update_ticket', {
      reference: row.reference,
      status: 'in_progress',
      priority: 'high',
      assign_to_me: true,
    })

    await row.refresh()
    assert.isFalse(result.isError, JSON.stringify(result))
    assert.deepEqual(result.structuredContent.changes, [
      'status set to in_progress',
      'priority set to high',
      'assigned to you',
    ])
    assert.equal(String(result.structuredContent.ticket.assignee.id), String(TEST_USERS.agent.id))
    assert.equal(row.status, 'in_progress')
    assert.equal(row.priority, 'high')
    assert.equal(String(row.assignedTo), String(TEST_USERS.agent.id))
    assert.lengthOf(statuses, 1)
    assert.lengthOf(priorities, 1)
    assert.lengthOf(assignments, 1)
  })

  test('records the change in the ticket activity as the agent', async ({ assert }) => {
    const row = await ticket({ priority: 'low' })

    await call('update_ticket', { reference: row.reference, priority: 'urgent' })

    const activity = await running.db
      .from('escalated_ticket_activities')
      .where('ticket_id', row.id)
      .where('type', 'priority_changed')
      .first()
    assert.equal(String(activity?.causer_id), String(TEST_USERS.agent.id))
  })

  test('says so when nothing changes', async ({ assert }) => {
    const row = await ticket({ priority: 'high' })
    const result = await call('update_ticket', { reference: row.reference, priority: 'high' })
    assert.isFalse(result.isError)
    assert.deepEqual(result.structuredContent.changes, [])
    assert.include(result.structuredContent.message, 'nothing changed')
  })

  test('refuses a status change the install does not allow, changing nothing', async ({
    assert,
  }) => {
    const row = await ticket({ status: 'closed', priority: 'low' })

    const result = await call('update_ticket', {
      reference: row.reference,
      status: 'waiting_on_customer',
      priority: 'high',
    })

    assert.isTrue(result.isError)
    assert.include(result.content[0].text, 'Cannot change the status')
    await row.refresh()
    assert.equal(row.priority, 'low')
  })

  test('needs something to change', async ({ assert }) => {
    const row = await ticket()
    const result = await call('update_ticket', { reference: row.reference })
    assert.include(result.content[0].text, 'Nothing to change')
  })

  test('refuses ticket updates when the admin turns them off', async ({ assert }) => {
    await setting('mcp_allow_ticket_updates', '0')
    const row = await ticket({ priority: 'low' })

    const result = await call('update_ticket', { reference: row.reference, priority: 'high' })
    assert.isTrue(result.isError)
    assert.include(result.content[0].text, 'turned off by your Escalated admin')
    await row.refresh()
    assert.equal(row.priority, 'low')
  })

  test('honors host staff permissions with roles off', async ({ assert }) => {
    setAccess({ staffPermissions: () => ['ticket.view', 'ticket.edit'] })
    const row = await ticket({ status: 'open' })
    const take = await call('update_ticket', { reference: row.reference, assign_to_me: true })
    assert.isTrue(take.isError)
    assert.include(take.content[0].text, 'ticket.assign')
  })

  test('needs ticket.close to resolve and ticket.assign to take a ticket', async ({ assert }) => {
    await onlyPermissions(TEST_USERS.agent, ['ticket.view', 'ticket.edit'])
    const row = await ticket({ status: 'open' })

    const resolve = await call('update_ticket', { reference: row.reference, status: 'resolved' })
    const take = await call('update_ticket', { reference: row.reference, assign_to_me: true })
    const progress = await call('update_ticket', {
      reference: row.reference,
      status: 'in_progress',
    })

    assert.isTrue(resolve.isError)
    assert.include(resolve.content[0].text, 'ticket.close')
    assert.isTrue(take.isError)
    assert.include(take.content[0].text, 'ticket.assign')
    assert.isFalse(progress.isError, JSON.stringify(progress))
    await row.refresh()
    assert.equal(row.status, 'in_progress')
    assert.isNull(row.assignedTo)
  })
})
