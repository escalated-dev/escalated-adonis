/*
|--------------------------------------------------------------------------
| Customer ticket payload
|--------------------------------------------------------------------------
|
| What the requester's own pages may see of a ticket. Every field is named
| here, as the model serializes it, so a column added to the model stays with
| staff until it is added.
|
*/

import type Ticket from '../models/ticket.js'

const TICKET = [
  'id',
  'reference',
  'subject',
  'description',
  'status',
  'priority',
  'ticketType',
  'channel',
  'guestName',
  'guestEmail',
  'isGuest',
  'isLiveChat',
  'requesterName',
  'lastReplyAt',
  'latest_reply',
  'attachments',
  'resolvedAt',
  'closedAt',
  'createdAt',
  'updatedAt',
]

/** What the shared ticket list can show besides. */
const LIST = [
  'firstResponseDueAt',
  'resolutionDueAt',
  'slaFirstResponseBreached',
  'slaResolutionBreached',
]

const REPLY = [
  'id',
  'authorType',
  'body',
  'type',
  'isInternalNote',
  'isPinned',
  'attachments',
  'createdAt',
  'updatedAt',
]

type Row = Record<string, any>

function pick(row: Row, fields: string[]): Row {
  return Object.fromEntries(
    fields.filter((field) => row[field] !== undefined).map((field) => [field, row[field]])
  )
}

export function customerTicket(ticket: Ticket): Row {
  const row = ticket.serialize() as Row
  const payload = pick(row, TICKET)
  if (row.department !== undefined) {
    payload.department = row.department && pick(row.department, ['id', 'name'])
  }
  if (Array.isArray(row.tags)) {
    payload.tags = row.tags.map((tag: Row) => pick(tag, ['id', 'name', 'color']))
  }
  if (Array.isArray(row.replies)) {
    payload.replies = row.replies.map((reply: Row) => ({
      ...pick(reply, REPLY),
      // Theirs, so a page can tell their replies from the team's; nobody else's.
      authorId:
        reply.authorId !== null &&
        reply.authorType === row.requesterType &&
        String(reply.authorId) === String(row.requesterId)
          ? reply.authorId
          : null,
    }))
  }
  return payload
}

/** A page of the requester's tickets, as the paginator serializes. */
export function customerTicketPage(tickets: { getMeta(): any; all(): Ticket[] }) {
  return {
    meta: tickets.getMeta(),
    data: tickets
      .all()
      .map((ticket) => ({ ...customerTicket(ticket), ...pick(ticket.serialize(), LIST) })),
  }
}
