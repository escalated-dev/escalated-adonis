import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { stripQuotedHtml, stripQuotedText } from '../../src/services/email/quoted_reply.ts'

/**
 * Cutting quoted history from emailed replies. The fixtures are real Gmail,
 * Outlook and Apple Mail bodies (CRLF kept, see .gitattributes), the same
 * ones escalated-laravel's QuotedReplyTest uses.
 */
function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../fixtures/email-replies/${name}`, import.meta.url)),
    'utf8'
  )
}

describe('quoted reply: plain text', () => {
  const cases: Array<[string, string, string]> = [
    [
      'Gmail, attribution wrapped over two lines',
      'gmail.txt',
      "I've reset the printer queue. Can you try again and let me know?\n\nDana",
    ],
    [
      'Apple Mail on iOS, quoted attribution',
      'apple-ios.txt',
      'Thanks, that fixed it.\n\nSent from my iPhone',
    ],
    ['Apple Mail on macOS', 'apple-macos.txt', "Will do, I'll send the label today."],
    [
      'Outlook, From/Sent block under a rule',
      'outlook.txt',
      'Hi Sam,\n\nThe replacement ships Monday.\n\nRegards,\nDana Agent',
    ],
    [
      'Outlook, Original Message line',
      'outlook-original-message.txt',
      'Approved, go ahead with the refund.',
    ],
  ]

  for (const [name, file, expected] of cases) {
    it(`keeps only the new text: ${name}`, () => {
      assert.equal(stripQuotedText(fixture(file)), expected)
    })
  }

  it('keeps the CRLF line endings in the gmail and outlook fixtures', () => {
    assert.match(fixture('gmail.txt'), /\r\n/)
    assert.match(fixture('outlook.txt'), /\r\n/)
  })

  it('cuts at the marker line alone, in any language and quoted', () => {
    assert.equal(
      stripQuotedText('Sounds good.\n\n##- Reply above this line -##\nOld text'),
      'Sounds good.'
    )
    assert.equal(stripQuotedText('Ja.\n> ##- Oberhalb dieser Zeile antworten -##\n> Alt'), 'Ja.')
  })

  it('leaves a body without quoted history unchanged', () => {
    const body = 'Line one\n\nOn second thought, keep it open.\nThanks'
    assert.equal(stripQuotedText(body), body)
  })

  it('keeps the whole body when nothing is above the quote, unless told not to', () => {
    const body =
      'On Tue, Dec 9, 2026 at 10:15 AM Acme <a@b.c> wrote:\n> old\n\nMy answer below the quote.'
    assert.equal(stripQuotedText(body), body)
    assert.equal(stripQuotedText(body, false), '')
  })

  it('recognises translated attributions and headers', () => {
    assert.equal(
      stripQuotedText('Merci.\n\nLe mar. 9 déc. 2026 à 10:15, Acme <a@b.c> a écrit :\n> ancien'),
      'Merci.'
    )
    assert.equal(
      stripQuotedText('Merci.\n\nDe : Acme\nEnvoyé : mardi\nObjet : x\n\nancien'),
      'Merci.'
    )
  })
})

describe('quoted reply: HTML', () => {
  const cases: Array<[string, string, string[], string[]]> = [
    [
      'Gmail',
      'gmail.html',
      ['<b>Can you try again</b>', 'Dana'],
      ['gmail_quote', 'wrote:', 'Reply above this line', 'still smoking'],
    ],
    [
      'Outlook',
      'outlook.html',
      ['<i>Monday</i>', 'Dana'],
      ['From:', 'divRplyFwdMsg', 'Reply above this line', 'ESC-00042'],
    ],
    [
      'Apple Mail',
      'apple.html',
      ['<u>fixed</u>', 'Sent from my iPhone'],
      ['wrote:', 'blockquote', 'Reply above this line'],
    ],
  ]

  for (const [name, file, kept, removed] of cases) {
    it(`keeps the formatting above the cut: ${name}`, () => {
      const html = stripQuotedHtml(fixture(file))
      for (const fragment of kept) assert.ok(html.includes(fragment), `keeps ${fragment}: ${html}`)
      for (const fragment of removed) {
        assert.ok(!html.includes(fragment), `removes ${fragment}: ${html}`)
      }
    })
  }

  it('closes the elements still open at the cut', () => {
    assert.equal(
      stripQuotedHtml('<div><p>New text</p><div class="gmail_quote">old</div></div>'),
      '<div><p>New text</p></div>'
    )
  })

  it('cuts at text that starts a quote, outside any container', () => {
    assert.equal(
      stripQuotedHtml('<p>Done.</p><p>##- Reply above this line -##</p><p>old</p>'),
      '<p>Done.</p><p></p>'
    )
  })

  it('leaves HTML without quoted history unchanged', () => {
    const html = '<p>Hello <b>there</b></p>'
    assert.equal(stripQuotedHtml(html), html)
  })

  it('ignores quote-like text inside a style element', () => {
    const html = '<style>/* On x wrote: */</style><p>Hi</p>'
    assert.equal(stripQuotedHtml(html), html)
  })

  it('keeps the whole body when nothing is above the quote, unless told not to', () => {
    const html = '<blockquote type="cite">old</blockquote><p>below</p>'
    assert.equal(stripQuotedHtml(html), html)
    assert.equal(stripQuotedHtml(html, false), '')
  })
})
