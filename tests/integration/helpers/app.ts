import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { IgnitorFactory } from '@adonisjs/core/factories'
import type { ApplicationService } from '@adonisjs/core/types'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { defineConfig as defineDatabaseConfig } from '@adonisjs/lucid'
import { defineConfig as defineSessionConfig } from '@adonisjs/session'
import { defineConfig as defineDriveConfig, services as driveServices } from '@adonisjs/drive'
import User, { type TestUser } from '../fixtures/user.js'
import { hostImporter } from '../fixtures/importer.js'
import { captureCode } from '../fixtures/guest_codes.js'
import { isWidgetCsrfExempt } from '../../../src/support/widget_origins.js'
import { isSsoCsrfExempt } from '../../../src/support/sso.js'

/*
|--------------------------------------------------------------------------
| Integration test application
|--------------------------------------------------------------------------
|
| Boots the package inside a real AdonisJS application: router, body parser,
| session, Lucid on an in-memory SQLite database, and the Escalated provider,
| served over HTTP on a random local port.
|
| There is one application per test process. Adonis services such as
| `@adonisjs/core/services/emitter` bind to the application that boots first,
| so a second boot in the same process would leave them pointing at a stopped
| one. Every integration spec shares this instance, and bin/test.ts closes it
| when the run ends.
|
| The host application is played by `tests/integration/fixtures`: its
| `start/kernel.ts` (named middleware), its `auth` middleware and its user model,
| reached through the aliases in that directory's package.json `imports`, as a
| host reaches `#start/kernel` and `#models/user`.
|
| The one stand-in is Inertia. Controllers render through `ctx.inertia.render`;
| the double below answers with the component and props as JSON, plus the flash
| messages that page would see. That is what an Inertia visit receives, minus
| the root view and Vite.
|
*/

/** The header the fixture `auth` middleware reads the signed-in user's id from. */
export const TEST_USER_HEADER = 'x-test-user-id'

/** Where the stand-in session guard keeps the signed-in user's id (see `login` below). */
export const TEST_SESSION_USER = 'test_auth_user_id'

/** The signed-in user: the header's, else the one the session guard signed in. */
export async function currentTestUser(ctx: HttpContext) {
  const id = ctx.request.header(TEST_USER_HEADER) ?? ctx.session?.get(TEST_SESSION_USER) ?? ''
  return User.find(id)
}

class InertiaStandIn {
  async handle(ctx: HttpContext, next: NextFn) {
    const emitter = await ctx.containerResolver.make('emitter')
    ;(ctx as any).auth = {
      user: await currentTestUser(ctx),
      // Plays @adonisjs/auth's session guard: `ctx.auth.use(guard).login(user)`
      // keeps the user in the session and emits the guard's login event.
      use: (guard?: string) => ({
        login: async (user: TestUser) => {
          ctx.session.put(TEST_SESSION_USER, user.id)
          ;(ctx as any).auth.user = user
          ;(ctx as any).auth.lastGuard = guard ?? 'web'
          await emitter.emit('session_auth:login_succeeded' as any, {
            ctx,
            guardName: guard ?? 'web',
            user,
            sessionId: ctx.session.sessionId,
          })
          ctx.session.regenerate()
        },
      }),
    }
    ;(ctx as any).inertia = {
      render: (component: string, props: Record<string, unknown> = {}) =>
        ctx.response.json({ component, props, flash: ctx.session.flashMessages.all() }),
    }
    return next()
  }
}

/**
 * Plays `@adonisjs/shield`'s CSRF guard, configured the way the embedding guide
 * tells a host to: `csrf.exceptRoutes: (ctx) => isWidgetCsrfExempt(ctx)`. Like
 * shield 9 it calls a function `exceptRoutes` with the context, then refuses a
 * state-changing request without a valid token with 403.
 *
 * Off unless a spec sets `globalThis.__escalated_test_csrf`, so suites that
 * post forms without tokens are unaffected.
 */
class CsrfStandIn {
  async handle(ctx: HttpContext, next: NextFn) {
    if (!(globalThis as any).__escalated_test_csrf) return next()
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(ctx.request.method())) return next()

    const exceptRoutes = (context: HttpContext) =>
      isSsoCsrfExempt(context) || isWidgetCsrfExempt(context)
    if (exceptRoutes(ctx)) return next()

    const token = ctx.request.header('x-csrf-token')
    if (!token || token !== ctx.session.get('csrf-secret')) {
      return ctx.response.forbidden({ error: 'Invalid or expired CSRF token' })
    }
    return next()
  }
}

/**
 * Without a registered handler, an exception thrown while handling a request
 * ends in an empty 200. Answer with the status and message instead, so a
 * failure shows what went wrong.
 */
class TestErrorHandler {
  async handle(error: any, ctx: HttpContext) {
    return ctx.response
      .status(error?.status ?? 500)
      .json({ error: error?.message ?? String(error), code: error?.code })
  }

  async report() {}
}

export type TestApp = {
  app: ApplicationService
  db: any
  baseUrl: string
}

/**
 * How a test process's application differs from the default one. Only the
 * first `testApp()` call of a process boots the application, so a process
 * that needs different options runs on its own: the embedding specs under
 * tests/embed each run in a process of their own (scripts/run-embed-tests.mjs).
 */
export type TestAppOptions = {
  /** Merged over the default `escalated` config, key by key. */
  escalated?: Record<string, unknown>
  /**
   * Render through the real `@adonisjs/inertia` (InertiaManager and the
   * middleware a host's start/kernel.ts runs) and Edge, instead of the JSON
   * stand-in: `views` is mounted as the Edge views directory and `rootView`
   * is config/inertia.ts's `rootView`.
   */
  inertia?: { views: string; rootView: string }
  /** Host router middleware, run after the host's Inertia middleware. */
  routerMiddleware?: Array<() => Promise<{ default: any }>>
  /** Host routes, registered before Escalated's. */
  routes?: (router: any) => void
}

let running: Promise<TestApp & { close: () => Promise<void> }> | null = null

/** The shared application, booted on first use (with `options`, on that first call only). */
export async function testApp(options: TestAppOptions = {}): Promise<TestApp> {
  running ??= boot(options)
  return running
}

/** Stops the shared application, if a spec booted it. */
export async function closeTestApp() {
  if (!running) return
  const booted = await running
  running = null
  await booted.close()
}

/**
 * Plays a host's `app/middleware/inertia_middleware.ts` on the real
 * `@adonisjs/inertia`, plus the stand-in session guard the JSON stand-in sets.
 */
async function realInertiaMiddleware() {
  const { default: BaseInertiaMiddleware } = await import('@adonisjs/inertia/inertia_middleware')
  return class HostInertiaMiddleware extends (BaseInertiaMiddleware as any) {
    async handle(ctx: HttpContext, next: NextFn) {
      ;(ctx as any).auth = { user: await currentTestUser(ctx) }
      await this.init(ctx)
      const output = await next()
      this.dispose(ctx)
      return output
    }
  }
}

async function boot(options: TestAppOptions) {
  // As a host's .env sets it; two-factor secrets are encrypted with it.
  process.env.APP_KEY ??= 'test-application-key-of-32-chars!'
  const inertiaLayer = options.inertia
    ? async () => ({ default: await realInertiaMiddleware() })
    : async () => ({ default: InertiaStandIn })
  const ignitor = new IgnitorFactory()
    .withCoreProviders()
    .withCoreConfig()
    .merge({
      rcFileContents: {
        providers: [
          () => import('@adonisjs/lucid/database_provider'),
          () => import('@adonisjs/session/session_provider'),
          () => import('@adonisjs/drive/drive_provider'),
          ...(options.inertia ? [() => import('@adonisjs/core/providers/edge_provider')] : []),
          () => import('../../../providers/escalated_provider.js'),
        ],
        // As a host's adonisrc registers them, via `configure`.
        commands: [() => import('../../../src/commands/main.js')],
      },
      config: {
        database: defineDatabaseConfig({
          connection: 'sqlite',
          connections: {
            sqlite: {
              client: 'better-sqlite3',
              connection: { filename: ':memory:' },
              useNullAsDefault: true,
              // A single connection: each new one would open its own empty database.
              pool: { min: 1, max: 1 },
            },
          },
        }),
        // Two disks in temporary directories, neither served over HTTP: the
        // default one stands in for a private disk, `public` for the disk
        // earlier releases stored attachments on.
        drive: defineDriveConfig({
          default: 'private',
          services: {
            private: driveServices.fs({
              location: mkdtempSync(join(tmpdir(), 'escalated-private-')),
              visibility: 'private',
            }),
            public: driveServices.fs({
              location: mkdtempSync(join(tmpdir(), 'escalated-public-')),
              visibility: 'public',
            }),
          },
        }),
        session: defineSessionConfig({
          enabled: true,
          cookieName: 'escalated_test_session',
          clearWithBrowser: false,
          age: '2h',
          cookie: {},
          store: 'memory',
          stores: {},
        }),
        escalated: {
          // The default from the config stub: an alias in the host's import map,
          // which only the host's importer can resolve.
          userModel: '#models/user',
          routes: {
            enabled: true,
            prefix: 'support',
            middleware: ['auth'],
            adminMiddleware: ['auth'],
          },
          authorization: {
            isAgent: (user: TestUser) => user.role === 'agent',
            isAdmin: (user: TestUser) => user.role === 'admin',
          },
          api: { enabled: true, rateLimit: 1000, tokenExpiryDays: null, prefix: 'support/api/v1' },
          plugins: { enabled: false },
          // Codes land in fixtures/guest_codes instead of a mailbox.
          guestAccess: { sendCode: captureCode },
          ui: { enabled: true },
          ...options.escalated,
        },
      },
    })
    .preload(async (app) => {
      if (options.inertia) {
        const { InertiaManager } = await import('@adonisjs/inertia')
        const { edgePluginInertia } = await import('@adonisjs/inertia/plugins/edge')
        const { default: edge } = await import('edge.js')
        edge.mount(options.inertia.views)
        edge.use(edgePluginInertia())
        const inertiaConfig = {
          rootView: options.inertia.rootView,
          assetsVersion: '1',
          ssr: { enabled: false },
        }
        app.container.singleton(
          InertiaManager as any,
          () => new InertiaManager(inertiaConfig as any)
        )
      }

      const server = await app.container.make('server')
      server.errorHandler(async () => ({ default: TestErrorHandler }) as any)

      const router = await app.container.make('router')
      router.use([
        () => import('@adonisjs/core/bodyparser_middleware'),
        () => import('@adonisjs/session/session_middleware'),
        inertiaLayer as any,
        async () => ({ default: CsrfStandIn }) as any,
        ...((options.routerMiddleware ?? []) as any[]),
      ])
      options.routes?.(router)

      // Stand-ins for failures the suite cannot otherwise provoke on a real
      // Escalated route (named `escalated.*` like the package's own), and a
      // host route, for the Escalated/Error page specs.
      router
        .get('/support/__probe/:status', async (ctx) => {
          const status = Number(ctx.params.status)
          if (status === 500) throw new Error('relation escalated_secret_table does not exist')
          if (ctx.request.input('respond')) {
            return ctx.response.status(status).json({ error: 'upstream detail' })
          }
          throw Object.assign(new Error('upstream detail'), { status })
        })
        .as('escalated.__probe')
      router
        .get('/__test/host-missing', async (ctx) => ctx.response.notFound({ error: 'host page' }))
        .as('host.missing')

      // The host's sign-in and sign-out. Its session guard (@adonisjs/auth)
      // emits these events with the request's context; Escalated listens to
      // them, so every new login has to pass the two-factor challenge again.
      const emitter = await app.container.make('emitter')
      router.post('/__test/login', async (ctx) => {
        await emitter.emit('session_auth:login_succeeded' as any, {
          ctx,
          guardName: 'web',
          user: (ctx as any).auth?.user,
          sessionId: ctx.session.sessionId,
        })
        ctx.session.regenerate()
        return { ok: true }
      })
      router.post('/__test/logout', async (ctx) => {
        await emitter.emit('session_auth:logged_out' as any, {
          ctx,
          guardName: 'web',
          user: (ctx as any).auth?.user ?? null,
          sessionId: ctx.session.sessionId,
        })
        return { ok: true }
      })
    })
    .create(new URL('../../../', import.meta.url), {
      // A host resolves `#start/kernel` and `#models/user` through its own import map.
      importer: hostImporter,
    })

  const app = ignitor.createApp('web')

  try {
    await app.init()
    await app.boot()
    await app.start(() => {})

    const { default: db } = await import('@adonisjs/lucid/services/db')
    await migrate(db)

    const server = await app.container.make('server')
    await server.boot()
    const httpServer: Server = createServer(server.handle.bind(server))
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
    const { port } = httpServer.address() as AddressInfo

    return {
      app,
      db,
      baseUrl: `http://127.0.0.1:${port}`,
      close: async () => {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()))
        await app.terminate()
      },
    }
  } catch (error) {
    // An app left running keeps its connection pool open and the runner never exits.
    await app.terminate()
    throw error
  }
}

/**
 * Migrations this harness cannot run, with the reason.
 *
 * 0048 calls `table.smallInteger()`, which knex does not have (its column is
 * `smallint`), so it throws on every database. Remove the entry once that
 * migration is fixed.
 */
const UNRUNNABLE_MIGRATIONS = new Set(['0048_create_escalated_agent_skills.ts'])

/**
 * Runs the package's migrations one file at a time, in the order Lucid would,
 * so that a single unrunnable file does not stop every migration after it.
 */
async function migrate(db: any) {
  const directory = fileURLToPath(new URL('../../../database/migrations/', import.meta.url))
  const files = readdirSync(directory)
    .filter((file) => file.endsWith('.ts') && !UNRUNNABLE_MIGRATIONS.has(file))
    .sort()

  for (const file of files) {
    const { default: Migration } = await import(pathToFileURL(join(directory, file)).href)
    await new Migration(db.connection(), file, false).execUp()
  }
}

/** SQLite stores a JS Date as a number, which Lucid cannot read back into a DateTime. */
export function sqlTimestamp() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ')
}

export type Visit = {
  status: number
  location: string | null
  headers: Headers
  body: any
}

/**
 * Makes requests the way the Inertia router does, signed in as `user` (or as
 * nobody), and keeps the session cookie between them so a flash written by one
 * request is readable by the next.
 */
export class InertiaClient {
  #cookies = new Map<string, string>()

  constructor(
    protected baseUrl: string,
    protected options: { user?: TestUser | null } = {}
  ) {}

  async visit(
    method: string,
    path: string,
    options: {
      data?: unknown
      /** Sent as an HTML form post (application/x-www-form-urlencoded), as an IdP does. */
      form?: Record<string, string>
      referer?: string
      headers?: Record<string, string>
      /** `false`: a full page load (no Inertia headers), as a browser's first visit. */
      inertia?: boolean
    } = {}
  ): Promise<Visit> {
    const headers: Record<string, string> = {
      ...(options.inertia === false
        ? {}
        : {
            'X-Inertia': 'true',
            // The asset version the real Inertia middleware compares (the stand-in ignores it).
            'X-Inertia-Version': '1',
            'X-Requested-With': 'XMLHttpRequest',
          }),
      Accept: 'text/html, application/xhtml+xml',
      ...options.headers,
    }
    if (this.options.user) headers[TEST_USER_HEADER] = String(this.options.user.id)
    if (options.data !== undefined) headers['Content-Type'] = 'application/json'
    if (options.form !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded'
    }
    if (options.referer) headers['Referer'] = this.baseUrl + options.referer
    if (this.#cookies.size > 0) {
      headers['Cookie'] = [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    }

    const response = await fetch(this.baseUrl + path, {
      method,
      headers,
      redirect: 'manual',
      body:
        options.form !== undefined
          ? new URLSearchParams(options.form).toString()
          : options.data === undefined
            ? undefined
            : JSON.stringify(options.data),
    })

    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';')
      const separator = pair.indexOf('=')
      this.#cookies.set(pair.slice(0, separator), pair.slice(separator + 1))
    }

    const text = await response.text()
    let body: any = text
    try {
      body = JSON.parse(text)
    } catch {
      // Not JSON: keep the text for the failure message.
    }

    const location = response.headers.get('location')
    return {
      status: response.status,
      location: location?.startsWith(this.baseUrl) ? location.slice(this.baseUrl.length) : location,
      headers: response.headers,
      body,
    }
  }
}
