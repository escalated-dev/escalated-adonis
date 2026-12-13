import { test } from '@japa/runner'
import { InertiaClient, testApp, type TestApp, type Visit } from './helpers/app.js'
import { TEST_USERS, type TestUser } from './fixtures/user.js'
import { getConfig } from '../../src/helpers/config.js'
import { aiHttp, OpenAiCompatibleDriver } from '../../src/services/ai/ai_drivers.js'
import {
  AI_SETTING_KEYS,
  aiSetting,
  aiSettings,
  saveAiSettings,
} from '../../src/services/ai/ai_settings.js'

/*
|--------------------------------------------------------------------------
| Admin > Settings > AI assist (docs/ai-assist.md)
|--------------------------------------------------------------------------
|
| Settings, provider connections, Test connection, Fetch models and the
| usage log, after escalated-laravel's
| tests/Feature/AiAssist/AdminAiAssistSettingsTest. API keys go in and never
| come back out. Provider calls go to the fake below (`aiHttp.fetch`).
|
*/

const KEY = 'sk-admin-4b3c2d1e0f9a8877'
const PAGE = '/support/admin/settings/ai'

type Sent = { url: string; method: string; headers: Record<string, string>; body: any }
type Reply = { status?: number; json?: unknown; text?: string }

test.group('AI assist: admin settings', (group) => {
  let running: TestApp
  let sent: Sent[] = []
  let respond: (call: Sent) => Reply = () => ({ json: {} })
  const originalFetch = aiHttp.fetch
  let originalAi: unknown

  group.setup(async () => {
    running = await testApp()
    originalAi = (getConfig() as any).ai
    aiHttp.fetch = (async (input: any, init: any = {}) => {
      const headers: Record<string, string> = {}
      for (const [name, value] of Object.entries(init.headers ?? {})) {
        headers[name.toLowerCase()] = String(value)
      }
      const call = {
        url: String(input),
        method: init.method ?? 'GET',
        headers,
        body: init.body ? JSON.parse(init.body) : null,
      }
      sent.push(call)
      const reply = respond(call)
      return new Response(reply.text ?? JSON.stringify(reply.json ?? {}), {
        status: reply.status ?? 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof fetch
    return () => {
      aiHttp.fetch = originalFetch
      ;(getConfig() as any).ai = originalAi
    }
  })

  group.each.setup(async () => {
    sent = []
    respond = () => ({ json: {} })
    ;(getConfig() as any).ai = originalAi
    await running.db.from('escalated_ai_requests').delete()
    await running.db.from('escalated_ai_connections').delete()
    await running.db
      .from('escalated_settings')
      .whereIn('key', Object.keys(AI_SETTING_KEYS))
      .delete()
  })

  group.each.timeout(30_000)

  async function model() {
    const { default: AiConnection } = await import('../../src/models/ai_connection.js')
    return AiConnection
  }

  async function allConnections() {
    const AiConnection = await model()
    return AiConnection.all()
  }

  /** The saved key of a connection, read back from the database. */
  async function keyOf(id: number) {
    const row = await fresh(id)
    return row.apiKey()
  }

  async function connection(attributes: Record<string, unknown> = {}) {
    const AiConnection = await model()
    const row = new AiConnection()
    row.merge({
      name: 'OpenAI',
      driver: 'openai_compatible',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-test',
      isActive: true,
      ...attributes,
    })
    await row.setApiKey(KEY)
    await row.save()
    return row
  }

  async function fresh(id: number) {
    const AiConnection = await model()
    return AiConnection.findOrFail(id)
  }

  function admin(user: TestUser = TEST_USERS.admin) {
    return new InertiaClient(running.baseUrl, { user })
  }

  /** An Inertia form post, as the page makes it. */
  function form(method: string, path: string, data: unknown, user?: TestUser) {
    return admin(user).visit(method, path, { data, referer: PAGE })
  }

  /** A JSON call, as the page's fetch() makes it. */
  function json(method: string, path: string, data?: unknown, user?: TestUser) {
    return admin(user).visit(method, path, {
      data,
      inertia: false,
      headers: { Accept: 'application/json' },
    })
  }

  /** The flash a form post left for the page it redirects back to. */
  async function flashAfter(client: InertiaClient, method: string, path: string, data: unknown) {
    const response = await client.visit(method, path, { data, referer: PAGE })
    const page = await client.visit('GET', PAGE)
    return { response, flash: page.body.flash ?? {} }
  }

  function status(assert: any, visit: Visit, expected: number) {
    assert.equal(visit.status, expected, JSON.stringify(visit.body))
  }

  test('renders the page with every setting at its default and no key', async ({ assert }) => {
    const saved = await connection()
    const raw = await running.db.from('escalated_ai_connections').where('id', saved.id).first()

    const page = await admin().visit('GET', PAGE)
    status(assert, page, 200)
    assert.equal(page.body.component, 'Escalated/Admin/Settings/AiAssist')
    assert.deepEqual(page.body.props.settings, {
      ai_enabled: false,
      ai_default_connection_id: null,
      ai_feature_suggest_reply: true,
      ai_feature_summarize: true,
      ai_feature_rewrite: true,
      ai_instructions: '',
      ai_include_internal_notes: false,
      ai_include_customer_email: false,
      ai_knowledge_base: true,
      ai_max_output_tokens: 800,
      ai_temperature: 0.3,
      ai_requests_per_minute: 10,
      ai_log_content: false,
    })
    assert.deepEqual(page.body.props.connections, [
      {
        id: saved.id,
        name: 'OpenAI',
        driver: 'openai_compatible',
        base_url: 'https://api.openai.com/v1',
        model: 'gpt-test',
        is_active: true,
        api_key_set: true,
      },
    ])
    assert.deepEqual(page.body.props.drivers, ['openai_compatible', 'anthropic'])
    assert.deepEqual(page.body.props.usage, [])

    const body = JSON.stringify(page.body)
    assert.notInclude(body, KEY)
    assert.notInclude(body, raw.api_key)
  })

  test('reads config as the fallback until a setting is saved', async ({ assert }) => {
    ;(getConfig() as any).ai = { requestsPerMinute: 25, instructions: 'From config' }

    assert.equal(await aiSetting('ai_requests_per_minute'), 25)
    assert.equal(await aiSetting('ai_instructions'), 'From config')

    await saveAiSettings({ ai_requests_per_minute: 5 })
    assert.equal(await aiSetting('ai_requests_per_minute'), 5)
  })

  test('saves settings', async ({ assert }) => {
    const saved = await connection()

    const { response, flash } = await flashAfter(admin(), 'POST', PAGE, {
      ai_enabled: true,
      ai_default_connection_id: saved.id,
      ai_feature_suggest_reply: true,
      ai_feature_summarize: false,
      ai_feature_rewrite: true,
      ai_instructions: 'Sign off as Support.',
      ai_include_internal_notes: true,
      ai_include_customer_email: false,
      ai_knowledge_base: false,
      ai_max_output_tokens: 1200,
      ai_temperature: 0.7,
      ai_requests_per_minute: 30,
      ai_log_content: true,
    })
    assert.equal(response.status, 302)
    assert.notProperty(flash, 'errors')
    assert.equal(flash.success, 'AI assist settings updated.')

    const settings = await aiSettings()
    assert.isTrue(settings.ai_enabled)
    assert.equal(settings.ai_default_connection_id, saved.id)
    assert.isFalse(settings.ai_feature_summarize)
    assert.equal(settings.ai_instructions, 'Sign off as Support.')
    assert.isTrue(settings.ai_include_internal_notes)
    assert.isFalse(settings.ai_knowledge_base)
    assert.equal(settings.ai_max_output_tokens, 1200)
    assert.equal(settings.ai_temperature, 0.7)
    assert.equal(settings.ai_requests_per_minute, 30)
    assert.isTrue(settings.ai_log_content)
  })

  test('refuses to turn AI assist on without an active connection, or with an unknown default', async ({
    assert,
  }) => {
    let result = await flashAfter(admin(), 'POST', PAGE, { ai_enabled: true })
    assert.property(result.flash.errors ?? {}, 'ai_enabled')
    const row = await running.db.from('escalated_settings').where('key', 'ai_enabled').first()
    assert.notExists(row)

    result = await flashAfter(admin(), 'POST', PAGE, { ai_default_connection_id: 999 })
    assert.property(result.flash.errors ?? {}, 'ai_default_connection_id')

    result = await flashAfter(admin(), 'POST', PAGE, {
      ai_temperature: 5,
      ai_requests_per_minute: 0,
    })
    assert.property(result.flash.errors ?? {}, 'ai_temperature')
    assert.property(result.flash.errors ?? {}, 'ai_requests_per_minute')
  })

  test('adds a connection with the key encrypted at rest', async ({ assert }) => {
    const { flash } = await flashAfter(admin(), 'POST', `${PAGE}/connections`, {
      name: 'OpenRouter',
      driver: 'openai_compatible',
      base_url: 'https://openrouter.ai/api/v1/',
      api_key: KEY,
      model: 'openai/gpt-test',
    })
    assert.notProperty(flash, 'errors')

    const rows = await allConnections()
    assert.lengthOf(rows, 1)
    const [saved] = rows
    assert.equal(saved.baseUrl, 'https://openrouter.ai/api/v1')
    assert.isTrue(saved.isActive)
    assert.equal(await saved.apiKey(), KEY)
    const raw = await running.db.from('escalated_ai_connections').where('id', saved.id).first()
    assert.notInclude(String(raw.api_key), KEY)
    assert.notProperty(saved.serialize(), 'api_key')
    assert.notProperty(saved.serialize(), 'apiKeySealed')
  })

  test('adds a local connection without a key', async ({ assert }) => {
    const { flash } = await flashAfter(admin(), 'POST', `${PAGE}/connections`, {
      name: 'Ollama',
      driver: 'openai_compatible',
      base_url: 'http://localhost:11434/v1',
      model: 'llama3.2',
    })
    assert.notProperty(flash, 'errors')

    const [saved] = await allConnections()
    assert.isFalse(saved.hasApiKey())
  })

  test('validates connections', async ({ assert }) => {
    const { flash } = await flashAfter(admin(), 'POST', `${PAGE}/connections`, {
      name: '',
      driver: 'gemini_native',
      base_url: 'ftp://example.com',
      model: '',
    })
    assert.includeMembers(Object.keys(flash.errors ?? {}), ['name', 'driver', 'base_url', 'model'])
    assert.lengthOf(await allConnections(), 0)
  })

  test('keeps the stored key when the edit leaves it blank or masked, and replaces or clears it on request', async ({
    assert,
  }) => {
    const saved = await connection()
    const fields = {
      name: 'Renamed',
      driver: 'openai_compatible',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-new',
      is_active: true,
    }
    const path = `${PAGE}/connections/${saved.id}`

    let result = await flashAfter(admin(), 'PUT', path, { ...fields, api_key: '' })
    assert.notProperty(result.flash, 'errors')
    let row = await fresh(saved.id)
    assert.equal(row.name, 'Renamed')
    assert.equal(row.model, 'gpt-new')
    assert.equal(await row.apiKey(), KEY)

    await form('PUT', path, { ...fields, api_key: '********' })
    assert.equal(await keyOf(saved.id), KEY)

    await form('PUT', path, { ...fields, api_key: 'sk-new-key' })
    assert.equal(await keyOf(saved.id), 'sk-new-key')

    await form('PUT', path, { ...fields, clear_api_key: true })
    row = await fresh(saved.id)
    assert.isFalse(row.hasApiKey())
  })

  test('deletes a connection and clears it as the default', async ({ assert }) => {
    const saved = await connection()
    await saveAiSettings({ ai_default_connection_id: saved.id })

    const response = await form('DELETE', `${PAGE}/connections/${saved.id}`, {})
    assert.equal(response.status, 302)

    assert.lengthOf(await allConnections(), 0)
    assert.isNull(await aiSetting('ai_default_connection_id'))
  })

  test('tests a saved connection with a one-line prompt and never returns the key', async ({
    assert,
  }) => {
    respond = () => ({ json: { model: 'gpt-test', choices: [{ message: { content: 'OK' } }] } })
    const saved = await connection()

    const response = await json('POST', `${PAGE}/test`, { connection_id: saved.id })
    status(assert, response, 200)
    assert.isTrue(response.body.ok)
    assert.equal(response.body.model, 'gpt-test')
    assert.notInclude(JSON.stringify(response.body), KEY)

    assert.equal(sent[0].headers['authorization'], `Bearer ${KEY}`)
    assert.include(sent[0].body.messages[1].content, 'OK')
    const logged = await running.db.from('escalated_ai_requests').count('* as total').first()
    assert.equal(Number(logged.total), 0)
  })

  test('tests unsaved form values, using the saved key when the form leaves it blank', async ({
    assert,
  }) => {
    respond = () => ({ json: { content: [{ type: 'text', text: 'OK' }] } })
    const saved = await connection({
      name: 'Anthropic',
      driver: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-old',
    })

    const response = await json('POST', `${PAGE}/test`, {
      connection_id: saved.id,
      driver: 'anthropic',
      base_url: 'https://api.anthropic.com/v1',
      model: 'claude-test',
      api_key: '',
    })
    status(assert, response, 200)
    assert.isTrue(response.body.ok)

    assert.equal(sent[0].url, 'https://api.anthropic.com/v1/messages')
    assert.equal(sent[0].headers['x-api-key'], KEY)
    assert.equal(sent[0].body.model, 'claude-test')

    // The saved connection itself did not change.
    const unchanged = await fresh(saved.id)
    assert.equal(unchanged.model, 'claude-old')
  })

  test('reports the provider error from a test', async ({ assert }) => {
    respond = () => ({
      status: 404,
      json: { error: { message: 'The model `gpt-nope` does not exist' } },
    })

    const response = await json('POST', `${PAGE}/test`, {
      driver: 'openai_compatible',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-nope',
      api_key: 'sk-x',
    })
    status(assert, response, 200)
    assert.isFalse(response.body.ok)
    assert.equal(
      response.body.message,
      'The provider answered 404: The model `gpt-nope` does not exist'
    )
  })

  test('declines a provider response above the byte limit', async ({ assert }) => {
    class SmallResponseDriver extends OpenAiCompatibleDriver {
      protected readonly maxResponseBytes = 4
    }
    respond = () => ({ json: { data: [] } })
    await assert.rejects(
      () =>
        new SmallResponseDriver().models({
          driver: 'openai_compatible',
          baseUrl: 'https://provider.example',
          apiKey: '',
          model: '',
        }),
      /size limit/
    )
  })

  test('fetches the model list from either driver', async ({ assert }) => {
    respond = (call) =>
      call.url.startsWith('https://api.openai.com/v1/models')
        ? { json: { data: [{ id: 'gpt-b' }, { id: 'gpt-a' }, { id: 'gpt-a' }] } }
        : {
            json: {
              data: [
                { id: 'claude-z', type: 'model' },
                { id: 'claude-a', type: 'model' },
              ],
            },
          }
    const saved = await connection()

    let response = await json('POST', `${PAGE}/models`, { connection_id: saved.id })
    status(assert, response, 200)
    assert.deepEqual(response.body, { models: ['gpt-a', 'gpt-b'] })

    response = await json('POST', `${PAGE}/models`, {
      driver: 'anthropic',
      base_url: 'https://api.anthropic.com',
      api_key: 'sk-ant-x',
    })
    status(assert, response, 200)
    assert.deepEqual(response.body, { models: ['claude-a', 'claude-z'] })

    const last = sent[sent.length - 1]
    assert.equal(last.method, 'GET')
    assert.isTrue(last.url.startsWith('https://api.anthropic.com/v1/models'))
    assert.equal(last.headers['x-api-key'], 'sk-ant-x')
    assert.equal(last.headers['anthropic-version'], '2023-06-01')
  })

  test('answers 422 when the model list cannot be fetched', async ({ assert }) => {
    respond = () => ({ status: 502, text: '<html>Bad gateway</html>' })

    const response = await json('POST', `${PAGE}/models`, {
      driver: 'openai_compatible',
      base_url: 'https://example.test/v1',
    })
    status(assert, response, 422)
    assert.equal(response.body.message, 'The provider answered 502.')
  })

  test('lists the last 100 requests without their content', async ({ assert }) => {
    const saved = await connection()
    const { default: AiRequest } = await import('../../src/models/ai_request.js')
    for (let n = 0; n < 101; n++) {
      await AiRequest.create({
        userId: TEST_USERS.agent.id,
        aiConnectionId: saved.id,
        feature: 'summarize',
        model: 'gpt-test',
        inputTokens: 10,
        outputTokens: 5,
        durationMs: 400,
        status: 'success',
        prompt: 'PROMPT TEXT',
        response: 'RESPONSE TEXT',
      })
    }

    const response = await json('GET', `${PAGE}/usage`)
    status(assert, response, 200)
    assert.lengthOf(response.body.data, 100)
    const first = response.body.data[0]
    assert.containsSubset(first, {
      agent: TEST_USERS.agent.name,
      feature: 'summarize',
      connection: 'OpenAI',
      model: 'gpt-test',
      input_tokens: 10,
      output_tokens: 5,
      duration_ms: 400,
      status: 'success',
      error: null,
    })
    assert.properties(first, ['id', 'created_at'])
    const body = JSON.stringify(response.body)
    assert.notInclude(body, 'PROMPT TEXT')
    assert.notInclude(body, 'RESPONSE TEXT')
  })

  test('keeps agents out of the admin AI routes', async ({ assert }) => {
    const saved = await connection()
    const agent = TEST_USERS.agent

    status(assert, await json('GET', PAGE, undefined, agent), 403)
    status(assert, await json('POST', PAGE, { ai_enabled: true }, agent), 403)
    status(assert, await json('POST', `${PAGE}/test`, { connection_id: saved.id }, agent), 403)
    status(assert, await json('POST', `${PAGE}/models`, { connection_id: saved.id }, agent), 403)
    status(assert, await json('GET', `${PAGE}/usage`, undefined, agent), 403)

    assert.lengthOf(sent, 0)
  })

  test('never sends a saved key to a different server without the key being typed again', async ({
    assert,
  }) => {
    const saved = await connection()
    const fields = {
      name: 'OpenAI',
      driver: 'openai_compatible',
      model: 'gpt-test',
      is_active: true,
    }

    let response = await json('POST', `${PAGE}/test`, {
      connection_id: saved.id,
      base_url: 'https://attacker.example/v1',
    })
    status(assert, response, 422)
    assert.equal(
      response.body.message,
      'Enter the API key again when you change the server it is sent to.'
    )

    response = await json('POST', `${PAGE}/models`, {
      connection_id: saved.id,
      base_url: 'https://attacker.example/v1',
    })
    status(assert, response, 422)

    const moved = await flashAfter(admin(), 'PUT', `${PAGE}/connections/${saved.id}`, {
      ...fields,
      base_url: 'https://attacker.example/v1',
    })
    assert.property(moved.flash.errors ?? {}, 'api_key')
    const kept = await fresh(saved.id)
    assert.equal(kept.baseUrl, 'https://api.openai.com/v1')

    assert.lengthOf(sent, 0)

    // A new path on the same server keeps the key, and so does a new key on a new server.
    const samePath = await flashAfter(admin(), 'PUT', `${PAGE}/connections/${saved.id}`, {
      ...fields,
      base_url: 'https://api.openai.com/v2',
    })
    assert.notProperty(samePath.flash, 'errors')
    assert.equal(await keyOf(saved.id), KEY)

    const newServer = await flashAfter(admin(), 'PUT', `${PAGE}/connections/${saved.id}`, {
      ...fields,
      base_url: 'https://other.example/v1',
      api_key: 'sk-other',
    })
    assert.notProperty(newServer.flash, 'errors')
    assert.equal(await keyOf(saved.id), 'sk-other')
  })
})
