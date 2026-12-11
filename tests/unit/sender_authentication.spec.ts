import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  evaluateSenderAuthentication,
  fromAuthenticationResults,
  fromOrderedHeaders,
  fromSesReceipt,
  RESULT_FAIL,
  RESULT_NOT_CONFIGURED,
  RESULT_PASS,
  senderAuthenticationPasses,
} from '../../src/services/email/sender_authentication.ts'

/**
 * Sender authentication for agent replies by email: Authentication-Results
 * parsing, SES verdicts, alignment, and the fail-closed rule for header
 * results. Same cases as escalated-laravel's SenderAuthenticationTest.
 */
const GOOGLE_RESULTS =
  'mx.google.com; dkim=pass header.i=@example.com header.s=s1 header.b=abc; ' +
  'spf=pass (google.com: domain of dana@example.com designates 192.0.2.1 as permitted sender) smtp.mailfrom=dana@example.com; ' +
  'dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=example.com'

describe('sender authentication', () => {
  it('parses an Authentication-Results header', () => {
    assert.deepEqual(fromAuthenticationResults(GOOGLE_RESULTS), {
      source: 'authentication-results',
      authservId: 'mx.google.com',
      spf: 'pass',
      spfDomain: 'example.com',
      dkim: 'pass',
      dkimDomains: ['example.com'],
      dmarc: 'pass',
      dmarcDomain: 'example.com',
    })
  })

  it('passes when DMARC passes for the From domain', () => {
    const result = fromAuthenticationResults(GOOGLE_RESULTS)
    assert.equal(senderAuthenticationPasses(result, 'example.com', ['mx.google.com']), true)
    assert.equal(senderAuthenticationPasses(result, 'other.test', ['mx.google.com']), false)
  })

  const alignment: Array<[string, string, boolean]> = [
    [
      'both aligned',
      'mx.test; spf=pass smtp.mailfrom=bounce.example.com; dkim=pass header.d=example.com; dmarc=none',
      true,
    ],
    [
      'dkim for another domain',
      'mx.test; spf=pass smtp.mailfrom=example.com; dkim=pass header.d=esp.test; dmarc=none',
      false,
    ],
    [
      'spf for another domain',
      'mx.test; spf=pass smtp.mailfrom=esp.test; dkim=pass header.d=example.com',
      false,
    ],
    [
      'spf softfail',
      'mx.test; spf=softfail smtp.mailfrom=example.com; dkim=pass header.d=example.com',
      false,
    ],
    ['no dkim', 'mx.test; spf=pass smtp.mailfrom=example.com', false],
    [
      'dmarc fail',
      'mx.test; spf=fail smtp.mailfrom=example.com; dkim=fail header.d=example.com; dmarc=fail header.from=example.com',
      false,
    ],
    [
      'one of two signatures passes',
      'mx.test; dkim=fail header.d=esp.test; dkim=pass header.d=example.com; spf=pass smtp.mailfrom=example.com',
      true,
    ],
    [
      'look-alike domain',
      'mx.test; spf=pass smtp.mailfrom=notexample.com; dkim=pass header.d=notexample.com',
      false,
    ],
  ]

  for (const [name, header, passes] of alignment) {
    it(`without DMARC, passes only when SPF and DKIM pass aligned: ${name}`, () => {
      assert.equal(
        senderAuthenticationPasses(fromAuthenticationResults(header), 'example.com', ['mx.test']),
        passes
      )
    })
  }

  it('fails closed without results', () => {
    assert.equal(evaluateSenderAuthentication(null, 'example.com', ['mx.google.com']), RESULT_FAIL)
    assert.equal(evaluateSenderAuthentication(null, 'example.com'), RESULT_NOT_CONFIGURED)
    assert.equal(fromAuthenticationResults(''), null)
  })

  it('trusts an Authentication-Results header only from a configured authserv-id', () => {
    const result = fromAuthenticationResults(GOOGLE_RESULTS)

    // No list: nothing says the header is our own server's, so it never passes.
    assert.equal(evaluateSenderAuthentication(result, 'example.com'), RESULT_NOT_CONFIGURED)
    assert.equal(senderAuthenticationPasses(result, 'example.com'), false)
    // Listed, but this header names another server.
    assert.equal(
      evaluateSenderAuthentication(result, 'example.com', ['mx.example.net']),
      RESULT_FAIL
    )
    // Listed.
    assert.equal(
      evaluateSenderAuthentication(result, 'example.com', ['mx.example.net', 'mx.google.com']),
      RESULT_PASS
    )
  })

  it('uses SES verdicts without a trusted authserv-id', () => {
    const pass = fromSesReceipt({ dmarcVerdict: { status: 'PASS' } }, 'dana@example.com')
    const fail = fromSesReceipt({ dmarcVerdict: { status: 'FAIL' } }, 'dana@example.com')
    assert.equal(evaluateSenderAuthentication(pass, 'example.com'), RESULT_PASS)
    assert.equal(evaluateSenderAuthentication(fail, 'example.com'), RESULT_FAIL)
  })

  it('reads SES receipt verdicts', () => {
    const result = fromSesReceipt(
      {
        spfVerdict: { status: 'PASS' },
        dkimVerdict: { status: 'PASS' },
        dmarcVerdict: { status: 'FAIL' },
      },
      'bounce@example.com',
      ['v=1; a=rsa-sha256; d=example.com; s=s1; b=abc']
    )
    assert.equal(result?.source, 'ses')
    assert.equal(result?.spf, 'pass')
    assert.equal(result?.dkim, 'pass')
    assert.equal(result?.dmarc, 'fail')
    assert.equal(result?.spfDomain, 'example.com')
    assert.deepEqual(result?.dkimDomains, ['example.com'])
    assert.equal(senderAuthenticationPasses(result, 'example.com'), true)
  })

  it('does not guess the SES DKIM domain when several signatures are present', () => {
    const result = fromSesReceipt(
      {
        spfVerdict: { status: 'PASS' },
        dkimVerdict: { status: 'PASS' },
        dmarcVerdict: { status: 'GRAY' },
      },
      'bounce@example.com',
      ['v=1; d=example.com; b=a', 'v=1; d=esp.test; b=b']
    )
    assert.deepEqual(result?.dkimDomains, [])
    assert.equal(senderAuthenticationPasses(result, 'example.com'), false)
  })

  it('gives no SES result when the receipt has no verdict at all', () => {
    assert.equal(fromSesReceipt({}, 'dana@example.com'), null)
    assert.equal(fromSesReceipt(undefined, 'dana@example.com'), null)
  })

  it('reads only the first Authentication-Results header of a message', () => {
    const result = fromOrderedHeaders([
      ['Received', 'from mx'],
      ['Authentication-Results', 'mx.receiver.test; dmarc=fail header.from=example.com'],
      ['authentication-results', 'attacker.test; dmarc=pass header.from=example.com'],
    ])
    assert.equal(result?.dmarc, 'fail')
    assert.equal(result?.authservId, 'mx.receiver.test')
  })
})
