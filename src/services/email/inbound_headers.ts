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

/** The first address in a header value such as `Dana <dana@example.com>`, or ''. */
export function firstAddress(value: string | null | undefined): string {
  const text = String(value ?? '')
  const angled = text.match(/<([^<>\s]+@[^<>\s]+)>/)
  if (angled) return angled[1]
  return addressesIn(text)[0] ?? ''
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
 * is what DMARC checks and what a person sees.
 */
export function fromHeaderAddress(message: InboundMessage): string {
  const header = headerValue(message.rawHeaders, 'From')
  const address = header !== null ? firstAddress(header.split('\n')[0]) : ''
  return address !== '' ? address : String(message.fromEmail ?? '').trim()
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
