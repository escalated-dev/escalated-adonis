import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { getConfig } from '../helpers/config.js'
import { mcpEnabled, requestOrigin } from '../support/mcp_settings.js'

/** `scheme://host[:port]`, lower-cased, or null for anything that is not a URL with both. */
function normalisedOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null
  try {
    const url = new URL(value)
    if (!url.protocol || !url.hostname) return null
    return `${url.protocol}//${url.host}`.toLowerCase()
  } catch {
    return null
  }
}

/**
 * Runs before the token check on the MCP endpoint (docs/mcp.md):
 *
 * - 404 while the admin has not turned the MCP server on, so an install that
 *   never enables it has no endpoint that answers.
 * - 403 for a browser Origin that is neither this app's nor listed in
 *   `mcp.allowedOrigins` (the transport's DNS rebinding rule). Desktop and
 *   command-line clients send no Origin.
 * - A 401 from the token check gets `WWW-Authenticate: Bearer`.
 */
export default class GuardMcpEndpoint {
  async handle(ctx: HttpContext, next: NextFn) {
    if (!(await mcpEnabled())) {
      return ctx.response.notFound({ message: 'Not found.' })
    }

    const origin = ctx.request.header('Origin')
    if (origin !== undefined && !this.originAllowed(origin, ctx)) {
      return ctx.response.forbidden({ message: 'This origin may not use the MCP endpoint.' })
    }

    await next()

    if (
      ctx.response.getStatus() === 401 &&
      ctx.response.getHeader('WWW-Authenticate') === undefined
    ) {
      ctx.response.header('WWW-Authenticate', 'Bearer realm="escalated"')
    }
  }

  protected originAllowed(origin: string, ctx: HttpContext): boolean {
    const wanted = origin.toLowerCase().replace(/\/+$/, '')
    const config = getConfig()
    const candidates = [
      requestOrigin(ctx),
      config.appUrl,
      ...(Array.isArray(config.mcp?.allowedOrigins) ? config.mcp.allowedOrigins : []),
    ]
    return candidates.some((candidate) => normalisedOrigin(candidate) === wanted)
  }
}
