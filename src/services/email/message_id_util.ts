import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Pure helpers for RFC 5322 Message-ID threading and signed Reply-To
 * addresses. Mirrors the NestJS reference
 * `escalated-nestjs/src/services/email/message-id.ts` and the Spring /
 * WordPress / .NET / Phoenix / Laravel / Rails / Django ports.
 *
 * ## Message-ID format
 *   <ticket-{ticketId}@{domain}>             initial ticket email
 *   <ticket-{ticketId}-reply-{replyId}@{domain}>  agent reply
 *
 * ## Signed Reply-To format
 *   reply+{ticketId}.{hmac8}@{domain}
 *
 * The signed Reply-To carries ticket identity even when clients strip
 * our Message-ID / In-Reply-To headers — the inbound provider webhook
 * verifies the 8-char HMAC-SHA256 prefix before routing a reply to its
 * ticket.
 */

/**
 * Build an RFC 5322 Message-ID. Pass `null` for `replyId` on the
 * initial ticket email; the `-reply-{id}` tail is appended only when
 * `replyId` is non-null.
 */
export function buildMessageId(
  ticketId: number,
  replyId: number | null | undefined,
  domain: string
): string {
  const body =
    typeof replyId === 'number' && Number.isFinite(replyId)
      ? `ticket-${ticketId}-reply-${replyId}`
      : `ticket-${ticketId}`
  return `<${body}@${domain}>`
}

/**
 * Extract the ticket id from a Message-ID we issued. Accepts the
 * header value with or without angle brackets. Returns `null` when
 * the input doesn't match our shape.
 */
export function parseTicketIdFromMessageId(raw: string | null | undefined): number | null {
  if (!raw) return null
  const match = raw.match(/ticket-(\d+)(?:-reply-\d+)?@/i)
  if (!match) return null
  const n = Number(match[1])
  return Number.isFinite(n) ? n : null
}

/**
 * Build a signed Reply-To address.
 */
export function buildReplyTo(ticketId: number, secret: string, domain: string): string {
  return `reply+${ticketId}.${sign(ticketId, secret)}@${domain}`
}

/**
 * Verify a reply-to address (full `local@domain` or just the local
 * part). Returns the ticket id on match, `null` otherwise. Uses
 * `crypto.timingSafeEqual` for timing-safe comparison.
 */
export function verifyReplyTo(address: string | null | undefined, secret: string): number | null {
  if (!address) return null
  const at = address.indexOf('@')
  const local = at > 0 ? address.slice(0, at) : address
  const match = local.match(/^reply\+(\d+)\.([a-f0-9]{8})$/i)
  if (!match) return null
  const ticketId = Number(match[1])
  if (!Number.isFinite(ticketId)) return null
  const expected = sign(ticketId, secret).toLowerCase()
  const provided = match[2].toLowerCase()
  if (expected.length !== provided.length) return null
  try {
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(provided))) {
      return ticketId
    }
  } catch {
    return null
  }
  return null
}

function sign(ticketId: number, secret: string): string {
  return createHmac('sha256', secret).update(String(ticketId)).digest('hex').slice(0, 8)
}

/*
 * ## Agent Reply-To format (agent reply by email)
 *   reply+{ticketId}.a{userId}.{mac16}@{domain}
 *
 * Given only to a staff member's copy of a ticket email. It names the ticket
 * and the recipient, and the MAC (the first 16 hex characters of HMAC-SHA256
 * over "{ticketId}|{userId}|agent") binds the two, so the address cannot be
 * edited to point at another ticket or another person. The requester format
 * above is unchanged. Same format as escalated-laravel's MessageIdUtil.
 */

/**
 * Hex characters of HMAC-SHA256 kept in an agent Reply-To (64 bits). Long
 * enough that guessing one is not practical, short enough that the local
 * part stays under the 64-character limit for most ids.
 */
export const AGENT_MAC_LENGTH = 16

/**
 * User ids that may appear in an agent Reply-To. Anything else would not be
 * a valid email local part, so such a user keeps the requester format.
 */
const AGENT_USER_ID_PATTERN = '[A-Za-z0-9-]{1,64}'

const AGENT_ADDRESS = new RegExp(
  `^reply\\+(\\d+)\\.a(${AGENT_USER_ID_PATTERN})\\.([a-f0-9]{${AGENT_MAC_LENGTH}})$`,
  'i'
)

/**
 * Build an agent Reply-To, `reply+{ticketId}.a{userId}.{mac16}@{domain}`, or
 * null when the user id cannot be written into an address.
 */
export function buildAgentReplyTo(
  ticketId: number,
  userId: string | number,
  secret: string,
  domain: string
): string | null {
  const id = String(userId)
  if (!new RegExp(`^${AGENT_USER_ID_PATTERN}$`).test(id)) return null
  return `reply+${ticketId}.a${id}.${signAgent(ticketId, id, secret)}@${domain}`
}

/**
 * Whether an address has the agent Reply-To shape. Says nothing about
 * whether its MAC is valid: use {@link verifyAgentReplyTo} for that.
 */
export function isAgentReplyTo(address: string | null | undefined): boolean {
  return parseAgentReplyTo(address) !== null
}

/**
 * Verify an agent Reply-To (full address or local part). Returns
 * `{ ticketId, userId }` when the MAC matches, `null` otherwise. The MAC is
 * compared in constant time and case-insensitively; the user id is returned
 * as written, since it may be a UUID or ULID whose case matters.
 */
export function verifyAgentReplyTo(
  address: string | null | undefined,
  secret: string
): { ticketId: number; userId: string } | null {
  if (!secret) return null
  const parsed = parseAgentReplyTo(address)
  if (!parsed) return null
  const expected = Buffer.from(signAgent(parsed.ticketId, parsed.userId, secret))
  const provided = Buffer.from(parsed.mac.toLowerCase())
  if (expected.length !== provided.length) return null
  return timingSafeEqual(expected, provided)
    ? { ticketId: parsed.ticketId, userId: parsed.userId }
    : null
}

function parseAgentReplyTo(
  address: string | null | undefined
): { ticketId: number; userId: string; mac: string } | null {
  if (!address) return null
  const at = address.lastIndexOf('@')
  const local = at >= 0 ? address.slice(0, at) : address
  const match = local.match(AGENT_ADDRESS)
  if (!match) return null
  const ticketId = Number(match[1])
  if (!Number.isSafeInteger(ticketId)) return null
  return { ticketId, userId: match[2], mac: match[3] }
}

/**
 * MAC for an agent Reply-To: HMAC-SHA256 over "{ticketId}|{userId}|agent",
 * first AGENT_MAC_LENGTH hex characters. The "agent" suffix keeps it from
 * ever equalling a MAC made for another purpose with the same key.
 */
function signAgent(ticketId: number, userId: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${ticketId}|${userId}|agent`)
    .digest('hex')
    .slice(0, AGENT_MAC_LENGTH)
}
