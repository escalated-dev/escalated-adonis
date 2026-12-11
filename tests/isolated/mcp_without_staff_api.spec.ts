import { test } from '@japa/runner'
import { testApp, type TestApp } from '../integration/helpers/app.js'
import { routeTable } from '../integration/helpers/route_table.js'
import { TEST_USERS } from '../integration/fixtures/user.js'
import { mcpRpc, mcpToken, setMcpConfig } from '../integration/helpers/mcp.js'

/*
|--------------------------------------------------------------------------
| The MCP server without the staff API (docs/mcp.md)
|--------------------------------------------------------------------------
|
| `api.enabled: false` registers none of the staff REST API, but the MCP
| endpoint is still there: an admin turning MCP on is enough. After
| escalated-laravel's McpWithoutStaffApiTest.
|
*/

test.group('MCP without the staff API', (group) => {
  let running: TestApp

  group.setup(async () => {
    running = await testApp({
      escalated: {
        api: { enabled: false, rateLimit: 1000, prefix: 'support/api/v1', tokenExpiryDays: null },
      },
    })
  })

  group.each.teardown(() => setMcpConfig(undefined))

  group.each.timeout(60_000)

  test('registers the endpoint and no staff API route', async ({ assert }) => {
    const names = routeTable(await running.app.container.make('router')).map((route) => route.name)
    assert.notInclude(names, 'escalated.api.tickets.index')
    assert.include(names, 'escalated.api.mcp')
  })

  test('answers 404 while MCP is off', async ({ assert }) => {
    const response = await mcpRpc(running.baseUrl, null, 'ping')
    assert.equal(response.status, 404)
  })

  test('works once MCP is on', async ({ assert }) => {
    setMcpConfig({ enabled: true })
    const token = await mcpToken(TEST_USERS.agent)

    const response = await mcpRpc(running.baseUrl, token, 'ping')
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.id, 1)
  })
})
