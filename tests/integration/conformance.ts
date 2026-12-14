import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import {
  TEST_SESSION_USER,
  InertiaClient,
  testApp,
  closeTestApp,
  sqlTimestamp,
} from './helpers/app.js'
import { TEST_USERS } from './fixtures/user.js'
import { mcpToken } from './helpers/mcp.js'

const secret = () => randomBytes(32).toString('hex')
const cwd = process.argv[2]
if (!cwd) throw new Error('Pass the path to the shared HTTP suite')
const session = 'staff_session=' + secret()
const inbound = secret()
const app = await testApp({
  escalated: {
    mcp: { enabled: true },
    inboundEmail: { enabled: true, postmark: { token: inbound } },
  },
  routerMiddleware: [
    async () => ({
      default: class {
        async handle(ctx: any, next: () => Promise<any>) {
          if (ctx.request.header('cookie') === session) {
            ctx.session.put(TEST_SESSION_USER, TEST_USERS.admin.id)
            ctx.auth.user = TEST_USERS.admin
          }
          return next()
        }
      },
    }),
  ],
})
try {
  const { default: Ticket } = await import('../../src/models/ticket.js')
  const { default: Macro } = await import('../../src/models/macro.js')
  const { default: CannedResponse } = await import('../../src/models/canned_response.js')
  const { default: Department } = await import('../../src/models/department.js')
  const { default: Setting } = await import('../../src/models/escalated_setting.js')
  const { default: ApiToken } = await import('../../src/models/api_token.js')
  await app.db
    .from('escalated_settings')
    .update({ created_at: sqlTimestamp(), updated_at: sqlTimestamp() })
  await Setting.set('inbound_email_enabled', 'true')
  await Setting.set('mcp_enabled', 'true')
  const department = await Department.create({ name: 'Support', slug: 'support', isActive: true })
  for (let i = 1; i <= 4; i++) {
    await Ticket.create({
      reference: 'TKT-100' + i,
      requesterType: 'User',
      requesterId: TEST_USERS.customer.id,
      subject: 'Question ' + i,
      description: 'Help please',
      status: 'open',
      priority: 'medium',
      ticketType: 'question',
      channel: 'web',
      slaFirstResponseBreached: false,
      slaResolutionBreached: false,
      assignedTo: i === 1 ? TEST_USERS.agent.id : null,
      departmentId: department.id,
    } as any)
  }
  await Macro.create({
    name: 'Raise priority',
    actions: [{ type: 'priority', value: 'high' }],
    isShared: true,
    order: 1,
  })
  await CannedResponse.create({ title: 'Greeting', body: 'Hello!', isShared: true })
  const issue = async (admin = false) => {
    const token = await ApiToken.createToken(
      (admin ? TEST_USERS.admin : TEST_USERS.agent) as any,
      'Conformance',
      admin ? ['admin', 'agent'] : ['agent'],
      null
    )
    return token.plainTextToken
  }
  const uri = 'https://' + 'a'.repeat(32) + '.chromiumapp.org/'
  const approve = async () => {
    const page = '/support/agent/connect-extension'
    const data = {
      redirect_uri: uri,
      code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
      code_challenge_method: 'S256',
      client_name: 'Conformance',
      state: secret(),
    }
    const client = new InertiaClient(app.baseUrl, { user: TEST_USERS.agent })
    const res = await client.visit('GET', page + '?' + new URLSearchParams(data))
    const token = res.headers.get('set-cookie')?.match(/XSRF-TOKEN=([^;]+)/)?.[1]
    if (!token) throw new Error('Missing CSRF token')
    const approval = await client.visit('POST', page + '/approve', {
      data,
      headers: { 'X-XSRF-TOKEN': decodeURIComponent(token) },
    })
    const code = new URL(approval.headers.get('x-inertia-location')!).searchParams.get('code')
    if (!code) throw new Error('Missing code')
    return code
  }
  const fixtures: Record<string, string> = {
    URL: app.baseUrl + '/support/api/v1',
    TOKEN: await issue(),
    ADMIN_TOKEN: await issue(true),
    REVOCABLE_TOKEN: await issue(),
    MCP_TOKEN: await mcpToken(TEST_USERS.agent),
    POSTMARK_AUTH: 'basic',
    POSTMARK_TOKEN: inbound,
    POSTMARK_PATH: '/support/inbound/postmark',
    WEB_SESSION: session,
    WEB_PREFIX: '/support',
    PAGES: resolve('tests/integration/fixtures/escalated-pages.json'),
    CONNECT_CODE: await approve(),
    CONNECT_CODE_2: await approve(),
    CONNECT_REDIRECT_URI: uri,
    CONNECT_VERIFIER: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    FORBIDDEN_TRANSITION: 'open:live',
  }
  const env = { ...process.env }
  for (const [k, v] of Object.entries(fixtures)) {
    if (process.env.GITHUB_ACTIONS) process.stdout.write('::add-mask::' + v + '\n')
    env['ESCALATED_CONFORMANCE_' + k] = v
  }
  for (const script of ['test', 'test:mail', 'test:mcp', 'test:ui']) {
    const code = await new Promise<number | null>((done, fail) => {
      const mode = script.split(':')[1]
      const args = mode ? ['--config', 'vitest.' + mode + '.config.ts'] : []
      const child = spawn(
        process.execPath,
        [resolve(cwd, 'node_modules/vitest/vitest.mjs'), 'run', ...args],
        { cwd, env, stdio: 'inherit' }
      )
      child.once('error', fail)
      child.once('exit', done)
    })
    if (code !== 0) process.exitCode = 1
  }
} finally {
  await closeTestApp()
}
