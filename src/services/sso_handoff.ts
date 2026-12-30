import { createHash } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import { isLocalPath, ssoBaseUrl, type SsoIdentity } from '../support/sso.js'
import SsoService, { SsoValidationError } from './sso_service.js'

/** Seconds the sealed link works. */
const LINK_TTL = 120
/** Seconds a started sign-in can be finished: the request's ten minutes and the link's two. */
const PENDING_TTL = 600 + LINK_TTL
/** Sign-ins one browser may have open. */
const MAX_PENDING = 5
const COOKIE_PREFIX = 'escalated_sso_'
const PURPOSE = 'escalated.sso.saml'

/**
 * Finishes a SAML sign-in only in the browser that started it.
 *
 * The identity provider answers with a cross-site POST, which carries no
 * SameSite=Lax cookie. So the ACS checks the answer and seals the identity
 * into a link, and the page behind that link, a GET with the cookies, signs in
 * only if this browser started the request the answer is for.
 *
 * Each started sign-in has a cookie of its own, so tabs that start or finish
 * at the same moment do not overwrite each other.
 */
export default class SsoHandoff {
  constructor(protected sso = new SsoService()) {}

  /** Notes that this browser started the request with this ID. */
  start(ctx: HttpContext, requestId: string): void {
    const now = Math.floor(Date.now() / 1000)
    const pending = Object.keys(ctx.request.cookiesList())
      .filter((name) => name.startsWith(COOKIE_PREFIX))
      .map((name) => ({ name, expires: Number(ctx.request.cookie(name)) || 0 }))
      .sort((a, b) => a.expires - b.expires)
    for (const { name } of pending.slice(0, Math.max(0, pending.length - MAX_PENDING + 1))) {
      ctx.response.clearCookie(name, { path: '/' })
    }

    ctx.response.cookie(this.cookieName(requestId), now + PENDING_TTL, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: ssoBaseUrl().startsWith('https://'),
      maxAge: PENDING_TTL,
    })
  }

  /** The checked identity and the page to go to, encrypted for `open()`. */
  async seal(requestId: string, identity: SsoIdentity, destination?: string): Promise<string> {
    const { default: encryption } = await import('@adonisjs/core/services/encryption')
    return encryption.encrypt(
      {
        id: requestId,
        expires: Math.floor(Date.now() / 1000) + LINK_TTL,
        // The link has to fit in a URL. A role this long names none of ours.
        identity: {
          email: identity.email,
          name: identity.name.slice(0, 255),
          role: identity.role.length <= 255 ? identity.role : '',
        },
        destination: destination ?? null,
      },
      undefined,
      PURPOSE
    )
  }

  /** What `seal()` was given, once, in the browser that started the sign-in. */
  async open(
    ctx: HttpContext,
    sealed: unknown
  ): Promise<{ identity: SsoIdentity; destination?: string }> {
    const { default: encryption } = await import('@adonisjs/core/services/encryption')
    let data: any = null
    try {
      data = typeof sealed === 'string' ? encryption.decrypt(sealed, PURPOSE) : null
    } catch {
      data = null
    }
    const now = Math.floor(Date.now() / 1000)
    if (!data || typeof data.id !== 'string' || !(Number(data.expires) >= now)) {
      throw new SsoValidationError('the sign-in link is not valid or has expired.')
    }

    const cookie = this.cookieName(data.id)
    if (!(Number(ctx.request.cookie(cookie)) >= now)) {
      throw new SsoValidationError('this browser did not start the sign-in.')
    }
    ctx.response.clearCookie(cookie, { path: '/' })

    // Two requests can carry the same cookie, so it does not make this single-use.
    await this.sso.claimHandoff(data.id, Number(data.expires))

    return {
      identity: data.identity,
      destination: isLocalPath(data.destination) ? data.destination : undefined,
    }
  }

  protected cookieName(requestId: string): string {
    const hash = createHash('sha256').update(`${PURPOSE}|${requestId}`).digest('hex')
    return COOKIE_PREFIX + hash.slice(0, 32)
  }
}
