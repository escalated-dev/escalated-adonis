import { escalatedDb, getConfig } from '../helpers/config.js'
import type { UserId } from '../helpers/user_id_column.js'
import EscalatedSetting from '../models/escalated_setting.js'
import type Reply from '../models/reply.js'
import type Ticket from '../models/ticket.js'
import { guestRoutesEnabled } from '../support/optional_routes.js'
import { passesStaffGate } from '../support/staff_gates.js'
import {
  assignedMail,
  newTicketMail,
  replyMail,
  statusChangedMail,
  withReplyLines,
  type TicketMailAudience,
  type TicketMailBody,
} from '../support/ticket_mail_content.js'
import { agentRepliesEnabled, replyMarkerEnabled } from '../support/inbound_email_settings.js'
import { agentCanAccessTicket, withoutTicketAccess } from '../support/ticket_access.js'
import { findHostUser, resolveUserModel } from '../support/user_model.js'
import EmailThreadingService, {
  type MailRecipient,
  type NotificationThreadOptions,
} from './email_threading_service.js'

/*
|--------------------------------------------------------------------------
| Ticket notification email
|--------------------------------------------------------------------------
|
| Emails agents and requesters about ticket activity, after
| escalated-laravel's notifications and Send*Notification listeners:
|
|   ticket created     the requester, and the assignee when the ticket
|                      starts assigned
|   public reply       an agent's or the system's reply goes to the
|                      requester; any reply goes to the assignee (unless they
|                      wrote it) and to followers. A ticket nobody holds
|                      emails only its followers.
|   ticket assigned    the new assignee (not when they assigned themselves)
|   status changed     the requester, and followers
|
| Internal notes are never emailed to the requester (they raise a separate
| event this listener does not handle). Live chat tickets are not emailed
| while the chat is open; the chat is where those messages are read.
|
| Both kinds are off by default, so an existing install does not start
| sending email on upgrade: `notify_agents_by_email` and
| `notify_requesters_by_email` (Admin > Settings > Email), with
| `notifications.notifyAgentsByEmail` / `notifyRequestersByEmail` in config
| as the fallback.
|
| Each recipient gets a message of their own, with the ticket's threading
| headers and the signed Reply-To (`reply+{id}.{hmac8}@domain`, when
| `inboundEmail.replySecret` is set). The Reply-To is built per recipient
| (EmailThreadingService.replyToFor): while agent reply by email is on, a
| staff recipient who is not the requester gets an address bound to them
| (`reply+{id}.a{userId}.{mac16}@domain`) and a line saying they can answer
| by email (docs/agent-email-replies.md). While agent replies or requester
| quote stripping are on, every email starts with the
| `##- Reply above this line -##` marker. With both off, mail is unchanged.
|
*/

export type TicketMailKind =
  | 'new_ticket'
  | 'ticket_reply'
  | 'ticket_assigned'
  | 'status_changed'
  /** To a staff member whose emailed reply did not post (docs/agent-email-replies.md). */
  | 'agent_reply_rejected'

/** One email, to one person, ready to send. */
export interface TicketMail {
  kind: TicketMailKind
  ticketId: number
  reference: string
  to: MailRecipient
  subject: string
  text: string
  html: string
  /** The signed Reply-To, or null when no reply secret is configured. */
  replyTo: string | null
  /** Message-ID / In-Reply-To / References / Auto-Submitted, as applicable. */
  headers: Record<string, string>
}

/** Delivers one ticket email. Hosts may replace the default (@adonisjs/mail). */
export type TicketMailSender = (mail: TicketMail) => Promise<void> | void

export const NOTIFY_AGENTS_SETTING = 'notify_agents_by_email'
export const NOTIFY_REQUESTERS_SETTING = 'notify_requesters_by_email'

const threading = new EmailThreadingService()

function present(id: unknown): id is UserId {
  return id !== null && id !== undefined && id !== '' && String(id) !== '0'
}

function sameId(a: unknown, b: unknown): boolean {
  return present(a) && present(b) && String(a) === String(b)
}

function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : ''
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function notificationsConfig(): Record<string, any> {
  return ((getConfig() as any).notifications ?? {}) as Record<string, any>
}

async function savedSwitch(key: string, fallback: unknown): Promise<boolean> {
  try {
    return await EscalatedSetting.getBool(key, fallback === true)
  } catch {
    // No settings table yet (migrations not run): the config decides.
    return fallback === true
  }
}

/** Whether agents are emailed about ticket activity (default off). */
export async function notifyAgentsByEmail(): Promise<boolean> {
  return savedSwitch(NOTIFY_AGENTS_SETTING, notificationsConfig().notifyAgentsByEmail)
}

/** Whether requesters are emailed about ticket activity (default off). */
export async function notifyRequestersByEmail(): Promise<boolean> {
  return savedSwitch(NOTIFY_REQUESTERS_SETTING, notificationsConfig().notifyRequestersByEmail)
}

/**
 * The right-hand side of Message-IDs and of the signed Reply-To:
 * `notifications.mailDomain`, else the host of `appUrl`, else `escalated.dev`
 * (escalated-laravel's `escalated.email.domain` and fallback).
 */
export function mailDomain(): string {
  const configured = notificationsConfig().mailDomain
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  try {
    const host = new URL(appUrl()).hostname
    if (host) return host
  } catch {
    // No usable app URL.
  }
  return 'escalated.dev'
}

function replySecret(): string {
  const secret = (getConfig() as any).inboundEmail?.replySecret
  return typeof secret === 'string' ? secret : ''
}

function appUrl(): string {
  const configured = (getConfig() as any).appUrl
  const url = typeof configured === 'string' && configured !== '' ? configured : process.env.APP_URL
  return typeof url === 'string' ? url.replace(/\/+$/, '') : ''
}

// ---------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------

function displayName(user: any): string | null {
  const name = user?.name ?? user?.fullName ?? null
  return typeof name === 'string' && name !== '' ? name : null
}

async function isStaff(user: any): Promise<boolean> {
  return (await passesStaffGate('isAgent', user)) || (await passesStaffGate('isAdmin', user))
}

/** The requester's user, when the ticket's requester is a host user. */
async function requesterUser(ticket: Ticket): Promise<any | null> {
  if (!ticket.requesterType || !present(ticket.requesterId)) return null
  try {
    const User = await resolveUserModel()
    if (User.name !== ticket.requesterType) return null
    return (await User.find(ticket.requesterId)) ?? null
  } catch {
    return null
  }
}

/** The requester's host-user id, or null when the requester is not a host user. */
async function requesterUserId(ticket: Ticket): Promise<UserId | null> {
  const user = await requesterUser(ticket)
  return user ? (user.id as UserId) : null
}

/**
 * The requester: the guest email, unless it is the requester user's own
 * address, else the requester user (escalated-laravel's
 * `Ticket::guestNotificationEmail`).
 */
async function requesterRecipient(ticket: Ticket): Promise<MailRecipient | null> {
  const user = await requesterUser(ticket)
  const guestEmail = typeof ticket.guestEmail === 'string' ? ticket.guestEmail.trim() : ''

  if (guestEmail !== '' && normalizeEmail(user?.email) !== normalizeEmail(guestEmail)) {
    return {
      email: guestEmail,
      name: ticket.guestName ?? null,
      userId: null,
      isAgent: false,
      isRequester: true,
    }
  }

  if (user && normalizeEmail(user.email) !== '') {
    return {
      email: String(user.email).trim(),
      name: displayName(user),
      userId: user.id,
      isAgent: await isStaff(user),
      isRequester: true,
    }
  }

  return null
}

/** A staff user who may see the ticket, as a recipient. Null for anyone else. */
async function staffRecipient(userId: UserId, ticket: Ticket): Promise<MailRecipient | null> {
  let user: any
  try {
    user = await findHostUser(userId)
  } catch {
    return null
  }
  if (!user || normalizeEmail(user.email) === '' || !(await isStaff(user))) return null
  if (!(await agentCanAccessTicket(user.id, ticket))) return null
  return {
    email: String(user.email).trim(),
    name: displayName(user),
    userId: user.id,
    isAgent: true,
    isRequester: false,
  }
}

/** The followers of a ticket, minus the ids given. */
async function followerIds(ticket: Ticket, exclude: unknown[]): Promise<UserId[]> {
  const db = await escalatedDb()
  const rows = await db
    .from('escalated_ticket_followers')
    .where('ticket_id', ticket.id)
    .select('user_id')
  return rows
    .map((row: any) => row.user_id as UserId)
    .filter((id: UserId) => !exclude.some((other) => sameId(id, other)))
}

/** Collects recipients once each (by user id and by address), first role wins. */
class RecipientList {
  readonly entries: Array<{ recipient: MailRecipient; audience: TicketMailAudience }> = []
  #emails = new Set<string>()
  #users = new Set<string>()

  add(recipient: MailRecipient | null, audience: TicketMailAudience) {
    if (!recipient) return
    const email = normalizeEmail(recipient.email)
    if (email === '' || this.#emails.has(email)) return
    if (present(recipient.userId) && this.#users.has(String(recipient.userId))) return
    this.#emails.add(email)
    if (present(recipient.userId)) this.#users.add(String(recipient.userId))
    this.entries.push({ recipient, audience })
  }

  async addStaff(ids: UserId[], ticket: Ticket, exclude: unknown[] = []) {
    for (const id of ids) {
      if (!present(id) || exclude.some((other) => sameId(id, other))) continue
      if (this.#users.has(String(id))) continue
      this.add(await staffRecipient(id, ticket), 'agent')
    }
  }
}

// ---------------------------------------------------------------------------
// Building and sending
// ---------------------------------------------------------------------------

/**
 * Where the recipient opens the ticket: the agent view for staff, the
 * customer page for a requester user, and for a guest the guest page where
 * they prove their email (no access link is put in email). Null when the
 * UI routes are off or no app URL is configured.
 */
async function ticketUrl(ticket: Ticket, recipient: MailRecipient, audience: TicketMailAudience) {
  const config = getConfig() as any
  const base = appUrl()
  if (base === '' || config.ui?.enabled === false || config.routes?.enabled === false) return null
  const prefix = String(config.routes?.prefix ?? 'support').replace(/^\/+|\/+$/g, '')
  const root = prefix === '' ? base : `${base}/${prefix}`
  const reference = encodeURIComponent(ticket.reference)

  if (audience === 'agent') return `${root}/agent/tickets/${reference}`
  if (present(recipient.userId)) return `${root}/${reference}`
  if (guestRoutesEnabled() && (await EscalatedSetting.guestTicketsEnabled().catch(() => false))) {
    return `${root}/guest/create`
  }
  return null
}

async function brandedHtml(inner: string): Promise<string> {
  let branding = { logoUrl: null as string | null, accentColor: '#3B82F6', footerText: '' }
  try {
    branding = await threading.getBrandingSettings()
  } catch {
    // No settings table: plain defaults.
  }
  return threading.buildBrandedHtml(inner, branding)
}

async function build(
  kind: TicketMailKind,
  ticket: Ticket,
  recipient: MailRecipient,
  body: TicketMailBody,
  thread: NotificationThreadOptions
): Promise<TicketMail> {
  const domain = mailDomain()
  const secret = replySecret()
  const agentReplies = secret !== '' && (await agentRepliesEnabled())
  const agentHint =
    agentReplies && threading.agentReplyToFor(ticket.id, recipient, domain, secret) !== null
  const content = withReplyLines(body, { marker: await replyMarkerEnabled(), agentHint })
  return {
    kind,
    ticketId: ticket.id,
    reference: ticket.reference,
    to: recipient,
    subject: content.subject,
    text: content.text,
    html: await brandedHtml(content.html),
    replyTo: secret
      ? threading.replyToFor(ticket.id, recipient, domain, secret, agentReplies)
      : null,
    headers: threading.notificationHeaders(ticket.id, domain, thread),
  }
}

/**
 * Sends one email built outside the four notifications (the notice to a
 * staff member whose emailed reply did not post). Failures are logged, not
 * thrown.
 */
export async function sendTicketMail(mail: TicketMail): Promise<void> {
  await deliver([mail])
}

/** Wraps an email body in the branded layout. */
export async function brandedMailHtml(inner: string): Promise<string> {
  return brandedHtml(inner)
}

/** The agent view of a ticket, or null when the UI routes are off or no app URL is set. */
export async function agentTicketUrl(ticket: Ticket): Promise<string | null> {
  return ticketUrl(
    ticket,
    { email: '', name: null, userId: null, isAgent: true, isRequester: false },
    'agent'
  )
}

/** The default sender: the host's `@adonisjs/mail` default mailer. */
export async function sendWithAdonisMail(mail: TicketMail): Promise<void> {
  const { default: mailer } = await import('@adonisjs/mail/services/main')
  await mailer.send((message: any) => applyTicketMail(message, mail))
}

/** Fills an `@adonisjs/mail` message from a ticket email. */
export function applyTicketMail(message: any, mail: TicketMail): void {
  message
    .to(mail.to.email, mail.to.name ?? undefined)
    .subject(mail.subject)
    .text(mail.text)
    .html(mail.html)
  if (mail.replyTo) message.replyTo(mail.replyTo)
  for (const [name, value] of Object.entries(mail.headers)) {
    if (name === 'Message-ID') message.messageId(value)
    else if (name === 'In-Reply-To') message.inReplyTo(value)
    else if (name === 'References') message.references(value.split(/\s+/).filter(Boolean))
    else message.header(name, value)
  }
}

function sender(): TicketMailSender {
  const custom = notificationsConfig().sendMail
  return typeof custom === 'function' ? custom : sendWithAdonisMail
}

/** Sends each email on its own; one failure does not stop the others. */
async function deliver(mails: TicketMail[]): Promise<void> {
  const send = sender()
  for (const mail of mails) {
    try {
      await send(mail)
    } catch (error) {
      console.warn(
        `[Escalated] ticket email (${mail.kind}, ${mail.reference}) to a recipient failed:`,
        (error as Error).message
      )
    }
  }
}

async function freshTicket(id: number | undefined): Promise<Ticket | null> {
  if (!id) return null
  const { default: TicketModel } = await import('../models/ticket.js')
  return withoutTicketAccess(() => TicketModel.find(id))
}

/** A reply by the requester, a guest, a contact or a host user who is not staff. */
async function isCustomerReply(reply: Reply, ticket: Ticket): Promise<boolean> {
  const { isCustomerSide } = await import('./agent_panel.js')
  return isCustomerSide(reply, ticket)
}

/** The reply author's host-user id, or null for a guest, contact or system reply. */
function authorUserId(reply: Reply): UserId | null {
  if (!reply.authorType || ['Guest', 'Contact'].includes(reply.authorType)) return null
  return present(reply.authorId) ? reply.authorId : null
}

/** A reply nobody wrote (a workflow or system note): marked machine-sent. */
function isSystemReply(reply: Reply): boolean {
  const metadata = reply.metadata && typeof reply.metadata === 'object' ? reply.metadata : {}
  return !present(reply.authorId) && ('workflow_id' in metadata || Boolean(metadata.system_note))
}

// ---------------------------------------------------------------------------
// The four notifications
// ---------------------------------------------------------------------------

export default class TicketMailNotifier {
  async ticketCreated(data: { ticket?: Ticket }): Promise<TicketMail[]> {
    const [agents, requesters] = await Promise.all([
      notifyAgentsByEmail(),
      notifyRequestersByEmail(),
    ])
    if (!agents && !requesters) return []
    const ticket = await freshTicket(data.ticket?.id)
    if (!ticket || ticket.isLiveChat) return []

    const list = new RecipientList()
    if (requesters) list.add(await requesterRecipient(ticket), 'requester')
    if (agents && present(ticket.assignedTo)) {
      await list.addStaff([ticket.assignedTo], ticket, [await requesterUserId(ticket)])
    }

    const mails: TicketMail[] = []
    for (const { recipient, audience } of list.entries) {
      const url = await ticketUrl(ticket, recipient, audience)
      mails.push(
        await build('new_ticket', ticket, recipient, newTicketMail(ticket, audience, url), {
          anchor: true,
        })
      )
    }
    await deliver(mails)
    return mails
  }

  async replyCreated(data: { reply?: Reply }): Promise<TicketMail[]> {
    const reply = data.reply
    if (!reply || reply.isInternalNote) return []
    const [agents, requesters] = await Promise.all([
      notifyAgentsByEmail(),
      notifyRequestersByEmail(),
    ])
    if (!agents && !requesters) return []
    const ticket = await freshTicket(reply.ticketId)
    if (!ticket || ticket.isLiveChat) return []

    const fromCustomer = await isCustomerReply(reply, ticket)
    const author = authorUserId(reply)
    const requesterId = await requesterUserId(ticket)
    const list = new RecipientList()

    // An agent's (or the system's) reply goes to the requester.
    if (requesters && !fromCustomer) {
      const requester = await requesterRecipient(ticket)
      if (requester && !sameId(requester.userId, author)) list.add(requester, 'requester')
    }

    if (agents) {
      if (present(ticket.assignedTo)) {
        await list.addStaff([ticket.assignedTo], ticket, [author])
      }
      const followers = await followerIds(ticket, [author, requesterId, ticket.assignedTo])
      await list.addStaff(followers, ticket)
    }

    const mails: TicketMail[] = []
    for (const { recipient, audience } of list.entries) {
      const url = await ticketUrl(ticket, recipient, audience)
      mails.push(
        await build(
          'ticket_reply',
          ticket,
          recipient,
          replyMail(ticket, reply.body, audience, fromCustomer, url),
          { replyId: reply.id, autoGenerated: isSystemReply(reply) }
        )
      )
    }
    await deliver(mails)
    return mails
  }

  async ticketAssigned(data: {
    ticket?: Ticket
    agentId?: UserId
    causer?: any
  }): Promise<TicketMail[]> {
    if (!present(data.agentId)) return []
    // Assigning a ticket to yourself tells you nothing.
    const causer = data.causer && typeof data.causer === 'object' ? data.causer.id : data.causer
    if (sameId(causer, data.agentId)) return []
    if (!(await notifyAgentsByEmail())) return []
    const ticket = await freshTicket(data.ticket?.id)
    if (!ticket || ticket.isLiveChat) return []

    const list = new RecipientList()
    await list.addStaff([data.agentId], ticket)

    const mails: TicketMail[] = []
    for (const { recipient } of list.entries) {
      const url = await ticketUrl(ticket, recipient, 'agent')
      mails.push(await build('ticket_assigned', ticket, recipient, assignedMail(ticket, url), {}))
    }
    await deliver(mails)
    return mails
  }

  async statusChanged(data: {
    ticket?: Ticket
    oldStatus?: string
    newStatus?: string
    causer?: any
  }): Promise<TicketMail[]> {
    if (!data.oldStatus || !data.newStatus || data.oldStatus === data.newStatus) return []
    const [agents, requesters] = await Promise.all([
      notifyAgentsByEmail(),
      notifyRequestersByEmail(),
    ])
    if (!agents && !requesters) return []
    const ticket = await freshTicket(data.ticket?.id)
    if (!ticket || ticket.isLiveChat) return []

    const causer = data.causer && typeof data.causer === 'object' ? data.causer.id : data.causer
    const list = new RecipientList()
    if (requesters) list.add(await requesterRecipient(ticket), 'requester')
    if (agents) {
      const requesterId = await requesterUserId(ticket)
      await list.addStaff(await followerIds(ticket, [causer, requesterId]), ticket)
    }

    const mails: TicketMail[] = []
    for (const { recipient, audience } of list.entries) {
      const url = await ticketUrl(ticket, recipient, audience)
      mails.push(
        await build(
          'status_changed',
          ticket,
          recipient,
          statusChangedMail(ticket, data.oldStatus, data.newStatus, audience, url),
          {}
        )
      )
    }
    await deliver(mails)
    return mails
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

const pending = new Set<Promise<unknown>>()
let accepting = true

/** Resolves once every ticket email queued so far has been handled. */
export async function settleTicketMail(): Promise<void> {
  while (pending.size > 0) {
    await Promise.allSettled([...pending])
  }
}

/**
 * Stops taking new events and waits for the emails in flight, so none reads
 * the database after the application has closed it. Called at shutdown.
 */
export async function stopTicketMail(): Promise<void> {
  accepting = false
  await settleTicketMail()
}

/**
 * Subscribes the notifier to the package events. Each event is handled after
 * the emitting change (an event raised inside a transaction must not wait on
 * a connection that transaction holds), and a failure never breaks it.
 */
export function wireTicketMail(emitter: any, events: Record<string, string>): void {
  const notifier = new TicketMailNotifier()
  accepting = true
  const later = (work: () => Promise<unknown>) => {
    if (!accepting) return
    const task = new Promise<void>((resolve) => {
      setImmediate(() => {
        work()
          .catch((error) =>
            console.warn('[Escalated] ticket email failed:', (error as Error).message)
          )
          .finally(resolve)
      })
    })
    pending.add(task)
    void task.finally(() => pending.delete(task))
  }

  emitter.on(events.TICKET_CREATED, (data: any) => later(() => notifier.ticketCreated(data)))
  emitter.on(events.REPLY_CREATED, (data: any) => later(() => notifier.replyCreated(data)))
  emitter.on(events.TICKET_ASSIGNED, (data: any) => later(() => notifier.ticketAssigned(data)))
  emitter.on(events.TICKET_STATUS_CHANGED, (data: any) => later(() => notifier.statusChanged(data)))
}
