import { randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import Contact from '../../models/contact.js'
import Newsletter from '../../models/newsletter/newsletter.js'
import { affectedRows } from '../../support/two_factor.js'
import NewsletterList from '../../models/newsletter/newsletter_list.js'
import NewsletterDelivery from '../../models/newsletter/newsletter_delivery.js'
import BounceSuppressionStore from './bounce_suppression_store.js'
import ContactSegmentResolver from './contact_segment_resolver.js'

/** The stored values, to compare. A driver may return a bigint, which JSON has no form for. */
function snapshot(newsletter: Newsletter | null): string {
  return JSON.stringify(newsletter?.$attributes ?? null, (_, value) =>
    typeof value === 'bigint' ? String(value) : value
  )
}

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
        if (snapshot(locked) !== snapshot(loaded)) return false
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
      const createdAt = DateTime.now().toFormat(trx.dialect.dateTimeFormat)
      for (let i = 0; i < rows.length; i += 500) {
        // Not createMany(): the transaction would keep every model until it commits.
        const batch = rows.slice(i, i + 500).map((row) => ({
          ...row,
          newsletter_id: newsletter.id,
          created_at: createdAt,
        }))
        await trx.table(NewsletterDelivery.table).multiInsert(batch)
      }
      return true
    })
  }

  /** The columns of the deliveries, without the newsletter and the time. */
  private async deliveries(list: NewsletterList): Promise<Array<Record<string, unknown>>> {
    const contactIds = await this.segments.resolveSendable(list)
    if (contactIds.length === 0) return []

    const contacts = await Contact.query().whereIn('id', contactIds).select('id', 'email')

    const sendableEmails = await this.bounces.filterSendable(contacts.map((c) => c.email))
    const sendable = new Set(sendableEmails.map((e) => e.toLowerCase()))

    const rows: Array<Record<string, unknown>> = []
    for (const contact of contacts) {
      if (!sendable.has(contact.email.toLowerCase())) continue
      rows.push({
        contact_id: contact.id,
        email_at_send: contact.email,
        status: 'pending',
        tracking_token: randomBytes(20).toString('hex'),
        attempt_count: 0,
        is_test: false,
      })
    }

    return rows
  }
}
