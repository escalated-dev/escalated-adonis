import { getConfig } from '../../../src/helpers/config.js'
import type { TestUser } from '../fixtures/user.js'

/*
|--------------------------------------------------------------------------
| MCP endpoint helpers (docs/mcp.md)
|--------------------------------------------------------------------------
*/

export const MCP_PATH = '/support/api/v1/mcp'

export interface McpResponse {
  status: number
  headers: Headers
  text: string
  body: any
}

/** Sets `config.mcp`; `undefined` removes it (MCP off, the default). */
export function setMcpConfig(mcp: Record<string, unknown> | undefined) {
  const config = getConfig() as any
  if (mcp === undefined) delete config.mcp
  else config.mcp = { ...mcp }
}

/** A token of the kind the connect page makes, for this user. */
export async function mcpToken(user: TestUser): Promise<string> {
  const { default: ApiToken } = await import('../../../src/models/api_token.js')
  const { plainTextToken } = await ApiToken.createToken(
    user as any,
    'MCP: Test',
    ['agent'],
    null,
    'mcp'
  )
  return plainTextToken
}

/** POSTs a raw body to the MCP endpoint. */
export async function mcpRaw(
  baseUrl: string,
  token: string | null,
  body: string | undefined,
  headers: Record<string, string> = {},
  method = 'POST'
): Promise<McpResponse> {
  const response = await fetch(baseUrl + MCP_PATH, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      ...(token !== null ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body,
  })
  const text = await response.text()
  let parsed: any = null
  try {
    parsed = JSON.parse(text)
  } catch {
    // Not JSON.
  }
  return { status: response.status, headers: response.headers, text, body: parsed }
}

/** POSTs one JSON-RPC request; `id: null` sends a notification. */
export function mcpRpc(
  baseUrl: string,
  token: string | null,
  method: string,
  params?: Record<string, unknown>,
  headers: Record<string, string> = {},
  id: string | number | null = 1
): Promise<McpResponse> {
  const message: Record<string, unknown> = { jsonrpc: '2.0', method }
  if (id !== null) message.id = id
  if (params !== undefined) message.params = params
  return mcpRaw(baseUrl, token, JSON.stringify(message), headers)
}

/** Calls a tool; returns the JSON-RPC result. */
export async function mcpTool(
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown> = {}
): Promise<any> {
  const response = await mcpRpc(baseUrl, token, 'tools/call', { name, arguments: args })
  if (response.status !== 200 || !response.body?.result) {
    throw new Error(`tools/call ${name} answered ${response.status}: ${response.text}`)
  }
  return response.body.result
}

/** The HTTP status a request answered with. */
export async function statusOf(request: Promise<{ status: number }>): Promise<number> {
  const response = await request
  return response.status
}

/** The highest id in a table, so a spec can remove only the rows it made. */
export async function maxId(db: any, table: string): Promise<number> {
  const row = await db.from(table).max('id as id').first()
  return Number(row?.id ?? 0)
}
