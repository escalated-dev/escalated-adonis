import { test } from '@japa/runner'
import {
  InertiaClient,
  sqlTimestamp,
  testApp,
  TEST_USER_HEADER,
  type TestApp,
} from '../integration/helpers/app.js'
import { TEST_USERS } from '../integration/fixtures/user.js'
import { setAccess } from '../integration/helpers/access.js'

/*
|--------------------------------------------------------------------------
| Newsletters over HTTP
|--------------------------------------------------------------------------
|
| The newsletter routes are registered only when `enableNewsletters` is on at
| boot, so these specs run on an application of their own.
|
*/

const NEWSLETTERS = '/support/admin/newsletters'

test.group('Newsletters', (group) => {
  let running: TestApp
  let sendMail: () => Promise<void> = async () => {}

  group.setup(async () => {
    running = await testApp({ escalated: { enableNewsletters: true, appUrl: 'http://help.test' } })
    // The test app has no mail service.
    running.app.container.bindValue('mail.manager' as any, { send: () => sendMail() } as any)
  })

  group.each.setup(() => () => setAccess(undefined))
  group.each.timeout(60_000)

  let sequence = 0

  /** Gives the admin these permissions, and no others. */
  async function adminMay(...slugs: string[]) {
    const { seedPermissionsAndRoles } = await import('../../src/support/permission_catalog.js')
    await seedPermissionsAndRoles()
    const slug = `newsletter_${++sequence}`
    const [id] = await running.db.table('escalated_roles').insert({
      name: slug,
      slug,
      is_system: false,
      created_at: sqlTimestamp(),
      updated_at: sqlTimestamp(),
    })
    const permissions = await running.db.from('escalated_permissions').whereIn('slug', slugs)
    await running.db
      .table('escalated_role_permissions')
      .insert(permissions.map((p: any) => ({ role_id: Number(id), permission_id: p.id })))
    await running.db.from('escalated_role_users').delete()
    await running.db
      .table('escalated_role_users')
      .insert({ role_id: Number(id), user_id: TEST_USERS.admin.id })
  }

  async function createNewsletter(attributes: Record<string, unknown> = {}) {
    const { default: NewsletterList } =
      await import('../../src/models/newsletter/newsletter_list.js')
    const { default: Newsletter } = await import('../../src/models/newsletter/newsletter.js')
    const list = await NewsletterList.create({ name: 'Customers', kind: 'static' } as any)
    return Newsletter.create({
      subject: 'Approved',
      fromEmail: 'news@example.test',
      targetListId: list.id,
      bodyMarkdown: 'Approved text',
      status: 'draft',
      ...attributes,
    } as any)
  }

  test('a scheduled newsletter needs newsletters.send to change, and one being sent cannot change', async ({
    assert,
  }) => {
    setAccess({ rolesPermissions: true })
    await adminMay('newsletters.manage')
    const newsletter = await createNewsletter()

    const save = async (status: string, subject: string) => {
      await running.db.from('escalated_newsletters').where('id', newsletter.id).update({ status })
      await new InertiaClient(running.baseUrl, { user: TEST_USERS.admin }).visit(
        'PUT',
        `${NEWSLETTERS}/${newsletter.id}`,
        {
          data: {
            subject,
            from_email: 'news@example.test',
            target_list_id: newsletter.targetListId,
            body_markdown: 'Changed text',
            status: 'draft',
          },
          referer: `${NEWSLETTERS}/${newsletter.id}/edit`,
        }
      )
      await newsletter.refresh()
      return [newsletter.subject, newsletter.status]
    }

    assert.deepEqual(await save('scheduled', 'Changed'), ['Approved', 'scheduled'])
    assert.deepEqual(await save('draft', 'Draft edit'), ['Draft edit', 'draft'])

    await adminMay('newsletters.manage', 'newsletters.send')
    for (const status of ['sending', 'sent', 'paused', 'failed']) {
      assert.deepEqual(await save(status, 'Changed'), ['Draft edit', status])
    }
    assert.deepEqual(await save('scheduled', 'With permission'), ['With permission', 'draft'])
  })

  test('a click link only goes where its newsletter points', async ({ assert }) => {
    const { default: Contact } = await import('../../src/models/contact.js')
    const { default: NewsletterDelivery } =
      await import('../../src/models/newsletter/newsletter_delivery.js')
    const { default: NewsletterRenderer } =
      await import('../../src/services/newsletter/newsletter_renderer.js')

    const newsletter = await createNewsletter({
      bodyMarkdown: 'Read https://shop.test/sale?a=1&b=2.',
      status: 'sent',
    })
    const contact = await Contact.create({ email: 'maria@example.test', name: 'Maria' } as any)
    const delivery = await NewsletterDelivery.create({
      newsletterId: newsletter.id,
      contactId: contact.id,
      emailAtSend: contact.email,
      trackingToken: 'a'.repeat(40),
      status: 'sent',
      isTest: false,
      attemptCount: 0,
      clicksCount: 0,
    } as any)
    await delivery.load('newsletter' as any)
    await delivery.load('contact' as any)

    const click = async (query: string) => {
      const response = await fetch(
        `${running.baseUrl}/escalated/n/c/${delivery.trackingToken}?${query}`,
        { redirect: 'manual' }
      )
      await response.text()
      return [response.status, response.headers.get('location')]
    }
    const encode = (url: string) => Buffer.from(url).toString('base64url')

    // Signed: any link the newsletter was rendered with, also from host Markdown.
    const renderer = new NewsletterRenderer({
      baseUrl: 'http://help.test',
      markdownToHtml: () => '<a href="https://elsewhere.test/page">Page</a>',
    })
    const link = renderer
      .render(delivery)
      .match(/n\/c\/a+\?([^"]+)"/)![1]
      .replace('&amp;', '&')
    assert.deepEqual(await click(link), [302, 'https://elsewhere.test/page'])

    // Sent before links were signed.
    const inside = 'https://shop.test/sale?a=1&b=2'
    assert.deepEqual(await click(`u=${encode(inside)}`), [302, inside])

    // Anywhere else.
    const signature = new URLSearchParams(link).get('s')
    const outside = encode('https://attacker.test/')
    for (const query of [`u=${outside}`, `u=${outside}&s=${signature}`, `u=${outside}&s=x`]) {
      assert.deepEqual(await click(query), [400, null])
    }
    await delivery.refresh()
    assert.equal(delivery.clicksCount, 2)

    // A preview's delivery is not saved, so its links are direct.
    const preview = new NewsletterDelivery()
    Object.assign(preview, { newsletter, contact, trackingToken: 'preview' })
    assert.notInclude(renderer.render(preview), '/escalated/n/c/')
  })

  test('a due newsletter is planned once', async ({ assert }) => {
    const { default: Newsletter } = await import('../../src/models/newsletter/newsletter.js')
    const { default: NewsletterPlanner } =
      await import('../../src/services/newsletter/newsletter_planner.js')
    const { DateTime } = await import('luxon')
    const scheduledAt = DateTime.now().minus({ minutes: 1 })
    const { id } = await createNewsletter({ status: 'scheduled', scheduledAt })
    const planner = new NewsletterPlanner()

    // Two servers that both loaded it as due.
    const [first, second] = [await Newsletter.findOrFail(id), await Newsletter.findOrFail(id)]
    assert.isTrue(await planner.planDue(first))
    assert.isFalse(await planner.planDue(second))

    // Put back to draft, or to a later time, after it was loaded.
    for (const change of [
      { status: 'draft' },
      { status: 'scheduled', scheduledAt: DateTime.now().plus({ days: 1 }) },
    ]) {
      const newsletter = await createNewsletter({ status: 'scheduled', scheduledAt })
      const loaded = await Newsletter.findOrFail(newsletter.id)
      await newsletter.merge(change as any).save()
      // Without reading the recipients.
      const unread = {
        resolveSendable: async () => {
          throw new Error('recipients were read')
        },
      }
      assert.isFalse(await new NewsletterPlanner(unread as any).planDue(loaded))
      await newsletter.refresh()
      assert.equal(newsletter.status, change.status)
    }
  })

  test('a newsletter is only sending once it has its deliveries', async ({ assert }) => {
    const { default: Newsletter } = await import('../../src/models/newsletter/newsletter.js')
    const { default: Contact } = await import('../../src/models/contact.js')
    const { default: Member } =
      await import('../../src/models/newsletter/newsletter_list_member.js')
    const { default: NewsletterPlanner } =
      await import('../../src/services/newsletter/newsletter_planner.js')
    const { DateTime } = await import('luxon')
    const contact = await Contact.create({ email: 'planned@example.test', name: 'P' } as any)
    const scheduledAt = DateTime.now().minus({ minutes: 1 })
    const due = await createNewsletter({ status: 'scheduled', scheduledAt })
    const draft = await createNewsletter()
    for (const { targetListId } of [due, draft]) {
      await Member.create({ listId: targetListId, contactId: contact.id } as any)
    }
    const send = () =>
      new InertiaClient(running.baseUrl, { user: TEST_USERS.admin }).visit(
        'PUT',
        `${NEWSLETTERS}/${draft.id}`,
        {
          data: {
            subject: 'Now',
            from_email: 'news@example.test',
            target_list_id: draft.targetListId,
            body_markdown: 'Text',
            status: 'sending',
          },
        }
      )
    const statuses = async () => {
      await due.refresh()
      await draft.refresh()
      return [due.status, draft.status]
    }

    await running.db.rawQuery(
      "CREATE TRIGGER refuse_delivery BEFORE INSERT ON escalated_newsletter_deliveries BEGIN SELECT RAISE(ABORT, 'refused'); END"
    )
    try {
      await assert.rejects(
        async () =>
          void (await new NewsletterPlanner().planDue(await Newsletter.findOrFail(due.id)))
      )
      await send()
      assert.deepEqual(await statuses(), ['scheduled', 'draft'])
    } finally {
      await running.db.rawQuery('DROP TRIGGER refuse_delivery')
    }

    assert.isTrue(await new NewsletterPlanner().planDue(await Newsletter.findOrFail(due.id)))
    await send()
    assert.deepEqual(await statuses(), ['sending', 'sending'])
    assert.deepEqual([due.summaryTotal, draft.summaryTotal], [1, 1])
  })

  test('what is sent is what the sender saved, or the sender is told', async ({ assert }) => {
    const { default: Newsletter } = await import('../../src/models/newsletter/newsletter.js')
    const { default: Resolver } =
      await import('../../src/services/newsletter/contact_segment_resolver.js')
    const client = new InertiaClient(running.baseUrl, { user: TEST_USERS.admin })
    const resolve = Resolver.prototype.resolveSendable

    /** Presses "send now" while `meanwhile` happens to the newsletter. */
    const send = async (meanwhile: Record<string, unknown>) => {
      const newsletter = await createNewsletter()
      Resolver.prototype.resolveSendable = async function (list) {
        await Newsletter.query().where('id', newsletter.id).update(meanwhile)
        return resolve.call(this, list)
      }
      const edit = `${NEWSLETTERS}/${newsletter.id}/edit`
      try {
        const visit = await client.visit('PUT', `${NEWSLETTERS}/${newsletter.id}`, {
          data: {
            subject: 'Sent',
            from_email: 'news@example.test',
            target_list_id: newsletter.targetListId,
            body_markdown: 'Sent text',
            status: 'sending',
          },
          referer: edit,
        })
        await newsletter.refresh()
        return [visit.location === edit, newsletter.status, newsletter.bodyMarkdown]
      } finally {
        Resolver.prototype.resolveSendable = resolve
      }
    }

    assert.deepEqual(await send({ body_markdown: 'Edited' }), [false, 'sending', 'Sent text'])
    const refused = await send({ status: 'scheduled', body_markdown: 'Edited' })
    assert.deepEqual(refused, [true, 'scheduled', 'Edited'])
  })

  test('scheduling saves the whole form over an edit made meanwhile', async ({ assert }) => {
    const { default: Newsletter } = await import('../../src/models/newsletter/newsletter.js')
    const newsletter = await createNewsletter()
    const transaction = Newsletter.transaction
    ;(Newsletter as any).transaction = async function (...args: any[]) {
      await Newsletter.query().where('id', newsletter.id).update({ body_markdown: 'Edited' })
      return (transaction as any).apply(this, args)
    }
    try {
      await new InertiaClient(running.baseUrl, { user: TEST_USERS.admin }).visit(
        'PUT',
        `${NEWSLETTERS}/${newsletter.id}`,
        {
          data: {
            subject: 'Approved',
            from_email: 'news@example.test',
            target_list_id: newsletter.targetListId,
            body_markdown: 'Approved text',
            status: 'scheduled',
            scheduled_at: new Date(Date.now() + 86_400_000).toISOString(),
          },
        }
      )
    } finally {
      delete (Newsletter as any).transaction
      if (Newsletter.transaction !== transaction) (Newsletter as any).transaction = transaction
    }
    await newsletter.refresh()
    assert.deepEqual([newsletter.status, newsletter.bodyMarkdown], ['scheduled', 'Approved text'])
  })

  test('a newsletter that cannot be planned does not stop the others', async ({ assert }) => {
    const { default: Planner } = await import('../../src/services/newsletter/newsletter_planner.js')
    const { DateTime } = await import('luxon')
    const scheduledAt = DateTime.now().minus({ minutes: 1 })
    const broken = await createNewsletter({ status: 'scheduled', scheduledAt })
    const fine = await createNewsletter({ status: 'scheduled', scheduledAt })
    const planDue = Planner.prototype.planDue
    Planner.prototype.planDue = async function (newsletter) {
      if (newsletter.id === broken.id) throw new Error('too many recipients')
      return planDue.call(this, newsletter)
    }
    const ace = await running.app.container.make('ace')
    ace.ui.switchMode('raw')
    await ace.boot()
    try {
      const command = await ace.exec('escalated:newsletters:dispatch', [])
      assert.equal(command.exitCode, 1)
    } finally {
      Planner.prototype.planDue = planDue
    }
    await broken.refresh()
    await fine.refresh()
    assert.equal(broken.status, 'scheduled')
    assert.notEqual(fine.status, 'scheduled')
    assert.isTrue(
      ace.ui.logger.getLogs().some(({ message }) => message.includes('too many recipients'))
    )
  })

  test('a newsletter edited while its recipients are read is planned afresh', async ({
    assert,
  }) => {
    const { default: Newsletter } = await import('../../src/models/newsletter/newsletter.js')
    const { default: Planner } = await import('../../src/services/newsletter/newsletter_planner.js')
    const { DateTime } = await import('luxon')
    const newsletter = await createNewsletter({
      status: 'scheduled',
      scheduledAt: DateTime.now().minus({ minutes: 1 }),
    })
    const edit = {
      resolveSendable: async () => {
        await Newsletter.query().where('id', newsletter.id).update({ subject: 'Edited' })
        return []
      },
    }
    assert.isFalse(await new Planner(edit as any).planDue(newsletter))
    await newsletter.refresh()
    assert.equal(newsletter.status, 'scheduled')
    assert.isTrue(await new Planner().planDue(newsletter))
  })

  test('only a newsletter being sent is mailed, once per recipient', async ({ assert }) => {
    const { default: Contact } = await import('../../src/models/contact.js')
    const { default: Delivery } = await import('../../src/models/newsletter/newsletter_delivery.js')
    const { default: Dispatcher } =
      await import('../../src/services/newsletter/newsletter_dispatcher.js')
    const newsletter = await createNewsletter({ status: 'paused' })
    for (const name of ['first', 'second']) {
      const contact = await Contact.create({ email: `${name}@batch.test`, name } as any)
      await Delivery.create({
        newsletterId: newsletter.id,
        contactId: contact.id,
        emailAtSend: contact.email,
        trackingToken: name.padEnd(40, 'x'),
        status: 'pending',
        isTest: false,
        attemptCount: 0,
        clicksCount: 0,
      } as any)
    }
    const deliveries = () => Delivery.query().where('newsletter_id', newsletter.id).orderBy('id')
    const statuses = async () => {
      const rows = await deliveries()
      return rows.map(({ status }) => status)
    }

    let mails = 0
    sendMail = async () => {
      if (++mails > 1) return
      // The first mail takes so long that another run starts meanwhile, and
      // takes what the first one claimed but did not send for stuck.
      const [, second] = await deliveries()
      await Delivery.query()
        .where('id', second.id)
        .where('status', 'queued')
        .update({ claimed_at: '2020-01-01 00:00:00' })
      await new Dispatcher().dispatchBatch()
    }
    try {
      await new Dispatcher().dispatchBatch()
      assert.equal(mails, 0)
      assert.deepEqual(await statuses(), ['pending', 'pending'])

      await newsletter.merge({ status: 'sending' }).save()
      await new Dispatcher().dispatchBatch()
      assert.equal(mails, 2)
      assert.deepEqual(await statuses(), ['sent', 'sent'])
    } finally {
      sendMail = async () => {}
    }
  })

  test('sending keeps what was changed on the model', async ({ assert }) => {
    const { default: Planner } = await import('../../src/services/newsletter/newsletter_planner.js')
    const newsletter = await createNewsletter()
    newsletter.merge({ subject: 'On the model', bodyMarkdown: 'On the model', status: 'scheduled' })
    assert.isTrue(await new Planner().plan(newsletter, { bodyMarkdown: 'Given' }))
    await newsletter.refresh()
    assert.deepEqual(
      [newsletter.subject, newsletter.bodyMarkdown, newsletter.status],
      ['On the model', 'Given', 'sending']
    )
  })

  test('a newsletter that starts sending is not deleted', async ({ assert }) => {
    const { default: Newsletter } = await import('../../src/models/newsletter/newsletter.js')
    const { default: Controller } =
      await import('../../src/controllers/admin_newsletter_controller.js')
    const destroy = async (id: number) => {
      const response = await fetch(`${running.baseUrl}${NEWSLETTERS}/${id}`, {
        method: 'DELETE',
        redirect: 'manual',
        headers: {
          'Accept': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          [TEST_USER_HEADER]: String(TEST_USERS.admin.id),
        },
      })
      await response.text()
      return response.status
    }

    const started = await createNewsletter()
    const controller = Controller.prototype as any
    const { findNewsletter } = controller
    controller.findNewsletter = async function (id: number) {
      const found = await findNewsletter.call(this, id)
      await Newsletter.query().where('id', id).update({ status: 'sending' })
      return found
    }
    try {
      assert.equal(await destroy(started.id), 422)
    } finally {
      controller.findNewsletter = findNewsletter
    }
    assert.isNotNull(await Newsletter.find(started.id))

    const draft = await createNewsletter()
    assert.oneOf(await destroy(draft.id), [302, 303])
    assert.isNull(await Newsletter.find(draft.id))
  })

  test('a newsletter with bigint user keys is planned', async ({ assert }) => {
    const { default: Newsletter } = await import('../../src/models/newsletter/newsletter.js')
    const { default: Planner } = await import('../../src/services/newsletter/newsletter_planner.js')
    const { DateTime } = await import('luxon')
    const { id } = await createNewsletter({
      status: 'scheduled',
      scheduledAt: DateTime.now().minus({ minutes: 1 }),
      createdBy: TEST_USERS.admin.id,
    })
    // As a database driver set to return bigint does.
    const column = Newsletter.$getColumn('createdBy')!
    const { consume } = column
    column.consume = (value) => (value === null ? null : BigInt(value))
    try {
      assert.isTrue(await new Planner().planDue(await Newsletter.findOrFail(id)))
    } finally {
      column.consume = consume
    }
  })

  test('planned deliveries are stored as the model stores them, without a model each', async ({
    assert,
  }) => {
    const { default: Contact } = await import('../../src/models/contact.js')
    const { default: Delivery } = await import('../../src/models/newsletter/newsletter_delivery.js')
    const { default: Planner } = await import('../../src/services/newsletter/newsletter_planner.js')
    const { DateTime } = await import('luxon')
    const ids: number[] = []
    const now = sqlTimestamp()
    for (let i = 0; i < 501; i++) {
      const [id] = await running.db
        .table('escalated_contacts')
        .insert({ email: `many-${i}@example.test`, name: 'M', created_at: now, updated_at: now })
      ids.push(Number(id))
    }
    const newsletter = await createNewsletter()
    const reference = await createNewsletter()
    const { createMany } = Delivery
    Delivery.createMany = async () => {
      throw new Error('a model for each delivery')
    }
    try {
      assert.isTrue(await new Planner({ resolveSendable: async () => ids } as any).plan(newsletter))
    } finally {
      Delivery.createMany = createMany
    }
    await Delivery.create({
      newsletterId: reference.id,
      contactId: ids[0],
      emailAtSend: 'many-0@example.test',
      status: 'pending',
      trackingToken: 'r'.repeat(40),
      attemptCount: 0,
      isTest: false,
      createdAt: DateTime.now(),
    } as any)

    const rows = (id: number) =>
      running.db.from('escalated_newsletter_deliveries').where('newsletter_id', id).orderBy('id')
    const planned = await rows(newsletter.id)
    assert.lengthOf(planned, 501)
    const [expected] = await rows(reference.id)
    const { id, newsletter_id: owner, tracking_token: token, created_at: at, ...rest } = planned[0]
    assert.equal(owner, newsletter.id)
    assert.match(token, /^[0-9a-f]{40}$/)
    assert.equal(String(at).length, String(expected.created_at).length)
    assert.isBelow(id, expected.id)
    assert.containsSubset(expected, rest)
  })
})
