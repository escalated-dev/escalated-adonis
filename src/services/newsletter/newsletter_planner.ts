import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import Contact from '../../models/contact.js'
import Newsletter from '../../models/newsletter/newsletter.js'
import { affectedRows } from '../../support/two_factor.js'
import NewsletterDelivery from '../../models/newsletter/newsletter_delivery.js'
import BounceSuppressionStore from './bounce_suppression_store.js'
import ContactSegmentResolver from './contact_segment_resolver.js'

export default class NewsletterPlanner {
  constructor(
    private readonly segments = new ContactSegmentResolver(),
    private readonly bounces = new BounceSuppressionStore()
  ) {}

  /**
   * Plans a scheduled newsletter that is due. False when it no longer is:
   * another server took it, or it was edited since it was loaded.
   */
  async planDue(newsletter: Newsletter): Promise<boolean> {
    return this.start(newsletter, (query) =>
      query.where('status', 'scheduled').where('scheduled_at', '<=', DateTime.now().toSQL()!)
    )
  }

  async plan(newsletter: Newsletter): Promise<void> {
    const { status } = newsletter
    await this.start(newsletter, (query) => query.where('status', status))
  }

  /**
   * Moves the newsletter to `sending` together with its deliveries: a
   * dispatcher that saw it without them would take it for finished.
   */
  private async start(newsletter: Newsletter, still: (query: any) => any): Promise<boolean> {
    await newsletter.load('targetList')
    const rows = await this.deliveries(newsletter)

    return Newsletter.transaction(async (trx) => {
      const claimed = await still(Newsletter.query({ client: trx }).where('id', newsletter.id))
        // The recipients were read from this list.
        .where('target_list_id', newsletter.targetListId)
        .update({ status: 'sending' })
      if (affectedRows(claimed) === 0) return false

      for (let i = 0; i < rows.length; i += 500) {
        await NewsletterDelivery.createMany(rows.slice(i, i + 500) as any, { client: trx })
      }
      newsletter.useTransaction(trx)
      await newsletter.refresh()
      newsletter.summaryTotal = rows.length
      await newsletter.save()
      return true
    })
  }

  private async deliveries(newsletter: Newsletter): Promise<Array<Partial<NewsletterDelivery>>> {
    const contactIds = await this.segments.resolveSendable(newsletter.targetList)
    if (contactIds.length === 0) return []

    const contacts = await Contact.query().whereIn('id', contactIds).select('id', 'email')

    const sendableEmails = await this.bounces.filterSendable(contacts.map((c) => c.email))
    const sendable = new Set(sendableEmails.map((e) => e.toLowerCase()))

    const rows: Array<Partial<NewsletterDelivery>> = []
    for (const contact of contacts) {
      if (!sendable.has(contact.email.toLowerCase())) continue
      rows.push({
        newsletterId: newsletter.id,
        contactId: contact.id,
        emailAtSend: contact.email,
        status: 'pending',
        trackingToken: randomBytes(20).toString('hex'),
        attemptCount: 0,
        isTest: false,
        createdAt: DateTime.now(),
      })
    }

    return rows
  }
}
