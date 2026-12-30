import { test } from '@japa/runner'
import { testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'

/*
|--------------------------------------------------------------------------
| Purging a ticket also empties its logged emails
|--------------------------------------------------------------------------
|
| `escalated_inbound_emails` keeps the message as it arrived. Its foreign keys
| are ON DELETE SET NULL, so the customer's mail outlived the ticket.
|
*/

test.group('Purge: logged inbound emails', (group) => {
  let running: TestApp

  group.setup(async () => {
    running = await testApp()
  })

  group.each.timeout(30_000)

  test('removes the correspondence and keeps the Message-IDs', async ({ assert }) => {
    const { default: Ticket } = await import('../../src/models/ticket.js')
    const { default: Attachment } = await import('../../src/models/attachment.js')
    const { default: Reply } = await import('../../src/models/reply.js')
    const { default: InboundEmail } = await import('../../src/models/inbound_email.js')
    const { purgeExpired } = await import('../../src/support/data_retention.js')

    const open = (reference: string) =>
      Ticket.create({
        reference: `${reference}-${Date.now()}`,
        requesterType: 'User',
        requesterId: TEST_USERS.customer.id,
        subject: 'Purge',
        description: 'Purge',
        status: 'closed',
        priority: 'low',
        ticketType: 'question',
        channel: 'email',
        slaFirstResponseBreached: false,
        slaResolutionBreached: false,
      } as any)
    const email = (attributes: Record<string, unknown>) =>
      InboundEmail.create({
        fromEmail: 'maria@example.test',
        fromName: 'Maria',
        toEmail: 'help@example.test',
        subject: 'My address',
        bodyText: 'Main Street 1',
        rawHeaders: 'From: maria@example.test',
        status: 'processed',
        adapter: 'imap',
        ...attributes,
      } as any)

    const old = await open('PURGE')
    const kept = await open('KEEP')
    const reply = await Reply.create({
      ticketId: old.id,
      body: 'Reply',
      isInternalNote: false,
      isPinned: false,
      type: 'reply',
    } as any)
    const id = Date.now()
    const first = await email({ messageId: `<a-${id}>`, ticketId: old.id })
    const second = await email({ messageId: `<b-${id}>`, replyId: reply.id, status: 'failed' })
    const nameless = await email({ messageId: null, ticketId: old.id })
    const other = await email({ messageId: `<c-${id}>`, ticketId: kept.id })
    await running.db
      .from('escalated_tickets')
      .where('id', old.id)
      .update({ deleted_at: '2020-01-01 00:00:00' })

    const log = { info() {}, success() {} }
    await purgeExpired({ dryRun: true }, log)
    await first.refresh()
    assert.equal(first.bodyText, 'Main Street 1')

    // A ticket that cannot be deleted keeps its correspondence and files.
    const file = await Attachment.create({
      attachableType: 'Ticket',
      attachableId: old.id,
      filename: 'a.txt',
      originalFilename: 'a.txt',
      mimeType: 'text/plain',
      size: 1,
      disk: 'local',
      path: 'purge/a.txt',
    } as any)
    await running.db.rawQuery(
      `CREATE TRIGGER refuse_delete BEFORE DELETE ON escalated_tickets WHEN OLD.id = ${old.id} BEGIN SELECT RAISE(ABORT, 'refused'); END`
    )
    try {
      await assert.rejects(() => purgeExpired({}, log))
    } finally {
      await running.db.rawQuery('DROP TRIGGER refuse_delete')
    }
    await first.refresh()
    assert.deepEqual([first.bodyText, first.ticketId], ['Main Street 1', old.id])
    assert.isNotNull(await InboundEmail.find(nameless.id))
    assert.isNotNull(await Attachment.find(file.id))

    await purgeExpired({}, log)

    assert.isNull(await Ticket.find(old.id))
    assert.isNull(await Attachment.find(file.id))
    assert.isNull(await InboundEmail.find(nameless.id))
    for (const row of [first, second]) {
      await row.refresh()
      assert.isNotNull(row.messageId)
      assert.equal(row.status, 'processed')
      assert.notMatch(JSON.stringify(row.serialize()), /maria|main street|my address/i)
    }
    // The same mail delivered again is recognised, not processed.
    const { default: InboundEmailService } =
      await import('../../src/services/inbound_email_service.js')
    const [seen, claimed] = await (new InboundEmailService() as any).logInboundEmail(
      { messageId: second.messageId, fromEmail: 'maria@example.test', toEmail: '', subject: '' },
      'imap'
    )
    assert.equal(seen.id, second.id)
    assert.isFalse(claimed)
    await other.refresh()
    assert.equal(other.bodyText, 'Main Street 1')
  })
})
