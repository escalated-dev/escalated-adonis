/*
|--------------------------------------------------------------------------
| Newsletter click links
|--------------------------------------------------------------------------
|
| A tracked link carries its target in `u`, signed in `s` with the
| application key, so the click route only redirects where a newsletter
| points. A link without a valid signature (sent before links were signed, or
| before the key was changed) still works when its target occurs in that
| delivery's newsletter.
|
*/

import { createHmac, timingSafeEqual } from 'node:crypto'
import { appKey } from './app_key.js'

/** The signature for a tracked link, or null when the application has no key. */
export function clickSignature(token: string, target: string): string | null {
  const key = appKey()
  if (key === null) return null
  return createHmac('sha256', key)
    .update(`newsletter-click|${token}|${target}`)
    .digest('hex')
    .slice(0, 32)
}

export function hasClickSignature(token: string, target: string, signature: string): boolean {
  const expected = clickSignature(token, target)
  if (expected === null) return false
  const given = Buffer.from(signature)
  return given.length === expected.length && timingSafeEqual(given, Buffer.from(expected))
}

/** Whether the target is one of the http(s) URLs written in the rendered newsletter. */
export function occursIn(html: string, target: string): boolean {
  const plain = (url: string) => url.replace(/&amp;/g, '&')
  const wanted = plain(target)
  for (const [, , href] of html.matchAll(/\bhref=(["'])(.*?)\1/gi)) {
    if (plain(href) === wanted) return true
  }
  // In text, a URL ends at white space, or before punctuation and brackets,
  // which can also be part of it.
  // An escaped `<url>` is a Markdown autolink.
  const prose = html.replace(/&(?:lt|gt|quot|#0?39);/g, ' ')
  // Markdown links can follow each other without a space.
  for (const [, url] of prose.matchAll(/\]\(\s*(https?:(?:[^\s()<>]|\([^\s()<>]*\))+)/gi)) {
    if (plain(url) === wanted) return true
  }
  for (const [written] of prose.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const text = plain(written)
    if (text.startsWith(wanted) && /^[)\]}.,;:!?*_`]*$/.test(text.slice(wanted.length))) return true
    if (text.split(/[()[\]{}`]/)[0].replace(/[.,;:!?]+$/, '') === wanted) return true
  }
  return false
}
