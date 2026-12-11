import { t } from './i18n.js'
import { getPriorityLabels, getStatusLabels } from '../types.js'

/*
|--------------------------------------------------------------------------
| Ticket email content
|--------------------------------------------------------------------------
|
| Subject, plain-text and HTML bodies of the ticket notification emails
| (src/services/ticket_mail_notifier.ts). The subjects follow
| escalated-laravel's notifications (`[ESC-00001] New Ticket: ...`), so a
| mailbox shows the same thread whichever backend sent it.
|
| Ticket descriptions and reply bodies may hold HTML from the editor. They
| are reduced to plain text, and the HTML part escapes that text, so no
| markup from a ticket reaches the email as markup.
|
*/

export interface TicketMailTicket {
  id: number
  reference: string
  subject: string
  description?: string | null
  priority?: string | null
  status?: string | null
}

export interface TicketMailBody {
  subject: string
  /** The plain-text body. */
  text: string
  /** The inner HTML, before the branded wrapper is applied. */
  html: string
}

/** Who reads the email: changes the wording, not the facts. */
export type TicketMailAudience = 'requester' | 'agent'

/** `:name` placeholders filled literally (no `$&` patterns, every occurrence). */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/:([a-z_]+)/g, (match, key: string) =>
    key in values ? values[key] : match
  )
}

const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#039;': "'",
  '&amp;': '&',
}

/** A ticket body as plain text: line breaks kept, tags dropped, entities decoded. */
export function plainText(body: string | null | undefined): string {
  if (!body) return ''
  return String(body)
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|pre|tr)\s*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|lt|gt|quot|#39|#039|amp);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function htmlParagraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('\n')
}

function statusLabel(status: string | null | undefined): string {
  if (!status) return ''
  return (getStatusLabels() as Record<string, string>)[status] ?? status
}

function priorityLabel(priority: string | null | undefined): string {
  if (!priority) return ''
  return (getPriorityLabels() as Record<string, string>)[priority] ?? priority
}

/** Assembles the parts every ticket email shares. */
function compose(parts: {
  subject: string
  heading: string
  intro: string
  facts: Array<[string, string]>
  message?: string
  url: string | null
}): TicketMailBody {
  const facts = parts.facts.filter(([, value]) => value !== '')
  const button = t('notifications.mail.view_ticket')

  const text = [
    parts.intro,
    '',
    ...facts.map(([label, value]) => `${label}: ${value}`),
    ...(parts.message ? ['', parts.message] : []),
    ...(parts.url ? ['', `${button}: ${parts.url}`] : []),
  ].join('\n')

  const html = [
    `<h2 style="margin:0 0 12px;font-size:18px;">${escapeHtml(parts.heading)}</h2>`,
    `<p>${escapeHtml(parts.intro)}</p>`,
    facts.length > 0
      ? `<p>${facts
          .map(([label, value]) => `<strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}`)
          .join('<br>')}</p>`
      : '',
    parts.message
      ? `<div style="margin:16px 0;padding:12px 16px;border-left:3px solid #e5e7eb;">${htmlParagraphs(parts.message)}</div>`
      : '',
    parts.url
      ? `<p><a href="${escapeHtml(parts.url)}" style="font-weight:600;">${escapeHtml(button)}</a></p>`
      : '',
  ]
    .filter((line) => line !== '')
    .join('\n')

  return { subject: parts.subject, text, html }
}

function ticketFacts(ticket: TicketMailTicket): Array<[string, string]> {
  return [
    [t('notifications.mail.reference'), ticket.reference],
    [t('notifications.mail.subject'), ticket.subject],
    [t('notifications.mail.priority'), priorityLabel(ticket.priority)],
  ]
}

/** A new ticket: to the requester (a receipt) and to the agents who handle it. */
export function newTicketMail(
  ticket: TicketMailTicket,
  audience: TicketMailAudience,
  url: string | null
): TicketMailBody {
  return compose({
    subject: fill(t('notifications.mail.new_ticket.subject'), {
      reference: ticket.reference,
      subject: ticket.subject,
    }),
    heading: t('notifications.mail.new_ticket.heading'),
    intro: t(
      audience === 'agent'
        ? 'notifications.mail.new_ticket.intro_agent'
        : 'notifications.mail.new_ticket.intro_requester'
    ),
    facts: ticketFacts(ticket),
    message: plainText(ticket.description),
    url,
  })
}

/**
 * A public reply. `fromCustomer` picks the agents' wording for a customer's
 * reply; the requester's email always carries the agent's words.
 */
export function replyMail(
  ticket: TicketMailTicket,
  replyBody: string,
  audience: TicketMailAudience,
  fromCustomer: boolean,
  url: string | null
): TicketMailBody {
  const intro =
    audience === 'requester'
      ? t('notifications.mail.ticket_reply.intro_requester')
      : fill(
          t(
            fromCustomer
              ? 'notifications.mail.ticket_reply.intro_agent'
              : 'notifications.mail.ticket_reply.intro_staff'
          ),
          { reference: ticket.reference }
        )

  return compose({
    subject: fill(t('notifications.mail.ticket_reply.subject'), {
      reference: ticket.reference,
      subject: ticket.subject,
    }),
    heading: fill(t('notifications.mail.ticket_reply.heading'), { reference: ticket.reference }),
    intro,
    facts: [[t('notifications.mail.subject'), ticket.subject]],
    message: plainText(replyBody),
    url,
  })
}

/** The ticket was assigned to the recipient. Carries the customer's request. */
export function assignedMail(ticket: TicketMailTicket, url: string | null): TicketMailBody {
  return compose({
    subject: fill(t('notifications.mail.ticket_assigned.subject'), {
      reference: ticket.reference,
    }),
    heading: t('notifications.mail.ticket_assigned.heading'),
    intro: t('notifications.mail.ticket_assigned.intro'),
    facts: ticketFacts(ticket),
    message: plainText(ticket.description),
    url,
  })
}

/** The ticket's status changed. */
export function statusChangedMail(
  ticket: TicketMailTicket,
  oldStatus: string,
  newStatus: string,
  audience: TicketMailAudience,
  url: string | null
): TicketMailBody {
  return compose({
    subject: fill(t('notifications.mail.status_changed.subject'), {
      reference: ticket.reference,
      status: statusLabel(newStatus),
    }),
    heading: t('notifications.mail.status_changed.heading'),
    intro:
      audience === 'requester'
        ? t('notifications.mail.status_changed.intro')
        : fill(t('notifications.mail.status_changed.intro_staff'), {
            reference: ticket.reference,
          }),
    facts: [
      [t('notifications.mail.reference'), ticket.reference],
      [t('notifications.mail.subject'), ticket.subject],
      [t('notifications.mail.status_changed.from'), statusLabel(oldStatus)],
      [t('notifications.mail.status_changed.to'), statusLabel(newStatus)],
    ],
    url,
  })
}

/**
 * Puts the "Reply above this line" marker and, on a staff member's copy that
 * carries their own Reply-To, the agent hint at the top of an email. The
 * marker is written as `##- <words> -##`; inbound mail is cut at any line
 * between `##-` and `-##` (src/services/email/quoted_reply.ts).
 */
export function withReplyLines(
  body: TicketMailBody,
  options: { marker: boolean; agentHint: boolean }
): TicketMailBody {
  const lines: string[] = []
  if (options.marker) lines.push(`##- ${t('notifications.mail.reply_marker')} -##`)
  if (options.agentHint) lines.push(t('notifications.mail.agent_reply_hint'))
  if (lines.length === 0) return body

  return {
    subject: body.subject,
    text: [...lines.flatMap((line) => [line, '']), body.text].join('\n'),
    html: [
      ...lines.map(
        (line) => `<p style="margin:0 0 12px;font-size:12px;color:#6b7280;">${escapeHtml(line)}</p>`
      ),
      body.html,
    ].join('\n'),
  }
}

/** Reasons an agent's emailed reply is rejected that are reported to the agent. */
export type AgentReplyRejectionReason =
  | 'ticket_not_found'
  | 'sender_mismatch'
  | 'no_access'
  | 'domain_not_allowed'
  | 'not_authenticated'
  | 'authentication_not_configured'
  | 'empty_body'

/**
 * Tells a staff member their emailed reply did not post, and why. Sent only
 * to the address stored on their account.
 */
export function agentReplyRejectedMail(
  reference: string,
  reason: AgentReplyRejectionReason,
  url: string | null
): TicketMailBody {
  const button = t('notifications.mail.view_ticket')
  const intro = fill(t('notifications.mail.agent_reply_rejected.intro'), {
    reference,
    reason: t(`notifications.mail.agent_reply_rejected.reasons.${reason}`),
  })
  const next = t('notifications.mail.agent_reply_rejected.next_step')

  return {
    subject: fill(t('notifications.mail.agent_reply_rejected.subject'), { reference }),
    text: [intro, '', next, ...(url ? ['', `${button}: ${url}`] : [])].join('\n'),
    html: [
      `<p>${escapeHtml(intro)}</p>`,
      `<p>${escapeHtml(next)}</p>`,
      url
        ? `<p><a href="${escapeHtml(url)}" style="font-weight:600;">${escapeHtml(button)}</a></p>`
        : '',
    ]
      .filter((line) => line !== '')
      .join('\n'),
  }
}
