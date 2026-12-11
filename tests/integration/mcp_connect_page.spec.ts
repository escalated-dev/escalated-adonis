import { test } from '@japa/runner'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { InertiaClient, sqlTimestamp, testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS, type TestUser } from './fixtures/user.js'
import { mcpRpc, setMcpConfig, statusOf, maxId } from './helpers/mcp.js'

/*
|--------------------------------------------------------------------------
| "Connect an AI assistant" and Admin > Settings > MCP server (docs/mcp.md)
|--------------------------------------------------------------------------
|
| After escalated-laravel's tests/Feature/Mcp/McpConnectPageTest.
|
*/

const MANIFEST = createRequire(import.meta.url)('./fixtures/escalated-pages.json')

const PAGE = '/support/agent/ai-assistants'
const TOKENS = '/support/agent/ai-assistants/tokens'
const ADMIN_PAGE = '/support/admin/settings/mcp'

test.group('MCP connect page and settings', (group) => {
  let running: TestApp
  let firstTokenId = 0

  group.setup(async () => {
    running = await testApp()
    firstTokenId = await maxId(running.db, 'escalated_api_tokens')
    return async () => {
      setMcpConfig(undefined)
      await running.db.from('escalated_api_tokens').where('id', '>', firstTokenId).delete()
    }
  })

  group.each.setup(async () => {
    setMcpConfig(undefined)
    await running.db.from('escalated_settings').where('key', 'like', 'mcp_%').delete()
    await running.db.from('escalated_api_tokens').where('id', '>', firstTokenId).delete()
  })

  group.each.timeout(30_000)

  // ---- Helpers -------------------------------------------------------------------

  const as = (user: TestUser) => new InertiaClient(running.baseUrl, { user })

  function json(user: TestUser, method: string, path: string, data?: unknown) {
    return as(user).visit(method, path, {
      data,
      inertia: false,
      headers: { Accept: 'application/json' },
    })
  }

  async function propsOf(user: TestUser, path: string) {
    const page = await as(user).visit('GET', path)
    return page.body.props
  }

  async function turnOn() {
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    await EscalatedSetting.set('mcp_enabled', '1')
  }

  async function makeToken(user: TestUser, name: string, kind: string | null = 'mcp') {
    const { default: ApiToken } = await import('../../src/models/api_token.js')
    return ApiToken.createToken(user as any, name, ['agent'], null, kind)
  }

  async function tokenModel() {
    const { default: ApiToken } = await import('../../src/models/api_token.js')
    return ApiToken
  }

  async function connectUrlFor(user: TestUser) {
    const shared = await sharedFor(user)
    return shared.mcp_connect_url
  }

  async function sharedFor(user: TestUser) {
    const { escalatedSharedData } = await import('../../src/support/shared_data.js')
    return escalatedSharedData({
      auth: { user },
      request: { protocol: () => 'http', host: () => 'help.example.test' },
    })
  }

  // ---- Off (the default) -------------------------------------------------------------

  test('answers 404 on every agent route while MCP is off', async ({ assert }) => {
    const { token } = await makeToken(TEST_USERS.agent, 'MCP: Old')

    assert.equal(await statusOf(as(TEST_USERS.agent).visit('GET', PAGE)), 404)
    assert.equal(await statusOf(json(TEST_USERS.agent, 'POST', TOKENS, { name: 'Laptop' })), 404)
    assert.equal(await statusOf(json(TEST_USERS.agent, 'DELETE', `${TOKENS}/${token.id}`)), 404)

    const ApiToken = await tokenModel()
    assert.isNotNull(await ApiToken.find(token.id))
  })

  test('shares no connect page link while MCP is off', async ({ assert }) => {
    assert.notProperty(await sharedFor(TEST_USERS.agent), 'mcp_connect_url')
  })

  // ---- On ------------------------------------------------------------------------

  test('shares the connect page link with agents only while MCP is on', async ({ assert }) => {
    await turnOn()

    assert.equal(await connectUrlFor(TEST_USERS.agent), `http://help.example.test${PAGE}`)
    assert.notProperty(await sharedFor(TEST_USERS.customer), 'mcp_connect_url')
  })

  test("renders the connect page with the endpoint, the agent's MCP tokens and what assistants may do", async ({
    assert,
  }) => {
    await turnOn()
    const { token: mine } = await makeToken(TEST_USERS.agent, 'MCP: Laptop')
    await makeToken(TEST_USERS.agent, 'Admin-made', null)
    await makeToken(TEST_USERS.admin, 'MCP: Theirs')

    const page = await as(TEST_USERS.agent).visit('GET', PAGE)

    assert.equal(page.status, 200, JSON.stringify(page.body))
    assert.equal(page.body.component, 'Escalated/Agent/ConnectAiAssistant')
    const props = page.body.props
    assert.equal(props.mcp_url, `${running.baseUrl}/support/api/v1/mcp`)
    assert.equal(props.create_url, `${running.baseUrl}${TOKENS}`)
    assert.equal(props.revoke_url_template, `${running.baseUrl}${TOKENS}/__ID__`)
    assert.deepEqual(props.settings, { allow_customer_replies: false, allow_ticket_updates: true })
    assert.lengthOf(props.tokens, 1)
    assert.containsSubset(props.tokens[0], { id: mine.id, name: 'Laptop', last_used_at: null })
    assert.notProperty(props.tokens[0], 'token')
  })

  test('creates a token once: an agent MCP token, shown in the answer and never again', async ({
    assert,
  }) => {
    await turnOn()

    const response = await json(TEST_USERS.agent, 'POST', TOKENS, {
      name: '  Claude Code on my laptop ',
    })

    assert.equal(response.status, 201, JSON.stringify(response.body))
    assert.include(response.headers.get('cache-control') ?? '', 'no-store')
    assert.equal(response.body.token.name, 'Claude Code on my laptop')
    assert.equal(response.body.mcp_url, `${running.baseUrl}/support/api/v1/mcp`)

    const plain: string = response.body.plain_text_token
    const ApiToken = await tokenModel()
    const token = await ApiToken.findOrFail(response.body.token.id)
    assert.match(plain, /^[0-9a-f]{64}$/)
    assert.equal(token.name, 'MCP: Claude Code on my laptop')
    assert.equal(token.kind, 'mcp')
    assert.deepEqual(token.abilities, ['agent'])
    assert.isNull(token.expiresAt)
    assert.equal(token.token, createHash('sha256').update(plain).digest('hex'))
    assert.equal(String(token.tokenableId), String(TEST_USERS.agent.id))

    // It works on the MCP endpoint as this agent.
    assert.equal(await statusOf(mcpRpc(running.baseUrl, plain, 'ping')), 200)

    // The page lists it without the secret.
    const page = await as(TEST_USERS.agent).visit('GET', PAGE)
    assert.lengthOf(page.body.props.tokens, 1)
    assert.notProperty(page.body.props.tokens[0], 'token')
    assert.notProperty(page.body.props.tokens[0], 'plain_text_token')
  })

  for (const name of ['', '   ', 'x'.repeat(65), null, ['a']]) {
    test(`needs a name for a new token: ${JSON.stringify(name)}`, async ({ assert }) => {
      await turnOn()

      const response = await json(TEST_USERS.agent, 'POST', TOKENS, { name })
      assert.equal(response.status, 422)
      assert.property(response.body.errors, 'name')

      const ApiToken = await tokenModel()
      assert.lengthOf(await ApiToken.query().where('id', '>', firstTokenId), 0)
    })
  }

  test("revokes the agent's own MCP token, and no other", async ({ assert }) => {
    await turnOn()
    const { token: mine } = await makeToken(TEST_USERS.agent, 'MCP: Laptop')
    const { token: theirs } = await makeToken(TEST_USERS.admin, 'MCP: Theirs')
    const { token: notMcp } = await makeToken(TEST_USERS.agent, 'Admin-made', null)

    assert.equal(await statusOf(json(TEST_USERS.agent, 'DELETE', `${TOKENS}/${theirs.id}`)), 404)
    assert.equal(await statusOf(json(TEST_USERS.agent, 'DELETE', `${TOKENS}/${notMcp.id}`)), 404)
    const revoked = await json(TEST_USERS.agent, 'DELETE', `${TOKENS}/${mine.id}`)
    assert.equal(revoked.status, 200)
    assert.equal(revoked.body.message, 'Token revoked.')

    const ApiToken = await tokenModel()
    assert.isNull(await ApiToken.find(mine.id))
    assert.isNotNull(await ApiToken.find(theirs.id))
    assert.isNotNull(await ApiToken.find(notMcp.id))
  })

  test('refuses the connect page to a user without agent access', async ({ assert }) => {
    await turnOn()
    assert.equal(await statusOf(json(TEST_USERS.customer, 'GET', PAGE)), 403)
  })

  // ---- Admin > Settings > MCP server -----------------------------------------------------

  test('shows the MCP settings with their defaults', async ({ assert }) => {
    const page = await as(TEST_USERS.admin).visit('GET', ADMIN_PAGE)

    assert.equal(page.status, 200, JSON.stringify(page.body))
    assert.equal(page.body.component, 'Escalated/Admin/Settings/Mcp')
    assert.deepEqual(page.body.props.settings, {
      mcp_enabled: false,
      mcp_allow_customer_replies: false,
      mcp_allow_ticket_updates: true,
    })
    assert.equal(page.body.props.mcp_url, `${running.baseUrl}/support/api/v1/mcp`)
    assert.equal(page.body.props.connect_url, `${running.baseUrl}${PAGE}`)
    assert.equal(page.body.props.update_url, `${running.baseUrl}${ADMIN_PAGE}`)
  })

  test('saves the MCP settings to the settings store', async ({ assert }) => {
    const client = as(TEST_USERS.admin)
    const response = await client.visit('POST', ADMIN_PAGE, {
      data: {
        mcp_enabled: true,
        mcp_allow_customer_replies: true,
        mcp_allow_ticket_updates: false,
      },
      referer: ADMIN_PAGE,
    })
    assert.equal(response.status, 302)
    const page = await client.visit('GET', ADMIN_PAGE)
    assert.equal(page.body.flash?.success, 'MCP settings updated.')

    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    assert.equal(await EscalatedSetting.get('mcp_enabled'), '1')
    assert.equal(await EscalatedSetting.get('mcp_allow_customer_replies'), '1')
    assert.equal(await EscalatedSetting.get('mcp_allow_ticket_updates'), '0')
  })

  test('validates the MCP settings', async ({ assert }) => {
    const client = as(TEST_USERS.admin)
    await client.visit('POST', ADMIN_PAGE, { data: { mcp_enabled: 'maybe' }, referer: ADMIN_PAGE })
    const page = await client.visit('GET', ADMIN_PAGE)

    assert.includeMembers(Object.keys(page.body.flash?.errors ?? {}), [
      'mcp_enabled',
      'mcp_allow_customer_replies',
      'mcp_allow_ticket_updates',
    ])
    const { default: EscalatedSetting } = await import('../../src/models/escalated_setting.js')
    assert.isNull(await EscalatedSetting.get('mcp_enabled'))
  })

  test('keeps the MCP settings from agents', async ({ assert }) => {
    assert.equal(await statusOf(json(TEST_USERS.agent, 'GET', ADMIN_PAGE)), 403)
    assert.equal(
      await statusOf(json(TEST_USERS.agent, 'POST', ADMIN_PAGE, { mcp_enabled: true })),
      403
    )
  })

  test('links the MCP settings page from the main settings page', async ({ assert }) => {
    // The migration seeds settings with JS dates, which SQLite keeps as numbers
    // that the settings model cannot read back.
    await running.db
      .from('escalated_settings')
      .update({ created_at: sqlTimestamp(), updated_at: sqlTimestamp() })
    const page = await as(TEST_USERS.admin).visit('GET', '/support/admin/settings')

    assert.equal(page.body.component, 'Escalated/Admin/Settings', JSON.stringify(page.body))
    assert.containsSubset(page.body.props.setting_pages[0], {
      key: 'mcp',
      label: 'MCP server',
      url: `${running.baseUrl}${ADMIN_PAGE}`,
    })
  })

  test('sends both pages exactly the props their components declare', async ({ assert }) => {
    await turnOn()
    const sent = async (user: TestUser, path: string) =>
      Object.keys(await propsOf(user, path)).sort()

    assert.deepEqual(
      await sent(TEST_USERS.agent, PAGE),
      MANIFEST.props['Escalated/Agent/ConnectAiAssistant'].props
    )
    assert.deepEqual(
      await sent(TEST_USERS.admin, ADMIN_PAGE),
      MANIFEST.props['Escalated/Admin/Settings/Mcp'].props
    )
  })
})
