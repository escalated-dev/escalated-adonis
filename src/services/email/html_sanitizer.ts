/*
|--------------------------------------------------------------------------
| HTML sanitizer for inbound mail
|--------------------------------------------------------------------------
|
| Reduces an email's HTML body to ordinary formatting, as escalated-laravel's
| Mail\HtmlSanitizer does. The body is read once, tag by tag, and written out
| again, so only the tags, attributes, style properties and URL schemes listed
| here can appear in the result: every "<" in it starts a tag written here.
| Other tags are removed but their text is kept, except for DROPPED_TAGS.
| The work grows linearly with the body.
|
*/

import { ALLOWED_HTML_TAGS } from '../../types.js'

const TAGS = new Set<string>(ALLOWED_HTML_TAGS)
const VOID_TAGS = new Set(['br', 'hr', 'img'])

/** Their content is not readable text. True: it is text up to the closing tag, whatever it looks like. */
const DROPPED_TAGS = new Map<string, boolean>([
  ['script', true],
  ['style', true],
  ['title', true],
  ['xmp', true],
  ['iframe', true],
  ['noembed', true],
  ['noframes', true],
  ['head', false],
  ['template', false],
  ['noscript', false],
  ['object', false],
  ['applet', false],
  ['svg', false],
  ['math', false],
])

const GLOBAL_ATTRIBUTES = [
  'style',
  'title',
  'dir',
  'lang',
  'align',
  'valign',
  'width',
  'height',
  'bgcolor',
]

const TAG_ATTRIBUTES: Record<string, string[]> = {
  a: ['href'],
  img: ['src', 'alt'],
  table: ['border', 'cellpadding', 'cellspacing'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan'],
  ol: ['start', 'type'],
  ul: ['type'],
  li: ['value'],
}

const LINK_URL = /^(?:https?|mailto|tel):/i
const IMAGE_URL = /^(?:https?:|cid:|data:image\/(?:png|gif|jpe?g|webp);base64,)/i

const STYLE_PROPERTY =
  /^(?:color|background-color|font(?:-(?:family|size|style|weight|variant))?|line-height|letter-spacing|text-(?:align|decoration|indent|transform)|vertical-align|white-space|word-break|word-wrap|overflow-wrap|direction|width|height|max-width|min-width|list-style-type|(?:margin|padding)(?:-(?:top|right|bottom|left))?|border(?:-(?:top|right|bottom|left))?(?:-(?:color|style|width))?|border-(?:collapse|spacing|radius))$/

/** Browsers stop nesting at about this depth too. */
const MAX_DEPTH = 500

/** HTML lets these stay open; writing a closing tag nobody wrote would add empty paragraphs. */
const OPTIONAL_END = new Set(['p', 'li', 'tr', 'td', 'th', 'thead', 'tbody'])
/** Opening one of these ends the open tags listed for it, when their end tags were left out. */
const ENDS: Record<string, string[]> = {
  p: ['p'],
  li: ['li'],
  td: ['td', 'th'],
  th: ['td', 'th'],
  tr: ['tr'],
  thead: ['thead', 'tbody'],
  tbody: ['thead', 'tbody'],
}
const TABLE_PARTS = new Set(['thead', 'tbody', 'tr', 'td', 'th'])

export function sanitizeInboundHtml(source: string): string {
  const html = source.replace(/\0/g, '')
  const open: string[] = []
  /** Dropped tags with no closing tag left, so the body is not searched twice for one. */
  const unclosed = new Set<string>()
  let out = ''
  let offset = 0

  while (offset < html.length) {
    const start = html.indexOf('<', offset)
    if (start === -1) {
      out += text(html.slice(offset))
      break
    }
    out += text(html.slice(offset, start))

    const next = html[start + 1] ?? ''
    if (next === '!' || next === '?' || (next === '/' && !/[a-z]/i.test(html[start + 2] ?? ''))) {
      offset = afterMarkup(html, start)
      continue
    }
    const closing = next === '/'
    if (!closing && !/[a-z]/i.test(next)) {
      out += '&lt;'
      offset = start + 1
      continue
    }

    const tag = readTag(html, start + (closing ? 2 : 1))
    offset = tag.end

    if (closing) {
      out += close(open, tag.name)
      continue
    }

    const rawText = DROPPED_TAGS.get(tag.name)
    if (rawText !== undefined) {
      const end = unclosed.has(tag.name) ? null : afterClosingTag(html, tag.name, offset)
      if (end !== null) offset = end
      else if (rawText) break
      else unclosed.add(tag.name)
      continue
    }

    if (!TAGS.has(tag.name)) continue
    if (!VOID_TAGS.has(tag.name)) {
      endSiblings(open, tag.name)
      if (open.length >= MAX_DEPTH) continue
      open.push(tag.name)
    }
    out += `<${tag.name}${attributes(tag.name, tag.attributes)}>`
  }

  for (const name of open.reverse()) out += OPTIONAL_END.has(name) ? '' : `</${name}>`
  return out
}

/** Entities are left as they are; only what could start a tag is escaped. */
function text(value: string): string {
  return value.replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The position after a comment, declaration or other markup that is not a tag. */
function afterMarkup(html: string, start: number): number {
  if (html.startsWith('<!--', start)) {
    const empty = /^<!---?>/.exec(html.slice(start, start + 6))
    if (empty) return start + empty[0].length
    const end = /--!?>/g
    end.lastIndex = start + 4
    return end.exec(html) ? end.lastIndex : html.length
  }
  const end = html.indexOf('>', start)
  return end === -1 ? html.length : end + 1
}

function afterClosingTag(html: string, name: string, from: number): number | null {
  const closing = new RegExp(`</${name}(?=[\\s/>])[^>]*>?`, 'gi')
  closing.lastIndex = from
  return closing.exec(html) ? closing.lastIndex : null
}

/** Reads a tag from its name on, the way the HTML standard splits attributes. The first of a name counts. */
function readTag(html: string, from: number) {
  const isSpace = (char: string) => /\s/.test(char)
  let at = from
  while (at < html.length && !/[\s/>]/.test(html[at])) at++
  const name = html.slice(from, at).toLowerCase()
  const found = new Map<string, string>()

  while (at < html.length) {
    while (at < html.length && (isSpace(html[at]) || html[at] === '/')) at++
    if (at >= html.length) break
    if (html[at] === '>') return { name, attributes: found, end: at + 1 }

    const nameStart = at++
    while (at < html.length && !/[\s/>=]/.test(html[at])) at++
    const attribute = html.slice(nameStart, at).toLowerCase()
    while (at < html.length && isSpace(html[at])) at++

    let value = ''
    if (html[at] === '=') {
      at++
      while (at < html.length && isSpace(html[at])) at++
      const quote = html[at]
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, at + 1)
        value = html.slice(at + 1, end === -1 ? html.length : end)
        at = end === -1 ? html.length : end + 1
      } else {
        const valueStart = at
        while (at < html.length && !/[\s>]/.test(html[at])) at++
        value = html.slice(valueStart, at)
      }
    }
    if (!found.has(attribute)) found.set(attribute, value)
  }

  // The body ended inside the tag: there is no such tag.
  return { name: '', attributes: found, end: html.length }
}

/** Forgets the sibling that `name` ends, and what is open in it. Browsers do the same, so nothing is written. */
function endSiblings(open: string[], name: string): void {
  const siblings = ENDS[name]
  if (!siblings) return
  for (let at = open.length - 1; at >= 0 && OPTIONAL_END.has(open[at]); at--) {
    if (siblings.includes(open[at])) {
      open.length = at
      return
    }
  }
}

/** Closes the nearest open `name` and what is open inside it, but nothing outside the table cell. */
function close(open: string[], name: string): string {
  const boundary = name === 'table' || TABLE_PARTS.has(name) ? ['table'] : ['table', 'td', 'th']
  let at = open.length - 1
  while (at >= 0 && open[at] !== name && !boundary.includes(open[at])) at--
  if (at < 0 || open[at] !== name) return ''

  const inner = open.splice(at).slice(1).reverse()
  return [...inner.filter((tag) => !OPTIONAL_END.has(tag)), name].map((tag) => `</${tag}>`).join('')
}

function attributes(tag: string, given: Map<string, string>): string {
  let out = ''
  for (const name of [...GLOBAL_ATTRIBUTES, ...(TAG_ATTRIBUTES[tag] ?? [])]) {
    let value: string | null | undefined = given.get(name)
    if (value === undefined) continue
    if (name === 'href') value = url(value, LINK_URL)
    else if (name === 'src') value = url(value, IMAGE_URL)
    else if (name === 'style') value = style(value)
    if (value === null) continue
    out += ` ${name}="${text(value).replace(/"/g, '&quot;')}"`
  }
  return out
}

/** The URL when its scheme, as a browser reads it, is an allowed one. */
function url(value: string, allowed: RegExp): string | null {
  // eslint-disable-next-line no-control-regex
  const plain = decodeEntities(value).replace(/[\x00-\x1F\x7F]/g, '')
  return allowed.test(plain.trim()) ? value.trim() : null
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#(?:x([0-9a-f]+)|([0-9]+));?/gi, (_, hex, decimal) => {
      const code = Number.parseInt(hex ?? decimal, hex ? 16 : 10)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
}

function style(value: string): string | null {
  const kept: string[] = []
  for (const declaration of decodeEntities(value).split(';')) {
    const colon = declaration.indexOf(':')
    if (colon === -1) continue
    const property = declaration.slice(0, colon).trim().toLowerCase()
    const setting = declaration.slice(colon + 1).trim()
    if (
      !STYLE_PROPERTY.test(property) ||
      !/^[\p{L}\p{N}_\s.,#%()"'!+-]+$/u.test(setting) ||
      /url|expression|image|var\s*\(/i.test(setting) ||
      (property.startsWith('margin') && /-|calc/i.test(setting))
    ) {
      continue
    }
    kept.push(`${property}: ${setting}`)
  }
  return kept.length > 0 ? kept.join('; ') : null
}
