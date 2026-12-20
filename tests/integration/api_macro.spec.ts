import { test } from '@japa/runner'
import { InertiaClient, testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'

/**
 * Staff API contract v1, POST /tickets/{reference}/macro: a usable macro
 * answers `Macro "<name>" applied.`; an unknown macro, or one that is neither
 * shared nor the caller's, is a 404 with a message; a missing or non-integer
 * macro_id is 422.
 */
test.group('Staff API macro route', (group) => {
  let running: TestApp

  group.setup(async () => {
    running = await testApp()
  })

  group.each.timeout(30_000)

  function api(path: string, token: string, data?: unknown) {
    return new InertiaClient(running.baseUrl).visit('POST', `/support/api/v1${path}`, {
      data,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    })
  }

  test('answers as the staff contract says', async ({ assert }) => {
    const { default: Ticket } = await import('../../src/models/ticket.js')
    const { default: Macro } = await import('../../src/models/macro.js')
    const { default: ApiToken } = await import('../../src/models/api_token.js')
    const ticket = await Ticket.create({
      reference: `MAC-${Date.now()}`,
      requesterType: 'User',
      requesterId: TEST_USERS.customer.id,
      subject: 'Macro contract',
      description: 'Opened by the macro route test',
      status: 'open',
      priority: 'low',
      ticketType: 'question',
      channel: 'web',
      slaFirstResponseBreached: false,
      slaResolutionBreached: false,
    } as any)
    const shared = await Macro.create({
      name: 'Raise priority',
      description: null,
      actions: [{ type: 'priority', value: 'high' }],
      isShared: true,
      order: 0,
      createdBy: TEST_USERS.admin.id,
    } as any)
    const hidden = await Macro.create({
      name: 'Private',
      description: null,
      actions: [{ type: 'priority', value: 'urgent' }],
      isShared: false,
      order: 0,
      createdBy: TEST_USERS.admin.id,
    } as any)
    const { plainTextToken: token } = await ApiToken.createToken(
      { id: TEST_USERS.agent.id, constructor: { name: 'User' } },
      'macro route',
      ['agent']
    )
    const path = `/tickets/${ticket.reference}/macro`

    try {
      for (const id of [hidden.id, 2147483000]) {
        const visit = await api(path, token, { macro_id: id })
        assert.equal(visit.status, 404, JSON.stringify(visit.body))
        assert.isString(visit.body.message, JSON.stringify(visit.body))
      }
      for (const data of [{}, { macro_id: 'abc' }, { macro_id: 1.5 }]) {
        const visit = await api(path, token, data)
        assert.equal(visit.status, 422, `${JSON.stringify(data)}: ${JSON.stringify(visit.body)}`)
      }

      const applied = await api(path, token, { macro_id: shared.id })
      assert.equal(applied.status, 200, JSON.stringify(applied.body))
      assert.deepEqual(applied.body, { message: 'Macro "Raise priority" applied.' })
      const row = await running.db.from('escalated_tickets').where('id', ticket.id).first()
      assert.equal(row.priority, 'high')
    } finally {
      await shared.delete()
      await hidden.delete()
    }
  })
})
