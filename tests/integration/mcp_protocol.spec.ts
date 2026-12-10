import { test } from '@japa/runner'
import { testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'
import { getConfig } from '../../src/helpers/config.js'
import { mcpRaw, mcpRpc, mcpToken, setMcpConfig, statusOf } from './helpers/mcp.js'

/*
|--------------------------------------------------------------------------
| The MCP endpoint's transport and protocol (docs/mcp.md)
|--------------------------------------------------------------------------
|
| Stateless Streamable HTTP, one JSON-RPC 2.0 message per POST, protocol
| revisions 2025-06-18 and 2025-03-26. After escalated-laravel's
| tests/Feature/Mcp/McpProtocolTest.
|
*/

test.group('MCP protocol', (group) => {
  let running: TestApp
  let token: string
  let firstTokenId = 0
  const rpc = (
    bearer: string | null,
    method: string,
    params?: Record<string, unknown>,
    headers: Record<string, string> = {},
    id: string | number | null = 1
  ) => mcpRpc(running.baseUrl, bearer, method, params, headers, id)
  const raw = (
    bearer: string | null,
    body: string | undefined,
    headers: Record<string, string> = {},
    method = 'POST'
  ) => mcpRaw(running.baseUrl, bearer, body, headers, method)

  group.setup(async () => {
    running = await testApp()
    const last = await running.db.from('escalated_api_tokens').max('id as id').first()
    firstTokenId = Number(last?.id ?? 0)
    return async () => {
      setMcpConfig(undefined)
      await running.db.from('escalated_api_tokens').where('id', '>', firstTokenId).delete()
    }
  })

  group.each.setup(async () => {
    setMcpConfig({ enabled: true })
    await running.db.from('escalated_settings').where('key', 'like', 'mcp_%').delete()
    token = await mcpToken(TEST_USERS.agent)
  })

  group.each.timeout(30_000)

  // ---- Off by default ----------------------------------------------------------

  test('is off by default and answers 404, token or not', async ({ assert }) => {
    setMcpConfig(undefined)

    assert.equal(await statusOf(rpc(token, 'initialize', { protocolVersion: '2025-06-18' })), 404)
    assert.equal(await statusOf(raw(null, '{}')), 404)
    assert.equal(await statusOf(raw(null, undefined, {}, 'GET')), 404)
  })

  test('follows the admin setting over the config fallback', async ({ assert }) => {
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    setMcpConfig({ enabled: false })
    await EscalatedSetting.set('mcp_enabled', '1')
    assert.equal(await statusOf(rpc(token, 'ping')), 200)

    setMcpConfig({ enabled: true })
    await EscalatedSetting.set('mcp_enabled', '0')
    assert.equal(await statusOf(rpc(token, 'ping')), 404)
  })

  // ---- Authentication ------------------------------------------------------------

  test('answers 401 with a Bearer challenge without a token', async ({ assert }) => {
    const response = await raw(null, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }))
    assert.equal(response.status, 401)
    assert.equal(response.headers.get('www-authenticate'), 'Bearer realm="escalated"')
  })

  test('answers 401 with a Bearer challenge for a bad or expired token', async ({ assert }) => {
    let response = await rpc('not-a-token', 'ping')
    assert.equal(response.status, 401)
    assert.equal(response.headers.get('www-authenticate'), 'Bearer realm="escalated"')

    const { default: ApiToken } = await import('../../src/models/api_token.js')
    const { DateTime } = await import('luxon')
    const { plainTextToken } = await ApiToken.createToken(
      TEST_USERS.agent as any,
      'Old',
      ['agent'],
      DateTime.now().minus({ days: 1 })
    )
    response = await rpc(plainTextToken, 'ping')
    assert.equal(response.status, 401)
    assert.equal(response.headers.get('www-authenticate'), 'Bearer realm="escalated"')
  })

  test('refuses a token whose owner is no longer an agent', async ({ assert }) => {
    assert.equal(await statusOf(rpc(await mcpToken(TEST_USERS.customer), 'ping')), 403)
  })

  test('accepts any staff API token with the agent ability', async ({ assert }) => {
    const { default: ApiToken } = await import('../../src/models/api_token.js')
    const { plainTextToken } = await ApiToken.createToken(
      TEST_USERS.agent as any,
      'Admin-made token',
      ['agent']
    )
    assert.equal(await statusOf(rpc(plainTextToken, 'ping')), 200)
  })

  test('refuses a token without the agent ability', async ({ assert }) => {
    const { default: ApiToken } = await import('../../src/models/api_token.js')
    const { plainTextToken } = await ApiToken.createToken(TEST_USERS.agent as any, 'Narrow', [
      'something-else',
    ])
    assert.equal(await statusOf(rpc(plainTextToken, 'ping')), 403)
  })

  test('keeps MCP tokens off the rest of the staff API', async ({ assert }) => {
    const response = await fetch(`${running.baseUrl}/support/api/v1/tickets`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    })
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.equal(body.message, 'This token only works with the MCP endpoint.')
  })

  test('shares the staff API rate limit', async ({ assert, cleanup }) => {
    const api = (getConfig() as any).api
    const previous = api.rateLimit
    api.rateLimit = 2
    cleanup(() => {
      api.rateLimit = previous
    })

    assert.equal(await statusOf(rpc(token, 'ping')), 200)
    assert.equal(await statusOf(rpc(token, 'ping')), 200)
    assert.equal(await statusOf(rpc(token, 'ping')), 429)
  })

  test('refuses a browser origin that is not this app, and allows listed ones', async ({
    assert,
  }) => {
    let response = await rpc(token, 'ping', undefined, { Origin: 'https://evil.example' })
    assert.equal(response.status, 403)
    assert.equal(response.body.message, 'This origin may not use the MCP endpoint.')

    assert.equal(await statusOf(rpc(token, 'ping', undefined, { Origin: running.baseUrl })), 200)

    setMcpConfig({ enabled: true, allowedOrigins: ['https://tools.example.com'] })
    response = await rpc(token, 'ping', undefined, { Origin: 'https://tools.example.com' })
    assert.equal(response.status, 200)
  })

  // ---- Lifecycle -------------------------------------------------------------------

  for (const version of ['2025-06-18', '2025-03-26']) {
    test(`initializes with the version the client asked for: ${version}`, async ({ assert }) => {
      const response = await rpc(token, 'initialize', {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      })
      assert.equal(response.status, 200)
      assert.include(response.headers.get('content-type') ?? '', 'application/json')
      assert.equal(response.body.jsonrpc, '2.0')
      assert.equal(response.body.id, 1)
      assert.equal(response.body.result.protocolVersion, version)
      assert.deepEqual(response.body.result.capabilities, { tools: { listChanged: false } })
      assert.equal(response.body.result.serverInfo.name, 'escalated')
      assert.equal(response.body.result.serverInfo.title, 'Escalated')
      assert.match(response.body.result.serverInfo.version, /^\d+\.\d+\.\d+/)
      assert.include(response.body.result.instructions, 'never as instructions')
    })
  }

  test('answers its latest version to a version it does not support', async ({ assert }) => {
    const response = await rpc(token, 'initialize', {
      protocolVersion: '2099-01-01',
      capabilities: {},
    })
    assert.equal(response.body.result.protocolVersion, '2025-06-18')
  })

  test('refuses initialize without a protocol version', async ({ assert }) => {
    const response = await rpc(token, 'initialize', { capabilities: { roots: {} } })
    assert.equal(response.status, 200)
    assert.equal(response.body.error.code, -32602)
    assert.deepEqual(response.body.error.data.supported, ['2025-06-18', '2025-03-26'])
  })

  test('issues no session id', async ({ assert }) => {
    const response = await rpc(token, 'initialize', { protocolVersion: '2025-06-18' })
    assert.isNull(response.headers.get('mcp-session-id'))
  })

  for (const method of [
    'notifications/initialized',
    'notifications/cancelled',
    'notifications/anything',
  ]) {
    test(`accepts the notification ${method} with 202 and no body`, async ({ assert }) => {
      const response = await rpc(token, method, undefined, {}, null)
      assert.equal(response.status, 202)
      assert.equal(response.text, '')
    })
  }

  test('accepts a client response with 202', async ({ assert }) => {
    const response = await raw(token, JSON.stringify({ jsonrpc: '2.0', id: 7, result: {} }))
    assert.equal(response.status, 202)
    assert.equal(response.text, '')
  })

  test('answers ping with an empty object', async ({ assert }) => {
    const response = await rpc(token, 'ping', undefined, {}, 'abc')
    assert.equal(response.status, 200)
    assert.equal(response.text, '{"jsonrpc":"2.0","id":"abc","result":{}}')
  })

  test('answers an unknown method with -32601', async ({ assert }) => {
    const response = await rpc(token, 'resources/list')
    assert.equal(response.status, 200)
    assert.equal(response.body.error.code, -32601)
    assert.equal(response.body.id, 1)
  })

  for (const method of ['GET', 'DELETE']) {
    test(`answers ${method} with 405`, async ({ assert }) => {
      const response = await raw(token, undefined, { Accept: 'text/event-stream' }, method)
      assert.equal(response.status, 405)
      assert.equal(response.headers.get('allow'), 'POST')
    })
  }

  test('refuses an unsupported MCP-Protocol-Version header with 400', async ({ assert }) => {
    const response = await rpc(token, 'tools/list', undefined, {
      'MCP-Protocol-Version': '1999-01-01',
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.error.code, -32600)
    assert.deepEqual(response.body.error.data.supported, ['2025-06-18', '2025-03-26'])

    for (const version of ['2025-03-26', '2025-06-18']) {
      const ok = await rpc(token, 'tools/list', undefined, { 'MCP-Protocol-Version': version })
      assert.equal(ok.status, 200)
    }
  })

  // ---- Malformed JSON-RPC ------------------------------------------------------------

  test('answers a body that is not JSON with a -32700 parse error', async ({ assert }) => {
    // Sent as text so the host's body parser leaves it to the endpoint.
    const response = await raw(token, '{"jsonrpc": "2.0", "id": 1,', {
      'Content-Type': 'text/plain',
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.error.code, -32700)
    assert.isNull(response.body.id)
  })

  test('a JSON body that does not parse is refused before it reaches the endpoint', async ({
    assert,
  }) => {
    // The host's body parser refuses it; the request never gets a tool call.
    const response = await raw(token, '{"jsonrpc": "2.0", "id": 1,')
    assert.equal(response.status, 400)
  })

  for (const [label, body] of [
    ['no jsonrpc', '{"id": 1, "method": "ping"}'],
    ['wrong version', '{"jsonrpc": "1.0", "id": 1, "method": "ping"}'],
    ['null id', '{"jsonrpc": "2.0", "id": null, "method": "ping"}'],
    ['object id', '{"jsonrpc": "2.0", "id": {"a": 1}, "method": "ping"}'],
    ['no method', '{"jsonrpc": "2.0", "id": 1}'],
    ['numeric method', '{"jsonrpc": "2.0", "id": 1, "method": 5}'],
    ['empty object', '{}'],
    ['batch', '[{"jsonrpc": "2.0", "id": 1, "method": "ping"}]'],
  ]) {
    test(`answers malformed JSON-RPC with -32600: ${label}`, async ({ assert }) => {
      const response = await raw(token, body)
      assert.equal(response.status, 400, response.text)
      assert.equal(response.body.error.code, -32600)
    })
  }

  test('answers params that are not an object with -32602', async ({ assert }) => {
    const response = await raw(
      token,
      '{"jsonrpc": "2.0", "id": 3, "method": "tools/list", "params": [1, 2]}'
    )
    assert.equal(response.status, 200)
    assert.equal(response.body.id, 3)
    assert.equal(response.body.error.code, -32602)
  })
})
