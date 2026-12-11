/*
|--------------------------------------------------------------------------
| Quoted reply history
|--------------------------------------------------------------------------
|
| Cuts the quoted history off an emailed reply, so only the new text is
| saved on the ticket. Port of escalated-laravel's Mail/QuotedReply.
|
| The cut is made at the earliest of:
|
|  1. the marker line every ticket email carries while agent replies or
|     requester stripping are on: "##- Reply above this line -##" (any line
|     between "##-" and "-##" counts, so a translated marker works too);
|  2. a "-----Original Message-----" line (Outlook desktop, Lotus);
|  3. an "On <date>, <name> wrote:" line (Gmail, Apple Mail, Thunderbird),
|     also when a client wraps it over two or three lines or quotes it
|     with ">";
|  4. an Outlook header block: a "From:" line followed within four lines by
|     "Sent:" or "Date:", together with the "____" rule above it.
|
| Lines 2 to 4 are also matched in German, French, Spanish, Dutch and
| Italian. Text above the cut is kept as written. If nothing is left above
| the cut (someone replied below the quote), the body is kept whole by
| default rather than losing what they wrote; agent replies pass
| `keepWholeIfEmpty: false`, so such a reply comes back empty and is
| rejected instead of posting the quoted notification back to the customer.
|
| HTML bodies are cut at the first quote container Gmail, Apple Mail or
| Outlook writes (gmail_quote, blockquote type=cite, divRplyFwdMsg /
| appendonsend, the Outlook border-top header div) or the first text
| matching lines 1 to 3. The markup above the cut keeps its formatting, and
| the elements still open at the cut are closed.
|
| No imports beyond the language, so the rules can be unit tested alone.
|
*/

/** A marker line, possibly quoted with ">" by the replying client. */
export const MARKER_PATTERN = /^[\s>\uFEFF\u200B]*##-.*-##\s*$/u

const ORIGINAL_MESSAGE_PATTERN =
  /^[\s>]*-{2,}\s*(Original Message|Ursprüngliche Nachricht|Message d'origine|Mensaje original|Oorspronkelijk bericht|Messaggio originale)\s*-{2,}\s*$/iu

/** A complete attribution line ending in "wrote:" (or a translation). */
const WROTE_PATTERN =
  /^[\s>]*(On|Am|Le|El|Op|Il)\s.+(wrote|schrieb|a écrit|escribió|schreef|ha scritto)\s*:\s*$/iu

const WROTE_START_PATTERN = /^[\s>]*(On|Am|Le|El|Op|Il)\s.+/iu

const WROTE_END_PATTERN = /(wrote|schrieb|a écrit|escribió|schreef|ha scritto)\s*:\s*$/iu

const HEADER_FROM_PATTERN = /^[\s>]*\*?(From|Von|De|Van|Da)\s*:\*?\s*\S/iu

const HEADER_SENT_PATTERN =
  /^[\s>]*\*?(Sent|Date|Gesendet|Datum|Envoyé|Enviado|Fecha|Verzonden|Inviato|Data)\s*:\*?\s*\S/iu

const RULE_PATTERN = /^[\s>]*_{8,}\s*$/

function lines(text: string): string[] {
  return text.split(/\r\n|\r|\n/)
}

/** The marker line put at the top of ticket email, around the given words. */
export function markerLine(words: string): string {
  return `##- ${words} -##`
}

/** Cut quoted history from a plain-text body. */
export function stripQuotedText(text: string, keepWholeIfEmpty = true): string {
  const all = lines(text)
  const cut = cutLine(all)
  if (cut === null) return text

  const kept = all.slice(0, cut).join('\n').trimEnd()
  if (kept.trim() === '') return keepWholeIfEmpty ? text : ''
  return kept
}

/** Index of the first line of quoted history, or null. */
function cutLine(all: string[]): number | null {
  for (let i = 0; i < all.length; i++) {
    const line = all[i]

    if (MARKER_PATTERN.test(line) || ORIGINAL_MESSAGE_PATTERN.test(line)) {
      return includeRuleAbove(all, i)
    }

    if (WROTE_PATTERN.test(line)) return i

    // Gmail wraps a long attribution: "On ..., Name <" / "address> wrote:".
    if (WROTE_START_PATTERN.test(line)) {
      for (let j = i + 1; j <= Math.min(i + 2, all.length - 1); j++) {
        if (all[j].trim() === '') break
        if (WROTE_END_PATTERN.test(all[j])) return i
      }
    }

    if (HEADER_FROM_PATTERN.test(line)) {
      for (let j = i + 1; j <= Math.min(i + 4, all.length - 1); j++) {
        if (HEADER_SENT_PATTERN.test(all[j])) return includeRuleAbove(all, i)
      }
    }
  }
  return null
}

/** Move a cut up to an Outlook "________" rule just above it, skipping blank lines. */
function includeRuleAbove(all: string[], index: number): number {
  for (let k = index - 1; k >= 0; k--) {
    if (all[k].trim() === '') continue
    return RULE_PATTERN.test(all[k]) ? k : index
  }
  return index
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/** Elements whose content is raw text, never markup or reply text. */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'title', 'textarea'])

const ENTITIES: Record<string, string> = {
  nbsp: '\u00a0',
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
}

/** Decode the entities mail clients write into text. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] === '#') {
      const code =
        name[1] === 'x' || name[1] === 'X'
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : entity
    }
    return ENTITIES[name.toLowerCase()] ?? entity
  })
}

/** The visible text of an HTML fragment (tags removed, entities decoded). */
export function htmlText(html: string): string {
  return decodeEntities(html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]*>/g, ''))
}

interface Attributes {
  [name: string]: string
}

function attributes(source: string): Attributes {
  const found: Attributes = {}
  const pattern = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const name = match[1].toLowerCase()
    if (!(name in found)) found[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return found
}

function isQuoteContainer(tag: string, attrs: Attributes): boolean {
  const classes = ` ${(attrs.class ?? '').toLowerCase().split(/\s+/).join(' ')} `
  const id = (attrs.id ?? '').toLowerCase()
  const style = (attrs.style ?? '').toLowerCase().replace(/\s+/g, '')

  return (
    classes.includes(' gmail_quote ') || // Gmail
    (tag === 'blockquote' && (attrs.type ?? '').toLowerCase() === 'cite') || // Apple Mail, Thunderbird
    classes.includes(' moz-cite-prefix ') || // Thunderbird attribution
    id === 'divrplyfwdmsg' || // Outlook on the web / new Outlook
    id === 'appendonsend' ||
    classes.includes(' outlookmessageheader ') ||
    (tag === 'div' && style.includes('border:none;border-top:solid')) // Outlook desktop header block
  )
}

function textStartsQuote(text: string): boolean {
  return lines(decodeEntities(text)).some(
    (line) =>
      MARKER_PATTERN.test(line) || ORIGINAL_MESSAGE_PATTERN.test(line) || WROTE_PATTERN.test(line)
  )
}

/**
 * Cut quoted history from an HTML body: everything from the first quote
 * container (or text that starts a quote) to the end is removed, and the
 * elements still open there are closed. A full document is cut inside its
 * `<body>`, and the result is the body's content.
 */
export function stripQuotedHtml(html: string, keepWholeIfEmpty = true): string {
  if (html.trim() === '') return html

  let start = 0
  let end = html.length
  const body = /<body(?:\s[^>]*)?>/i.exec(html)
  if (body) {
    start = body.index + body[0].length
    const close = html.toLowerCase().lastIndexOf('</body')
    if (close >= start) end = close
  }

  const tokens = /<!--[\s\S]*?(?:-->|$)|<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g
  tokens.lastIndex = start
  const open: string[] = []
  let position = start
  let cut: number | null = null

  while (position < end) {
    tokens.lastIndex = position
    const match = tokens.exec(html)
    const tokenStart = match && match.index < end ? match.index : end

    // Text between the previous token and this one.
    if (tokenStart > position && textStartsQuote(html.slice(position, tokenStart))) {
      cut = position
      break
    }
    if (!match || match.index >= end) break

    const [token, rawName, rawAttributes] = match
    position = match.index + token.length
    if (!rawName) continue // a comment

    const tag = rawName.toLowerCase()
    if (token[1] === '/') {
      const at = open.lastIndexOf(tag)
      if (at >= 0) open.length = at
      continue
    }

    if (isQuoteContainer(tag, attributes(rawAttributes ?? ''))) {
      cut = match.index
      break
    }

    if (RAW_TEXT_ELEMENTS.has(tag)) {
      const closing = new RegExp(`</${tag}\\s*>`, 'ig')
      closing.lastIndex = position
      const closed = closing.exec(html)
      position = closed ? closed.index + closed[0].length : end
      continue
    }

    if (!VOID_ELEMENTS.has(tag) && !/\/\s*$/.test(rawAttributes ?? '')) open.push(tag)
  }

  if (cut === null) return html

  const kept = (
    html.slice(start, cut) +
    open
      .reverse()
      .map((tag) => `</${tag}>`)
      .join('')
  ).trimEnd()

  if (htmlText(kept).trim() === '') return keepWholeIfEmpty ? html : ''
  return kept
}
