import { test } from '@japa/runner'
import { withGuestProof } from './fixtures/guest_codes.js'
import { chatSessionIdFor } from './fixtures/chat_sessions.js'
import { sqlTimestamp, testApp, TEST_USER_HEADER, type TestApp } from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'
import { MemoryGuestRateLimitStore } from '../../src/support/guest_rate_limit.js'
import { getConfig } from '../../src/helpers/config.js'

/*
|--------------------------------------------------------------------------
| End Chat from the shared ticket view
|--------------------------------------------------------------------------
|
| The shared Agent/TicketShow page resolves `route('escalated.admin.chat.end',
| ticket.chat_session_id)` and, when it resolves, POSTs `{}` to it as JSON.
| escalated-laravel serves that name at POST {prefix}/admin/chat/{session}/end
| (422 when the chat already ended). The older escalated.agent.chats.end route
| keeps working as before.
|
*/

const WIDGET = '/support/widget'

test.group('Chat end route', (group) => {
  let running: TestApp
  let previous: Record<string, unknown>
  let sequence = 0

  group.setup(async () => {
    running = await testApp()
    await running.db
      .from('escalated_settings')
      .update({ created_at: sqlTimestamp(), updated_at: sqlTimestamp() })
  })

  group.each.timeout(30_000)

  group.each.setup(async () => {
    const config = getConfig() as any
    previous = { guestRateLimit: config.guestRateLimit }
    config.guestRateLimit = { store: new MemoryGuestRateLimitStore() }
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    await EscalatedSetting.set('widget_enabled', '1')
    return () => {
      Object.assign(config, previous)
    }
  })

  async function post(path: string, body: unknown, user: { id: number | string } | null) {
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    }
    if (user) headers[TEST_USER_HEADER] = String(user.id)
    const response = await fetch(running.baseUrl + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
    const text = await response.text()
    let data: any = text
    try {
      data = JSON.parse(text)
    } catch {}
    return { status: response.status, data, text }
  }

  async function acceptedChat() {
    const path = WIDGET + '/chat/start'
    const body = await withGuestProof('POST', path, {
      name: 'Erin Visitor',
      email: `erin-${Date.now()}-${++sequence}@example.com`,
      message: '',
    })
    const started = await post(path, body, null)
    if (started.status !== 201) throw new Error(`chat start: ${started.status} ${started.text}`)
    const sessionId = await chatSessionIdFor(started.data.id)
    const accepted = await post(`/support/agent/chats/${sessionId}/accept`, {}, TEST_USERS.agent)
    if (accepted.status !== 200) throw new Error(`accept: ${accepted.status} ${accepted.text}`)
    return sessionId
  }

  async function chatState(sessionId: number) {
    const { default: ChatSession } = await import('../../src/models/chat_session.js')
    const { default: Ticket } = await import('../../src/models/ticket.js')
    const session = await ChatSession.findOrFail(sessionId)
    const ticket = await Ticket.findOrFail(session.ticketId)
    return { session, ticket }
  }

  async function endUrl(sessionId: number) {
    const router = await running.app.container.make('router')
    return router.makeUrl('escalated.admin.chat.end', [sessionId])
  }

  test('escalated.admin.chat.end resolves to the Laravel path for a session id', async ({
    assert,
  }) => {
    assert.equal(await endUrl(42), '/support/admin/chat/42/end')
  })

  test('posting {} to escalated.admin.chat.end as an agent ends the chat', async ({ assert }) => {
    const sessionId = await acceptedChat()

    const ended = await post(await endUrl(sessionId), {}, TEST_USERS.agent)
    assert.equal(ended.status, 200, ended.text)
    assert.equal(ended.data.message, 'Chat ended.')

    const { session, ticket } = await chatState(sessionId)
    assert.equal(session.status, 'ended')
    assert.isNotNull(session.endedAt)
    assert.equal(ticket.status, 'resolved')
    assert.isNotNull(ticket.chatEndedAt)
  })

  test('escalated.admin.chat.end refuses a chat that already ended with 422', async ({
    assert,
  }) => {
    const sessionId = await acceptedChat()
    const url = await endUrl(sessionId)
    const first = await post(url, {}, TEST_USERS.agent)
    assert.equal(first.status, 200, first.text)

    const again = await post(url, {}, TEST_USERS.agent)
    assert.equal(again.status, 422, again.text)
    assert.equal(again.data.message, 'Chat is already ended.')
  })

  test('escalated.admin.chat.end is for agents only', async ({ assert }) => {
    const sessionId = await acceptedChat()
    const url = await endUrl(sessionId)

    const customer = await post(url, {}, TEST_USERS.customer)
    assert.equal(customer.status, 403, customer.text)
    const guest = await post(url, {}, null)
    assert.equal(guest.status, 401, guest.text)
    const { session } = await chatState(sessionId)
    assert.equal(session.status, 'active')
  })

  test('escalated.agent.chats.end still ends a chat at its own path', async ({ assert }) => {
    const sessionId = await acceptedChat()
    const router = await running.app.container.make('router')
    const url = router.makeUrl('escalated.agent.chats.end', [sessionId])
    assert.equal(url, `/support/agent/chats/${sessionId}/end`)

    const ended = await post(url, {}, TEST_USERS.agent)
    assert.equal(ended.status, 200, ended.text)
    assert.equal(ended.data.session.id, sessionId)
    assert.equal(ended.data.session.status, 'ended')
    const { session } = await chatState(sessionId)
    assert.equal(session.status, 'ended')
  })

  test('a chat an agent accepted cannot be accepted by another', async ({ assert }) => {
    const sessionId = await acceptedChat()

    const late = await post(`/support/agent/chats/${sessionId}/accept`, {}, TEST_USERS.admin)
    assert.equal(late.status, 409, late.text)
    const { session, ticket } = await chatState(sessionId)
    assert.equal(session.agentId, TEST_USERS.agent.id)
    assert.equal(ticket.assignedTo, TEST_USERS.agent.id)
  })

  test('a chat whose ticket cannot be saved stays waiting', async ({ assert }) => {
    const { default: ChatSession } = await import('../../src/models/chat_session.js')
    const sessionId = await acceptedChat()
    const session = await ChatSession.findOrFail(sessionId)
    await session.merge({ status: 'waiting', agentId: null }).save()
    await running.db
      .from('escalated_tickets')
      .where('id', session.ticketId)
      .update({ assigned_to: null, status: 'open' })
    const accept = () => post(`/support/agent/chats/${sessionId}/accept`, {}, TEST_USERS.agent)

    await running.db.rawQuery(
      `CREATE TRIGGER refuse_ticket BEFORE UPDATE ON escalated_tickets WHEN NEW.id = ${session.ticketId} BEGIN SELECT RAISE(ABORT, 'refused'); END`
    )
    try {
      const refused = await accept()
      assert.equal(refused.status, 500)
    } finally {
      await running.db.rawQuery('DROP TRIGGER refuse_ticket')
    }
    await session.refresh()
    assert.equal(session.status, 'waiting')
    assert.isNull(session.agentId)

    const accepted = await accept()
    assert.equal(accepted.status, 200, accepted.text)
  })

  test('a transfer whose ticket cannot be saved leaves the chat with its agent', async ({
    assert,
  }) => {
    const { default: ChatSessionService } =
      await import('../../src/services/chat_session_service.js')
    const { default: Department } = await import('../../src/models/department.js')
    const sessionId = await acceptedChat()
    const { ticket } = await chatState(sessionId)
    const department = await Department.create({
      name: 'Transfers',
      slug: `transfers-${sessionId}`,
    } as any)
    const transfer = () =>
      new ChatSessionService().transfer(sessionId, null, undefined, {
        departmentId: department.id,
      })

    await running.db.rawQuery(
      `CREATE TRIGGER refuse_ticket BEFORE UPDATE ON escalated_tickets WHEN NEW.id = ${ticket.id} BEGIN SELECT RAISE(ABORT, 'refused'); END`
    )
    try {
      await assert.rejects(async () => void (await transfer()))
    } finally {
      await running.db.rawQuery('DROP TRIGGER refuse_ticket')
    }
    const before = await chatState(sessionId)
    assert.equal(before.session.status, 'active')
    assert.equal(before.session.agentId, TEST_USERS.agent.id)

    await transfer()
    const after = await chatState(sessionId)
    assert.equal(after.session.departmentId, department.id)
    assert.equal(after.ticket.departmentId, department.id)
    assert.equal(after.session.agentId, after.ticket.assignedTo)
  })

  test('a transfer to an agent and a department needs an agent of that department', async ({
    assert,
  }) => {
    const { default: Department } = await import('../../src/models/department.js')
    const sessionId = await acceptedChat()
    const { ticket } = await chatState(sessionId)
    const departments: number[] = []
    for (const name of ['from', 'to']) {
      const slug = `transfer-${name}-${sessionId}`
      const { id } = await Department.create({ name: slug, slug } as any)
      departments.push(id)
    }
    const [from, to] = departments
    const members = () => running.db.from('escalated_department_agent')
    const agentIn = async (id: number) => {
      await members().whereIn('department_id', departments).delete()
      await running.db
        .table('escalated_department_agent')
        .insert({ department_id: id, agent_id: TEST_USERS.agent.id })
    }
    await ticket.merge({ departmentId: from }).save()
    const transfer = () =>
      post(
        `/support/agent/chats/${sessionId}/transfer`,
        { agent_id: TEST_USERS.agent.id, department_id: to },
        TEST_USERS.admin
      )

    const config = getConfig() as any
    const { visibility } = config
    config.visibility = 'department'
    try {
      await agentIn(from)
      const refused = await transfer()
      assert.equal(refused.status, 403, refused.text)
      const before = await chatState(sessionId)
      assert.equal(before.ticket.departmentId, from)

      await agentIn(to)
      const moved = await transfer()
      assert.equal(moved.status, 200, moved.text)
      const after = await chatState(sessionId)
      assert.deepEqual(
        [after.ticket.departmentId, after.ticket.assignedTo, after.session.agentId],
        [to, TEST_USERS.agent.id, TEST_USERS.agent.id]
      )
    } finally {
      config.visibility = visibility
      await members().whereIn('department_id', departments).delete()
    }
  })

  test('an agent can transfer a chat out of their own department', async ({ assert }) => {
    const { default: Department } = await import('../../src/models/department.js')
    const { default: emitter } = await import('@adonisjs/core/services/emitter')
    const { ESCALATED_EVENTS } = await import('../../src/events/index.js')
    const config = getConfig() as any
    const { visibility } = config

    for (const agentId of [TEST_USERS.admin.id, null]) {
      const sessionId = await acceptedChat()
      const { ticket } = await chatState(sessionId)
      const [from, to] = await Department.createMany(
        ['out', 'in'].map((name) => ({ name, slug: `${name}-${sessionId}` })) as any
      )
      await ticket.merge({ departmentId: from.id }).save()
      await running.db
        .table('escalated_department_agent')
        .insert({ department_id: from.id, agent_id: TEST_USERS.agent.id })

      const events: any[] = []
      const off = emitter.on(ESCALATED_EVENTS.CHAT_TRANSFERRED as any, (data: any) => {
        events.push(data)
      })
      config.visibility = 'department'
      try {
        const moved = await post(
          `/support/agent/chats/${sessionId}/transfer`,
          { agent_id: agentId, department_id: to.id },
          TEST_USERS.agent
        )
        assert.equal(moved.status, 200, moved.text)
        assert.equal(moved.data.session.department_id, to.id)
        assert.equal(moved.data.session.agent_id, agentId)
        assert.lengthOf(events, 1)
      } finally {
        off()
        config.visibility = visibility
        await running.db.from('escalated_department_agent').where('department_id', from.id).delete()
      }
    }
  })

  test('a chat that ended while it was routed is not reported as open', async ({ assert }) => {
    const { default: Routing } = await import('../../src/services/chat_routing_service.js')
    const { default: ChatSession } = await import('../../src/models/chat_session.js')
    const { findAvailableAgent } = Routing.prototype
    Routing.prototype.findAvailableAgent = async ({ ticketId }: any) => {
      await ChatSession.query()
        .where('ticket_id', ticketId)
        .update({ status: 'ended', agent_id: TEST_USERS.agent.id })
      return TEST_USERS.agent.id
    }
    try {
      const path = WIDGET + '/chat/start'
      const body = await withGuestProof('POST', path, {
        name: 'Erin Visitor',
        email: `erin-${Date.now()}-${++sequence}@example.com`,
        message: '',
      })
      const started = await post(path, body, null)
      assert.equal(started.status, 201, started.text)
      assert.equal(started.data.status, 'ended')
    } finally {
      Routing.prototype.findAvailableAgent = findAvailableAgent
    }
  })

  test('a visitor keeps the chat when routing it fails', async ({ assert }) => {
    const { default: Routing } = await import('../../src/services/chat_routing_service.js')
    const { findAvailableAgent } = Routing.prototype
    Routing.prototype.findAvailableAgent = async () => {
      throw new Error('user lookup failed')
    }
    try {
      const path = WIDGET + '/chat/start'
      const body = await withGuestProof('POST', path, {
        name: 'Erin Visitor',
        email: `erin-${Date.now()}-${++sequence}@example.com`,
        message: '',
      })
      const started = await post(path, body, null)
      assert.equal(started.status, 201, started.text)
      assert.equal(started.data.status, 'waiting')
      assert.isNull(started.data.agent)
      const { session } = await chatState(await chatSessionIdFor(started.data.visitor_token))
      assert.equal(session.status, 'waiting')
    } finally {
      Routing.prototype.findAvailableAgent = findAvailableAgent
    }
  })

  async function waitingChat() {
    const { default: ChatSession } = await import('../../src/models/chat_session.js')
    const sessionId = await acceptedChat()
    const { ticket } = await chatState(sessionId)
    await ChatSession.query()
      .where('id', sessionId)
      .update({ status: 'waiting', agent_id: null, accepted_at: null })
    await ticket.merge({ status: 'open', assignedTo: null }).save()
    return sessionId
  }

  test('a waiting chat transferred to an agent is accepted', async ({ assert }) => {
    const { default: emitter } = await import('@adonisjs/core/services/emitter')
    const { ESCALATED_EVENTS } = await import('../../src/events/index.js')
    const sessionId = await waitingChat()
    const events: any[] = []
    const off = emitter.on(ESCALATED_EVENTS.CHAT_ASSIGNED as any, (data: any) => {
      events.push([data.sessionId, data.agentId, data.ticket.status])
    })
    const transfer = (agentId: number) =>
      post(`/support/agent/chats/${sessionId}/transfer`, { agent_id: agentId }, TEST_USERS.admin)
    try {
      // The second one moves a chat that is already accepted.
      for (const { id } of [TEST_USERS.agent, TEST_USERS.admin]) {
        const moved = await transfer(id)
        assert.equal(moved.status, 200, moved.text)
      }
    } finally {
      off()
    }
    assert.deepEqual(events, [[sessionId, TEST_USERS.agent.id, 'in_progress']])
    const { session, ticket } = await chatState(sessionId)
    assert.deepEqual([session.status, session.agentId], ['active', TEST_USERS.admin.id])
    assert.isNotNull(session.acceptedAt)
    assert.deepEqual([ticket.status, ticket.assignedTo], ['in_progress', TEST_USERS.admin.id])
  })

  test('a transfer to a department stands when routing it fails', async ({ assert }) => {
    const { default: Department } = await import('../../src/models/department.js')
    const { default: Routing } = await import('../../src/services/chat_routing_service.js')
    const sessionId = await acceptedChat()
    const slug = `unrouted-${sessionId}`
    const department = await Department.create({ name: slug, slug } as any)
    const { findAvailableAgent } = Routing.prototype
    Routing.prototype.findAvailableAgent = async () => {
      throw new Error('user lookup failed')
    }
    try {
      const moved = await post(
        `/support/agent/chats/${sessionId}/transfer`,
        { department_id: department.id },
        TEST_USERS.agent
      )
      assert.equal(moved.status, 200, moved.text)
      const { status, agent_id: agentId, department_id: departmentId } = moved.data.session
      assert.deepEqual([status, agentId, departmentId], ['waiting', null, department.id])
    } finally {
      Routing.prototype.findAvailableAgent = findAvailableAgent
    }
  })
})
