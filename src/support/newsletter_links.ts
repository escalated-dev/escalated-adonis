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
import app from '@adonisjs/core/services/app'

/** The host app key: APP_KEY, ESCALATED_APP_KEY, or `appKey` in config/app.ts. Null without one. */
function appKey(): string | null {
  const configured = app?.config?.get<any>('app.appKey', null)
  const key =
    process.env.APP_KEY ||
    process.env.ESCALATED_APP_KEY ||
    (typeof configured?.release === 'function' ? configured.release() : configured)
  return typeof key === 'string' && key !== '' ? key : null
}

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
  for (const [found] of html.matchAll(/https?:\/\/[^\s<>"'()[\]{}`]+/gi)) {
    const url = plain(found)
    // Text such as "See https://example.com/a." ends with punctuation.
    if (url === wanted || url.replace(/[.,;:!?]+$/, '') === wanted) return true
  }
  return false
}
