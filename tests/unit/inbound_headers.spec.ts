import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  firstAddress,
  fromHeaderAddress,
  headersFromPairs,
  isAutoReply,
  recipientAddresses,
} from '../../src/services/email/inbound_headers.ts'

/** Headers the inbound parsers now pass on, and what agent replies read from them. */
function message(fields: Record<string, unknown>): any {
  return { fromEmail: '', toEmail: '', subject: '', attachments: [], ...fields }
}

describe('inbound headers', () => {
  it('keeps every value of a repeated header, in order', () => {
    assert.deepEqual(
      headersFromPairs([
        ['Delivered-To', 'a@x.test'],
        ['Subject', 'Hi'],
        ['delivered-to', 'b@x.test'],
      ]),
      { 'Delivered-To': 'a@x.test\nb@x.test', 'Subject': 'Hi' }
    )
  })

  it('lists the recipient, then To, Delivered-To and X-Original-To, once each', () => {
    const addresses = recipientAddresses(
      message({
        toEmail: 'support@d.test',
        rawHeaders: {
          'To': 'Support <SUPPORT@d.test>, reply+1.aAbC.0123456789abcdef@d.test',
          'Delivered-To': 'first@d.test\nsecond@d.test',
          'X-Original-To': 'orig@d.test',
          'Cc': 'not-this@d.test',
        },
      })
    )
    assert.deepEqual(addresses, [
      'support@d.test',
      'reply+1.aAbC.0123456789abcdef@d.test',
      'first@d.test',
      'second@d.test',
      'orig@d.test',
    ])
  })

  it('takes the From header address over the envelope sender', () => {
    assert.equal(
      fromHeaderAddress(
        message({ fromEmail: 'bounce@esp.test', rawHeaders: { From: 'Dana <dana@example.com>' } })
      ),
      'dana@example.com'
    )
    assert.equal(fromHeaderAddress(message({ fromEmail: 'dana@example.com' })), 'dana@example.com')
  })

  it('still exports firstAddress', () => {
    assert.equal(firstAddress('Dana <dana@example.com>, x@y.test'), 'dana@example.com')
    assert.equal(firstAddress(null), '')
  })

  it('reads the one sender of a From header', () => {
    const from = (header: string) =>
      fromHeaderAddress(message({ fromEmail: 'envelope@esp.test', rawHeaders: { From: header } }))
    for (const header of [
      '<jane@example.com>',
      'Doe, Jane <jane@example.com>',
      '"<other@example.org>" <jane@example.com>',
      '"other@example.org, x" <jane@example.com>',
      '(<other@example.org>) jane@example.com',
      'Jane "JD <jane@example.com>',
      'Jane\r\n <jane@example.com>',
      'Team: jane@example.com;',
      'Jane <jane@example.com (work)>',
      'Jane < (a (b)) jane@example.com >',
    ]) {
      assert.equal(from(header), 'jane@example.com', header)
    }
    for (const header of [
      'a@example.com, <b@example.org>',
      '<a@example.com> <b@example.org>',
      '<a@example.com> b@example.org',
      'b @ example.org, a@example.com',
      'a@example.com\nb@example.org',
      'Jane Doe',
      'a(x)b@example.com',
      '<a(x)b@example.com>',
      '<a@example.com (x) b@example.org>',
    ]) {
      assert.equal(from(header), '', header)
    }
  })

  it('recognises automatic replies', () => {
    assert.equal(isAutoReply(message({ rawHeaders: { 'Auto-Submitted': 'auto-replied' } })), true)
    assert.equal(isAutoReply(message({ rawHeaders: { 'Auto-Submitted': 'no' } })), false)
    assert.equal(isAutoReply(message({ rawHeaders: { Precedence: 'bulk' } })), true)
    assert.equal(isAutoReply(message({ rawHeaders: { 'X-Autoreply': 'yes' } })), true)
    assert.equal(isAutoReply(message({ rawHeaders: {} })), false)
  })
})
