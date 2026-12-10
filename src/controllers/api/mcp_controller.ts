import type { HttpContext } from '@adonisjs/core/http'
import McpServer, {
  PROTOCOL_VERSIONS,
  isPlainObject,
  supportsVersion,
} from '../../mcp/mcp_server.js'
import { JsonRpcError } from '../../mcp/errors.js'
import TicketPresenter from '../../mcp/ticket_presenter.js'
import { requestOrigin } from '../../support/mcp_settings.js'

type Id = string | number | null

/**
 * The MCP endpoint (docs/mcp.md): Streamable HTTP, stateless, one JSON-RPC
 * 2.0 message per POST and one JSON answer (no SSE stream, no session id).
 * GET and DELETE answer 405, as the transport allows for a server that
 * offers neither a server-to-client stream nor sessions.
 *
 * Notifications and client responses are accepted with 202 and no body. A
 * body that is not a JSON-RPC 2.0 message, or a batch (the 2025-06-18
 * transport sends one message per POST), answers 400 with a JSON-RPC error.
 * Method errors (unknown method or tool, bad params) answer 200 with the
 * error in the body, as JSON-RPC does.
 *
 * The body is read from the raw request, not the body parser's copy, which
 * trims strings and turns empty ones into null.
 */
export default class McpController {
  async handle(ctx: HttpContext) {
    const { request, response } = ctx

    if (request.method() !== 'POST') {
      response.header('Allow', 'POST')
      return response.status(405).send('')
    }

    let message: unknown
    try {
      const raw = request.raw()
      message = JSON.parse(raw ?? '')
    } catch {
      return this.error(
        ctx,
        null,
        new JsonRpcError(JsonRpcError.PARSE_ERROR, 'Parse error: the body is not valid JSON.'),
        400
      )
    }

    if (!isPlainObject(message) || Object.keys(message).length === 0) {
      const batch = Array.isArray(message) && message.length > 0
      return this.error(
        ctx,
        null,
        new JsonRpcError(
          JsonRpcError.INVALID_REQUEST,
          batch
            ? 'Batch requests are not supported: send one JSON-RPC message per request.'
            : 'Invalid Request: expected a JSON-RPC 2.0 message object.'
        ),
        400
      )
    }

    const hasId = Object.hasOwn(message, 'id')
    const rawId = message.id
    const validId =
      typeof rawId === 'string' || (typeof rawId === 'number' && Number.isInteger(rawId))
    const id: Id = validId ? (rawId as string | number) : null

    if (message.jsonrpc !== '2.0' || (hasId && !validId)) {
      return this.error(
        ctx,
        id,
        new JsonRpcError(
          JsonRpcError.INVALID_REQUEST,
          'Invalid Request: expected "jsonrpc": "2.0" and a string or number id.'
        ),
        400
      )
    }

    const method = message.method

    if (method === undefined || method === null) {
      // A client's response to a server request. This server sends none,
      // so there is nothing to match it to: accept and drop it.
      if (hasId && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) {
        return response.status(202).send('')
      }
      return this.error(
        ctx,
        id,
        new JsonRpcError(JsonRpcError.INVALID_REQUEST, 'Invalid Request: no method.'),
        400
      )
    }

    if (typeof method !== 'string' || method === '') {
      return this.error(
        ctx,
        id,
        new JsonRpcError(JsonRpcError.INVALID_REQUEST, 'Invalid Request: method must be a string.'),
        400
      )
    }

    // A notification (no id): notifications/initialized, cancelled, ...
    if (!hasId) {
      return response.status(202).send('')
    }

    const version = request.header('MCP-Protocol-Version')
    if (method !== 'initialize' && version !== undefined && !supportsVersion(version)) {
      return this.error(
        ctx,
        id,
        new JsonRpcError(
          JsonRpcError.INVALID_REQUEST,
          `Unsupported MCP-Protocol-Version: ${version}.`,
          { supported: [...PROTOCOL_VERSIONS] }
        ),
        400
      )
    }

    const params = message.params ?? {}
    if (!isPlainObject(params)) {
      return this.error(
        ctx,
        id,
        new JsonRpcError(JsonRpcError.INVALID_PARAMS, 'Invalid params: params must be an object.')
      )
    }

    const origin = requestOrigin(ctx)
    let result: unknown
    try {
      result = await new McpServer().call(method, params, {
        user: (ctx as any).auth?.user,
        presenter: new TicketPresenter(origin),
        origin,
      })
    } catch (error) {
      if (error instanceof JsonRpcError) return this.error(ctx, id, error)
      ctx.logger?.error({ err: error }, 'MCP request failed')
      return this.error(ctx, id, new JsonRpcError(JsonRpcError.INTERNAL_ERROR, 'Internal error.'))
    }

    return this.json(ctx, { jsonrpc: '2.0', id, result }, 200)
  }

  protected error(ctx: HttpContext, id: Id, error: JsonRpcError, status = 200) {
    return this.json(ctx, { jsonrpc: '2.0', id, error: error.toError() }, status)
  }

  protected json(ctx: HttpContext, body: unknown, status: number) {
    ctx.response.header('Content-Type', 'application/json')
    return ctx.response.status(status).send(JSON.stringify(body))
  }
}
