import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import Contact from '../../models/contact.js'
import Newsletter from '../../models/newsletter/newsletter.js'
import { affectedRows } from '../../support/two_factor.js'
import NewsletterList from '../../models/newsletter/newsletter_list.js'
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
    const due = (query: any) =>
      query.where('status', 'scheduled').where('scheduled_at', '<=', DateTime.now().toSQL()!)
    const loaded = await due(Newsletter.query().where('id', newsletter.id)).first()
    if (!loaded) return false
    return this.start(newsletter, {}, due, loaded)
  }

  /**
   * Starts sending a newsletter, a new one too, with these changes and those
   * made to the model; of the two, the changes given here win. False,
   * with nothing saved, when its status has changed since it was loaded.
   */
  async plan(newsletter: Newsletter, changes: Partial<Newsletter> = {}): Promise<boolean> {
    const status = newsletter.$original.status ?? newsletter.status
    return this.start(newsletter, changes, (query) => query.where('status', status))
  }

  /**
   * Saves the newsletter as `sending` together with its deliveries: a
   * dispatcher that saw it without them would take it for finished, and an
   * edit could still change what goes out.
   */
  private async start(
    newsletter: Newsletter,
    changes: Partial<Newsletter>,
    still: (query: any) => any,
    loaded?: Newsletter
  ): Promise<boolean> {
    // refresh() below drops what the caller set on the model but did not save.
    changes = { ...newsletter.$dirty, ...changes }
    const targetListId = changes.targetListId ?? (loaded ?? newsletter).targetListId
    const rows = await this.deliveries(await NewsletterList.findOrFail(targetListId))

    return Newsletter.transaction(async (trx) => {
      if (loaded) {
        // Edited while the recipients were read: the next run plans it afresh.
        const locked = await Newsletter.query({ client: trx })
          .where('id', loaded.id)
          .forUpdate()
          .first()
        if (JSON.stringify(locked?.$attributes) !== JSON.stringify(loaded.$attributes)) return false
      }
      if (newsletter.$isPersisted) {
        const claim = still(Newsletter.query({ client: trx }).where('id', newsletter.id))
        // The recipients were read from the list it had.
        if (changes.targetListId === undefined) claim.where('target_list_id', targetListId)
        if (affectedRows(await claim.update({ status: 'sending' })) === 0) return false
        newsletter.useTransaction(trx)
        await newsletter.refresh()
      }

      newsletter.useTransaction(trx)
      newsletter.merge({ ...changes, status: 'sending', summaryTotal: rows.length })
      await newsletter.save()
      for (let i = 0; i < rows.length; i += 500) {
        const batch = rows.slice(i, i + 500).map((row) => ({ ...row, newsletterId: newsletter.id }))
        await NewsletterDelivery.createMany(batch as any, { client: trx })
      }
      return true
    })
  }

  private async deliveries(list: NewsletterList): Promise<Array<Partial<NewsletterDelivery>>> {
    const contactIds = await this.segments.resolveSendable(list)
    if (contactIds.length === 0) return []

    const contacts = await Contact.query().whereIn('id', contactIds).select('id', 'email')

    const sendableEmails = await this.bounces.filterSendable(contacts.map((c) => c.email))
    const sendable = new Set(sendableEmails.map((e) => e.toLowerCase()))

    const rows: Array<Partial<NewsletterDelivery>> = []
    for (const contact of contacts) {
      if (!sendable.has(contact.email.toLowerCase())) continue
      rows.push({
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
