import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { randomBytes } from 'node:crypto'
import { requestOrigin } from '../support/mcp_settings.js'

const csrfKey = 'escalated.extension.csrf'

/** Check the callback before the host authentication middleware can redirect. */
export async function extensionGuard(ctx: HttpContext, next: NextFn) {
  const { request, response, session } = ctx
  response.header('Content-Security-Policy', "frame-ancestors 'none'")
  response.header('X-Frame-Options', 'DENY')
  response.header('Cache-Control', 'no-store')
  response.header('Referrer-Policy', 'no-referrer')
  const read = request.method() === 'GET'
  if (
    !['escalated.agent.extensions.index', 'escalated.agent.extensions.destroy'].includes(
      ctx.route?.name ?? ''
    )
  ) {
    const uri = (read ? request.qs() : request.body()).redirect_uri
    if (typeof uri !== 'string' || !/^https:\/\/[a-p]{32}\.chromiumapp\.org\/$/.test(uri))
      return response.badRequest({ message: 'Invalid redirect URI.' })
  }

  // Shield manages its own XSRF cookie and validates requests before this group.
  // Provide a session-bound token for apps without Shield.
  const shield = Boolean((request as { csrfToken?: string }).csrfToken)
  if (read) {
    if (!shield) {
      const token = session.get(csrfKey) ?? randomBytes(32).toString('hex')
      session.put(csrfKey, token)
      response.plainCookie('XSRF-TOKEN', token, {
        httpOnly: false,
        encode: false,
        sameSite: 'lax',
        secure: request.protocol() === 'https',
        path: '/',
      })
    }
  } else {
    const origin = request.header('origin')
    const header = request.header('x-xsrf-token') || request.header('x-csrf-token')
    if (
      !header ||
      (!shield && header !== session.get(csrfKey)) ||
      (origin && origin !== requestOrigin(ctx))
    )
      return response.forbidden({ message: 'Invalid CSRF token.' })
  }
  await next()
  if (read && response.getStatus() === 401) {
    return response
      .status(302)
      .header('Location', '/login?return_to=' + encodeURIComponent(request.url(true)))
      .send('')
  }
}
