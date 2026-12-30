/*
|--------------------------------------------------------------------------
| Customer ticket payload
|--------------------------------------------------------------------------
|
| What the requester's own pages may see of a ticket. Every field is named
| here by its model attribute, so a column added to the model stays with staff
| until it is added. The keys are the ones the model serializes to, which the
| host's naming strategy decides.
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
  'latestReply',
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

/** The named attributes of the model, as in `row`, its serialized form. */
function pick(model: any, row: Row, fields: string[]): Row {
  const payload: Row = {}
  for (const field of fields) {
    const key = serializedKey(model, field)
    if (key && row[key] !== undefined) payload[key] = row[key]
  }
  return payload
}

function serializedKey(model: any, field: string): string | null | undefined {
  const Model = model.constructor
  const definition =
    Model.$getColumn(field) ?? Model.$getComputed(field) ?? Model.$getRelation(field)
  return definition?.serializeAs
}

export function customerTicket(ticket: Ticket): Row {
  const row = ticket.serialize() as Row
  const payload = pick(ticket, row, TICKET)
  const { department, tags, replies } = ticket.$preloaded as Record<string, any>
  if (row.department !== undefined) {
    payload.department = department && pick(department, row.department, ['id', 'name'])
  }
  if (tags) {
    payload.tags = tags.map((tag: any, index: number) =>
      pick(tag, row.tags[index], ['id', 'name', 'color'])
    )
  }
  if (replies) {
    payload.replies = replies.map((reply: any, index: number) => ({
      ...pick(reply, row.replies[index], REPLY),
      // Theirs, so a page can tell their replies from the team's; nobody else's.
      [serializedKey(reply, 'authorId') ?? 'authorId']:
        reply.authorId !== null &&
        reply.authorType === ticket.requesterType &&
        String(reply.authorId) === String(ticket.requesterId)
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
      .map((ticket) => ({ ...customerTicket(ticket), ...pick(ticket, ticket.serialize(), LIST) })),
  }
}
