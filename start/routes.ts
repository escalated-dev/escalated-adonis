/*
|--------------------------------------------------------------------------
| Escalated Routes
|--------------------------------------------------------------------------
|
| All routes for the Escalated support ticket system.
| These are registered by the EscalatedProvider during boot.
|
*/

import router from '@adonisjs/core/services/router'
import type { Router } from '@adonisjs/core/http'
import { getConfig } from '../src/helpers/config.js'
import { isUiEnabled } from '../src/rendering/renderer.js'
import {
  escalatedMiddleware,
  resolveConfiguredMiddleware,
} from '../src/support/route_middleware.js'
import { adminRouteMount, resolveEmbed } from '../src/support/embed.js'
import { guestRoutesEnabled, widgetRoutesEnabled } from '../src/support/optional_routes.js'

// Lazy-load controllers (UI — Inertia-powered)
const CustomerTicketsController = () => import('../src/controllers/customer_tickets_controller.js')
const AgentDashboardController = () => import('../src/controllers/agent_dashboard_controller.js')
const AgentTicketsController = () => import('../src/controllers/agent_tickets_controller.js')
const AgentPanelController = () => import('../src/controllers/agent_panel_controller.js')
const AdminTicketsController = () => import('../src/controllers/admin_tickets_controller.js')
const AdminDepartmentsController = () =>
  import('../src/controllers/admin_departments_controller.js')
const AdminTagsController = () => import('../src/controllers/admin_tags_controller.js')
const AdminSlaPoliciesController = () =>
  import('../src/controllers/admin_sla_policies_controller.js')
const AdminEscalationRulesController = () =>
  import('../src/controllers/admin_escalation_rules_controller.js')
const AdminCannedResponsesController = () =>
  import('../src/controllers/admin_canned_responses_controller.js')
const AdminMacrosController = () => import('../src/controllers/admin_macros_controller.js')
const AdminStatusesController = () => import('../src/controllers/admin_statuses_controller.js')
const AdminReportsController = () => import('../src/controllers/admin_reports_controller.js')
const AdminAdvancedReportsController = () =>
  import('../src/controllers/admin_advanced_reports_controller.js')
const AdminSettingsController = () => import('../src/controllers/admin_settings_controller.js')
const AdminCsatSettingsController = () =>
  import('../src/controllers/admin_csat_settings_controller.js')
const AdminDataRetentionController = () =>
  import('../src/controllers/admin_data_retention_controller.js')
const AdminEmailSettingsController = () =>
  import('../src/controllers/admin_email_settings_controller.js')
const AdminDatabaseConnectionController = () =>
  import('../src/controllers/admin_database_connection_controller.js')
const AdminPluginsController = () => import('../src/controllers/admin_plugins_controller.js')
const BulkActionsController = () => import('../src/controllers/bulk_actions_controller.js')
const SavedViewsController = () => import('../src/controllers/saved_views_controller.js')
const SatisfactionRatingController = () =>
  import('../src/controllers/satisfaction_rating_controller.js')
const GuestTicketsController = () => import('../src/controllers/guest_tickets_controller.js')
const AdminApiTokensController = () => import('../src/controllers/admin_api_tokens_controller.js')
const AdminTwoFactorController = () => import('../src/controllers/admin_two_factor_controller.js')
const TwoFactorChallengeController = () =>
  import('../src/controllers/two_factor_challenge_controller.js')
const AdminImportController = () => import('../src/controllers/admin_import_controller.js')
const AdminAutomationsController = () =>
  import('../src/controllers/admin_automations_controller.js')
const AdminWorkflowsController = () => import('../src/controllers/admin_workflows_controller.js')
const AdminWebhooksController = () => import('../src/controllers/admin_webhooks_controller.js')
const AdminCustomFieldsController = () =>
  import('../src/controllers/admin_custom_fields_controller.js')
const AdminCustomObjectsController = () =>
  import('../src/controllers/admin_custom_objects_controller.js')
const CustomerKnowledgeBaseController = () =>
  import('../src/controllers/customer_knowledge_base_controller.js')
const AdminUsersController = () => import('../src/controllers/admin_users_controller.js')
const AdminRolesController = () => import('../src/controllers/admin_roles_controller.js')
const AdminCapacityController = () => import('../src/controllers/admin_capacity_controller.js')
const AdminBusinessHoursController = () =>
  import('../src/controllers/admin_business_hours_controller.js')
const AdminAuditLogsController = () => import('../src/controllers/admin_audit_logs_controller.js')
const AdminSkillController = () => import('../src/controllers/admin_skill_controller.js')
const AdminArticlesController = () => import('../src/controllers/admin_articles_controller.js')
const AdminArticleCategoriesController = () =>
  import('../src/controllers/admin_article_categories_controller.js')
const TicketSubjectsController = () => import('../src/controllers/ticket_subjects_controller.js')
const AgentAiAssistController = () => import('../src/controllers/agent_ai_assist_controller.js')
const AdminAiAssistSettingsController = () =>
  import('../src/controllers/admin_ai_assist_settings_controller.js')

// Lazy-load controllers (core — non-UI)
const InboundEmailController = () => import('../src/controllers/inbound_email_controller.js')
const WidgetController = () => import('../src/controllers/widget_controller.js')
const ChatController = () => import('../src/controllers/chat_controller.js')
const AdminTicketRelationsController = () =>
  import('../src/controllers/admin_ticket_relations_controller.js')
const AgentMentionsController = () => import('../src/controllers/agent_mentions_controller.js')
const AttachmentsController = () => import('../src/controllers/attachments_controller.js')
const WidgetChatController = () => import('../src/controllers/widget_chat_controller.js')
const GuestVerificationController = () =>
  import('../src/controllers/guest_verification_controller.js')

/** A guest grant (base64url), or a legacy 64-character token when those are allowed. */
const GUEST_TOKEN = /^[A-Za-z0-9_-]{20,4096}$/
const WidgetScriptController = () => import('../src/controllers/widget_script_controller.js')

// API controllers
const ApiAuthController = () => import('../src/controllers/api/api_auth_controller.js')
const ApiDashboardController = () => import('../src/controllers/api/api_dashboard_controller.js')
const ApiTicketController = () => import('../src/controllers/api/api_ticket_controller.js')
const McpController = () => import('../src/controllers/api/mcp_controller.js')
import { extensionGuard } from '../src/middleware/extension_guard.js'

const ExtensionController = () => import('../src/controllers/browser_extensions_controller.js')
const AgentMcpConnectionController = () =>
  import('../src/controllers/agent_mcp_connection_controller.js')
const AdminMcpSettingsController = () =>
  import('../src/controllers/admin_mcp_settings_controller.js')
const ApiResourceController = () => import('../src/controllers/api/api_resource_controller.js')
const MobileGuestTicketsController = () =>
  import('../src/controllers/api/mobile_guest_tickets_controller.js')

const SsoController = () => import('../src/controllers/sso_controller.js')
const AdminSsoSettingsController = () =>
  import('../src/controllers/admin_sso_settings_controller.js')

const AdminNewsletterController = () => import('../src/controllers/admin_newsletter_controller.js')
const AdminNewsletterListController = () =>
  import('../src/controllers/admin_newsletter_list_controller.js')
const AdminNewsletterTemplateController = () =>
  import('../src/controllers/admin_newsletter_template_controller.js')
const AdminNewsletterSettingsController = () =>
  import('../src/controllers/admin_newsletter_settings_controller.js')
const NewsletterPublicController = () =>
  import('../src/controllers/newsletter_public_controller.js')
const NewsletterEspWebhookController = () =>
  import('../src/controllers/newsletter_esp_webhook_controller.js')

export async function registerRoutes() {
  const config = getConfig()

  // Always register core (non-UI) routes: API, inbound webhooks, plugin endpoints
  registerCoreRoutes(config)

  // Newsletter public + ESP webhooks (when feature enabled)
  if ((config as any).enableNewsletters) {
    registerNewsletterPublicRoutes()
  }

  // Only register Inertia UI routes when ui.enabled is true (default)
  if (isUiEnabled()) {
    await registerUiRoutes(config)

    // An Inertia visit to an Escalated route that ends in 403, 404, 419, 429,
    // 500 or 503 gets the shared Escalated/Error page. Router middleware, so it
    // wraps every route's own middleware; it passes anything else through.
    router.use([() => import('../src/middleware/inertia_error_page.js')])

    // Only while the admin is embedded in the host's admin panel (ADR
    // 2026-11-05-embeddable-admin): `escalated.embed` and
    // `escalated.navigation` on every Inertia page.
    if (resolveEmbed()) {
      router.use([() => import('../src/middleware/share_escalated_props.js')])
    }
  }
}

/**
 * Register core routes that do not depend on Inertia.
 * These are always available regardless of the ui.enabled flag:
 *   - Inbound email webhooks
 *   - REST API routes
 */
function registerCoreRoutes(config: any) {
  const prefix = config.routes?.prefix ?? 'support'
  const middleware = escalatedMiddleware(router)

  // ---- Inbound Email Webhook Routes (no auth) ----
  // Always registered: inbound email can be switched on in Admin > Settings
  // as well as in config, and the controller answers 404 while it is off.
  router
    .group(() => {
      router
        .post('/:adapter', [InboundEmailController, 'webhook'])
        .as('escalated.inbound.webhook')
        .where('adapter', /^(mailgun|postmark|ses)$/)
    })
    .prefix(`${prefix}/inbound`)

  // ---- Attachment downloads (access checked per request) ----
  // Registered without the UI's auth middleware: guests follow links issued
  // by the guest page, API clients send their bearer token, and the
  // controller resolves a session user itself.
  router
    .get(`${prefix}/attachments/:attachment/download`, [AttachmentsController, 'download'])
    .as('escalated.attachments.download')
    .where('attachment', /^\d+$/)
    .use(middleware.ticketAccess())

  // ---- Widget (no auth) ----
  // Not registered at all when `widget.enabled` is false (ESCALATED_WIDGET_ENABLED).
  if (widgetRoutesEnabled()) {
    registerWidgetRoutes(config)
  }

  // ---- MCP server ----
  // Registered whether or not the staff API is on; the guard answers 404
  // until an admin turns MCP on (docs/mcp.md).
  registerMcpRoutes(config)

  // ---- API Routes ----
  if ((config as any).api?.enabled) {
    registerApiRoutes(config)
    registerMobileGuestRoutes(config)
  }
}

/**
 * The widget's public routes: embed.js, the widget API and widget chat.
 * Registered only while `widget.enabled` is on (the default).
 */
function registerWidgetRoutes(config: any) {
  const prefix = config.routes?.prefix ?? 'support'
  const middleware = escalatedMiddleware(router)

  // ---- Widget script (any site may load it) ----
  if ((config as any).widget?.serveScript !== false) {
    router
      .get(`${prefix}/widget/embed.js`, [WidgetScriptController, 'show'])
      .as('escalated.widget.script')
  }

  // ---- Widget Routes (no auth, rate-limited) ----
  // widgetCors runs first so CORS headers reach every answer from an allowed
  // embedding site, including 4xx and the rate limiters' 429.
  router
    .group(() => {
      // Preflights are answered by widgetCors; this route only makes OPTIONS
      // reach it (for the chat routes too) instead of the router's 404.
      router
        .route('/*', ['OPTIONS'], async ({ response }) => response.noContent())
        .as('escalated.widget.preflight')
      router.get('/config', [WidgetController, 'config']).as('escalated.widget.config')
      router.get('/articles', [WidgetController, 'articles']).as('escalated.widget.articles')
      router
        .get('/articles/:slug', [WidgetController, 'articleDetail'])
        .as('escalated.widget.articles.show')
      router
        .post('/tickets', [WidgetController, 'createTicket'])
        .as('escalated.widget.tickets.create')
        .use(middleware.guestRateLimit({ scope: 'ticket' }))
      // Status with `Authorization: Bearer <grant>`; see docs/guest-access.md.
      router
        .get('/tickets/:reference', [WidgetController, 'lookupTicket'])
        .as('escalated.widget.tickets.lookup')
      router
        .post('/verification', [GuestVerificationController, 'verification'])
        .as('escalated.widget.verification')
        .use(middleware.guestRateLimit({ scope: 'ticket' }))
      router
        .post('/lookup', [GuestVerificationController, 'lookup'])
        .as('escalated.widget.lookup')
        .use(middleware.guestRateLimit({ scope: 'reply' }))
    })
    .prefix(`${prefix}/widget`)
    .use([middleware.widgetCors(), middleware.apiRateLimit(), middleware.ticketAccess()])

  // ---- Widget Chat Routes (no auth, rate-limited) ----
  router
    .group(() => {
      router
        .get('/availability', [WidgetChatController, 'availability'])
        .as('escalated.widget.chat.availability')
      router.post('/start', [WidgetChatController, 'start']).as('escalated.widget.chat.start')
      router
        .post('/:token/message', [WidgetChatController, 'message'])
        .as('escalated.widget.chat.message')
        .where('token', /^[A-Za-z0-9]{64}$/)
      // The shared widget polls and posts the transcript here.
      router
        .get('/:token/messages', [WidgetChatController, 'messages'])
        .as('escalated.widget.chat.messages')
        .where('token', /^[A-Za-z0-9]{64}$/)
      router
        .post('/:token/messages', [WidgetChatController, 'storeMessage'])
        .as('escalated.widget.chat.messages.store')
        .where('token', /^[A-Za-z0-9]{64}$/)
      router
        .post('/:token/typing', [WidgetChatController, 'typing'])
        .as('escalated.widget.chat.typing')
        .where('token', /^[A-Za-z0-9]{64}$/)
      router
        .post('/:token/end', [WidgetChatController, 'end'])
        .as('escalated.widget.chat.end')
        .where('token', /^[A-Za-z0-9]{64}$/)
      router
        .post('/:token/rate', [WidgetChatController, 'rate'])
        .as('escalated.widget.chat.rate')
        .where('token', /^[A-Za-z0-9]{64}$/)
    })
    .prefix(`${prefix}/widget/chat`)
    .use([middleware.widgetCors(), middleware.apiRateLimit(), middleware.ticketAccess()])
}

/**
 * Register Inertia-powered UI routes for customers, agents, admins, and guests.
 * These are only registered when `ui.enabled` is true.
 */
async function registerUiRoutes(config: any) {
  const prefix = config.routes?.prefix ?? 'support'
  const middleware = escalatedMiddleware(router)
  const authMiddleware = await resolveConfiguredMiddleware(
    config.routes?.middleware ?? ['auth'],
    'routes.middleware'
  )
  const adminMiddleware = await resolveConfiguredMiddleware(
    config.routes?.adminMiddleware ?? ['auth'],
    'routes.adminMiddleware'
  )
  // Extra guards on the customer portal and its knowledge base, after
  // `routes.middleware`: e.g. a staff check, for an install only staff use.
  const customerMiddleware = await resolveConfiguredMiddleware(
    config.routes?.customerMiddleware ?? [],
    'routes.customerMiddleware'
  )

  // ---- Single sign-on (ADR 2026-10-29-configurable-access-features) ----
  // Guests sign in here through the provider chosen in Admin > Settings > SSO.
  // 404 while the SSO switch is off; the controller also answers 404 for a
  // provider other than the chosen one. Registered before the customer routes
  // so `{prefix}/:ticket` patterns never shadow them. The ACS and the JWT
  // callback receive cross-site POSTs: hosts using shield's CSRF check list
  // them through `isSsoCsrfExempt` (docs/access-control.md).
  router
    .group(() => {
      router.get('/login', [SsoController, 'login']).as('escalated.sso.login')
      router.get('/saml/metadata', [SsoController, 'metadata']).as('escalated.sso.saml.metadata')
      router.post('/saml/acs', [SsoController, 'samlAcs']).as('escalated.sso.saml.acs')
      router.get('/complete', [SsoController, 'complete']).as('escalated.sso.complete')
      router
        .get('/oauth/callback', [SsoController, 'oauthCallback'])
        .as('escalated.sso.oauth.callback')
      router
        .route('/jwt/callback', ['GET', 'POST'], [SsoController, 'jwtCallback'])
        .as('escalated.sso.jwt.callback')
    })
    .prefix(`${prefix}/sso`)
    .use([middleware.ensureFeatureEnabled({ feature: 'sso' })])

  // ---- Customer Routes ----
  router
    .group(() => {
      router.get('/', [CustomerTicketsController, 'index']).as('escalated.customer.tickets.index')
      router
        .get('/create', [CustomerTicketsController, 'create'])
        .as('escalated.customer.tickets.create')
      router.post('/', [CustomerTicketsController, 'store']).as('escalated.customer.tickets.store')

      // Knowledge base reader (404 while the knowledge base is off)
      router
        .group(() => {
          router
            .get('/kb', [CustomerKnowledgeBaseController, 'index'])
            .as('escalated.customer.kb.index')
          router
            .get('/kb/:slug', [CustomerKnowledgeBaseController, 'show'])
            .as('escalated.customer.kb.show')
          router
            .post('/kb/:slug/feedback', [CustomerKnowledgeBaseController, 'feedback'])
            .as('escalated.customer.kb.feedback')
        })
        .use([middleware.knowledgeBaseGuard()])

      // Ticket-specific routes (with ticket resolution)
      router
        .group(() => {
          router
            .get('/:ticket', [CustomerTicketsController, 'show'])
            .as('escalated.customer.tickets.show')
          router
            .post('/:ticket/reply', [CustomerTicketsController, 'reply'])
            .as('escalated.customer.tickets.reply')
          router
            .post('/:ticket/close', [CustomerTicketsController, 'close'])
            .as('escalated.customer.tickets.close')
          router
            .post('/:ticket/reopen', [CustomerTicketsController, 'reopen'])
            .as('escalated.customer.tickets.reopen')
          router
            .post('/:ticket/rate', [SatisfactionRatingController, 'store'])
            .as('escalated.customer.tickets.rate')
        })
        .use([middleware.resolveTicket()])
    })
    .prefix(prefix)
    // recordCustomerPresence: agent pages show the customer online (ADR
    // 2026-11-05-agent-panel-data); staff browsing the portal are skipped.
    .use([
      ...authMiddleware,
      ...customerMiddleware,
      middleware.ticketAccess(),
      middleware.recordCustomerPresence(),
    ])

  if (config.api?.enabled) {
    router
      .group(() => {
        router
          .get('/connect-extension', [ExtensionController, 'connect'])
          .as('escalated.agent.extensions.connect')
        router
          .post('/connect-extension/approve', [ExtensionController, 'approve'])
          .as('escalated.agent.extensions.approve')
        router
          .post('/connect-extension/deny', [ExtensionController, 'deny'])
          .as('escalated.agent.extensions.deny')
        router
          .get('/browser-extensions', [ExtensionController, 'index'])
          .as('escalated.agent.extensions.index')
        router
          .delete('/browser-extensions/:id', [ExtensionController, 'destroy'])
          .as('escalated.agent.extensions.destroy')
      })
      .prefix(`${prefix}/agent`)
      .use([
        extensionGuard,
        ...adminMiddleware,
        middleware.ensureIsAgent(),
        middleware.requireTwoFactor(),
        middleware.enforceRoutePermissions(),
        middleware.ticketAccess(),
      ])
  }

  // ---- Agent Routes ----
  router
    .group(() => {
      router.get('/', [AgentDashboardController, 'handle']).as('escalated.agent.dashboard')
      // The signed-in agent's unread @-mentions.
      router.get('/mentions', [AgentMentionsController, 'index']).as('escalated.agent.mentions')
      router
        .post('/mentions/read', [AgentMentionsController, 'markRead'])
        .as('escalated.agent.mentions.read')
      router.get('/tickets', [AgentTicketsController, 'index']).as('escalated.agent.tickets.index')

      // The agent panel's data (ADR 2026-11-05-agent-panel-data).
      router
        .route('/status', ['PUT', 'POST'], [AgentPanelController, 'status'])
        .as('escalated.agent.status')
      router.get('/kb/search', [AgentPanelController, 'kbSearch']).as('escalated.agent.kb.search')

      // Connect an AI assistant (MCP). Every route answers 404 until an admin
      // turns MCP on; see docs/mcp.md.
      router
        .get('/ai-assistants', [AgentMcpConnectionController, 'index'])
        .as('escalated.agent.mcp.index')
      router
        .post('/ai-assistants/tokens', [AgentMcpConnectionController, 'store'])
        .as('escalated.agent.mcp.tokens.store')
      router
        .delete('/ai-assistants/tokens/:id', [AgentMcpConnectionController, 'destroy'])
        .where('id', /^\d+$/)
        .as('escalated.agent.mcp.tokens.destroy')
      router
        .get('/notifications', [AgentPanelController, 'notifications'])
        .as('escalated.agent.notifications.index')
      router
        .post('/notifications/read-all', [AgentPanelController, 'readAllNotifications'])
        .as('escalated.agent.notifications.read-all')
      router
        .post('/notifications/:id/read', [AgentPanelController, 'readNotification'])
        .as('escalated.agent.notifications.read')
      // Echo's private-channel auth for the agent's own notifications channel
      // (404 unless broadcasting over the Pusher protocol is configured).
      router
        .post('/broadcasting/auth', [AgentPanelController, 'broadcastingAuth'])
        .as('escalated.broadcasting.auth')
      router
        .post('/tickets/bulk', [BulkActionsController, 'handle'])
        .as('escalated.agent.tickets.bulk')

      // AI assist rewrite of composer text (docs/ai-assist.md). 404 while off.
      router
        .post('/ai/rewrite', [AgentAiAssistController, 'rewrite'])
        .as('escalated.agent.ai.rewrite')

      // Saved Views
      router.get('/views', [SavedViewsController, 'index']).as('escalated.agent.views.index')
      router.post('/views', [SavedViewsController, 'store']).as('escalated.agent.views.store')
      router
        .post('/views/reorder', [SavedViewsController, 'reorder'])
        .as('escalated.agent.views.reorder')
      router.put('/views/:id', [SavedViewsController, 'update']).as('escalated.agent.views.update')
      router
        .delete('/views/:id', [SavedViewsController, 'destroy'])
        .as('escalated.agent.views.destroy')

      router
        .group(() => {
          router
            .get('/tickets/:ticket', [AgentTicketsController, 'show'])
            .as('escalated.agent.tickets.show')
          router
            .put('/tickets/:ticket', [AgentTicketsController, 'update'])
            .as('escalated.agent.tickets.update')
          router
            .post('/tickets/:ticket/reply', [AgentTicketsController, 'reply'])
            .as('escalated.agent.tickets.reply')
          router
            .post('/tickets/:ticket/note', [AgentTicketsController, 'note'])
            .as('escalated.agent.tickets.note')
          router
            .post('/tickets/:ticket/assign', [AgentTicketsController, 'assign'])
            .as('escalated.agent.tickets.assign')
          router
            .post('/tickets/:ticket/status', [AgentTicketsController, 'status'])
            .as('escalated.agent.tickets.status')
          router
            .post('/tickets/:ticket/priority', [AgentTicketsController, 'priority'])
            .as('escalated.agent.tickets.priority')
          router
            .post('/tickets/:ticket/tags', [AgentTicketsController, 'tags'])
            .as('escalated.agent.tickets.tags')
          router
            .post('/tickets/:ticket/subjects', [TicketSubjectsController, 'store'])
            .as('escalated.agent.tickets.subjects.store')
          router
            .delete('/tickets/:ticket/subjects/:subject', [TicketSubjectsController, 'destroy'])
            .as('escalated.agent.tickets.subjects.destroy')
          router
            .post('/tickets/:ticket/department', [AgentTicketsController, 'department'])
            .as('escalated.agent.tickets.department')
          router
            .post('/tickets/:ticket/macro', [AgentTicketsController, 'applyMacro'])
            .as('escalated.agent.tickets.macro')
          router
            .post('/tickets/:ticket/actions/:action', [AgentTicketsController, 'customAction'])
            .as('escalated.agent.tickets.custom-action')
          router
            .post('/tickets/:ticket/follow', [AgentTicketsController, 'follow'])
            .as('escalated.agent.tickets.follow')
          router
            .post('/tickets/:ticket/read', [AgentPanelController, 'markRead'])
            .as('escalated.agent.tickets.read')
          router
            .post('/tickets/:ticket/unread', [AgentPanelController, 'markUnread'])
            .as('escalated.agent.tickets.unread')
          router
            .post('/tickets/:ticket/presence', [AgentTicketsController, 'presence'])
            .as('escalated.agent.tickets.presence')
          router
            .post('/tickets/:ticket/replies/:reply/pin', [AgentTicketsController, 'pin'])
            .as('escalated.agent.tickets.pin')
          router
            .post('/tickets/:ticket/snooze', [AgentTicketsController, 'snooze'])
            .as('escalated.agent.tickets.snooze')
          router
            .post('/tickets/:ticket/unsnooze', [AgentTicketsController, 'unsnooze'])
            .as('escalated.agent.tickets.unsnooze')
          router
            .post('/tickets/:ticket/split', [AgentTicketsController, 'split'])
            .as('escalated.agent.tickets.split')
          // AI assist (docs/ai-assist.md). 404 while off.
          router
            .post('/tickets/:ticket/ai/suggest-reply', [AgentAiAssistController, 'suggestReply'])
            .as('escalated.agent.tickets.ai.suggest-reply')
          router
            .post('/tickets/:ticket/ai/summarize', [AgentAiAssistController, 'summarize'])
            .as('escalated.agent.tickets.ai.summarize')
        })
        .use([middleware.resolveTicket()])
    })
    .prefix(`${prefix}/agent`)
    .use([
      ...adminMiddleware,
      middleware.ensureIsAgent(),
      middleware.requireTwoFactor(),
      middleware.enforceRoutePermissions(),
      middleware.ticketAccess(),
    ])

  // ---- Agent Chat Routes ----
  router
    .group(() => {
      router.get('/', [ChatController, 'index']).as('escalated.agent.chats.index')
      router.get('/queue', [ChatController, 'queue']).as('escalated.agent.chats.queue')
      router.post('/status', [ChatController, 'updateStatus']).as('escalated.agent.chats.status')
      router.post('/:id/accept', [ChatController, 'accept']).as('escalated.agent.chats.accept')
      router.post('/:id/end', [ChatController, 'end']).as('escalated.agent.chats.end')
      router
        .post('/:id/transfer', [ChatController, 'transfer'])
        .as('escalated.agent.chats.transfer')
      router.post('/:id/message', [ChatController, 'message']).as('escalated.agent.chats.message')
      router.post('/:id/typing', [ChatController, 'typing']).as('escalated.agent.chats.typing')
    })
    .prefix(`${prefix}/agent/chats`)
    .use([
      ...adminMiddleware,
      middleware.ensureIsAgent(),
      middleware.requireTwoFactor(),
      middleware.enforceRoutePermissions(),
      middleware.ticketAccess(),
    ])

  // End Chat from the shared ticket view: Agent/TicketShow resolves
  // route('escalated.admin.chat.end', chat_session_id), the name and path
  // escalated-laravel uses. It is an agent action, so it keeps the agent gate.
  router
    .post(`${prefix}/admin/chat/:session/end`, [ChatController, 'endFromTicket'])
    .as('escalated.admin.chat.end')
    .use([
      ...adminMiddleware,
      middleware.ensureIsAgent(),
      middleware.requireTwoFactor(),
      middleware.enforceRoutePermissions(),
      middleware.ticketAccess(),
    ])

  // ---- Admin Routes ----
  // Under `{prefix}/admin`, or under the host's prefix and middleware while the
  // admin is embedded in the host's admin panel (src/support/embed.ts).
  const embed = resolveEmbed()
  const adminMount = await adminRouteMount(router, (guards) => [
    guards.requireTwoFactor(),
    guards.enforceRoutePermissions(),
    guards.ticketAccess(),
  ])
  router
    .group(() => {
      // Reports
      router.get('/reports', [AdminReportsController, 'handle']).as('escalated.admin.reports')

      // Report screens, under escalated-laravel's paths and names
      router
        .get('/reports/dashboard', [AdminReportsController, 'dashboard'])
        .as('escalated.admin.reports.dashboard')
      router
        .get('/reports/agents', [AdminReportsController, 'agents'])
        .as('escalated.admin.reports.agents')
      router.get('/reports/sla', [AdminReportsController, 'sla']).as('escalated.admin.reports.sla')
      router
        .get('/reports/csat', [AdminReportsController, 'csat'])
        .as('escalated.admin.reports.csat')
      router
        .get('/reports/agent/:id/detail', [AdminReportsController, 'agentDetail'])
        .as('escalated.admin.reports.agent-detail')
      // The advanced screens under the names the shared pages link to. The
      // camelCase names under /reports/advanced stay for existing links.
      router
        .get('/reports/sla-trends', [AdminAdvancedReportsController, 'slaBreachTrends'])
        .as('escalated.admin.reports.sla-trends')
      router
        .get('/reports/response-times', [AdminAdvancedReportsController, 'responseTimes'])
        .as('escalated.admin.reports.response-times')
      router
        .get('/reports/resolution-times', [AdminAdvancedReportsController, 'resolutionTimes'])
        .as('escalated.admin.reports.resolution-times')
      router
        .get('/reports/agent-ranking', [AdminAdvancedReportsController, 'agentRanking'])
        .as('escalated.admin.reports.agent-ranking')

      // Advanced Reports
      router
        .get('/reports/advanced/sla-trends', [AdminAdvancedReportsController, 'slaBreachTrends'])
        .as('escalated.admin.reports.slaTrends')
      router
        .get('/reports/advanced/frt-distribution', [
          AdminAdvancedReportsController,
          'frtDistribution',
        ])
        .as('escalated.admin.reports.frtDistribution')
      router
        .get('/reports/advanced/frt-trends', [AdminAdvancedReportsController, 'frtTrends'])
        .as('escalated.admin.reports.frtTrends')
      router
        .get('/reports/advanced/frt-by-agent', [AdminAdvancedReportsController, 'frtByAgent'])
        .as('escalated.admin.reports.frtByAgent')
      router
        .get('/reports/advanced/resolution-distribution', [
          AdminAdvancedReportsController,
          'resolutionDistribution',
        ])
        .as('escalated.admin.reports.resolutionDistribution')
      router
        .get('/reports/advanced/resolution-trends', [
          AdminAdvancedReportsController,
          'resolutionTrends',
        ])
        .as('escalated.admin.reports.resolutionTrends')
      router
        .get('/reports/advanced/response-times', [AdminAdvancedReportsController, 'responseTimes'])
        .as('escalated.admin.reports.responseTimes')
      router
        .get('/reports/advanced/resolution-times', [
          AdminAdvancedReportsController,
          'resolutionTimes',
        ])
        .as('escalated.admin.reports.resolutionTimes')
      router
        .get('/reports/advanced/cohorts', [AdminAdvancedReportsController, 'cohorts'])
        .as('escalated.admin.reports.cohorts')
      router
        .get('/reports/advanced/agent-ranking', [AdminAdvancedReportsController, 'agentRanking'])
        .as('escalated.admin.reports.agentRanking')
      router
        .get('/reports/advanced/cohort', [AdminAdvancedReportsController, 'cohort'])
        .as('escalated.admin.reports.cohort')
      router
        .get('/reports/advanced/comparison', [AdminAdvancedReportsController, 'comparison'])
        .as('escalated.admin.reports.comparison')
      router
        .get('/reports/advanced/export', [AdminAdvancedReportsController, 'export'])
        .as('escalated.admin.reports.export')

      // Tickets
      router.get('/tickets', [AdminTicketsController, 'index']).as('escalated.admin.tickets.index')
      router
        .post('/tickets/bulk', [BulkActionsController, 'handle'])
        .as('escalated.admin.tickets.bulk')
      // Before /tickets/:ticket, so the search is not read as a reference.
      router
        .get('/tickets/merge-search', [AdminTicketRelationsController, 'mergeSearch'])
        .as('escalated.admin.tickets.merge-search')
      // The @-mention picker (useMentions' default endpoint).
      router
        .get('/agents/search', [AgentMentionsController, 'searchAgents'])
        .as('escalated.admin.agents.search')

      router
        .group(() => {
          router
            .get('/tickets/:ticket', [AdminTicketsController, 'show'])
            .as('escalated.admin.tickets.show')
          router
            .post('/tickets/:ticket/reply', [AdminTicketsController, 'reply'])
            .as('escalated.admin.tickets.reply')
          router
            .post('/tickets/:ticket/note', [AdminTicketsController, 'note'])
            .as('escalated.admin.tickets.note')
          router
            .post('/tickets/:ticket/assign', [AdminTicketsController, 'assign'])
            .as('escalated.admin.tickets.assign')
          router
            .post('/tickets/:ticket/status', [AdminTicketsController, 'status'])
            .as('escalated.admin.tickets.status')
          router
            .post('/tickets/:ticket/priority', [AdminTicketsController, 'priority'])
            .as('escalated.admin.tickets.priority')
          router
            .post('/tickets/:ticket/tags', [AdminTicketsController, 'tags'])
            .as('escalated.admin.tickets.tags')
          router
            .post('/tickets/:ticket/subjects', [TicketSubjectsController, 'store'])
            .as('escalated.admin.tickets.subjects.store')
          router
            .delete('/tickets/:ticket/subjects/:subject', [TicketSubjectsController, 'destroy'])
            .as('escalated.admin.tickets.subjects.destroy')
          router
            .post('/tickets/:ticket/department', [AdminTicketsController, 'department'])
            .as('escalated.admin.tickets.department')
          router
            .post('/tickets/:ticket/macro', [AdminTicketsController, 'applyMacro'])
            .as('escalated.admin.tickets.macro')
          router
            .post('/tickets/:ticket/follow', [AdminTicketsController, 'follow'])
            .as('escalated.admin.tickets.follow')
          router
            .post('/tickets/:ticket/presence', [AdminTicketsController, 'presence'])
            .as('escalated.admin.tickets.presence')
          router
            .post('/tickets/:ticket/replies/:reply/pin', [AdminTicketsController, 'pin'])
            .as('escalated.admin.tickets.pin')

          // Merge, links and side conversations (shared frontend components).
          router
            .post('/tickets/:ticket/merge', [AdminTicketRelationsController, 'merge'])
            .as('escalated.admin.tickets.merge')
          router
            .get('/tickets/:ticket/links', [AdminTicketRelationsController, 'links'])
            .as('escalated.admin.tickets.links.index')
          router
            .post('/tickets/:ticket/links', [AdminTicketRelationsController, 'storeLink'])
            .as('escalated.admin.tickets.links.store')
          router
            .delete('/tickets/:ticket/links/:link', [AdminTicketRelationsController, 'destroyLink'])
            .as('escalated.admin.tickets.links.destroy')
            .where('link', /^\d+$/)
          router
            .get('/tickets/:ticket/side-conversations', [
              AdminTicketRelationsController,
              'sideConversations',
            ])
            .as('escalated.admin.tickets.side-conversations.index')
          router
            .post('/tickets/:ticket/side-conversations', [
              AdminTicketRelationsController,
              'storeSideConversation',
            ])
            .as('escalated.admin.tickets.side-conversations.store')
          router
            .post('/tickets/:ticket/side-conversations/:conversation/reply', [
              AdminTicketRelationsController,
              'replySideConversation',
            ])
            .as('escalated.admin.tickets.side-conversations.reply')
            .where('conversation', /^\d+$/)
          router
            .post('/tickets/:ticket/side-conversations/:conversation/close', [
              AdminTicketRelationsController,
              'closeSideConversation',
            ])
            .as('escalated.admin.tickets.side-conversations.close')
            .where('conversation', /^\d+$/)
        })
        .use([middleware.resolveTicket()])

      // Settings
      router.get('/settings', [AdminSettingsController, 'index']).as('escalated.admin.settings')
      router
        .post('/settings', [AdminSettingsController, 'update'])
        .as('escalated.admin.settings.update')

      // CSAT survey settings
      router
        .get('/settings/csat', [AdminCsatSettingsController, 'index'])
        .as('escalated.admin.settings.csat')
      router
        .post('/settings/csat', [AdminCsatSettingsController, 'update'])
        .as('escalated.admin.settings.csat.update')

      // Public-ticket (guest policy) settings
      router
        .get('/settings/public-tickets', [AdminSettingsController, 'publicTickets'])
        .as('escalated.admin.settings.public-tickets')
      // The shared page posts; Laravel registers PUT. Both are accepted.
      router
        .route(
          '/settings/public-tickets',
          ['POST', 'PUT'],
          [AdminSettingsController, 'updatePublicTickets']
        )
        .as('escalated.admin.settings.public-tickets.update')

      // Data retention (enforced by `node ace escalated:purge-expired`)
      router
        .get('/settings/data-retention', [AdminDataRetentionController, 'index'])
        .as('escalated.admin.settings.data-retention')
      router
        .post('/settings/data-retention', [AdminDataRetentionController, 'update'])
        .as('escalated.admin.settings.data-retention.update')

      // MCP server (connect an AI assistant), docs/mcp.md
      router
        .get('/settings/mcp', [AdminMcpSettingsController, 'index'])
        .as('escalated.admin.settings.mcp')
      router
        .post('/settings/mcp', [AdminMcpSettingsController, 'update'])
        .as('escalated.admin.settings.mcp.update')

      // AI assist (docs/ai-assist.md). The page stays reachable while the
      // feature is off, so an admin can set it up and turn it on.
      router
        .get('/settings/ai', [AdminAiAssistSettingsController, 'index'])
        .as('escalated.admin.settings.ai')
      router
        .post('/settings/ai', [AdminAiAssistSettingsController, 'update'])
        .as('escalated.admin.settings.ai.update')
      router
        .get('/settings/ai/usage', [AdminAiAssistSettingsController, 'usage'])
        .as('escalated.admin.settings.ai.usage')
      router
        .post('/settings/ai/test', [AdminAiAssistSettingsController, 'test'])
        .as('escalated.admin.settings.ai.test')
      router
        .post('/settings/ai/models', [AdminAiAssistSettingsController, 'models'])
        .as('escalated.admin.settings.ai.models')
      router
        .post('/settings/ai/connections', [AdminAiAssistSettingsController, 'storeConnection'])
        .as('escalated.admin.settings.ai.connections.store')
      router
        .put('/settings/ai/connections/:id', [AdminAiAssistSettingsController, 'updateConnection'])
        .where('id', /^\d+$/)
        .as('escalated.admin.settings.ai.connections.update')
      router
        .delete('/settings/ai/connections/:id', [
          AdminAiAssistSettingsController,
          'destroyConnection',
        ])
        .where('id', /^\d+$/)
        .as('escalated.admin.settings.ai.connections.destroy')

      // Email channel addresses
      router
        .get('/settings/email', [AdminEmailSettingsController, 'index'])
        .as('escalated.admin.settings.email')
      router
        .post('/settings/email', [AdminEmailSettingsController, 'update'])
        .as('escalated.admin.settings.email.update')

      // Database connection (read-only: the connection is set in config)
      router
        .get('/settings/database', [AdminDatabaseConnectionController, 'index'])
        .as('escalated.admin.settings.database')
      router
        .post('/settings/database/test', [AdminDatabaseConnectionController, 'test'])
        .as('escalated.admin.settings.database.test')
      router
        .post('/settings/database', [AdminDatabaseConnectionController, 'update'])
        .as('escalated.admin.settings.database.update')

      // Single sign-on settings: only while SSO is switched on (404 otherwise).
      router
        .group(() => {
          router
            .get('/settings/sso', [AdminSsoSettingsController, 'index'])
            .as('escalated.admin.settings.sso')
          router
            .post('/settings/sso', [AdminSsoSettingsController, 'update'])
            .as('escalated.admin.settings.sso.update')
        })
        .use([middleware.ensureFeatureEnabled({ feature: 'sso' })])

      // Departments CRUD
      router
        .get('/departments', [AdminDepartmentsController, 'index'])
        .as('escalated.admin.departments.index')
      router
        .get('/departments/create', [AdminDepartmentsController, 'create'])
        .as('escalated.admin.departments.create')
      router
        .post('/departments', [AdminDepartmentsController, 'store'])
        .as('escalated.admin.departments.store')
      router
        .get('/departments/:id/edit', [AdminDepartmentsController, 'edit'])
        .as('escalated.admin.departments.edit')
      router
        .put('/departments/:id', [AdminDepartmentsController, 'update'])
        .as('escalated.admin.departments.update')
      router
        .delete('/departments/:id', [AdminDepartmentsController, 'destroy'])
        .as('escalated.admin.departments.destroy')

      // SLA Policies CRUD
      router
        .get('/sla-policies', [AdminSlaPoliciesController, 'index'])
        .as('escalated.admin.sla-policies.index')
      router
        .get('/sla-policies/create', [AdminSlaPoliciesController, 'create'])
        .as('escalated.admin.sla-policies.create')
      router
        .post('/sla-policies', [AdminSlaPoliciesController, 'store'])
        .as('escalated.admin.sla-policies.store')
      router
        .get('/sla-policies/:id/edit', [AdminSlaPoliciesController, 'edit'])
        .as('escalated.admin.sla-policies.edit')
      router
        .put('/sla-policies/:id', [AdminSlaPoliciesController, 'update'])
        .as('escalated.admin.sla-policies.update')
      router
        .delete('/sla-policies/:id', [AdminSlaPoliciesController, 'destroy'])
        .as('escalated.admin.sla-policies.destroy')

      // Custom ticket statuses CRUD
      router
        .get('/statuses', [AdminStatusesController, 'index'])
        .as('escalated.admin.statuses.index')
      router
        .get('/statuses/create', [AdminStatusesController, 'create'])
        .as('escalated.admin.statuses.create')
      router
        .post('/statuses', [AdminStatusesController, 'store'])
        .as('escalated.admin.statuses.store')
      router
        .get('/statuses/:id/edit', [AdminStatusesController, 'edit'])
        .as('escalated.admin.statuses.edit')
      router
        .route('/statuses/:id', ['PUT', 'PATCH'], [AdminStatusesController, 'update'])
        .as('escalated.admin.statuses.update')
      router
        .delete('/statuses/:id', [AdminStatusesController, 'destroy'])
        .as('escalated.admin.statuses.destroy')

      // Escalation Rules CRUD
      router
        .get('/escalation-rules', [AdminEscalationRulesController, 'index'])
        .as('escalated.admin.escalation-rules.index')
      router
        .get('/escalation-rules/create', [AdminEscalationRulesController, 'create'])
        .as('escalated.admin.escalation-rules.create')
      router
        .post('/escalation-rules', [AdminEscalationRulesController, 'store'])
        .as('escalated.admin.escalation-rules.store')
      router
        .get('/escalation-rules/:id/edit', [AdminEscalationRulesController, 'edit'])
        .as('escalated.admin.escalation-rules.edit')
      router
        .put('/escalation-rules/:id', [AdminEscalationRulesController, 'update'])
        .as('escalated.admin.escalation-rules.update')
      router
        .delete('/escalation-rules/:id', [AdminEscalationRulesController, 'destroy'])
        .as('escalated.admin.escalation-rules.destroy')

      // Tags
      router.get('/tags', [AdminTagsController, 'index']).as('escalated.admin.tags.index')
      router.post('/tags', [AdminTagsController, 'store']).as('escalated.admin.tags.store')
      router.put('/tags/:tag', [AdminTagsController, 'update']).as('escalated.admin.tags.update')
      router
        .delete('/tags/:tag', [AdminTagsController, 'destroy'])
        .as('escalated.admin.tags.destroy')

      // Skills CRUD
      router.get('/skills', [AdminSkillController, 'index']).as('escalated.admin.skills.index')
      router
        .get('/skills/create', [AdminSkillController, 'create'])
        .as('escalated.admin.skills.create')
      router.post('/skills', [AdminSkillController, 'store']).as('escalated.admin.skills.store')
      router
        .get('/skills/:id/edit', [AdminSkillController, 'edit'])
        .as('escalated.admin.skills.edit')
      router
        .put('/skills/:id', [AdminSkillController, 'update'])
        .as('escalated.admin.skills.update')
      router
        .delete('/skills/:id', [AdminSkillController, 'destroy'])
        .as('escalated.admin.skills.destroy')

      // Knowledge Base — Articles CRUD
      router
        .get('/kb/articles', [AdminArticlesController, 'index'])
        .as('escalated.admin.kb-articles.index')
      router
        .get('/kb/articles/create', [AdminArticlesController, 'create'])
        .as('escalated.admin.kb-articles.create')
      router
        .post('/kb/articles', [AdminArticlesController, 'store'])
        .as('escalated.admin.kb-articles.store')
      router
        .get('/kb/articles/:id/edit', [AdminArticlesController, 'edit'])
        .as('escalated.admin.kb-articles.edit')
      router
        .put('/kb/articles/:id', [AdminArticlesController, 'update'])
        .as('escalated.admin.kb-articles.update')
      router
        .delete('/kb/articles/:id', [AdminArticlesController, 'destroy'])
        .as('escalated.admin.kb-articles.destroy')

      // Knowledge Base — Categories CRUD
      router
        .get('/kb/categories', [AdminArticleCategoriesController, 'index'])
        .as('escalated.admin.kb-categories.index')
      router
        .post('/kb/categories', [AdminArticleCategoriesController, 'store'])
        .as('escalated.admin.kb-categories.store')
      router
        .put('/kb/categories/:id', [AdminArticleCategoriesController, 'update'])
        .as('escalated.admin.kb-categories.update')
      router
        .delete('/kb/categories/:id', [AdminArticleCategoriesController, 'destroy'])
        .as('escalated.admin.kb-categories.destroy')

      // Canned Responses
      router
        .get('/canned-responses', [AdminCannedResponsesController, 'index'])
        .as('escalated.admin.canned-responses.index')
      router
        .post('/canned-responses', [AdminCannedResponsesController, 'store'])
        .as('escalated.admin.canned-responses.store')
      router
        .put('/canned-responses/:cannedResponse', [AdminCannedResponsesController, 'update'])
        .as('escalated.admin.canned-responses.update')
      router
        .delete('/canned-responses/:cannedResponse', [AdminCannedResponsesController, 'destroy'])
        .as('escalated.admin.canned-responses.destroy')

      // Macros
      router.get('/macros', [AdminMacrosController, 'index']).as('escalated.admin.macros.index')
      router.post('/macros', [AdminMacrosController, 'store']).as('escalated.admin.macros.store')
      router
        .put('/macros/:macro', [AdminMacrosController, 'update'])
        .as('escalated.admin.macros.update')
      router
        .delete('/macros/:macro', [AdminMacrosController, 'destroy'])
        .as('escalated.admin.macros.destroy')

      // API Tokens CRUD
      router
        .get('/api-tokens', [AdminApiTokensController, 'index'])
        .as('escalated.admin.api-tokens.index')
      router
        .post('/api-tokens', [AdminApiTokensController, 'store'])
        .as('escalated.admin.api-tokens.store')
      router
        .put('/api-tokens/:id', [AdminApiTokensController, 'update'])
        .as('escalated.admin.api-tokens.update')
      router
        .delete('/api-tokens/:id', [AdminApiTokensController, 'destroy'])
        .as('escalated.admin.api-tokens.destroy')

      // Import
      // Import wizard, on escalated-laravel's paths (escalated.admin.import.*).
      router.get('/import', [AdminImportController, 'index']).as('escalated.admin.import.index')
      router
        .get('/import/progress/:jobId', [AdminImportController, 'progress'])
        .as('escalated.admin.import.progress')
      router
        .get('/import/status/:jobId', [AdminImportController, 'status'])
        .as('escalated.admin.import.status')
      router
        .post('/import/pause/:jobId', [AdminImportController, 'pauseJob'])
        .as('escalated.admin.import.pause')
      router
        .post('/import/resume/:jobId', [AdminImportController, 'resume'])
        .as('escalated.admin.import.resume')
      router
        .post('/import/cancel/:jobId', [AdminImportController, 'cancel'])
        .as('escalated.admin.import.cancel')

      // The earlier job-first flow, kept for existing callers. Its ids are
      // uuids, which is what keeps `/import/:id/mapping` apart from
      // `/import/:platform/mapping` below.
      router
        .get('/import/create', [AdminImportController, 'create'])
        .as('escalated.admin.import.create')
      router.post('/import', [AdminImportController, 'store']).as('escalated.admin.import.store')
      router
        .get('/import/:id', [AdminImportController, 'show'])
        .where('id', router.matchers.uuid())
        .as('escalated.admin.import.show')
      router
        .get('/import/:id/mapping', [AdminImportController, 'jobMapping'])
        .where('id', router.matchers.uuid())
        .as('escalated.admin.import.job_mapping')
      router
        .post('/import/:id/mapping', [AdminImportController, 'saveMapping'])
        .where('id', router.matchers.uuid())
        .as('escalated.admin.import.saveMapping')
      router
        .post('/import/:id/start', [AdminImportController, 'start'])
        .where('id', router.matchers.uuid())
        .as('escalated.admin.import.job_start')
      router
        .post('/import/:id/pause', [AdminImportController, 'pause'])
        .where('id', router.matchers.uuid())
        .as('escalated.admin.import.job_pause')
      router
        .delete('/import/:id', [AdminImportController, 'destroy'])
        .where('id', router.matchers.uuid())
        .as('escalated.admin.import.destroy')

      router
        .get('/import/:platform/connect', [AdminImportController, 'connect'])
        .as('escalated.admin.import.connect')
      router
        .post('/import/:platform/test-connection', [AdminImportController, 'testConnection'])
        .as('escalated.admin.import.test-connection')
      router
        .get('/import/:platform/mapping', [AdminImportController, 'mapping'])
        .as('escalated.admin.import.mapping')
      router
        .post('/import/:platform/review', [AdminImportController, 'review'])
        .as('escalated.admin.import.review')
      router
        .post('/import/:platform/start', [AdminImportController, 'begin'])
        .as('escalated.admin.import.start')

      // Automations CRUD
      router
        .get('/automations', [AdminAutomationsController, 'index'])
        .as('escalated.admin.automations.index')
      router
        .get('/automations/create', [AdminAutomationsController, 'create'])
        .as('escalated.admin.automations.create')
      router
        .post('/automations', [AdminAutomationsController, 'store'])
        .as('escalated.admin.automations.store')
      router
        .get('/automations/:id/edit', [AdminAutomationsController, 'edit'])
        .as('escalated.admin.automations.edit')
      router
        .put('/automations/:id', [AdminAutomationsController, 'update'])
        .as('escalated.admin.automations.update')
      router
        .delete('/automations/:id', [AdminAutomationsController, 'destroy'])
        .as('escalated.admin.automations.destroy')

      // Workflows (event-driven). The wire format is
      // escalated-developer-context/domain-model/workflow-admin-contract.md.
      router
        .get('/workflows', [AdminWorkflowsController, 'index'])
        .as('escalated.admin.workflows.index')
      router
        .get('/workflows/create', [AdminWorkflowsController, 'create'])
        .as('escalated.admin.workflows.create')
      router
        .post('/workflows', [AdminWorkflowsController, 'store'])
        .as('escalated.admin.workflows.store')
      router
        .post('/workflows/reorder', [AdminWorkflowsController, 'reorder'])
        .as('escalated.admin.workflows.reorder')
      router
        .get('/workflows/:id/edit', [AdminWorkflowsController, 'edit'])
        .as('escalated.admin.workflows.edit')
      router
        .put('/workflows/:id', [AdminWorkflowsController, 'update'])
        .as('escalated.admin.workflows.update')
      router
        .delete('/workflows/:id', [AdminWorkflowsController, 'destroy'])
        .as('escalated.admin.workflows.destroy')
      router
        .post('/workflows/:id/toggle', [AdminWorkflowsController, 'toggle'])
        .as('escalated.admin.workflows.toggle')
      router
        .get('/workflows/:id/logs', [AdminWorkflowsController, 'logs'])
        .as('escalated.admin.workflows.logs')

      // Webhooks CRUD + delivery log
      router
        .get('/webhooks', [AdminWebhooksController, 'index'])
        .as('escalated.admin.webhooks.index')
      router
        .get('/webhooks/create', [AdminWebhooksController, 'create'])
        .as('escalated.admin.webhooks.create')
      router
        .post('/webhooks', [AdminWebhooksController, 'store'])
        .as('escalated.admin.webhooks.store')
      router
        .get('/webhooks/:webhook/edit', [AdminWebhooksController, 'edit'])
        .as('escalated.admin.webhooks.edit')
      router
        .post('/webhooks/deliveries/:delivery/retry', [AdminWebhooksController, 'retry'])
        .as('escalated.admin.webhooks.retry')
      router
        .get('/webhooks/:webhook/deliveries', [AdminWebhooksController, 'deliveries'])
        .as('escalated.admin.webhooks.deliveries')
      router
        .put('/webhooks/:webhook', [AdminWebhooksController, 'update'])
        .as('escalated.admin.webhooks.update')
      router
        .delete('/webhooks/:webhook', [AdminWebhooksController, 'destroy'])
        .as('escalated.admin.webhooks.destroy')

      // Users (host User model: list + grant/revoke admin/agent)
      router.get('/users', [AdminUsersController, 'index']).as('escalated.admin.users.index')
      router
        .patch('/users/:user/role', [AdminUsersController, 'updateRole'])
        .as('escalated.admin.users.role')

      // Roles and the permissions they grant, and a user's roles: only while
      // roles & permissions is switched on (404 otherwise).
      router
        .group(() => {
          router
            .put('/users/:user/roles', [AdminUsersController, 'updateRoles'])
            .as('escalated.admin.users.roles')
          router.get('/roles', [AdminRolesController, 'index']).as('escalated.admin.roles.index')
          router
            .get('/roles/create', [AdminRolesController, 'create'])
            .as('escalated.admin.roles.create')
          router.post('/roles', [AdminRolesController, 'store']).as('escalated.admin.roles.store')
          router
            .get('/roles/:id/edit', [AdminRolesController, 'edit'])
            .as('escalated.admin.roles.edit')
          router
            .put('/roles/:id', [AdminRolesController, 'update'])
            .as('escalated.admin.roles.update')
          router
            .delete('/roles/:id', [AdminRolesController, 'destroy'])
            .as('escalated.admin.roles.destroy')
        })
        .use([middleware.ensureFeatureEnabled({ feature: 'roles_permissions' })])

      // Business hours and holidays
      router
        .get('/business-hours', [AdminBusinessHoursController, 'index'])
        .as('escalated.admin.business-hours.index')
      router
        .get('/business-hours/create', [AdminBusinessHoursController, 'create'])
        .as('escalated.admin.business-hours.create')
      router
        .post('/business-hours', [AdminBusinessHoursController, 'store'])
        .as('escalated.admin.business-hours.store')
      router
        .get('/business-hours/:id/edit', [AdminBusinessHoursController, 'edit'])
        .as('escalated.admin.business-hours.edit')
      router
        .put('/business-hours/:id', [AdminBusinessHoursController, 'update'])
        .as('escalated.admin.business-hours.update')
      router
        .patch('/business-hours/:id', [AdminBusinessHoursController, 'update'])
        .as('escalated.admin.business-hours.patch')
      router
        .delete('/business-hours/:id', [AdminBusinessHoursController, 'destroy'])
        .as('escalated.admin.business-hours.destroy')

      // Agent capacity
      router
        .get('/capacity', [AdminCapacityController, 'index'])
        .as('escalated.admin.capacity.index')
      router
        .put('/capacity/:id', [AdminCapacityController, 'update'])
        .as('escalated.admin.capacity.update')

      // Audit Log (system-wide audit trail; read-only, filtered + paginated)
      router
        .get('/audit-logs', [AdminAuditLogsController, 'index'])
        .as('escalated.admin.audit-logs.index')

      // Custom fields (escalated-laravel's Admin\CustomFieldController)
      router
        .get('/custom-fields', [AdminCustomFieldsController, 'index'])
        .as('escalated.admin.custom-fields.index')
      router
        .get('/custom-fields/create', [AdminCustomFieldsController, 'create'])
        .as('escalated.admin.custom-fields.create')
      router
        .post('/custom-fields/reorder', [AdminCustomFieldsController, 'reorder'])
        .as('escalated.admin.custom-fields.reorder')
      router
        .post('/custom-fields', [AdminCustomFieldsController, 'store'])
        .as('escalated.admin.custom-fields.store')
      router
        .get('/custom-fields/:id/edit', [AdminCustomFieldsController, 'edit'])
        .as('escalated.admin.custom-fields.edit')
        .where('id', /^\d+$/)
      router
        .route('/custom-fields/:id', ['PUT', 'PATCH'], [AdminCustomFieldsController, 'update'])
        .as('escalated.admin.custom-fields.update')
        .where('id', /^\d+$/)
      router
        .delete('/custom-fields/:id', [AdminCustomFieldsController, 'destroy'])
        .as('escalated.admin.custom-fields.destroy')
        .where('id', /^\d+$/)

      // Custom objects and their records (Admin\CustomObjectController)
      router
        .get('/custom-objects', [AdminCustomObjectsController, 'index'])
        .as('escalated.admin.custom-objects.index')
      router
        .get('/custom-objects/create', [AdminCustomObjectsController, 'create'])
        .as('escalated.admin.custom-objects.create')
      router
        .post('/custom-objects', [AdminCustomObjectsController, 'store'])
        .as('escalated.admin.custom-objects.store')
      router
        .get('/custom-objects/:id/edit', [AdminCustomObjectsController, 'edit'])
        .as('escalated.admin.custom-objects.edit')
        .where('id', /^\d+$/)
      router
        .route('/custom-objects/:id', ['PUT', 'PATCH'], [AdminCustomObjectsController, 'update'])
        .as('escalated.admin.custom-objects.update')
        .where('id', /^\d+$/)
      router
        .delete('/custom-objects/:id', [AdminCustomObjectsController, 'destroy'])
        .as('escalated.admin.custom-objects.destroy')
        .where('id', /^\d+$/)
      router
        .get('/custom-objects/:id/records', [AdminCustomObjectsController, 'records'])
        .as('escalated.admin.custom-objects.records')
        .where('id', /^\d+$/)
      router
        .post('/custom-objects/:id/records', [AdminCustomObjectsController, 'storeRecord'])
        .as('escalated.admin.custom-objects.records.store')
        .where('id', /^\d+$/)
      router
        .route(
          '/custom-objects/:id/records/:record',
          ['PUT', 'PATCH'],
          [AdminCustomObjectsController, 'updateRecord']
        )
        .as('escalated.admin.custom-objects.records.update')
        .where('id', /^\d+$/)
        .where('record', /^\d+$/)
      router
        .delete('/custom-objects/:id/records/:record', [
          AdminCustomObjectsController,
          'destroyRecord',
        ])
        .as('escalated.admin.custom-objects.records.destroy')
        .where('id', /^\d+$/)
        .where('record', /^\d+$/)

      // Plugins
      router.get('/plugins', [AdminPluginsController, 'index']).as('escalated.admin.plugins.index')
      router
        .post('/plugins/upload', [AdminPluginsController, 'upload'])
        .as('escalated.admin.plugins.upload')
      router
        .post('/plugins/:slug/activate', [AdminPluginsController, 'activate'])
        .as('escalated.admin.plugins.activate')
      router
        .post('/plugins/:slug/deactivate', [AdminPluginsController, 'deactivate'])
        .as('escalated.admin.plugins.deactivate')
      router
        .delete('/plugins/:slug', [AdminPluginsController, 'destroy'])
        .as('escalated.admin.plugins.destroy')

      if ((config as any).enableNewsletters && !embed) {
        registerNewsletterAdminRoutes()
      }
    })
    .prefix(adminMount.prefix)
    .use(adminMount.middleware)

  // The newsletter admin does not move with an embedded admin (ADR
  // 2026-11-05-embeddable-admin): it keeps `{prefix}/admin/newsletters` and the
  // standalone admin middleware.
  if ((config as any).enableNewsletters && embed) {
    router
      .group(() => {
        registerNewsletterAdminRoutes()
      })
      .prefix(`${prefix}/admin`)
      .use([
        ...adminMiddleware,
        middleware.ensureIsAdmin(),
        middleware.requireTwoFactor(),
        middleware.enforceRoutePermissions(),
        middleware.ticketAccess(),
      ])
  }

  // ---- Two-Factor Authentication (ADR 2026-10-29-configurable-access-features) ----
  // 404 while the two-factor switch is off.
  //
  // Enrolment is about the signed-in user's own account, so every staff user
  // reaches it, not only admins. It keeps its /admin/settings URL and names.
  router
    .group(() => {
      router
        .get('/settings/two-factor', [AdminTwoFactorController, 'index'])
        .as('escalated.admin.two-factor.index')
      router
        .post('/settings/two-factor/setup', [AdminTwoFactorController, 'setup'])
        .as('escalated.admin.two-factor.setup')
      router
        .post('/settings/two-factor/confirm', [AdminTwoFactorController, 'confirm'])
        .as('escalated.admin.two-factor.confirm')
      router
        .post('/settings/two-factor/disable', [AdminTwoFactorController, 'disable'])
        .as('escalated.admin.two-factor.disable')
        .use(middleware.twoFactorThrottle())
      router
        .post('/settings/two-factor/recovery-codes', [
          AdminTwoFactorController,
          'regenerateRecoveryCodes',
        ])
        .as('escalated.admin.two-factor.recovery-codes')
        .use(middleware.twoFactorThrottle())
    })
    .prefix(`${prefix}/admin`)
    .use([
      middleware.ensureFeatureEnabled({ feature: 'two_factor' }),
      ...adminMiddleware,
      middleware.ensureIsStaff(),
      middleware.requireTwoFactor(),
      middleware.enforceRoutePermissions(),
      middleware.ticketAccess(),
    ])

  // The challenge after the host's password login.
  router
    .group(() => {
      router
        .get('/two-factor/challenge', [TwoFactorChallengeController, 'show'])
        .as('escalated.two-factor.challenge')
      router
        .post('/two-factor/challenge', [TwoFactorChallengeController, 'verify'])
        .as('escalated.two-factor.verify')
        .use(middleware.twoFactorThrottle())
    })
    .prefix(prefix)
    .use([
      middleware.ensureFeatureEnabled({ feature: 'two_factor' }),
      ...adminMiddleware,
      middleware.ticketAccess(),
    ])

  // ---- Guest Routes (no auth) ----
  // Not registered at all when `guest.routesEnabled` is false
  // (ESCALATED_GUEST_ROUTES); the `guest_tickets_enabled` setting still
  // switches them at runtime while they are registered.
  if (guestRoutesEnabled()) {
    // Ticket creation and replies are rate-limited per client IP (see
    // `guestRateLimit` in the config). The reply limit runs before the token is
    // looked up, so requests with a wrong token count too.
    router
      .group(() => {
        router
          .get('/create', [GuestTicketsController, 'create'])
          .as('escalated.guest.tickets.create')
        router
          .post('/verification', [GuestVerificationController, 'verification'])
          .as('escalated.guest.verification')
          .use(middleware.guestRateLimit({ scope: 'ticket' }))
        router
          .post('/lookup', [GuestVerificationController, 'lookup'])
          .as('escalated.guest.lookup')
          .use(middleware.guestRateLimit({ scope: 'reply' }))
        router
          .post('/', [GuestTicketsController, 'store'])
          .as('escalated.guest.tickets.store')
          .use(middleware.guestRateLimit({ scope: 'ticket' }))
        router
          .get('/:token', [GuestTicketsController, 'show'])
          .as('escalated.guest.tickets.show')
          .where('token', GUEST_TOKEN)
        router
          .post('/:token/reply', [GuestTicketsController, 'reply'])
          .as('escalated.guest.tickets.reply')
          .use(middleware.guestRateLimit({ scope: 'reply' }))
          .where('token', GUEST_TOKEN)
        router
          .post('/:token/rate', [SatisfactionRatingController, 'storeGuest'])
          .as('escalated.guest.tickets.rate')
          .where('token', GUEST_TOKEN)
      })
      .prefix(`${prefix}/guest`)
      .use([middleware.ticketAccess()])
  }
}

/**
 * Newsletter admin routes (mounted inside the admin group).
 * Static segments must be registered before the :newsletter catch-all.
 */
function registerNewsletterAdminRoutes() {
  router
    .group(() => {
      router.get('/', [AdminNewsletterController, 'index']).as('escalated.admin.newsletters.index')
      router
        .get('/new', [AdminNewsletterController, 'create'])
        .as('escalated.admin.newsletters.create')
      router.post('/', [AdminNewsletterController, 'store']).as('escalated.admin.newsletters.store')
      router
        .post('/preview', [AdminNewsletterController, 'preview'])
        .as('escalated.admin.newsletters.preview')
      router
        .post('/test', [AdminNewsletterController, 'testSend'])
        .as('escalated.admin.newsletters.testSend')

      router
        .get('/lists', [AdminNewsletterListController, 'index'])
        .as('escalated.admin.newsletters.lists.index')
      router
        .get('/lists/new', [AdminNewsletterListController, 'create'])
        .as('escalated.admin.newsletters.lists.create')
      router
        .post('/lists', [AdminNewsletterListController, 'store'])
        .as('escalated.admin.newsletters.lists.store')
      router
        .get('/lists/:list', [AdminNewsletterListController, 'show'])
        .as('escalated.admin.newsletters.lists.show')
      router
        .put('/lists/:list', [AdminNewsletterListController, 'update'])
        .as('escalated.admin.newsletters.lists.update')
      router
        .delete('/lists/:list', [AdminNewsletterListController, 'destroy'])
        .as('escalated.admin.newsletters.lists.destroy')
      router
        .post('/lists/:list/members', [AdminNewsletterListController, 'addMember'])
        .as('escalated.admin.newsletters.lists.members.add')
      router
        .delete('/lists/:list/members/:contactId', [AdminNewsletterListController, 'removeMember'])
        .as('escalated.admin.newsletters.lists.members.remove')
      router
        .post('/lists/:list/import', [AdminNewsletterListController, 'importCsv'])
        .as('escalated.admin.newsletters.lists.import')

      router
        .get('/templates', [AdminNewsletterTemplateController, 'index'])
        .as('escalated.admin.newsletters.templates.index')
      router
        .get('/templates/new', [AdminNewsletterTemplateController, 'create'])
        .as('escalated.admin.newsletters.templates.create')
      router
        .post('/templates', [AdminNewsletterTemplateController, 'store'])
        .as('escalated.admin.newsletters.templates.store')
      router
        .get('/templates/:template', [AdminNewsletterTemplateController, 'show'])
        .as('escalated.admin.newsletters.templates.show')
      router
        .put('/templates/:template', [AdminNewsletterTemplateController, 'update'])
        .as('escalated.admin.newsletters.templates.update')
      router
        .delete('/templates/:template', [AdminNewsletterTemplateController, 'destroy'])
        .as('escalated.admin.newsletters.templates.destroy')

      router
        .get('/settings', [AdminNewsletterSettingsController, 'show'])
        .as('escalated.admin.newsletters.settings.show')
      router
        .put('/settings', [AdminNewsletterSettingsController, 'update'])
        .as('escalated.admin.newsletters.settings.update')

      router
        .get('/:newsletter', [AdminNewsletterController, 'show'])
        .as('escalated.admin.newsletters.show')
      router
        .get('/:newsletter/edit', [AdminNewsletterController, 'edit'])
        .as('escalated.admin.newsletters.edit')
      router
        .put('/:newsletter', [AdminNewsletterController, 'update'])
        .as('escalated.admin.newsletters.update')
      router
        .delete('/:newsletter', [AdminNewsletterController, 'destroy'])
        .as('escalated.admin.newsletters.destroy')
    })
    .prefix('/newsletters')
}

/**
 * Public newsletter tracking routes (no auth; per-request enabled gate).
 */
function registerNewsletterPublicRoutes() {
  const middleware = escalatedMiddleware(router)
  router
    .group(() => {
      router
        .get('/o/:token', [NewsletterPublicController, 'open'])
        .as('escalated.newsletters.public.open')
        .where('token', /^[A-Za-z0-9._-]+$/)
      router
        .get('/c/:token', [NewsletterPublicController, 'click'])
        .as('escalated.newsletters.public.click')
        .where('token', /^[A-Za-z0-9_-]+$/)
      router
        .get('/u/:token', [NewsletterPublicController, 'unsubscribeShow'])
        .as('escalated.newsletters.public.unsubscribe.show')
        .where('token', /^[A-Za-z0-9_-]+$/)
      router
        .post('/u/:token', [NewsletterPublicController, 'unsubscribeStore'])
        .as('escalated.newsletters.public.unsubscribe.store')
        .where('token', /^[A-Za-z0-9_-]+$/)
      router
        .get('/v/:token', [NewsletterPublicController, 'view'])
        .as('escalated.newsletters.public.view')
        .where('token', /^[A-Za-z0-9_-]+$/)
    })
    .prefix('escalated/n')
    .use([middleware.ensureNewslettersEnabled()])

  router
    .group(() => {
      router.post('/postmark', [NewsletterEspWebhookController, 'postmark'])
      router.post('/mailgun', [NewsletterEspWebhookController, 'mailgun'])
      router.post('/ses', [NewsletterEspWebhookController, 'ses'])
      router.post('/sendgrid', [NewsletterEspWebhookController, 'sendgrid'])
    })
    .prefix('escalated/webhooks/newsletter')
    .use([middleware.ensureNewslettersEnabled()])
}

/**
 * Register REST API routes for the Escalated support ticket system.
 * These routes use Bearer token authentication and rate limiting.
 */
/**
 * The MCP endpoint (docs/mcp.md): the guard first (404 while off, browser
 * origin check, Bearer challenge on 401), then the staff API's token check
 * and rate limit. Each tool checks the permission it needs.
 */
export function registerMcpRoutes(config: any) {
  const apiPrefix = config.api?.prefix ?? 'support/api/v1'
  const middleware = escalatedMiddleware(router)

  router
    .group(() => {
      router
        .route('/mcp', ['GET', 'POST', 'DELETE'], [McpController, 'handle'])
        .as('escalated.api.mcp')
    })
    .prefix(apiPrefix)
    .use([
      middleware.guardMcpEndpoint(),
      middleware.authenticateApiToken({ ability: 'agent' }),
      middleware.apiRateLimit(),
      middleware.enforceRoutePermissions(),
      middleware.ticketAccess(),
    ])
}

export function registerApiRoutes(config: any) {
  const apiPrefix = config.api?.prefix ?? 'support/api/v1'
  const middleware = escalatedMiddleware(router)

  router
    .group(() => {
      router.get('/meta', [ExtensionController, 'meta']).as('escalated.api.meta')
      router
        .post('/auth/exchange', [ExtensionController, 'exchange'])
        .as('escalated.api.auth.exchange')
      router.post('/auth/revoke', [ExtensionController, 'revoke']).as('escalated.api.auth.revoke')
    })
    .prefix(apiPrefix)
    .use([middleware.apiRateLimit()])

  // Agent API: the token needs the `agent` ability, and its owner must be an
  // agent or an admin.
  router
    .group(() => {
      // Auth
      router
        .post('/auth/validate', [ApiAuthController, 'validate'])
        .as('escalated.api.auth.validate')

      // Dashboard
      router.get('/dashboard', [ApiDashboardController, 'handle']).as('escalated.api.dashboard')

      // Tickets — collection
      router.get('/tickets', [ApiTicketController, 'index']).as('escalated.api.tickets.index')
      router.post('/tickets', [ApiTicketController, 'store']).as('escalated.api.tickets.store')

      // Tickets — single (with ticket resolution by reference)
      router
        .group(() => {
          router
            .get('/tickets/:ticket', [ApiTicketController, 'show'])
            .as('escalated.api.tickets.show')
          router
            .post('/tickets/:ticket/reply', [ApiTicketController, 'reply'])
            .as('escalated.api.tickets.reply')
          router
            .patch('/tickets/:ticket/status', [ApiTicketController, 'status'])
            .as('escalated.api.tickets.status')
          router
            .patch('/tickets/:ticket/priority', [ApiTicketController, 'priority'])
            .as('escalated.api.tickets.priority')
          router
            .post('/tickets/:ticket/assign', [ApiTicketController, 'assign'])
            .as('escalated.api.tickets.assign')
          router
            .post('/tickets/:ticket/follow', [ApiTicketController, 'follow'])
            .as('escalated.api.tickets.follow')
          router
            .post('/tickets/:ticket/macro', [ApiTicketController, 'applyMacro'])
            .as('escalated.api.tickets.macro')
          router
            .post('/tickets/:ticket/actions/:action', [ApiTicketController, 'customAction'])
            .as('escalated.api.tickets.custom-action')
          router
            .post('/tickets/:ticket/tags', [ApiTicketController, 'tags'])
            .as('escalated.api.tickets.tags')
        })
        .use([middleware.resolveTicket()])

      // Resources
      router.get('/agents', [ApiResourceController, 'agents']).as('escalated.api.agents')
      router
        .get('/departments', [ApiResourceController, 'departments'])
        .as('escalated.api.departments')
      router.get('/tags', [ApiResourceController, 'tags']).as('escalated.api.tags')
      router
        .get('/canned-responses', [ApiResourceController, 'cannedResponses'])
        .as('escalated.api.canned-responses')
      router.get('/macros', [ApiResourceController, 'macros']).as('escalated.api.macros')

      // Realtime
      router
        .get('/realtime/config', [ApiResourceController, 'realtimeConfig'])
        .as('escalated.api.realtime')
    })
    .prefix(apiPrefix)
    .use([
      middleware.authenticateApiToken({ ability: 'agent' }),
      middleware.apiRateLimit(),
      middleware.enforceRoutePermissions(),
      middleware.ticketAccess(),
    ])

  // Admin API: the token needs the `admin` ability, and its owner must be an
  // admin. The token is checked before the ticket is looked up.
  router
    .group(() => {
      router
        .delete('/tickets/:ticket', [ApiTicketController, 'destroy'])
        .as('escalated.api.tickets.destroy')
        .use([middleware.resolveTicket()])
    })
    .prefix(apiPrefix)
    .use([
      middleware.authenticateApiToken({ ability: 'admin' }),
      middleware.apiRateLimit(),
      middleware.enforceRoutePermissions(),
      middleware.ticketAccess(),
    ])

  // Public auth endpoints — credentials/token handling is delegated to host
  // callbacks (config.apiAuth.*), so these skip the API-token middleware.
  router
    .group(() => {
      router.post('/auth/login', [ApiAuthController, 'login']).as('escalated.api.auth.login')
      router
        .post('/auth/register', [ApiAuthController, 'register'])
        .as('escalated.api.auth.register')
      router.post('/auth/logout', [ApiAuthController, 'logout']).as('escalated.api.auth.logout')
      router.post('/auth/refresh', [ApiAuthController, 'refresh']).as('escalated.api.auth.refresh')
      router.get('/auth/me', [ApiAuthController, 'me']).as('escalated.api.auth.me')
      router.patch('/auth/profile', [ApiAuthController, 'profile']).as('escalated.api.auth.profile')
    })
    .prefix(apiPrefix)
    .use([middleware.apiRateLimit(), middleware.ticketAccess()])
}

/**
 * The mobile guest routes, under the API prefix plus `/mobile`: email codes,
 * lookup, and ticket create/show/reply opened by a guest grant. Registered
 * only while the REST API is enabled (`api.enabled`). They share the API rate
 * limit and the per-IP guest buckets with the browser and widget guest
 * routes. Contract:
 * https://github.com/escalated-dev/escalated-developer-context/blob/main/domain-model/mobile-guest-api.md
 */
export function registerMobileGuestRoutes(config: any, target: Router = router) {
  if (!config.api?.enabled) return
  const apiPrefix = String(config.api?.prefix ?? 'support/api/v1').replace(/\/+$/, '')
  const middleware = escalatedMiddleware(target)

  target
    .group(() => {
      target
        .post('/verification', [GuestVerificationController, 'verification'])
        .as('escalated.api.mobile.guest.verification')
        .use(middleware.guestRateLimit({ scope: 'ticket' }))
      target
        .post('/lookup', [GuestVerificationController, 'lookup'])
        .as('escalated.api.mobile.guest.lookup')
        .use(middleware.guestRateLimit({ scope: 'reply' }))
      target
        .post('/tickets', [MobileGuestTicketsController, 'store'])
        .as('escalated.api.mobile.guest.tickets.store')
        .use(middleware.guestRateLimit({ scope: 'ticket' }))
      target
        .get('/tickets/:token', [MobileGuestTicketsController, 'show'])
        .as('escalated.api.mobile.guest.tickets.show')
      // The reply limit runs before the grant is resolved, so bad grants count too.
      target
        .post('/tickets/:token/replies', [MobileGuestTicketsController, 'reply'])
        .as('escalated.api.mobile.guest.tickets.reply')
        .use(middleware.guestRateLimit({ scope: 'reply' }))
    })
    .prefix(`${apiPrefix}/mobile/guest`)
    .use([middleware.guestPrivacyHeaders(), middleware.apiRateLimit(), middleware.ticketAccess()])
}
