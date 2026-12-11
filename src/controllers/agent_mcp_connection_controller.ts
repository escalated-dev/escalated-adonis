import type { HttpContext } from '@adonisjs/core/http'
import ApiToken from '../models/api_token.js'
import { getRenderer } from '../rendering/renderer.js'
import { requireAuthUser } from '../support/auth_user.js'
import { isoDate } from '../mcp/ticket_presenter.js'
import {
  MCP_TOKEN_KIND,
  MCP_TOKEN_NAME_PREFIX,
  mcpAllowCustomerReplies,
  mcpAllowTicketUpdates,
  mcpConnectUrl,
  mcpEnabled,
  mcpEndpointUrl,
  requestOrigin,
} from '../support/mcp_settings.js'

export const NAME_MAX = 64

/**
 * "Connect an AI assistant": the agent's own MCP tokens (docs/mcp.md).
 *
 * Creating one answers JSON with the plain-text token, once: it is never
 * stored or shown again (only its hash is kept). The tokens are staff API
 * tokens of kind `mcp` with the `agent` ability, named "MCP: <name>", and work
 * only on the MCP endpoint. Every route answers 404 while MCP is off.
 */
export default class AgentMcpConnectionController {
  /** GET {prefix}/agent/ai-assistants */
  async index(ctx: HttpContext) {
    if (!(await mcpEnabled())) return ctx.response.notFound({ message: 'Not found.' })

    const user = requireAuthUser(ctx.auth)
    const origin = requestOrigin(ctx)
    const tokens = await this.ownTokens(user).orderBy('created_at', 'desc').orderBy('id', 'desc')

    return getRenderer().render(ctx, 'Escalated/Agent/ConnectAiAssistant', {
      mcp_url: mcpEndpointUrl(origin),
      tokens: tokens.map((token) => this.present(token)),
      create_url: `${mcpConnectUrl(origin)}/tokens`,
      revoke_url_template: `${mcpConnectUrl(origin)}/tokens/__ID__`,
      settings: {
        allow_customer_replies: await mcpAllowCustomerReplies(),
        allow_ticket_updates: await mcpAllowTicketUpdates(),
      },
    })
  }

  /** POST {prefix}/agent/ai-assistants/tokens { name } */
  async store(ctx: HttpContext) {
    if (!(await mcpEnabled())) return ctx.response.notFound({ message: 'Not found.' })

    const name = ctx.request.input('name')
    let error: string | null = null
    if (typeof name !== 'string' || name.trim() === '') {
      error = 'The name field is required.'
    } else if ([...name].length > NAME_MAX) {
      error = `The name field must not be greater than ${NAME_MAX} characters.`
    }
    if (error) {
      return ctx.response.unprocessableEntity({ message: error, errors: { name: [error] } })
    }

    const user = requireAuthUser(ctx.auth)
    const { token, plainTextToken } = await ApiToken.createToken(
      user as any,
      MCP_TOKEN_NAME_PREFIX + (name as string).trim(),
      ['agent'],
      null,
      MCP_TOKEN_KIND
    )

    ctx.response.header('Cache-Control', 'no-store')
    return ctx.response.created({
      token: this.present(token),
      plain_text_token: plainTextToken,
      mcp_url: mcpEndpointUrl(requestOrigin(ctx)),
    })
  }

  /** DELETE {prefix}/agent/ai-assistants/tokens/:id. Another user's token, or one that is not an MCP token, is a 404. */
  async destroy(ctx: HttpContext) {
    if (!(await mcpEnabled())) return ctx.response.notFound({ message: 'Not found.' })

    const user = requireAuthUser(ctx.auth)
    const token = await this.ownTokens(user).where('id', Number(ctx.params.id)).first()
    if (!token) return ctx.response.notFound({ message: 'Not found.' })

    await token.delete()

    if (ctx.request.header('X-Inertia')) {
      return ctx.response.redirect().toPath(mcpConnectUrl(requestOrigin(ctx)))
    }
    return ctx.response.json({ message: 'Token revoked.' })
  }

  protected ownTokens(user: { id: any; constructor: { name: string } }) {
    return ApiToken.query()
      .where('tokenable_type', user.constructor.name)
      .where('tokenable_id', user.id)
      .where('kind', MCP_TOKEN_KIND)
  }

  protected present(token: ApiToken) {
    return {
      id: token.id,
      name: token.name.startsWith(MCP_TOKEN_NAME_PREFIX)
        ? token.name.slice(MCP_TOKEN_NAME_PREFIX.length)
        : token.name,
      created_at: isoDate(token.createdAt),
      last_used_at: isoDate(token.lastUsedAt),
      expires_at: isoDate(token.expiresAt),
    }
  }
}
