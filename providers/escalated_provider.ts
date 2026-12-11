import type { ApplicationService } from '@adonisjs/core/types'
import type { EscalatedConfig } from '../src/types.js'
import { setLocale } from '../src/support/i18n.js'
import { installTicketAccess, validateTicketAccess } from '../src/support/ticket_access.js'
import { resetRenderer } from '../src/rendering/renderer.js'

export default class EscalatedProvider {
  constructor(protected app: ApplicationService) {}

  /**
   * Lazily-resolved PluginBridge singleton — kept as an instance property so
   * shutdown() can call bridge.shutdown() without going through the container.
   */
  private pluginBridge: import('../src/bridge/plugin_bridge.js').default | null = null

  /**
   * Register bindings to the container
   */
  register() {
    // Register HookManager as a singleton (core of the plugin system)
    this.app.container.singleton('escalated.hookManager', async () => {
      const { default: HookManager } = await import('../src/support/hook_manager.js')
      const instance = new HookManager()
      // Also store on globalThis so controllers and helpers can access it
      ;(globalThis as any).__escalated_hooks = instance
      return instance
    })

    // Register PluginUIService as a singleton
    this.app.container.singleton('escalated.pluginUIService', async () => {
      const { default: PluginUIService } = await import('../src/services/plugin_ui_service.js')
      const instance = new PluginUIService()
      ;(globalThis as any).__escalated_pluginUI = instance
      return instance
    })

    // Register PluginService as a singleton
    this.app.container.singleton('escalated.pluginService', async () => {
      const { default: PluginService } = await import('../src/services/plugin_service.js')
      const hookManager = await this.app.container.make('escalated.hookManager')
      return new PluginService(hookManager)
    })

    // Register PluginBridge (in-process SDK bridge) as a singleton
    this.app.container.singleton('escalated.pluginBridge', async () => {
      const { default: PluginBridge } = await import('../src/bridge/plugin_bridge.js')
      const instance = new PluginBridge()
      this.pluginBridge = instance
      ;(globalThis as any).__escalated_pluginBridge = instance
      return instance
    })

    // Register services as singletons
    this.app.container.singleton('escalated.ticketService', async () => {
      const { default: TicketService } = await import('../src/services/ticket_service.js')
      return new TicketService()
    })

    this.app.container.singleton('escalated.assignmentService', async () => {
      const { default: AssignmentService } = await import('../src/services/assignment_service.js')
      return new AssignmentService()
    })

    this.app.container.singleton('escalated.slaService', async () => {
      const { default: SlaService } = await import('../src/services/sla_service.js')
      return new SlaService()
    })

    this.app.container.singleton('escalated.escalationService', async () => {
      const { default: EscalationService } = await import('../src/services/escalation_service.js')
      return new EscalationService()
    })

    this.app.container.singleton('escalated.macroService', async () => {
      const { default: MacroService } = await import('../src/services/macro_service.js')
      return new MacroService()
    })

    this.app.container.singleton('escalated.notificationService', async () => {
      const { default: NotificationService } =
        await import('../src/services/notification_service.js')
      return new NotificationService()
    })

    this.app.container.singleton('escalated.attachmentService', async () => {
      const { default: AttachmentService } = await import('../src/services/attachment_service.js')
      return new AttachmentService()
    })

    this.app.container.singleton('escalated.inboundEmailService', async () => {
      const { default: InboundEmailService } =
        await import('../src/services/inbound_email_service.js')
      return new InboundEmailService()
    })

    this.app.container.singleton('escalated.importService', async () => {
      const { default: ImportService } = await import('../src/services/import_service.js')
      return new ImportService()
    })

    this.app.container.singleton('escalated.chatSessionService', async () => {
      const { default: ChatSessionService } =
        await import('../src/services/chat_session_service.js')
      return new ChatSessionService()
    })

    this.app.container.singleton('escalated.chatRoutingService', async () => {
      const { default: ChatRoutingService } =
        await import('../src/services/chat_routing_service.js')
      return new ChatRoutingService()
    })

    this.app.container.singleton('escalated.chatAvailabilityService', async () => {
      const { default: ChatAvailabilityService } =
        await import('../src/services/chat_availability_service.js')
      return new ChatAvailabilityService()
    })
  }

  /**
   * Boot the provider
   */
  async boot() {
    // Load config and store globally for services to access
    await this.loadConfig()
    await this.warnAboutMissingStaffGates()
    validateTicketAccess()
    installTicketAccess()

    // Initialize the HookManager and PluginUIService singletons eagerly
    await this.app.container.make('escalated.hookManager')
    await this.app.container.make('escalated.pluginUIService')

    // Boot the in-process SDK plugin bridge before registering routes so that
    // plugin routes (endpoints + webhooks) are available at the same time as
    // the core escalated routes.
    await this.bootPluginBridge()

    // Wire AdonisJS emitter events → plugin bridge action hooks
    await this.wireEventsToBridge()

    // Record an internal note whenever a custom ticket action is triggered
    await this.registerCustomActionInternalNote()

    // Forward lifecycle events to subscribed outbound webhooks
    await this.wireWebhookDispatch()

    // Run admin workflows on the ticket events they are triggered by
    await this.wireWorkflows()

    // The agents' in-app notifications (ADR 2026-11-05-agent-panel-data)
    await this.wireAgentNotifications()

    // Ticket email to agents and requesters (off unless switched on)
    await this.wireTicketMail()

    // Every login (and logout) has to pass the two-factor challenge afresh
    await this.forgetTwoFactorPassOnLogin()

    // Reset the cached renderer so it picks up the freshly-loaded config
    resetRenderer()

    // Share Inertia data (only when UI is enabled)
    const config: EscalatedConfig = (globalThis as any).__escalated_config ?? {}
    if ((config as any).ui?.enabled !== false) {
      await this.shareInertiaData()
    }

    // Load active plugins (must happen after config is loaded)
    await this.loadPlugins()
  }

  /**
   * Start the provider — runs *after* the app has fully booted.
   *
   * Route registration MUST happen here, not in `boot()`. The
   * `@adonisjs/core/services/router` module assigns its `router` export
   * inside an `await app.booted(...)` callback — so the value is
   * `undefined` for any code that runs during `boot()`. Anything that
   * depends on `router.group()` etc. needs to live in `start()`.
   *
   * Skipped outside of the `web` environment (ace/test contexts don't
   * load the router service at all).
   */
  async start() {
    if (this.app.getEnvironment() !== 'web') {
      return
    }
    await this.registerRoutes()
  }

  /**
   * Without authorization.isAgent / isAdmin nobody is staff and every agent
   * and admin route answers 403. Say so once at boot, naming the settings.
   */
  protected async warnAboutMissingStaffGates() {
    const { missingStaffGates, missingStaffGatesMessage } =
      await import('../src/support/staff_gates.js')
    const missing = missingStaffGates()
    if (missing.length === 0) return
    try {
      const logger = await this.app.container.make('logger')
      logger.warn(missingStaffGatesMessage(missing))
    } catch {
      // No logger (a bare test container): nothing to warn through.
    }
  }

  /**
   * Load and store the escalated config.
   */
  protected async loadConfig() {
    try {
      const configService = await this.app.container.make('config')
      const config: EscalatedConfig = configService.get('escalated', {})

      // Store config globally for services that cannot inject the container
      ;(globalThis as any).__escalated_config = config

      // Set locale from config if available
      if (config.locale) {
        setLocale(config.locale)
      }
    } catch {
      // Config may not be available yet during testing
      ;(globalThis as any).__escalated_config = {}
    }
  }

  /**
   * Register routes if enabled.
   * API routes are conditionally loaded within registerRoutes() when
   * the `api.enabled` config flag is true.
   */
  protected async registerRoutes() {
    const config: EscalatedConfig = (globalThis as any).__escalated_config ?? {}

    if (config.routes?.enabled === false) {
      return
    }

    const { registerRoutes } = await import('../start/routes.js')
    await registerRoutes()
  }

  /**
   * Share Inertia data (is_agent, is_admin, prefix, etc.)
   */
  protected async shareInertiaData() {
    try {
      // `'inertia'` is augmented onto ContainerBindings by
      // `@adonisjs/inertia` only after the host's inertia provider
      // has booted; standalone tsc resolves it as `never`. Cast to
      // the minimal interface the package needs (`share()` accepting
      // a producer callback).
      const inertia = (await this.app.container.make('inertia')) as unknown as {
        share: (producer: () => Record<string, unknown>) => void
      }

      const { escalatedSharedData } = await import('../src/support/shared_data.js')

      inertia.share(() => {
        return {
          escalated: async (ctx: any) => escalatedSharedData(ctx),
        }
      })
    } catch {
      // Inertia may not be available
    }
  }

  /**
   * The host's session guard (@adonisjs/auth) emits `session_auth:login_succeeded`
   * and `session_auth:logged_out` with the request's context. Either one
   * clears the session's two-factor pass, so every new login is challenged
   * (ADR 2026-10-29-configurable-access-features).
   */
  protected async forgetTwoFactorPassOnLogin() {
    try {
      // From the container: the `@adonisjs/core/services/emitter` export is only
      // assigned once the app has booted, so during boot() it is undefined.
      const emitter = await this.app.container.make('emitter')
      const { default: TwoFactorSession } = await import('../src/support/two_factor_session.js')
      const forget = (data: any) => {
        try {
          TwoFactorSession.forget(data?.ctx?.session)
        } catch {
          // No session on this request.
        }
      }
      emitter.on('session_auth:login_succeeded' as any, forget)
      emitter.on('session_auth:logged_out' as any, forget)
    } catch (error) {
      console.warn(
        '[Escalated] could not subscribe to sign-in events for two-factor:',
        (error as Error).message
      )
    }
  }

  /**
   * Record an internal note on the ticket whenever a custom action is
   * triggered, giving an audit trail of who ran which action. The note is
   * authored by the triggering agent, so the body need not repeat their name.
   */
  protected async registerCustomActionInternalNote() {
    try {
      // From the container: the `@adonisjs/core/services/emitter` export is only
      // assigned once the app has booted, so during boot() it is undefined.
      const emitter = await this.app.container.make('emitter')
      const { ESCALATED_EVENTS } = await import('../src/events/index.js')

      emitter.on(ESCALATED_EVENTS.TICKET_CUSTOM_ACTION_TRIGGERED, async (data) => {
        try {
          const { default: TicketService } = await import('../src/services/ticket_service.js')
          await new TicketService().addNote(
            data.ticket,
            data.user,
            `Custom action "${data.action}" was triggered.`
          )
        } catch (err) {
          console.warn('[Escalated] recording custom action note failed:', (err as Error).message)
        }
      })
    } catch (error) {
      // Logged rather than swallowed: a subscription that fails silently leaves
      // its feature dead with nothing to show why.
      console.warn('[Escalated] could not subscribe to package events:', (error as Error).message)
    }
  }

  /**
   * Subscribe to AdonisJS emitter events and forward each mapped event to the
   * outbound WebhookDispatcher, which POSTs a signed payload to every active
   * webhook subscribed to that event. Mirrors the Laravel `DispatchWebhook`
   * listener. Delivery failures are swallowed inside the dispatcher so they
   * never break the ticket mutation that emitted the event.
   */
  protected async wireWebhookDispatch() {
    try {
      // From the container: the `@adonisjs/core/services/emitter` export is only
      // assigned once the app has booted, so during boot() it is undefined.
      const emitter = await this.app.container.make('emitter')
      const { ESCALATED_EVENT_WEBHOOK_MAP } = await import('../src/support/webhook_events.js')
      const { default: WebhookDispatcher } = await import('../src/services/webhook_dispatcher.js')

      const dispatcher = new WebhookDispatcher()

      for (const [escalatedEvent, wireName] of Object.entries(ESCALATED_EVENT_WEBHOOK_MAP)) {
        emitter.on(escalatedEvent as any, (data: unknown) => {
          void dispatcher.dispatchFromEvent(wireName, data)
        })
      }
    } catch (error) {
      // Logged rather than swallowed: a subscription that fails silently leaves
      // its feature dead with nothing to show why.
      console.warn('[Escalated] could not subscribe to package events:', (error as Error).message)
    }
  }

  /**
   * Turn package events into the agents' in-app notifications (assignment,
   * customer replies, SLA warnings and breaches, chat transfers). A failure
   * never breaks the change that emitted the event.
   */
  protected async wireAgentNotifications() {
    try {
      const emitter = await this.app.container.make('emitter')
      const { ESCALATED_EVENTS } = await import('../src/events/index.js')
      const { wireAgentNotifications } = await import('../src/services/agent_panel.js')
      wireAgentNotifications(emitter, ESCALATED_EVENTS as unknown as Record<string, string>)
    } catch (error) {
      console.warn('[Escalated] could not subscribe to package events:', (error as Error).message)
    }
  }

  /**
   * Email agents and requesters about ticket activity (new tickets, replies,
   * assignment, status changes). Each kind is off until switched on in
   * Admin > Settings > Email or config. A failure never breaks the change that
   * emitted the event.
   */
  protected async wireTicketMail() {
    try {
      const emitter = await this.app.container.make('emitter')
      const { ESCALATED_EVENTS } = await import('../src/events/index.js')
      const { wireTicketMail } = await import('../src/services/ticket_mail_notifier.js')
      wireTicketMail(emitter, ESCALATED_EVENTS as unknown as Record<string, string>)
    } catch (error) {
      console.warn('[Escalated] could not subscribe to package events:', (error as Error).message)
    }
  }

  /**
   * Subscribe the workflow engine to the package events that trigger workflows.
   * Nothing else calls the engine: without this a saved workflow never runs.
   * The engine contains its own failures, so a workflow never breaks the ticket
   * change that emitted the event.
   *
   * The emitter comes from the container. The `@adonisjs/core/services/emitter`
   * export is only assigned once the app has booted, so during `boot()` it is
   * still undefined.
   */
  protected async wireWorkflows() {
    try {
      const emitter = await this.app.container.make('emitter')
      const { default: WorkflowEngine, WORKFLOW_TRIGGER_EVENT_MAP } =
        await import('../src/services/workflow_engine.js')

      const engine = new WorkflowEngine()

      for (const [escalatedEvent, triggerEvent] of Object.entries(WORKFLOW_TRIGGER_EVENT_MAP)) {
        emitter.on(escalatedEvent as any, (data: any) => engine.handleEvent(triggerEvent, data))
      }
    } catch (error) {
      // Logged rather than swallowed: a subscription that fails silently leaves
      // its feature dead with nothing to show why.
      console.warn('[Escalated] could not subscribe to package events:', (error as Error).message)
    }
  }

  /**
   * Deliver the canonical events (decisions/2026-10-21-event-vocabulary.md)
   * to plugins' actions, under the canonical name only and with the payload
   * of domain-model/plugin-contract.md: native plugins through the hook
   * manager (only active ones are loaded), SDK plugins through the bridge.
   *
   * Fire-and-forget: a slow or failing plugin is logged and never fails or
   * delays the change that emitted the event.
   */
  protected async wireEventsToBridge() {
    try {
      // From the container: the `@adonisjs/core/services/emitter` export is only
      // assigned once the app has booted, so during boot() it is undefined.
      const emitter = await this.app.container.make('emitter')
      const { ESCALATED_EVENT_WEBHOOK_MAP } = await import('../src/support/webhook_events.js')
      const { pluginEventPayload } = await import('../src/support/plugin_events.js')
      const { guardPluginAction } = await import('../src/support/plugin_action_guard.js')

      // A plugin's own ctx write raises events while it handles one; the same
      // action is not handed back to plugins (plugin_action_guard).
      const deliver = (name: string, data: unknown) =>
        guardPluginAction(name, () => deliverNow(name, data))

      const deliverNow = async (name: string, data: unknown) => {
        const payload = await pluginEventPayload(name, data)
        if (!payload) return

        const hooks = (globalThis as any).__escalated_hooks
        if (hooks) {
          try {
            await hooks.doAction(name, payload)
          } catch (err) {
            console.error(`[Escalated] plugin action "${name}" failed:`, (err as Error).message)
          }
        }

        const bridge = (globalThis as any).__escalated_pluginBridge
        if (bridge?.isBooted?.()) {
          try {
            await bridge.dispatchAction(name, payload)
          } catch (err) {
            console.warn(
              `[Escalated Bridge] dispatchAction("${name}") failed:`,
              (err as Error).message
            )
          }
        }
      }

      for (const [escalatedEvent, name] of Object.entries(ESCALATED_EVENT_WEBHOOK_MAP)) {
        emitter.on(escalatedEvent as any, (data: unknown) => {
          setImmediate(() => {
            deliver(name, data).catch((err: Error) => {
              console.warn(`[Escalated] delivering "${name}" to plugins failed:`, err.message)
            })
          })
        })
      }
    } catch (error) {
      // Logged rather than swallowed: a subscription that fails silently leaves
      // its feature dead with nothing to show why.
      console.warn('[Escalated] could not subscribe to package events:', (error as Error).message)
    }
  }

  /**
   * Boot the in-process SDK plugin bridge.
   *
   * Discovers installed @escalated-dev/plugin-* packages, imports them
   * in-process, and registers their routes. No-op if plugins are disabled
   * in config or if no SDK plugins are installed.
   */
  protected async bootPluginBridge() {
    const config: EscalatedConfig = (globalThis as any).__escalated_config ?? {}

    if ((config as any).plugins?.enabled === false) {
      return
    }

    try {
      const bridge = await this.app.container.make('escalated.pluginBridge')
      await bridge.boot()
    } catch (error) {
      // Don't crash the app if the bridge fails to boot
      console.warn('[Escalated Bridge] Could not boot plugin bridge:', (error as Error).message)
    }
  }

  /**
   * Load active plugins if the plugin system is enabled.
   */
  protected async loadPlugins() {
    const config: EscalatedConfig = (globalThis as any).__escalated_config ?? {}

    if ((config as any).plugins?.enabled === false) {
      return
    }

    try {
      const pluginService = await this.app.container.make('escalated.pluginService')
      await pluginService.loadActivePlugins()
    } catch (error) {
      // Don't crash the app if plugins fail to load (e.g. table doesn't exist yet)
      console.warn('[Escalated] Could not load plugins:', (error as Error).message)
    }
  }

  /**
   * Shutdown hook
   */
  async shutdown() {
    // Let ticket email in flight finish before the database closes
    const { stopTicketMail } = await import('../src/services/ticket_mail_notifier.js')
    await stopTicketMail()

    // Shut down the in-process SDK plugin bridge (calls onDeactivate on each plugin)
    if (this.pluginBridge) {
      await this.pluginBridge.shutdown()
    }

    // Clean up HookManager
    const hookManager = (globalThis as any).__escalated_hooks
    if (hookManager && typeof hookManager.clear === 'function') {
      hookManager.clear()
    }

    // Clean up PluginUIService
    const pluginUI = (globalThis as any).__escalated_pluginUI
    if (pluginUI && typeof pluginUI.clear === 'function') {
      pluginUI.clear()
    }

    // Reset the renderer cache so the next boot picks up fresh config
    resetRenderer()

    delete (globalThis as any).__escalated_config
    delete (globalThis as any).__escalated_presence
    delete (globalThis as any).__escalated_hooks
    delete (globalThis as any).__escalated_pluginUI
    delete (globalThis as any).__escalated_pluginBridge
  }
}
