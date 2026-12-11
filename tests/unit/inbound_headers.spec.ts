import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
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

  it('recognises automatic replies', () => {
    assert.equal(isAutoReply(message({ rawHeaders: { 'Auto-Submitted': 'auto-replied' } })), true)
    assert.equal(isAutoReply(message({ rawHeaders: { 'Auto-Submitted': 'no' } })), false)
    assert.equal(isAutoReply(message({ rawHeaders: { Precedence: 'bulk' } })), true)
    assert.equal(isAutoReply(message({ rawHeaders: { 'X-Autoreply': 'yes' } })), true)
    assert.equal(isAutoReply(message({ rawHeaders: {} })), false)
  })
})
