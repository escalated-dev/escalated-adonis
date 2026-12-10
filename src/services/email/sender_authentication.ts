/*
|--------------------------------------------------------------------------
| Sender authentication
|--------------------------------------------------------------------------
|
| Sender-authentication results for an inbound message, and the rule an
| agent's emailed reply must pass. Port of escalated-laravel's
| Mail/SenderAuthentication.
|
| The inbound webhook fills `InboundMessage.authentication` with what these
| helpers build. Which results count (`evaluateSenderAuthentication`): SES
| receipt verdicts always (once the SNS signature is checked, see
| src/support/sns_signature.ts); an Authentication-Results header only when
| its authserv-id is on the configured trusted list, so with no list set
| header results never pass.
|
| The rule: DMARC passes, or SPF and DKIM both pass for domains aligned with
| the From domain. "Aligned" here is the From domain itself or a subdomain
| of it, which is how DMARC's relaxed mode treats the common case without
| needing the public suffix list.
|
| No imports, so the rules can be unit tested alone.
|
*/

export const SOURCE_SES = 'ses'
export const SOURCE_HEADER = 'authentication-results'

export interface SenderAuthenticationResult {
  source: typeof SOURCE_SES | typeof SOURCE_HEADER
  /** The name at the start of an Authentication-Results header (header source only). */
  authservId: string | null
  /** pass, fail, softfail, neutral, none, ... */
  spf: string | null
  /** The smtp.mailfrom (or smtp.helo) domain SPF checked. */
  spfDomain: string | null
  dkim: string | null
  /** The d= domains of the signatures that passed. */
  dkimDomains: string[]
  dmarc: string | null
  /** header.from of the DMARC result. */
  dmarcDomain: string | null
}

/** The sender is proven for the From domain. */
export const RESULT_PASS = 'pass'
/** The results are trusted but do not prove the sender, or are missing. */
export const RESULT_FAIL = 'fail'
/**
 * Header results (Postmark, Mailgun) with no trusted authserv-id configured:
 * nothing says which Authentication-Results header our own side wrote, so
 * none is trusted.
 */
export const RESULT_NOT_CONFIGURED = 'not_configured'

export type SenderAuthenticationVerdict =
  typeof RESULT_PASS | typeof RESULT_FAIL | typeof RESULT_NOT_CONFIGURED

/**
 * Parse one Authentication-Results header value (RFC 8601).
 *
 * Only pass the first such header on the message: the receiving MTA adds its
 * own at the top, and anything below it came with the message and could have
 * been written by the sender. Even the first one is only trusted once its
 * authserv-id is configured (see evaluateSenderAuthentication), because not
 * every provider adds a header of its own.
 */
export function fromAuthenticationResults(
  header: string | null | undefined
): SenderAuthenticationResult | null {
  if (header === null || header === undefined || header.trim() === '') return null

  const parts = stripComments(header)
    .split(';')
    .map((part) => part.trim())
  const authservId = (parts.shift() ?? '').split(/\s+/)[0].toLowerCase()

  const result: SenderAuthenticationResult = {
    source: SOURCE_HEADER,
    authservId: authservId !== '' ? authservId : null,
    spf: null,
    spfDomain: null,
    dkim: null,
    dkimDomains: [],
    dmarc: null,
    dmarcDomain: null,
  }

  for (const part of parts) {
    const match = part.match(/^([a-z0-9_-]+)\s*=\s*([a-z0-9_-]+)([\s\S]*)$/i)
    if (!match) continue
    const method = match[1].toLowerCase()
    const value = match[2].toLowerCase()
    const props = properties(match[3])

    if (method === 'spf' && result.spf === null) {
      result.spf = value
      result.spfDomain = domainOf(props['smtp.mailfrom'] ?? props['smtp.helo'] ?? null)
    } else if (method === 'dkim') {
      // A message can carry several signatures; any one that passes counts,
      // and its domain is what alignment checks.
      if (value === 'pass') {
        const domain = domainOf(props['header.d'] ?? props['header.i'] ?? null)
        if (domain !== null && !result.dkimDomains.includes(domain)) {
          result.dkimDomains.push(domain)
        }
        result.dkim = 'pass'
      } else if (result.dkim === null) {
        result.dkim = value
      }
    } else if (method === 'dmarc' && result.dmarc === null) {
      result.dmarc = value
      result.dmarcDomain = domainOf(props['header.from'] ?? null)
    }
  }

  return result
}

/**
 * Build results from an SES receipt (`receipt.spfVerdict.status` and so on).
 *
 * SES reports verdicts without domains. The SPF domain is taken from the
 * envelope sender (`mail.source`). A DKIM domain is recorded only when the
 * message carries exactly one DKIM-Signature, so the passing signature is
 * known to be that one. Null when the receipt has no verdict at all.
 */
export function fromSesReceipt(
  receipt: unknown,
  envelopeFrom: string | null | undefined,
  dkimSignatures: string[] = []
): SenderAuthenticationResult | null {
  const record = receipt && typeof receipt === 'object' ? (receipt as Record<string, any>) : {}
  const status = (key: string): string | null => {
    const value = record[key]?.status
    return typeof value === 'string' ? value.toLowerCase() : null
  }

  const spf = status('spfVerdict')
  const dkim = status('dkimVerdict')
  const dmarc = status('dmarcVerdict')
  if (spf === null && dkim === null && dmarc === null) return null

  const dkimDomains: string[] = []
  if (dkim === 'pass' && dkimSignatures.length === 1) {
    const match = String(dkimSignatures[0]).match(/(?:^|;)\s*d\s*=\s*([^;\s]+)/i)
    if (match) dkimDomains.push(match[1].replace(/\.+$/, '').toLowerCase())
  }

  return {
    source: SOURCE_SES,
    authservId: null,
    spf,
    spfDomain: domainOf(envelopeFrom),
    dkim,
    dkimDomains,
    dmarc,
    dmarcDomain: null,
  }
}

/**
 * Find the first Authentication-Results header in an ordered list of
 * [name, value] pairs (top of the message first) and parse it.
 */
export function fromOrderedHeaders(
  orderedHeaders: Iterable<[string, string]>
): SenderAuthenticationResult | null {
  for (const [name, value] of orderedHeaders) {
    if (String(name).trim().toLowerCase() === 'authentication-results') {
      return fromAuthenticationResults(String(value))
    }
  }
  return null
}

/**
 * Judge the sender of a message.
 *
 * SES receipt verdicts are used as they are. An Authentication-Results
 * header is only trusted when `trustedAuthservIds` names its authserv-id: a
 * provider that adds no header of its own would otherwise pass on a header
 * the sender wrote. With the list empty, header results (and missing
 * results) give RESULT_NOT_CONFIGURED. Never fall back to trusting the
 * first header when the list is empty.
 *
 * Passing means DMARC passed (for the From domain, when the result names
 * one), or SPF and DKIM both passed with domains aligned to the From domain.
 *
 * @param trustedAuthservIds Lower-cased.
 */
export function evaluateSenderAuthentication(
  authentication: SenderAuthenticationResult | null | undefined,
  fromDomain: string,
  trustedAuthservIds: string[] = []
): SenderAuthenticationVerdict {
  if (authentication?.source !== SOURCE_SES) {
    if (trustedAuthservIds.length === 0) return RESULT_NOT_CONFIGURED
    if (
      !authentication ||
      !trustedAuthservIds.includes((authentication.authservId ?? '').toLowerCase())
    ) {
      return RESULT_FAIL
    }
  }

  return resultsPass(authentication, fromDomain) ? RESULT_PASS : RESULT_FAIL
}

/** Shorthand for evaluateSenderAuthentication(...) === RESULT_PASS. */
export function senderAuthenticationPasses(
  authentication: SenderAuthenticationResult | null | undefined,
  fromDomain: string,
  trustedAuthservIds: string[] = []
): boolean {
  return (
    evaluateSenderAuthentication(authentication, fromDomain, trustedAuthservIds) === RESULT_PASS
  )
}

function resultsPass(authentication: SenderAuthenticationResult, fromDomain: string): boolean {
  const from = fromDomain.trim().toLowerCase()
  if (from === '') return false

  if (authentication.dmarc === 'pass') {
    return authentication.dmarcDomain === null || aligned(authentication.dmarcDomain, from)
  }

  if (authentication.spf !== 'pass' || authentication.dkim !== 'pass') return false
  if (authentication.spfDomain === null || !aligned(authentication.spfDomain, from)) return false

  return authentication.dkimDomains.some((domain) => aligned(domain, from))
}

/** The authenticated domain is the From domain or a subdomain of it. */
export function aligned(authenticatedDomain: string, fromDomain: string): boolean {
  const authenticated = authenticatedDomain.trim().replace(/\.+$/, '').toLowerCase()
  const from = fromDomain.trim().replace(/\.+$/, '').toLowerCase()
  return (
    authenticated !== '' &&
    from !== '' &&
    (authenticated === from || authenticated.endsWith(`.${from}`))
  )
}

/** The domain part of an address, `@domain`, or a bare domain. */
export function domainOf(value: string | null | undefined): string | null {
  const trimmed = String(value ?? '')
    .trim()
    .replace(/^["<>\s]+|["<>\s]+$/g, '')
  if (trimmed === '') return null
  const at = trimmed.lastIndexOf('@')
  const domain = (at >= 0 ? trimmed.slice(at + 1) : trimmed).replace(/\.+$/, '').toLowerCase()
  return domain !== '' ? domain : null
}

/** property => value, e.g. header.d => example.com (first occurrence wins). */
function properties(text: string): Record<string, string> {
  const found: Record<string, string> = {}
  const pattern = /([a-z]+\.[a-z0-9_-]+)\s*=\s*("[^"]*"|[^\s;]+)/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const key = match[1].toLowerCase()
    if (!(key in found)) found[key] = match[2].replace(/^"|"$/g, '')
  }
  return found
}

/** Remove RFC 5322 comments, e.g. "(sender IP is 192.0.2.1)". */
function stripComments(value: string): string {
  let out = ''
  let depth = 0
  let quoted = false
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (char === '\\' && i + 1 < value.length) {
      if (depth === 0) out += char + value[i + 1]
      i++
      continue
    }
    if (char === '"' && depth === 0) {
      quoted = !quoted
    } else if (!quoted && char === '(') {
      depth++
      continue
    } else if (!quoted && char === ')' && depth > 0) {
      depth--
      continue
    }
    if (depth === 0) out += char
  }
  return out
}
