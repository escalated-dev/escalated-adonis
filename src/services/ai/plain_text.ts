/*
|--------------------------------------------------------------------------
| HTML to plain text, for AI assist prompts
|--------------------------------------------------------------------------
|
| Block ends become line breaks, tags go, entities are decoded and runs of
| blank lines collapse, as escalated-laravel's TicketContext::plain() does.
|
*/

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
}

function fromCodePoint(code: number, original: string): string {
  try {
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : original
  } catch {
    return original
  }
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X'
      return fromCodePoint(Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10), match)
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match
  })
}

/** Removes HTML tags, comments, and the content of script and style elements. */
export function stripTags(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?[a-z!][^>]*>/gi, '')
}

export function plainText(html: string | null | undefined): string {
  let text = String(html ?? '')
  text = text.replace(/<\s*br\s*\/?>/gi, '\n')
  text = text.replace(/<\/\s*(p|div|li|h[1-6]|blockquote|tr)\s*>/gi, '\n')
  text = decodeEntities(stripTags(text))
  text = text.replace(/[ \t]+/gu, ' ')
  text = text.replace(/ *\n */gu, '\n')
  text = text.replace(/\n{3,}/gu, '\n\n')
  return text.trim()
}

/** At most `limit` characters, then `end` when cut (Laravel's Str::limit). */
export function limitText(text: string, limit: number, end = '...'): string {
  const chars = [...text]
  return chars.length <= limit ? text : chars.slice(0, limit).join('').trimEnd() + end
}
