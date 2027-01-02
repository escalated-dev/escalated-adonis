import { test } from '@japa/runner'
import { InertiaClient, sqlTimestamp, testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'
import { guestProof } from './fixtures/guest_codes.js'
import { MemoryGuestRateLimitStore } from '../../src/support/guest_rate_limit.js'
import { getConfig } from '../../src/helpers/config.js'

/*
|--------------------------------------------------------------------------
| Ticket form fields
|--------------------------------------------------------------------------
|
| The customer and guest ticket forms wrote what they were sent. A missing
| field, or a list or an object where the form has text, reached the database
| and answered 500. They go back to the form with an error.
|
*/

const NOT_TEXT = [undefined, '', ['x'], { toString: 1 }, 5, true]
/** Few enough characters, but more bytes than a text column holds on MySQL. */
const TOO_LONG = '😀'.repeat(20_000)

test.group('Ticket form fields', (group) => {
  let running: TestApp
  let customer: InertiaClient

  group.setup(async () => {
    running = await testApp()
    await running.db
      .from('escalated_settings')
      .update({ created_at: sqlTimestamp(), updated_at: sqlTimestamp() })
    // The database is shared: another spec may have left a required field.
    await running.db.from('escalated_custom_field_values').delete()
    await running.db.from('escalated_custom_fields').delete()
  })

  group.each.timeout(30_000)

  group.each.setup(() => {
    const config = getConfig() as any
    const previous = { guestRateLimit: config.guestRateLimit, guestAccess: config.guestAccess }
    config.guestRateLimit = {
      store: new MemoryGuestRateLimitStore(),
      ticketsPerMinute: 100,
      repliesPerMinute: 100,
    }
    config.guestAccess = { ...config.guestAccess, store: new MemoryGuestRateLimitStore() }
    customer = new InertiaClient(running.baseUrl, { user: TEST_USERS.customer })
    return () => {
      Object.assign(config, previous)
    }
  })

  let sequence = 0
  function unique(label: string) {
    return `${label}-${++sequence}-${Date.now()}`
  }

  async function ticketWith(subject: string) {
    const { default: Ticket } = await import('../../src/models/ticket.js')
    return Ticket.query().where('subject', subject).first()
  }

  async function openedByCustomer() {
    const subject = unique('Ticket form')
    await customer.visit('POST', '/support', { data: { subject, description: 'Details' } })
    return (await ticketWith(subject))!
  }

  /** The errors the Inertia adapter gives the form page once the visitor is back on it. */
  async function errorsAfter(client: InertiaClient, page: string) {
    const shown = await client.visit('GET', page)
    return shown.body.flash.inputErrorsBag ?? {}
  }

  test('a customer ticket needs a subject and a description as text', async ({ assert }) => {
    for (const field of ['subject', 'description']) {
      const values = field === 'subject' ? [...NOT_TEXT, 'x'.repeat(256)] : [...NOT_TEXT, TOO_LONG]
      for (const value of values) {
        const visit = await customer.visit('POST', '/support', {
          data: { subject: 'Subject', description: 'Description', [field]: value },
          referer: '/support/create',
        })
        assert.equal(visit.status, 302, `${field} ${JSON.stringify(value)}`)
        assert.equal(visit.location, '/support/create')
        assert.property(await errorsAfter(customer, '/support/create'), field)
      }
    }
  })

  test('a customer ticket leaves out a priority or department that is not offered', async ({
    assert,
  }) => {
    const { default: Department } = await import('../../src/models/department.js')
    const department = await Department.create({
      name: unique('Billing'),
      slug: unique('billing'),
      isActive: true,
    } as any)
    for (const value of [['x'], { toString: 1 }, 999_999, 'none']) {
      const subject = unique('Not offered')
      const visit = await customer.visit('POST', '/support', {
        data: { subject, description: 'Details', priority: value, department_id: value },
        referer: '/support/create',
      })
      assert.equal(visit.status, 302, JSON.stringify(value))
      const ticket = await ticketWith(subject)
      assert.equal(ticket?.priority, getConfig().defaultPriority ?? 'medium')
      assert.isNull(ticket?.departmentId)
    }

    const subject = unique('Offered')
    await customer.visit('POST', '/support', {
      data: { subject, description: 'x', priority: 'high', department_id: String(department.id) },
    })
    const ticket = await ticketWith(subject)
    assert.equal(ticket?.priority, 'high')
    assert.equal(ticket?.departmentId, department.id)
  })

  test('a customer reply needs a body as text', async ({ assert }) => {
    const ticket = await openedByCustomer()
    const page = `/support/${ticket.reference}`
    for (const body of [...NOT_TEXT, TOO_LONG]) {
      const visit = await customer.visit('POST', `${page}/reply`, { data: { body }, referer: page })
      assert.equal(visit.status, 302, JSON.stringify(body))
      assert.property(await errorsAfter(customer, page), 'body')
    }
    const replies = await running.db.from('escalated_replies').where('ticket_id', ticket.id)
    assert.lengthOf(replies, 0)
  })

  test('the customer list ignores a filter that is not text', async ({ assert }) => {
    for (const filter of ['status', 'search', 'sort_by', 'sort_dir']) {
      const list = await customer.visit('GET', `/support?${filter}[]=a`)
      assert.equal(list.status, 200, filter)
      assert.deepEqual(list.body.props.filters, {}, filter)
    }
    const list = await customer.visit('GET', '/support?status=open&search=refund')
    assert.deepEqual(list.body.props.filters, { status: 'open', search: 'refund' })
  })

  test('a guest ticket and a guest reply need their fields as text', async ({ assert }) => {
    const guest = new InertiaClient(running.baseUrl)
    const form = '/support/guest/create'
    let email = ''
    const post = async (extra: Record<string, unknown>) => {
      email = `${unique('guest')}@example.com`
      return guest.visit('POST', '/support/guest', {
        data: {
          guest_name: 'Grace',
          guest_email: email,
          subject: 'Guest form',
          description: 'Details',
          ...(await guestProof(email, 'ticket')),
          ...extra,
        },
        referer: form,
      })
    }

    for (const [field, value] of [
      ['guest_email', { toString: 1 }],
      ['guest_name', 'x'.repeat(256)],
      ['subject', 'x'.repeat(256)],
      ['subject', ['x']],
      ['description', { toString: 1 }],
      ['description', TOO_LONG],
    ] as const) {
      const visit = await post({ [field]: value })
      assert.equal(visit.status, 302, `${field} ${JSON.stringify(value)}`)
      assert.equal(visit.location, form)
    }

    // An emoji is one character.
    const text = '😀'.repeat(255)
    const created = await post({ guest_name: text, subject: text, department_id: ['x'] })
    assert.equal(created.status, 302, JSON.stringify(created.body))
    assert.match(created.location!, /^\/support\/guest\/.+/)
    assert.notEqual(created.location, form)

    // The guest's ticket page sends no referrer.
    const page = created.location!
    for (const body of [...NOT_TEXT, TOO_LONG]) {
      const visit = await guest.visit('POST', `${page}/reply`, { data: { body } })
      assert.equal(visit.status, 302, JSON.stringify(body))
      assert.equal(visit.location, page)
      assert.equal(visit.headers.get('referrer-policy'), 'no-referrer')
      assert.equal(visit.headers.get('cache-control'), 'no-store, private')
      assert.property(await errorsAfter(guest, page), 'body')
    }
    const reply = await guest.visit('POST', `${page}/reply`, { data: { body: 'Thank you' } })
    assert.equal(reply.status, 302)
    assert.equal(reply.location, page)
    const { default: Ticket } = await import('../../src/models/ticket.js')
    const ticket = await Ticket.findByOrFail('guest_email', email)
    const replies = await running.db.from('escalated_replies').where('ticket_id', ticket.id)
    assert.deepEqual(
      replies.map((row: any) => row.body),
      ['Thank you']
    )
  })
})
