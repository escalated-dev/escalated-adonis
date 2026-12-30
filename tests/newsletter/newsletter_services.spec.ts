import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'
import NewsletterRenderer from '../../src/services/newsletter/newsletter_renderer.js'
import { occursIn } from '../../src/support/newsletter_links.js'
import {
  assertEmail,
  assertOneOf,
  decodeTrackedUrl,
  discoverNewsletterThemes,
  NewsletterValidationError,
  optionalString,
  requiredString,
} from '../../src/support/newsletter_http.js'

function deliveryShape(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    newsletterId: 1,
    contactId: 1,
    emailAtSend: 'maria@example.com',
    status: 'sent',
    trackingToken: 'tok-abc123',
    sentAt: null,
    openedAt: null,
    lastClickedAt: null,
    clicksCount: 0,
    bounceReason: null,
    failureReason: null,
    attemptCount: 0,
    claimedAt: null,
    isTest: false,
    newsletter: {
      id: 1,
      subject: 'Hello',
      fromEmail: 'hi@example.com',
      fromName: null,
      replyTo: null,
      bodyMarkdown: 'Hi {{ contact.first_name }}!',
      theme: 'default',
      template: null,
    },
    contact: { id: 1, email: 'maria@example.com', name: 'Maria Lopez', metadata: {} },
    ...overrides,
  }
}

test.group('NewsletterRenderer', () => {
  test('renders markdown and merge fields', ({ assert }) => {
    const renderer = new NewsletterRenderer({
      baseUrl: 'http://localhost',
      trackingEnabled: true,
      markdownToHtml: (md) => `<h1>${md.replace(/^#\s*/, '')}</h1>`,
    })
    const html = renderer.render(deliveryShape() as any)
    assert.include(html, 'Maria')
    assert.notInclude(html, '{{ contact.first_name }}')
  })

  test('unknown merge fields render empty', ({ assert }) => {
    const renderer = new NewsletterRenderer({
      baseUrl: 'http://localhost',
      trackingEnabled: false,
      markdownToHtml: () => 'Hello {{ contact.does_not_exist }}',
    })
    const html = renderer.render(deliveryShape() as any)
    assert.notInclude(html, '{{')
    assert.include(html, 'Hello')
  })

  test('rewrites links and injects pixel when tracking enabled', ({ assert }) => {
    process.env.APP_KEY ??= 'test-application-key-of-32-chars!'
    const renderer = new NewsletterRenderer({
      baseUrl: 'http://localhost',
      trackingEnabled: true,
      markdownToHtml: () =>
        '<a href="https://example.com">link</a><a href="http://localhost/escalated/n/u/tok">unsub</a>',
    })
    const html = renderer.render(deliveryShape({ trackingToken: 'tok' }) as any)
    assert.include(html, '/escalated/n/c/tok')
    assert.notInclude(html, 'https://example.com')
    assert.include(html, '/escalated/n/o/tok.gif')
  })

  test('leaves links direct when there is no key to sign them with', async ({ assert }) => {
    const { default: app } = await import('@adonisjs/core/services/app')
    const { APP_KEY: key, ESCALATED_APP_KEY: other } = process.env
    const configured = app?.config?.get('app.appKey', undefined)
    delete process.env.APP_KEY
    delete process.env.ESCALATED_APP_KEY
    app?.config?.set('app.appKey', undefined)
    try {
      const html = new NewsletterRenderer({
        markdownToHtml: () => '<a href="https://example.com/page">link</a>',
      }).render(deliveryShape() as any)
      assert.include(html, '<a href="https://example.com/page">')
    } finally {
      if (key !== undefined) process.env.APP_KEY = key
      if (other !== undefined) process.env.ESCALATED_APP_KEY = other
      app?.config?.set('app.appKey', configured)
    }
  })

  test('strips javascript: links instead of proxying', ({ assert }) => {
    const renderer = new NewsletterRenderer({
      baseUrl: 'http://localhost',
      trackingEnabled: true,
      markdownToHtml: () => '<a href="javascript:alert(1)">bad</a>',
    })
    const html = renderer.render(deliveryShape({ trackingToken: 'tok' }) as any)
    assert.notInclude(html, '/escalated/n/c/')
    assert.include(html, 'href="#"')
  })

  test('skips tracking rewrite when disabled', ({ assert }) => {
    const renderer = new NewsletterRenderer({
      baseUrl: 'http://localhost',
      trackingEnabled: false,
      markdownToHtml: () => '<a href="https://example.com">link</a>',
    })
    const html = renderer.render(deliveryShape({ trackingToken: 'tok' }) as any)
    assert.include(html, 'https://example.com')
    assert.notInclude(html, '/escalated/n/o/')
  })
})

test.group('Newsletter HTTP utils', () => {
  test('decodeTrackedUrl accepts url-safe base64', ({ assert }) => {
    const encoded = Buffer.from('https://example.com/path')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    assert.equal(decodeTrackedUrl(encoded), 'https://example.com/path')
  })

  test('rejects non-http(s) decoded URLs', ({ assert }) => {
    const encoded = Buffer.from('javascript:alert(1)')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    assert.throws(() => decodeTrackedUrl(encoded), NewsletterValidationError)
  })

  test('discoverNewsletterThemes includes packaged themes', ({ assert }) => {
    const themes = discoverNewsletterThemes()
    assert.includeMembers(themes, ['default', 'branded'])
  })

  test('validate required email fields', ({ assert }) => {
    assert.equal(assertEmail('a@example.com', 'from_email', true), 'a@example.com')
    assert.throws(() => assertEmail('not-an-email', 'from_email', true))
  })

  test('validate newsletter status enum', ({ assert }) => {
    assert.equal(assertOneOf('draft', 'status', ['draft', 'scheduled', 'sending']), 'draft')
    assert.throws(() => assertOneOf('sent', 'status', ['draft', 'scheduled', 'sending']))
  })

  test('requiredString enforces max length', ({ assert }) => {
    assert.throws(() => requiredString({ subject: 'x'.repeat(999) }, 'subject', 998))
    assert.equal(requiredString({ subject: 'Hello' }, 'subject', 998), 'Hello')
  })

  test('optionalString allows null', ({ assert }) => {
    assert.isNull(optionalString({}, 'reply_to'))
  })
})

test.group('ESP webhook token parsing', () => {
  test('extracts token from Message-ID header format', ({ assert }) => {
    const messageId = '<n-42-AbCdEf1234567890123456789012345678901234@mail.example.com>'
    const matched = messageId.match(/n-\d+-([A-Za-z0-9]+)@/)
    assert.equal(matched?.[1], 'AbCdEf1234567890123456789012345678901234')
  })

  test('extracts token from local-part fallback', ({ assert }) => {
    const local = 'n-42-abc123XYZ'
    const localMatched = local.match(/^n-\d+-([A-Za-z0-9]+)$/)
    assert.equal(localMatched?.[1], 'abc123XYZ')
  })
})

test('tracking tokens are 40 hex chars', ({ assert }) => {
  const token = randomBytes(20).toString('hex')
  assert.equal(token.length, 40)
})

test('a target is found in a newsletter only as a whole URL', ({ assert }) => {
  const html =
    '<a href="https://a.test/Guide_(v2)">x</a> <a href="https://a.test/c?items[]=4&amp;b=1">y</a>' +
    ' [Guide](https://b.test/Guide_(v2)) (see https://b.test/page). https://b.test.evil.test/' +
    ' &lt;https://b.test/auto&gt;' +
    ' [Home](https://shop.test)[Offers](https://shop.test/sale_(b))[https://shop.test/c](https://shop.test/d)' +
    ' https://b.test/?to=https://nested.test/' +
    ' [Menu](https://shop.test/café) https://shop.test/thé.'
  for (const url of [
    'https://a.test/Guide_(v2)',
    'https://a.test/c?items[]=4&b=1',
    'https://b.test/Guide_(v2)',
    'https://b.test/page',
    'https://b.test/auto',
    'https://shop.test',
    'https://shop.test/sale_(b)',
    'https://shop.test/d',
    'https://shop.test/caf%C3%A9',
    'https://shop.test/th%C3%A9',
  ]) {
    assert.isTrue(occursIn(html, url), url)
  }
  for (const url of [
    'https://b.test',
    'https://b.test/pa',
    'https://a.test/c',
    'https://c.test/',
    'https://shop.test/sale_',
    'https://nested.test/',
    'https://shop.test/caf%C3%A8',
  ]) {
    assert.isFalse(occursIn(html, url), url)
  }
})
