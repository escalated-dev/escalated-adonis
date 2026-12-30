import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import TwoFactorService from '../../src/services/two_factor_service.ts'

/*
|--------------------------------------------------------------------------
| Two-Factor Service Unit Tests
|--------------------------------------------------------------------------
|
| Pure-logic tests for TOTP (RFC 6238 through the otpauth library) and the
| recovery-code handling in src/services/two_factor_service.ts. No database
| access.
|
| The known-answer TOTP vectors come from RFC 6238 Appendix B (SHA-1),
| whose shared secret is the ASCII string "12345678901234567890", i.e.
| the base32 secret "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ".
|
*/

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

describe('TwoFactorService — secret generation', () => {
  const service = new TwoFactorService()

  it('generates a 160-bit (32-character) base32 secret', () => {
    const secret = service.generateSecret()
    assert.equal(secret.length, 32)
    assert.match(secret, /^[A-Z2-7]+$/)
  })

  it('generates unique secrets across calls', () => {
    assert.notEqual(service.generateSecret(), service.generateSecret())
  })

  it('builds an otpauth:// enrollment URI with the secret and issuer', () => {
    const uri = service.generateQrUri('ABCDEFGHIJKLMNOP', 'admin@example.com')
    assert.ok(uri.startsWith('otpauth://totp/'))
    assert.ok(uri.includes('secret=ABCDEFGHIJKLMNOP'))
    assert.ok(uri.includes('issuer='))
  })
})

describe('TwoFactorService — RFC 6238 TOTP vectors (SHA-1)', () => {
  const service = new TwoFactorService()

  // time (s) -> time-slice (floor(time / 30)) -> expected 6-digit code
  const vectors: Array<[number, number, string]> = [
    [59, 1, '287082'],
    [1111111109, 37037036, '081804'],
    [1234567890, 41152263, '005924'],
    [2000000000, 66666666, '279037'],
  ]

  for (const [time, slice, expected] of vectors) {
    it(`matches the vector at t=${time}`, () => {
      assert.equal(service.generateTotp(RFC_SECRET, slice), expected)
    })
  }
})

describe('TwoFactorService — verification', () => {
  const service = new TwoFactorService()

  it('accepts the code for the current time slice', () => {
    const secret = service.generateSecret()
    const slice = Math.floor(Date.now() / 1000 / 30)
    const code = service.generateTotp(secret, slice)
    assert.equal(service.verify(secret, code), true)
  })

  it('accepts a code one slice in the past (clock-drift window)', () => {
    const secret = service.generateSecret()
    const slice = Math.floor(Date.now() / 1000 / 30)
    assert.equal(service.verify(secret, service.generateTotp(secret, slice - 1)), true)
  })

  it('rejects a code from a far-away time slice', () => {
    const secret = service.generateSecret()
    const slice = Math.floor(Date.now() / 1000 / 30)
    assert.equal(service.verify(secret, service.generateTotp(secret, slice + 500)), false)
  })

  it('rejects a malformed / wrong code', () => {
    const secret = service.generateSecret()
    assert.equal(service.verify(secret, 'abcdef'), false)
    assert.equal(service.verify(secret, 'abcdef'), false)
    assert.equal(service.verify(secret, ''), false)
  })

  it('accepts a code typed with a space, as authenticator apps show it', () => {
    const secret = service.generateSecret()
    const code = service.generateTotp(secret, Math.floor(Date.now() / 1000 / 30))
    assert.equal(service.verify(secret, `${code.slice(0, 3)} ${code.slice(3)}`), true)
  })
})

describe('TwoFactorService — single use (replay)', () => {
  const service = new TwoFactorService()

  it('returns the step a code belongs to', () => {
    const secret = service.generateSecret()
    const step = service.currentStep()
    assert.equal(service.matchStep(secret, service.generateTotp(secret, step), null), step)
  })

  it('refuses a code for the last used step or an earlier one', () => {
    const secret = service.generateSecret()
    const step = service.currentStep()
    const code = service.generateTotp(secret, step)
    assert.equal(service.matchStep(secret, code, step), null)
    assert.equal(service.matchStep(secret, service.generateTotp(secret, step - 1), step - 1), null)
    // A later step is still accepted.
    assert.equal(service.matchStep(secret, service.generateTotp(secret, step + 1), step), step + 1)
  })
})

describe('TwoFactorService — recovery codes', () => {
  const service = new TwoFactorService()

  it('generates eight formatted recovery codes', () => {
    const codes = service.generateRecoveryCodes()
    assert.equal(codes.length, 8)
    for (const code of codes) {
      assert.match(code, /^[A-F0-9]{8}-[A-F0-9]{8}$/)
    }
  })

  it('verifies a recovery code and removes it (single use)', () => {
    const codes = service.generateRecoveryCodes()
    const hashed = codes.map((c) => service.hashRecoveryCode(c))

    const first = service.verifyRecoveryCode(hashed, codes[0])
    assert.equal(first.valid, true)
    assert.equal(first.remaining.length, 7)

    // The same code must not work a second time.
    const second = service.verifyRecoveryCode(first.remaining, codes[0])
    assert.equal(second.valid, false)
    assert.equal(second.remaining.length, 7)
  })

  it('rejects an unknown recovery code without consuming any', () => {
    const codes = service.generateRecoveryCodes()
    const hashed = codes.map((c) => service.hashRecoveryCode(c))
    const result = service.verifyRecoveryCode(hashed, 'DEADBEEF-DEADBEEF')
    assert.equal(result.valid, false)
    assert.equal(result.remaining.length, 8)
  })
})

describe('TwoFactorService — secret encryption at rest', () => {
  const service = new TwoFactorService()

  const before = { ...process.env }
  beforeEach(() => {
    process.env.APP_KEY = 'an-application-key'
    delete process.env.ESCALATED_APP_KEY
  })
  afterEach(() => {
    for (const name of ['APP_KEY', 'ESCALATED_APP_KEY']) {
      if (before[name] === undefined) delete process.env[name]
      else process.env[name] = before[name]
    }
  })

  it('refuses to encrypt without an application key', () => {
    for (const key of [undefined, '']) {
      if (key === undefined) delete process.env.APP_KEY
      else process.env.APP_KEY = key
      assert.throws(() => service.encryptSecret('ABCDEFGH'), /application key/)
    }
  })

  it('still reads a secret stored before a key was needed', () => {
    // The built-in key, and an application key that was set but empty.
    for (const old of ['escalated-two-factor-fallback-key', '']) {
      const key = createHash('sha256').update(old).digest()
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update('ABCDEFGH', 'utf8'), cipher.final()])
      const parts = [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64'))
      assert.equal(service.decryptSecret(parts.join(':')), 'ABCDEFGH')
    }
  })

  it('round-trips an encrypted secret', () => {
    const secret = service.generateSecret()
    const encrypted = service.encryptSecret(secret)
    assert.notEqual(encrypted, secret)
    assert.equal(service.decryptSecret(encrypted), secret)
  })

  it('returns null when decrypting garbage', () => {
    assert.equal(service.decryptSecret('not-a-valid-payload'), null)
  })
})
