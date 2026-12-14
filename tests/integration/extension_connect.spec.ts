import { createRequire } from 'node:module'
import { test } from '@japa/runner'
import { InertiaClient, testApp, type TestApp } from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'

const manifest = createRequire(import.meta.url)('./fixtures/escalated-pages.json')
const api = '/support/api/v1'
const page = '/support/agent/connect-extension'
const list = '/support/agent/browser-extensions'
const id = 'a'.repeat(32)
const uri = 'https://' + id + '.chromiumapp.org/'
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const data = {
  redirect_uri: uri,
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  code_challenge_method: 'S256',
  client_name: 'x'.repeat(75),
  state: 'state',
}

test.group('Browser extension', (group) => {
  let app: TestApp
  group.setup(async () => {
    app = await testApp()
  })
  group.each.timeout(30000)
  const agent = () => new InertiaClient(app.baseUrl, { user: TEST_USERS.agent })
  const consent = async (client: InertiaClient) => {
    const res = await client.visit('GET', page + '?' + new URLSearchParams(data))
    if (res.status !== 200) throw new Error('consent page ' + res.status)
    const token = res.headers.get('set-cookie')?.match(/XSRF-TOKEN=([^;]+)/)?.[1]
    if (!token) throw new Error('missing CSRF token')
    return { headers: { 'X-XSRF-TOKEN': decodeURIComponent(token) }, res }
  }
  const approve = async () => {
    const client = agent()
    const { headers } = await consent(client)
    const res = await client.visit('POST', page + '/approve', { data, headers })
    const target = new URL(res.headers.get('x-inertia-location')!)
    if (
      res.status !== 409 ||
      target.origin + '/' !== uri ||
      target.searchParams.get('state') !== 'state'
    )
      throw new Error('bad consent')
    return target.searchParams.get('code')!
  }
  const exchange = (code: string, extra: Record<string, unknown> = {}) =>
    fetch(app.baseUrl + api + '/auth/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: uri, ...extra }),
    })
  const revoke = (token: string) =>
    fetch(app.baseUrl + api + '/auth/revoke', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    })
  test('returns signed-out agents to the original consent request after login', async ({
    assert,
  }) => {
    const path = page + '?' + new URLSearchParams(data)
    const res = await new InertiaClient(app.baseUrl).visit('GET', path)
    assert.equal(res.status, 302)
    assert.equal(res.location, '/login?return_to=' + encodeURIComponent(path))
  })
  test('public discovery and explicit consent', async ({ assert }) => {
    const meta = await fetch(app.baseUrl + api + '/meta', {
      headers: { Authorization: 'Bearer invalid' },
    })
    assert.equal(meta.status, 200)
    const info: any = await meta.json()
    assert.equal(info.backend, 'adonis')
    assert.equal(info.connect_url, app.baseUrl + page)
    assert.notProperty(info, 'backend_version')
    assert.include(meta.headers.get('vary') ?? '', 'Authorization')
    const client = agent()
    const { headers, res } = await consent(client)
    assert.equal(res.body.component, 'Escalated/Agent/ConnectExtension')
    for (const key of manifest.props[res.body.component].props) assert.property(res.body.props, key)
    assert.equal(res.body.props.extension_id, id)
    assert.lengthOf(res.body.props.client_name, 64)
    assert.equal(res.headers.get('x-frame-options'), 'DENY')
    const deny = await client.visit('POST', page + '/deny', { data, headers })
    assert.equal(deny.headers.get('x-inertia-location'), uri + '?error=access_denied&state=state')
  })
  test('rejects unsafe callbacks and approval without CSRF', async ({ assert }) => {
    for (const suffix of ['\n', '?q', 'other']) {
      const bad = await agent().visit(
        'GET',
        page + '?redirect_uri=' + encodeURIComponent(uri + suffix)
      )
      assert.equal(bad.status, 400)
      assert.isNull(bad.location)
    }
    assert.equal(
      await agent()
        .visit('POST', page + '/approve', { data })
        .then((result) => result.status),
      403
    )
  })
  test('redeems once and revokes on replay', async ({ assert }) => {
    const code = await approve()
    assert.equal(await exchange(code, { code_verifier: null }).then((result) => result.status), 422)
    const response = await exchange(code)
    assert.equal(response.status, 200)
    const body: any = await response.json()
    const row = await app.db.from('escalated_api_tokens').where('kind', 'browser_extension').first()
    assert.equal(row.extension_id, id)
    assert.notEqual(row.token, body.token)
    const mine = await agent().visit('GET', list)
    assert.equal(mine.body.component, 'Escalated/Agent/BrowserExtensions')
    for (const key of manifest.props[mine.body.component].props)
      assert.property(mine.body.props, key)
    assert.equal(mine.body.props.tokens[0].extension_id, id)
    assert.equal(await exchange(code).then((result) => result.status), 400)
    assert.equal(await revoke(body.token).then((result) => result.status), 401)
  })
  test('refuses a second attempt with a correct verifier and supports self-revocation', async ({
    assert,
  }) => {
    const code = await approve()
    assert.equal(
      await exchange(code, { code_verifier: 'a'.repeat(43) }).then((result) => result.status),
      400
    )
    assert.equal(await exchange(code).then((result) => result.status), 400)
    const body: any = await exchange(await approve()).then((response) => response.json())
    assert.equal(await revoke(body.token).then((result) => result.status), 204)
    assert.equal(await revoke(body.token).then((result) => result.status), 401)
  })
  test('checks staff membership, code expiry and connection ownership', async ({ assert }) => {
    const customer = new InertiaClient(app.baseUrl, { user: TEST_USERS.customer })
    assert.equal(
      await customer
        .visit('GET', page + '?' + new URLSearchParams(data))
        .then((result) => result.status),
      403
    )
    const code = await approve()
    await app.db
      .from('escalated_extension_codes')
      .where('used', false)
      .update({ expires_at: Date.now() - 1 })
    assert.equal(await exchange(code).then((result) => result.status), 400)
    const body: any = await exchange(await approve()).then((response) => response.json())
    const meta = await fetch(app.baseUrl + api + '/meta', {
      headers: { Authorization: 'Bearer ' + body.token },
    })
    const info: any = await meta.json()
    assert.isString(info.backend_version)
    const owner = agent()
    const row = await owner.visit('GET', list).then((res) => res.body.props.tokens[0])
    const admin = new InertiaClient(app.baseUrl, { user: TEST_USERS.admin })
    const target = list + '/' + row.id
    const other = await consent(admin)
    assert.equal(
      await admin
        .visit('DELETE', target, { headers: other.headers })
        .then((result) => result.status),
      404
    )
    assert.equal(await owner.visit('GET', list).then((res) => res.body.props.tokens[0].id), row.id)
    const own = await consent(owner)
    assert.equal(
      await owner.visit('DELETE', target, { headers: own.headers }).then((result) => result.status),
      303
    )
    assert.equal(await revoke(body.token).then((result) => result.status), 401)
  })
  test('throttles exchanges per IP independently of discovery', async ({ assert }) => {
    let response = await exchange('unknown')
    assert.equal(response.headers.get('x-ratelimit-limit'), '10')
    for (let i = 0; i < 10 && response.status !== 429; i++) response = await exchange('unknown')
    assert.equal(response.status, 429)
    assert.equal(await fetch(app.baseUrl + api + '/meta').then((result) => result.status), 200)
  })
})
