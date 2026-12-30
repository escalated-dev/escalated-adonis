import type { InboundMessage } from '../../types.js'

/*
|--------------------------------------------------------------------------
| Inbound message headers
|--------------------------------------------------------------------------
|
| Helpers over `InboundMessage.rawHeaders`, which each provider parser fills
| from the headers the provider passes on (Mailgun `message-headers`,
| Postmark `Headers`, SES `mail.headers`). A header that appears more than
| once keeps every value, one per line, in message order.
|
| No runtime imports, so these can be unit tested alone.
|
*/

/** Headers from an ordered list of [name, value] pairs, repeated names joined by new lines. */
export function headersFromPairs(pairs: Iterable<[string, string]>): Record<string, string> {
  const headers: Record<string, string> = {}
  const names: Record<string, string> = {}
  for (const [rawName, rawValue] of pairs) {
    const name = String(rawName).trim()
    if (name === '') continue
    const value = String(rawValue ?? '')
    const key = name.toLowerCase()
    const existing = names[key]
    if (existing === undefined) {
      names[key] = name
      headers[name] = value
    } else {
      headers[existing] = `${headers[existing]}\n${value}`
    }
  }
  return headers
}

/** A header's value (every occurrence, one per line), matched ignoring case. */
export function headerValue(
  headers: Record<string, string> | undefined | null,
  name: string
): string | null {
  if (!headers) return null
  const wanted = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return typeof value === 'string' ? value : String(value)
  }
  return null
}

const ADDRESS = /[^\s<>,;:"'()]+@[^\s<>,;:"'()]+/g

/** Every address written in a header value, in order. */
export function addressesIn(value: string | null | undefined): string[] {
  return String(value ?? '').match(ADDRESS) ?? []
}

/** The first address in a header value such as `Dana <dana@example.com>`, or ''. For a sender, see senderAddress(). */
export function firstAddress(value: string | null | undefined): string {
  const text = String(value ?? '')
  const angled = text.match(/<([^<>\s]+@[^<>\s]+)>/)
  if (angled) return angled[1]
  return addressesIn(text)[0] ?? ''
}

/** Exactly one address, its local part quoted or not. */
const ONE_ADDRESS = /^(?:"(?:[^"\\\p{Cc}]|\\\P{Cc})*"|[^\s"<>()@,;:\\]+)@[^\s"<>()@,;:\\]+$/u

/**
 * The one sender named by a From header, or '' when it names several or none,
 * so nobody is taken for the sender. Text in a quoted display name or a
 * comment is never an address. A quote, comment or angle bracket that is never
 * closed is ordinary text. Follows escalated-laravel's AddressParser.
 */
export function senderAddress(value: string): string {
  const mailboxes: string[] = []
  const unclosed = new Set<string>()
  const address = (text: string) => (ONE_ADDRESS.test(text.trim()) ? text.trim() : '')
  let bare = ''
  let angles: string[] = []
  // Whether `bare` has an @ outside quotes.
  let at = false

  for (let i = 0; i <= value.length; i++) {
    const char = i < value.length ? value[i] : ','

    if (char === ',' || char === ';') {
      const found =
        angles.length === 0
          ? address(bare)
          : angles.length === 1 && !bare.includes('@')
            ? address(withoutComments(angles[0]))
            : ''
      if (angles.length > 0 || found !== '' || at) mailboxes.push(found)
      bare = ''
      angles = []
      at = false
      continue
    }

    if ('"(<'.includes(char) && !unclosed.has(char)) {
      const end = closingIndex(value, i)
      if (end === -1) {
        unclosed.add(char)
      } else {
        if (char === '"') bare += value.slice(i, end + 1)
        // A comment counts as a space, so it cannot join two parts to an address.
        else if (char === '(') bare += ' '
        else if (char === '<') {
          angles.push(value.slice(i + 1, end))
          // From here on, `bare` is what follows the brackets.
          bare = ''
          at = false
        }
        i = end
        continue
      }
    }

    // "Team: a@example.com;" names a group first.
    if (char === ':' && !at) {
      bare = ''
    } else {
      bare += char
      at ||= char === '@'
    }
  }

  return mailboxes.length === 1 ? mailboxes[0] : ''
}

/** The text with a space for each comment outside quotes. */
function withoutComments(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const end = text[i] === '"' || text[i] === '(' ? closingIndex(text, i) : -1
    if (end === -1) {
      out += text[i]
    } else {
      out += text[i] === '(' ? ' ' : text.slice(i, end + 1)
      i = end
    }
  }
  return out
}

/** Where the quote, comment or bracket opened at `start` closes, or -1. */
function closingIndex(value: string, start: number): number {
  const open = value[start]
  let depth = 1
  let quoted = false
  for (let i = start + 1; i < value.length; i++) {
    const char = value[i]
    if (char === '\\' && (open !== '<' || quoted)) {
      i++
    } else if (open === '"') {
      if (char === '"') return i
    } else if (open === '(') {
      if (char === '(') depth++
      else if (char === ')' && --depth === 0) return i
    } else if (char === '"') {
      quoted = !quoted
    } else if (char === '>' && !quoted) {
      return i
    }
  }
  return -1
}

/**
 * Every address this message was delivered to, as far as we can tell: the
 * provider's recipient (`toEmail`), then the To, Delivered-To and
 * X-Original-To headers, in that order, without duplicates (compared
 * ignoring case; the first spelling is kept, since a user id in the address
 * may be case-sensitive).
 */
export function recipientAddresses(message: InboundMessage): string[] {
  const values: string[] = [message.toEmail ?? '']
  for (const [name, value] of Object.entries(message.rawHeaders ?? {})) {
    if (['to', 'delivered-to', 'x-original-to'].includes(name.toLowerCase())) {
      values.push(String(value ?? ''))
    }
  }

  const seen = new Map<string, string>()
  for (const value of values) {
    for (const address of addressesIn(value)) {
      const key = address.toLowerCase()
      if (!seen.has(key)) seen.set(key, address)
    }
  }
  return [...seen.values()]
}

/**
 * The address in the message's From header, else `fromEmail`. Some parsers
 * fill `fromEmail` from the envelope sender (Mailgun's `sender`, SES's
 * `mail.source`), which forwarders and mailing lists rewrite; the From header
 * is what DMARC checks and what a person sees. '' when the From header does
 * not name exactly one sender.
 */
export function fromHeaderAddress(message: InboundMessage): string {
  const header = headerValue(message.rawHeaders, 'From')
  if (header === null || header.trim() === '') return String(message.fromEmail ?? '').trim()
  // A repeated From header has its values on lines of their own; a line that
  // starts with white space continues the one before it.
  const values = header.trim().split(/\r?\n(?![ \t])/)
  return values.length === 1 ? senderAddress(values[0]) : ''
}

/** The domain of an address, lower-cased, or ''. */
export function domainOfAddress(address: string): string {
  const at = address.lastIndexOf('@')
  return at < 0
    ? ''
    : address
        .slice(at + 1)
        .trim()
        .toLowerCase()
}

/**
 * Whether the message is an automatic reply (out of office, vacation
 * responder): Auto-Submitted other than "no" (RFC 3834), Precedence bulk,
 * junk or auto_reply, or an X-Autoreply / X-Autorespond header.
 */
export function isAutoReply(message: InboundMessage): boolean {
  const header = (name: string) =>
    (headerValue(message.rawHeaders, name) ?? '').split('\n')[0].trim().toLowerCase()

  const autoSubmitted = header('auto-submitted').split(';')[0].trim()
  if (autoSubmitted !== '' && autoSubmitted !== 'no') return true
  if (['bulk', 'junk', 'auto_reply'].includes(header('precedence'))) return true
  return header('x-autoreply') !== '' || header('x-autorespond') !== ''
}
