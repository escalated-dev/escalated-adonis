import { getConfig } from '../helpers/config.js'

/*
|--------------------------------------------------------------------------
| MCP settings (docs/mcp.md)
|--------------------------------------------------------------------------
|
| Admin > Settings > MCP server, read from `escalated_settings` with
| `config.mcp` as the fallback until an admin saves the page. Every setting
| is off-safe: an install that cannot read the settings table gets the
| config values.
|
*/

export const MCP_ENABLED = 'mcp_enabled'
export const MCP_ALLOW_CUSTOMER_REPLIES = 'mcp_allow_customer_replies'
export const MCP_ALLOW_TICKET_UPDATES = 'mcp_allow_ticket_updates'

export const MCP_SETTING_KEYS = [
  MCP_ENABLED,
  MCP_ALLOW_CUSTOMER_REPLIES,
  MCP_ALLOW_TICKET_UPDATES,
] as const

/** The token kind (`escalated_api_tokens.kind`) of tokens made on the connect page. */
export const MCP_TOKEN_KIND = 'mcp'

/** Prefix of the names of those tokens. */
export const MCP_TOKEN_NAME_PREFIX = 'MCP: '

/** The route the endpoint is registered under. */
export const MCP_ROUTE_NAME = 'escalated.api.mcp'

async function bool(key: string, fallback: boolean): Promise<boolean> {
  try {
    const { default: EscalatedSetting } = await import('../models/escalated_setting.js')
    return await EscalatedSetting.getBool(key, fallback)
  } catch {
    // The settings table may not exist yet.
    return fallback
  }
}

export async function mcpEnabled(): Promise<boolean> {
  return bool(MCP_ENABLED, getConfig().mcp?.enabled === true)
}

export async function mcpAllowCustomerReplies(): Promise<boolean> {
  return bool(MCP_ALLOW_CUSTOMER_REPLIES, getConfig().mcp?.allowCustomerReplies === true)
}

export async function mcpAllowTicketUpdates(): Promise<boolean> {
  return bool(MCP_ALLOW_TICKET_UPDATES, getConfig().mcp?.allowTicketUpdates !== false)
}

export async function mcpSettings(): Promise<Record<(typeof MCP_SETTING_KEYS)[number], boolean>> {
  return {
    [MCP_ENABLED]: await mcpEnabled(),
    [MCP_ALLOW_CUSTOMER_REPLIES]: await mcpAllowCustomerReplies(),
    [MCP_ALLOW_TICKET_UPDATES]: await mcpAllowTicketUpdates(),
  }
}

function trimSlashes(path: string): string {
  return path.replace(/^\/+|\/+$/g, '')
}

/** `scheme://host[:port]` of the request. */
export function requestOrigin(ctx: { request: { protocol(): string; host(): string | null } }) {
  return `${ctx.request.protocol()}://${ctx.request.host() ?? 'localhost'}`
}

/** The endpoint URL an MCP client connects to. */
export function mcpEndpointUrl(origin: string): string {
  const prefix = trimSlashes(String(getConfig().api?.prefix ?? 'support/api/v1'))
  return `${origin}/${prefix ? `${prefix}/` : ''}mcp`
}

/** A path under the UI prefix (`{prefix}/...`), as an absolute URL. */
export function uiUrl(origin: string, path: string): string {
  const prefix = trimSlashes(String(getConfig().routes?.prefix ?? 'support'))
  return `${origin}/${prefix ? `${prefix}/` : ''}${trimSlashes(path)}`
}

/** The agent's "Connect an AI assistant" page. */
export function mcpConnectUrl(origin: string): string {
  return uiUrl(origin, 'agent/ai-assistants')
}
