import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import emitter from '@adonisjs/core/services/emitter'
import { DateTime } from 'luxon'
import Ticket from '../models/ticket.js'
import Reply from '../models/reply.js'
import Contact from '../models/contact.js'
import InboundEmail from '../models/inbound_email.js'
import Attachment from '../models/attachment.js'
import EscalatedSetting from '../models/escalated_setting.js'
import TicketService from './ticket_service.js'
import { ESCALATED_EVENTS } from '../events/index.js'
import { isAgentReplyTo, verifyAgentReplyTo, verifyReplyTo } from './email/message_id_util.js'
import { htmlText, stripQuotedHtml, stripQuotedText } from './email/quoted_reply.js'
import {
  evaluateSenderAuthentication,
  RESULT_NOT_CONFIGURED,
  RESULT_PASS,
} from './email/sender_authentication.js'
import {
  domainOfAddress,
  fromHeaderAddress,
  isAutoReply,
  recipientAddresses,
} from './email/inbound_headers.js'
import {
  agentReplyRejectedMail,
  type AgentReplyRejectionReason,
} from '../support/ticket_mail_content.js'
import { BLOCKED_EXTENSIONS, ALLOWED_HTML_TAGS, type InboundMessage } from '../types.js'
import { findHostUser, resolveUserModel } from '../support/user_model.js'
import {
  agentRepliesAllowedDomains,
  agentRepliesEnabled,
  agentRepliesNotifyOnRejection,
  agentRepliesRequireAuthentication,
  reopenOnReply,
  stripQuotedRequesterReplies,
  trustedAuthservIds,
  type ReplyKind,
} from '../support/inbound_email_settings.js'
import { passesStaffGate } from '../support/staff_gates.js'
import { userCanAccessTicket } from '../support/ticket_access.js'
import { allows } from '../support/permissions.js'
import { MemoryGuestRateLimitStore, type GuestRateLimitStore } from '../support/guest_rate_limit.js'

/*
 * Why an agent's emailed reply was refused. Stored on the inbound email
 * (status "rejected", reason in error_message). The first two never send a
 * notice: the address was forged or names nobody, so there is no one
 * trustworthy to tell. Same codes as escalated-laravel.
 */
export const REJECT_INVALID_ADDRESS = 'invalid_address'
export const REJECT_UNKNOWN_USER = 'unknown_user'
export const REJECT_TICKET_NOT_FOUND = 'ticket_not_found'
export const REJECT_SENDER_MISMATCH = 'sender_mismatch'
export const REJECT_NO_ACCESS = 'no_access'
export const REJECT_DOMAIN_NOT_ALLOWED = 'domain_not_allowed'
export const REJECT_NOT_AUTHENTICATED = 'not_authenticated'
/** Header-based sender results, but no trusted authserv-id configured. */
export const REJECT_AUTHENTICATION_NOT_CONFIGURED = 'authentication_not_configured'
export const REJECT_EMPTY_BODY = 'empty_body'

export type AgentReplyRejection =
  typeof REJECT_INVALID_ADDRESS | typeof REJECT_UNKNOWN_USER | AgentReplyRejectionReason

const SILENT_REJECTIONS: string[] = [REJECT_INVALID_ADDRESS, REJECT_UNKNOWN_USER]

/** Rejection notices one staff member can receive per hour. */
export const REJECTION_NOTICES_PER_HOUR = 3
const HOUR_MS = 3_600_000

/** First line that turns an agent's emailed reply into an internal note. */
export const NOTE_COMMAND = '#note'

const noticeCounters = new MemoryGuestRateLimitStore()

/** Forget the in-memory rejection notice counts (tests). */
export function resetAgentReplyNoticeLimits(): void {
  noticeCounters.clear()
}

function noticeStore(): GuestRateLimitStore {
  const shared = (globalThis as any).__escalated_config?.guestRateLimit?.store
  return shared && typeof shared.hit === 'function' ? shared : noticeCounters
}

/** How long a record may stay pending before a redelivery may take it over. */
const STALE_PENDING_MINUTES = 10

export default class InboundEmailService {
  constructor(protected ticketService: TicketService = new TicketService()) {}

  /**
   * Process a normalized inbound email message.
   */
  async process(message: InboundMessage, adapter: string = 'unknown'): Promise<InboundEmail> {
    // 1. Log the inbound email. A provider retry of a Message-ID we already
    // hold gets the earlier record back instead of a second reply or ticket,
    // unless that attempt failed or stalled before it got that far.
    const [inboundEmail, claimed] = await this.logInboundEmail(message, adapter)
    if (!claimed) return inboundEmail

    try {
      // Skip SNS subscription confirmations
      if (message.fromEmail === 'sns-confirmation@amazonaws.com') {
        await inboundEmail.markProcessed()
        return inboundEmail
      }

      // 2. A reply sent to a staff member's own Reply-To (agent reply by
      // email). Handled completely here: it posts on the ticket as that
      // staff member, is rejected, or (an out-of-office) is ignored. It
      // never opens a ticket.
      const agentAddress = await this.agentReplyAddress(message)
      if (agentAddress !== null) {
        if (isAutoReply(message)) {
          await inboundEmail.markIgnored()
          return inboundEmail
        }
        await this.processAgentReply(message, agentAddress, inboundEmail)
        return inboundEmail
      }

      // 3. Check if this is a reply to an existing ticket. A thread
      // match alone is not enough: the sender must also be the ticket's
      // requester, and the author is always taken from the ticket, never
      // from the unauthenticated From header.
      const existingTicket = await this.findTicketByEmail(message)
      const author = existingTicket ? await this.resolveReplyAuthor(existingTicket, message) : false

      if (existingTicket && author !== false) {
        // 4. Reply to existing ticket as its requester
        const reply = await this.addReplyToTicket(existingTicket, message, author)
        await inboundEmail.markProcessed(existingTicket.id, reply.id)
      } else {
        // 5. Create new ticket (also for a sender who is not the requester)
        const user = await this.findUserByEmail(message.fromEmail)
        const ticket = await this.createNewTicket(message, user)
        await inboundEmail.markProcessed(ticket.id)
      }

      return inboundEmail
    } catch (error: any) {
      await inboundEmail.markFailed(error.message)
      return inboundEmail
    }
  }

  /**
   * Find an existing ticket this email is replying to.
   *
   * Ticket references and Message-IDs are guessable, so once an inbound
   * reply secret is configured (`inboundEmail.replySecret`, which outbound
   * mail uses to sign `reply+{id}.{hmac8}@domain`) only that signed
   * recipient address is accepted. Without a secret, the subject reference
   * and In-Reply-To / References lookups are used, and
   * {@link resolveReplyAuthor} still requires the sender to be the
   * ticket's requester.
   */
  protected async findTicketByEmail(message: InboundMessage): Promise<Ticket | null> {
    const secret = this.replySecret()
    if (secret) {
      const ticketId = verifyReplyTo(message.toEmail, secret)
      return ticketId !== null ? Ticket.find(ticketId) : null
    }

    // Check subject for reference pattern
    const prefix = await EscalatedSetting.get('ticket_reference_prefix', 'ESC')
    const pattern = new RegExp(`\\[(${prefix!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+)\\]`)
    const match = message.subject.match(pattern)

    if (match) {
      const ticket = await Ticket.query().where('reference', match[1]).first()
      if (ticket) return ticket
    }

    // Check In-Reply-To and References headers
    const headerMessageIds: string[] = []

    if (message.inReplyTo) {
      headerMessageIds.push(message.inReplyTo)
    }

    if (message.references) {
      const refs = message.references.split(/\s+/)
      headerMessageIds.push(...refs)
    }

    if (headerMessageIds.length > 0) {
      const relatedEmail = await InboundEmail.query()
        .whereIn('message_id', headerMessageIds)
        .whereNotNull('ticket_id')
        .where('status', 'processed')
        .orderBy('id', 'desc')
        .first()

      if (relatedEmail && relatedEmail.ticketId) {
        return Ticket.find(relatedEmail.ticketId)
      }
    }

    return null
  }

  /**
   * Decide who a threaded inbound email may post as.
   *
   * Returns the requester (a host user, or null for a guest reply) when the
   * From address is the ticket's guest email or its requester's email,
   * compared case-insensitively, and false when the sender is anyone else.
   * Staff identity is never derived from the From header: an agent replying
   * to the ticket's address is not the requester, so the message becomes a
   * new ticket. Only the agent's own signed address posts as them
   * ({@link processAgentReply}).
   */
  protected async resolveReplyAuthor(ticket: Ticket, message: InboundMessage): Promise<any> {
    const sender = this.normalizeEmail(message.fromEmail)
    if (!sender) return false

    if (ticket.guestEmail && this.normalizeEmail(ticket.guestEmail) === sender) {
      return null
    }

    if (ticket.requesterType && ticket.requesterId !== null && ticket.requesterId !== undefined) {
      const requester = await this.findRequester(ticket)
      if (requester && this.normalizeEmail(requester.email) === sender) {
        return requester
      }
    }

    return false
  }

  /**
   * Load the ticket's requester from the configured user model.
   */
  protected async findRequester(ticket: Ticket): Promise<any | null> {
    try {
      const UserModel = await resolveUserModel()
      const user = await UserModel.find(ticket.requesterId)
      if (!user || user.constructor?.name !== ticket.requesterType) return null
      return user
    } catch {
      return null
    }
  }

  protected normalizeEmail(email: unknown): string {
    return typeof email === 'string' ? email.trim().toLowerCase() : ''
  }

  protected replySecret(): string {
    const config = (globalThis as any).__escalated_config
    const secret = config?.inboundEmail?.replySecret
    return typeof secret === 'string' ? secret : ''
  }

  /**
   * Find a user by email address using the configured user model.
   */
  protected async findUserByEmail(email: string): Promise<any | null> {
    try {
      const UserModel = await resolveUserModel()
      const user = await UserModel.query().where('email', email).first()
      return user
    } catch {
      return null
    }
  }

  /**
   * Add a reply to an existing ticket from an inbound email.
   */
  protected async addReplyToTicket(
    ticket: Ticket,
    message: InboundMessage,
    user: any
  ): Promise<Reply> {
    const body = this.getSanitizedBody(message, await stripQuotedRequesterReplies())

    let reply: Reply

    if (user) {
      reply = await this.ticketService.reply(ticket, user, body)
    } else {
      // Guest reply
      reply = await Reply.create({
        ticketId: ticket.id,
        authorType: null,
        authorId: null,
        body,
        isInternalNote: false,
        isPinned: false,
        type: 'reply',
      })

      const followerUserIds = await ticket.followerUserIds()
      await emitter.emit(ESCALATED_EVENTS.REPLY_CREATED, { reply, followerUserIds })
    }

    // Handle attachments
    await this.storeInboundAttachments(reply, message.attachments)

    // Reopen a resolved/closed ticket as reopen_on_requester_reply says
    // (default: always, as before).
    await this.reopenAfterReply(ticket, 'requester', user)

    return reply
  }

  // -------------------------------------------------------------------------
  // Agent reply by email (docs/agent-email-replies.md)
  // -------------------------------------------------------------------------

  /**
   * The agent Reply-To this message was sent to, if any. Only looked for
   * while agent replies are on and a reply secret is set; otherwise such a
   * message takes today's path. The shape is enough to claim the message:
   * whether the MAC is valid is decided in processAgentReply, so a forged
   * address is rejected rather than opening a ticket.
   */
  protected async agentReplyAddress(message: InboundMessage): Promise<string | null> {
    if (!this.replySecret()) return null
    const address = recipientAddresses(message).find((candidate) => isAgentReplyTo(candidate))
    if (!address) return null
    return (await agentRepliesEnabled()) ? address : null
  }

  /**
   * Post a staff member's emailed reply on the ticket, or reject it.
   *
   * Identity comes from the signed address alone. Every one of these must
   * hold, in this order, or the message is rejected with the reason shown:
   *
   *   1. the address MAC verifies                  invalid_address (no notice)
   *   2. the user it names exists                  unknown_user (no notice)
   *   3. the ticket it names exists                ticket_not_found
   *   4. From equals the user's stored email       sender_mismatch
   *   5. the user is staff and may reply to the
   *      ticket (department / account scoping,
   *      reply.create while roles are on)          no_access
   *   6. From's domain is allowed, when a list is
   *      set (agent_replies_allowed_domains)       domain_not_allowed
   *   7. sender authentication passes, when
   *      agent_replies_require_authentication      not_authenticated, or
   *      (header results with no trusted
   *      authserv-id configured)                   authentication_not_configured
   *   8. text is left after cutting quoted history empty_body
   *
   * A first line of exactly "#note" makes it an internal note (which needs
   * reply.create_internal while roles are on, else no_access).
   */
  protected async processAgentReply(
    message: InboundMessage,
    address: string,
    inboundEmail: InboundEmail
  ): Promise<void> {
    const verified = verifyAgentReplyTo(address, this.replySecret())
    if (!verified) {
      await this.rejectAgentReply(inboundEmail, REJECT_INVALID_ADDRESS)
      return
    }
    const { ticketId, userId } = verified

    let agent: any = null
    try {
      agent = await findHostUser(userId)
    } catch {
      agent = null
    }
    if (!agent) {
      await this.rejectAgentReply(inboundEmail, REJECT_UNKNOWN_USER, { ticketId })
      return
    }

    const ticket = await Ticket.find(ticketId)
    if (!ticket) {
      await this.rejectAgentReply(inboundEmail, REJECT_TICKET_NOT_FOUND, { agent, ticketId })
      return
    }

    const sender = fromHeaderAddress(message)
    const storedEmail = this.normalizeEmail(agent.email)
    if (storedEmail === '' || this.normalizeEmail(sender) !== storedEmail) {
      await this.rejectAgentReply(inboundEmail, REJECT_SENDER_MISMATCH, { agent, ticket })
      return
    }

    if (!(await this.agentMayReply(agent, ticket, 'reply.create'))) {
      await this.rejectAgentReply(inboundEmail, REJECT_NO_ACCESS, { agent, ticket })
      return
    }

    const fromDomain = domainOfAddress(sender)
    const allowedDomains = await agentRepliesAllowedDomains()
    if (allowedDomains.length > 0 && !allowedDomains.includes(fromDomain)) {
      await this.rejectAgentReply(inboundEmail, REJECT_DOMAIN_NOT_ALLOWED, { agent, ticket })
      return
    }

    if (await agentRepliesRequireAuthentication()) {
      const result = evaluateSenderAuthentication(
        message.authentication,
        fromDomain,
        inboundEmail.adapter === 'ses' ? [] : await trustedAuthservIds()
      )
      if (result !== RESULT_PASS) {
        await this.rejectAgentReply(
          inboundEmail,
          result === RESULT_NOT_CONFIGURED
            ? REJECT_AUTHENTICATION_NOT_CONFIGURED
            : REJECT_NOT_AUTHENTICATED,
          { agent, ticket }
        )
        return
      }
    }

    const { body, isNote } = this.agentReplyBody(message)
    if (htmlText(body).trim() === '') {
      await this.rejectAgentReply(inboundEmail, REJECT_EMPTY_BODY, { agent, ticket })
      return
    }

    if (isNote && !(await this.agentMayReply(agent, ticket, 'reply.create_internal'))) {
      await this.rejectAgentReply(inboundEmail, REJECT_NO_ACCESS, { agent, ticket })
      return
    }

    // Through TicketService, so reply.created fires and the customer is
    // emailed exactly as for a reply typed in the app. A note raises
    // internal_note.added instead and emails no customer.
    const reply = isNote
      ? await this.ticketService.addNote(ticket, agent, body)
      : await this.ticketService.reply(ticket, agent, body)

    await this.storeInboundAttachments(reply, message.attachments)

    if (!isNote) {
      await this.reopenAfterReply(ticket, 'agent', agent)
    }

    await inboundEmail.markProcessed(ticket.id, reply.id)
  }

  /**
   * The staff member passes the agent or admin gate, may see the ticket
   * (department visibility and account scoping), and holds the permission
   * while roles & permissions is on.
   */
  protected async agentMayReply(agent: any, ticket: Ticket, permission: string): Promise<boolean> {
    try {
      const staff =
        (await passesStaffGate('isAgent', agent)) || (await passesStaffGate('isAdmin', agent))
      return (
        staff && (await userCanAccessTicket(agent, ticket)) && (await allows(agent.id, permission))
      )
    } catch {
      return false
    }
  }

  /**
   * The text to post for an agent's emailed reply, with quoted history cut,
   * and whether it is an internal note. Plain text is preferred; an
   * HTML-only reply is cut, then sanitized like any inbound HTML.
   */
  protected agentReplyBody(message: InboundMessage): { body: string; isNote: boolean } {
    if (message.bodyText) {
      return this.extractNoteCommand(stripQuotedText(message.bodyText, false))
    }
    if (message.bodyHtml) {
      const { body, isNote } = this.extractNoteCommandFromHtml(
        stripQuotedHtml(message.bodyHtml, false)
      )
      return { body: this.sanitizeHtml(body) ?? '', isNote }
    }
    return { body: '', isNote: false }
  }

  /** A first non-empty line of exactly "#note" (any case) is removed and marks a note. */
  protected extractNoteCommand(text: string): { body: string; isNote: boolean } {
    const lines = text.split(/\r\n|\r|\n/)
    const index = lines.findIndex((line) => line.trim() !== '')
    if (index < 0 || lines[index].trim().toLowerCase() !== NOTE_COMMAND) {
      return { body: text, isNote: false }
    }
    lines.splice(index, 1)
    return { body: lines.join('\n').trim(), isNote: true }
  }

  protected extractNoteCommandFromHtml(html: string): { body: string; isNote: boolean } {
    const plain = htmlText(html.replace(/<br\s*\/?>|<\/(p|div|li|h[1-6])>/gi, '\n'))
    if (!this.extractNoteCommand(plain).isNote) return { body: html, isNote: false }
    return { body: html.replace(/#note\s*(<br\s*\/?>)?/i, ''), isNote: true }
  }

  /**
   * Mark an agent's emailed reply rejected, log it, and tell the staff member
   * at their stored address (at most three times an hour), unless the reason
   * sends no notice or notices are turned off.
   */
  protected async rejectAgentReply(
    inboundEmail: InboundEmail,
    reason: AgentReplyRejection,
    context: { agent?: any; ticket?: Ticket; ticketId?: number } = {}
  ): Promise<void> {
    const { agent, ticket } = context
    const ticketId = ticket?.id ?? context.ticketId
    await inboundEmail.markRejected(reason, ticket?.id ?? null)
    console.warn(
      `[Escalated] Agent email reply rejected (${reason}): inbound email ${inboundEmail.id}, ` +
        `ticket ${ticketId ?? '?'}, user ${agent?.id ?? '?'}.`
    )

    if (!agent || SILENT_REJECTIONS.includes(reason)) return
    if (!(await agentRepliesNotifyOnRejection())) return

    const storedEmail = typeof agent.email === 'string' ? agent.email.trim() : ''
    if (storedEmail === '') return

    // A loop of rejections (a misconfigured forwarder, say) sends at most a
    // few notices an hour per person.
    const hit = await noticeStore().hit(
      `escalated:agent-reply-rejected:${agent.constructor?.name ?? 'User'}:${agent.id}`,
      HOUR_MS
    )
    if (hit.count > REJECTION_NOTICES_PER_HOUR) {
      console.warn(`[Escalated] Agent email reply rejection notice rate-limited: user ${agent.id}.`)
      return
    }

    const { agentTicketUrl, brandedMailHtml, sendTicketMail } =
      await import('./ticket_mail_notifier.js')
    const reference = ticket?.reference ?? `#${ticketId ?? '?'}`
    const url = ticket && reason !== REJECT_NO_ACCESS ? await agentTicketUrl(ticket) : null
    const content = agentReplyRejectedMail(reference, reason as AgentReplyRejectionReason, url)
    const name = agent.name ?? agent.fullName ?? null

    await sendTicketMail({
      kind: 'agent_reply_rejected',
      ticketId: ticketId ?? 0,
      reference,
      to: {
        email: storedEmail,
        name: typeof name === 'string' && name !== '' ? name : null,
        userId: agent.id,
        isAgent: true,
        isRequester: false,
      },
      subject: content.subject,
      text: content.text,
      html: await brandedMailHtml(content.html),
      // No Reply-To: answering the notice cannot post anything.
      replyTo: null,
      // Out-of-office responders do not answer it (RFC 3834).
      headers: { 'Auto-Submitted': 'auto-generated' },
    })
  }

  /**
   * Reopen a resolved or closed ticket after an emailed reply, as
   * reopen_on_{kind}_reply says: always (resolved or closed),
   * resolved_only, or never.
   */
  protected async reopenAfterReply(ticket: Ticket, kind: ReplyKind, causer: any): Promise<void> {
    const mode = await reopenOnReply(kind)
    const reopen =
      mode === 'always'
        ? ['resolved', 'closed'].includes(ticket.status)
        : mode === 'resolved_only'
          ? ticket.status === 'resolved'
          : false
    if (!reopen) return

    try {
      await this.ticketService.reopen(ticket, causer)
    } catch {
      // Status transition not allowed
    }
  }

  /**
   * Create a new ticket from an inbound email.
   */
  protected async createNewTicket(message: InboundMessage, user: any): Promise<Ticket> {
    const body = this.getSanitizedBody(message)

    if (user) {
      return this.ticketService.create(user, {
        subject: this.sanitizeSubject(message.subject),
        description: body,
        priority: 'medium',
        channel: 'email',
      })
    }

    // Guest ticket — apply the admin-configured guest policy. Same
    // helper used by WidgetController#createTicket (see #52).
    const { default: stringHelper } = await import('@adonisjs/core/helpers/string')
    const { resolveGuestPolicy } = await import('../helpers/guest_policy.js')
    const policy = await resolveGuestPolicy()

    // Dedupe inbound senders into a Contact (Pattern B).
    const guestName = message.fromName || this.nameFromEmail(message.fromEmail)
    const contact = await Contact.findOrCreateByEmail(message.fromEmail, guestName)

    const ticket = await Ticket.create({
      reference: await Ticket.generateReference(),
      requesterType: policy.requesterType,
      requesterId: policy.requesterId,
      guestName,
      guestEmail: message.fromEmail,
      guestToken: stringHelper.random(64),
      contactId: contact.id,
      subject: this.sanitizeSubject(message.subject),
      description: body,
      status: 'open',
      priority: 'medium',
      channel: 'email',
      slaFirstResponseBreached: false,
      slaResolutionBreached: false,
    })

    await this.storeInboundAttachments(ticket, message.attachments)

    await emitter.emit(ESCALATED_EVENTS.TICKET_CREATED, { ticket })

    return ticket
  }

  /**
   * Log the inbound email to the database for audit trail.
   *
   * Returns the record and whether this call claimed it for processing.
   * Message-IDs are unique, so a redelivery (a provider retry, or one that
   * arrives while the first copy is still being processed) finds the
   * existing record and is not processed again, except when
   * {@link reclaim} takes it back. Before, the second insert hit the unique
   * index and the webhook answered 500, so the provider kept retrying.
   */
  protected async logInboundEmail(
    message: InboundMessage,
    adapter: string
  ): Promise<[InboundEmail, boolean]> {
    const attributes = {
      messageId: message.messageId || null,
      fromEmail: message.fromEmail,
      fromName: message.fromName ?? null,
      toEmail: message.toEmail,
      subject: message.subject,
      bodyText: message.bodyText ?? null,
      bodyHtml: message.bodyHtml ? this.sanitizeHtml(message.bodyHtml) : null,
      rawHeaders: message.rawHeaders ? JSON.stringify(message.rawHeaders) : null,
      status: 'pending' as const,
      adapter,
    }

    if (attributes.messageId) {
      const existing = await InboundEmail.query().where('message_id', attributes.messageId).first()
      if (existing) return [existing, await this.reclaim(existing, attributes)]
    }

    try {
      return [await InboundEmail.create(attributes), true]
    } catch (error) {
      // A concurrent delivery of the same Message-ID logged it first.
      const existing = attributes.messageId
        ? await InboundEmail.query().where('message_id', attributes.messageId).first()
        : null
      if (!existing) throw error
      return [existing, false]
    }
  }

  /**
   * Claim a record back for another attempt: one that failed, or one left
   * pending for longer than STALE_PENDING_MINUTES (its process most likely
   * died). A record that already has a ticket is never claimed, so a retry
   * cannot open a second ticket or post a second reply. A failed record is
   * claimed by moving it out of `failed` in one update, so concurrent
   * retries cannot both claim it.
   */
  protected async reclaim(
    existing: InboundEmail,
    attributes: Partial<InboundEmail>
  ): Promise<boolean> {
    if (existing.ticketId !== null && existing.ticketId !== undefined) return false

    if (existing.status === 'failed') {
      const result: unknown = await InboundEmail.query()
        .where('id', existing.id)
        .where('status', 'failed')
        .whereNull('ticket_id')
        .update({ status: 'pending' })
      if (Number(Array.isArray(result) ? result[0] : result) !== 1) return false
    } else if (existing.status === 'pending') {
      const staleBefore = DateTime.now().minus({ minutes: STALE_PENDING_MINUTES })
      if (!existing.updatedAt || existing.updatedAt > staleBefore) return false
    } else {
      return false
    }

    existing.merge({ ...attributes, status: 'pending', errorMessage: null, processedAt: null })
    await existing.save()
    return true
  }
  /**
   * Store inbound email attachments.
   */
  protected async storeInboundAttachments(
    attachable: { id: number; constructor: { name: string } },
    attachments: InboundMessage['attachments']
  ): Promise<void> {
    if (!attachments || attachments.length === 0) return

    const config = (globalThis as any).__escalated_config
    const { attachmentDisk, attachmentBasePath } = await import('./attachment_service.js')
    const disk = await attachmentDisk()
    const basePath = attachmentBasePath()
    const maxSize = (config?.tickets?.maxAttachmentSizeKb ?? 10240) * 1024
    const maxCount = config?.tickets?.maxAttachmentsPerReply ?? 5

    let stored = 0

    for (const attachment of attachments) {
      if (stored >= maxCount) break

      const size =
        attachment.size ||
        (typeof attachment.content === 'string'
          ? attachment.content.length
          : (attachment.content as Buffer).length)

      if (size > maxSize) continue

      const extension =
        extname(attachment.filename || '')
          .slice(1)
          .toLowerCase() || 'bin'

      if (BLOCKED_EXTENSIONS.includes(extension)) continue

      const filename = `${randomUUID()}.${extension}`
      const path = `${basePath}/${filename}`

      try {
        const { default: drive } = await import('@adonisjs/drive/services/main')
        await drive
          .use(disk as any)
          .put(
            path,
            typeof attachment.content === 'string'
              ? Buffer.from(attachment.content)
              : attachment.content,
            { visibility: 'private' }
          )

        await Attachment.create({
          attachableType: attachable.constructor.name,
          attachableId: attachable.id,
          filename,
          originalFilename: attachment.filename || 'attachment',
          mimeType: attachment.contentType || 'application/octet-stream',
          size,
          disk,
          path,
        })

        stored++
      } catch {
        // Skip failed attachments
      }
    }
  }

  /**
   * Sanitize email subject.
   */
  protected sanitizeSubject(subject: string): string {
    let cleaned = subject.trim()
    while (/^(RE|FW|FWD)\s*:\s*/i.test(cleaned)) {
      cleaned = cleaned.replace(/^(RE|FW|FWD)\s*:\s*/i, '')
    }

    // Remove ticket reference brackets
    cleaned = cleaned.replace(/\[ESC-\d+\]\s*/g, '')

    return cleaned.trim() || '(No Subject)'
  }

  /**
   * Sanitize HTML content.
   */
  protected sanitizeHtml(html: string | null): string | null {
    if (!html || !html.trim()) return html

    // Build a regex to strip non-allowed tags
    const tagPattern = ALLOWED_HTML_TAGS.join('|')
    const stripRegex = new RegExp(`<(?!\\/?(${tagPattern})(\\s|>|\\/))\\/?[^>]*>`, 'gi')
    let clean = html.replace(stripRegex, '')

    // Remove event handlers
    clean = clean.replace(/\s+on\w+\s*=\s*["'][^"']*["']/gi, '')
    clean = clean.replace(/\s+on\w+\s*=\s*\S+/gi, '')

    // Remove javascript: protocol
    clean = clean.replace(/\b(href|src|action)\s*=\s*["']?\s*javascript\s*:/gi, '$1="')

    // Remove dangerous data: URLs (allow data:image)
    clean = clean.replace(/\b(href|src|action)\s*=\s*["']?\s*data\s*:(?!image\/)/gi, '$1="')

    // Remove CSS expressions
    clean = clean.replace(/style\s*=\s*["'][^"']*expression\s*\([^"']*["']/gi, '')
    clean = clean.replace(/style\s*=\s*["'][^"']*url\s*\(\s*["']?\s*javascript:[^"']*["']/gi, '')

    return clean
  }

  /**
   * Get sanitized body from an inbound message. With `stripQuotes`, quoted
   * history is cut first (src/services/email/quoted_reply.ts).
   */
  protected getSanitizedBody(message: InboundMessage, stripQuotes: boolean = false): string {
    if (message.bodyText) {
      return stripQuotes ? stripQuotedText(message.bodyText) : message.bodyText
    }
    if (message.bodyHtml) {
      return (
        this.sanitizeHtml(stripQuotes ? stripQuotedHtml(message.bodyHtml) : message.bodyHtml) ?? ''
      )
    }
    return ''
  }

  /**
   * Derive a display name from an email address.
   */
  protected nameFromEmail(email: string): string {
    const local = email.split('@')[0]
    return local.replace(/[._\-+]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  }
}
