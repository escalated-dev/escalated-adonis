import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  buildAgentReplyTo,
  buildReplyTo,
  isAgentReplyTo,
  verifyAgentReplyTo,
  verifyReplyTo,
} from '../../src/services/email/message_id_util.ts'

/**
 * The agent Reply-To, `reply+{ticket}.a{user}.{mac16}@domain`, with mac the
 * first 16 hex characters of HMAC-SHA256 over "{ticket}|{user}|agent". Same
 * cases as escalated-laravel's AgentReplyToTest.
 */
describe('agent Reply-To address', () => {
  it('builds an address bound to the ticket and the user', () => {
    const address = buildAgentReplyTo(42, 7, 'secret', 'support.example.com')
    const mac = createHmac('sha256', 'secret').update('42|7|agent').digest('hex').slice(0, 16)

    assert.equal(address, `reply+42.a7.${mac}@support.example.com`)
    assert.deepEqual(verifyAgentReplyTo(address, 'secret'), { ticketId: 42, userId: '7' })
    assert.equal(isAgentReplyTo(address), true)
  })

  for (const [kind, userId] of [
    ['uuid', '9b2f3c1e-2d4a-4b8e-9f00-1a2b3c4d5e6f'],
    ['ulid', '01HZX3M4N5P6Q7R8S9T0VWXYZA'],
  ]) {
    it(`accepts a ${kind} user id and keeps its spelling`, () => {
      const address = buildAgentReplyTo(5, userId, 'secret', 'd.test')
      assert.deepEqual(verifyAgentReplyTo(address, 'secret'), { ticketId: 5, userId })
    })
  }

  it('refuses a user id that cannot be written into an address', () => {
    assert.equal(buildAgentReplyTo(5, 'a.b@c', 'secret', 'd.test'), null)
    assert.equal(buildAgentReplyTo(5, 'x'.repeat(65), 'secret', 'd.test'), null)
  })

  it('rejects a tampered or re-pointed address', () => {
    const address = buildAgentReplyTo(42, 7, 'secret', 'd.test')!
    const mac = address.split('@')[0].slice(-16)

    assert.equal(verifyAgentReplyTo(`reply+42.a8.${mac}@d.test`, 'secret'), null)
    assert.equal(verifyAgentReplyTo(`reply+43.a7.${mac}@d.test`, 'secret'), null)
    assert.equal(verifyAgentReplyTo('reply+42.a7.0000000000000000@d.test', 'secret'), null)
    assert.equal(verifyAgentReplyTo(address, 'other-secret'), null)
    assert.equal(verifyAgentReplyTo(address, ''), null)
    // Shortened MACs are not accepted.
    assert.equal(verifyAgentReplyTo(`reply+42.a7.${mac.slice(0, 8)}@d.test`, 'secret'), null)
  })

  it('accepts an upper-cased MAC, as some servers change case', () => {
    const address = buildAgentReplyTo(42, 7, 'secret', 'd.test')!
    assert.deepEqual(verifyAgentReplyTo(address.toUpperCase(), 'secret'), {
      ticketId: 42,
      userId: '7',
    })
  })

  it('keeps the case of a user id: a changed id does not verify', () => {
    const address = buildAgentReplyTo(5, 'AbC-1', 'secret', 'd.test')!
    assert.equal(verifyAgentReplyTo(address.replace('.aAbC-1.', '.aabc-1.'), 'secret'), null)
  })

  it('keeps the requester format and the agent format apart', () => {
    const requester = buildReplyTo(42, 'secret', 'd.test')
    const agent = buildAgentReplyTo(42, 7, 'secret', 'd.test')

    assert.equal(isAgentReplyTo(requester), false)
    assert.equal(verifyAgentReplyTo(requester, 'secret'), null)
    assert.equal(verifyReplyTo(agent, 'secret'), null)
    assert.equal(verifyReplyTo(requester, 'secret'), 42)
  })
})
