/*
|--------------------------------------------------------------------------
| Escalated TypeScript Interfaces
|--------------------------------------------------------------------------
*/

import { t } from './support/i18n.js'
import type { TicketAction, TicketActionConfig } from './contracts/ticket_action.js'
import type { TicketSubject } from './contracts/ticket_subject.js'
import type { ConfiguredMiddleware } from './support/route_middleware.js'
import type { GuestRateLimitConfig } from './support/guest_rate_limit.js'
import type { GuestAccessConfig } from './support/guest_access.js'

/**
 * Ticket statuses
 */
export type TicketStatus =
  | 'open'
  | 'in_progress'
  | 'waiting_on_customer'
  | 'waiting_on_agent'
  | 'escalated'
  | 'resolved'
  | 'closed'
  | 'reopened'

/**
 * Ticket priorities
 */
export type TicketPriority = 'low' | 'medium' | 'high' | 'urgent' | 'critical'

/**
 * Activity types
 */
export type ActivityType =
  | 'status_changed'
  | 'assigned'
  | 'unassigned'
  | 'priority_changed'
  | 'tag_added'
  | 'tag_removed'
  | 'escalated'
  | 'sla_breached'
  | 'replied'
  | 'note_added'
  | 'department_changed'
  | 'reopened'
  | 'resolved'
  | 'closed'
  | 'mention'

/**
 * Inbound email statuses
 */
/**
 * `rejected`: refused on purpose, such as an agent's emailed reply that failed
 * a check (the reason code is in `error_message`). `ignored`: an automatic
 * reply (out of office) to an agent's reply address, dropped without notice.
 */
export type InboundEmailStatus =
  'pending' | 'processed' | 'failed' | 'spam' | 'rejected' | 'ignored'

/**
 * Status transition map
 */
export const STATUS_TRANSITIONS: Record<TicketStatus, TicketStatus[]> = {
  open: [
    'in_progress',
    'waiting_on_customer',
    'waiting_on_agent',
    'escalated',
    'resolved',
    'closed',
  ],
  in_progress: ['waiting_on_customer', 'waiting_on_agent', 'escalated', 'resolved', 'closed'],
  waiting_on_customer: ['open', 'in_progress', 'resolved', 'closed'],
  waiting_on_agent: ['open', 'in_progress', 'escalated', 'resolved', 'closed'],
  escalated: ['in_progress', 'resolved', 'closed'],
  resolved: ['reopened', 'closed'],
  closed: ['reopened'],
  reopened: [
    'in_progress',
    'waiting_on_customer',
    'waiting_on_agent',
    'escalated',
    'resolved',
    'closed',
  ],
}

/**
 * Status labels (localized via i18n)
 */
export function getStatusLabels(): Record<TicketStatus, string> {
  return {
    open: t('labels.status.open'),
    in_progress: t('labels.status.in_progress'),
    waiting_on_customer: t('labels.status.waiting_on_customer'),
    waiting_on_agent: t('labels.status.waiting_on_agent'),
    escalated: t('labels.status.escalated'),
    resolved: t('labels.status.resolved'),
    closed: t('labels.status.closed'),
    reopened: t('labels.status.reopened'),
  }
}

/**
 * Status labels (backward-compatible constant, English defaults)
 */
export const STATUS_LABELS: Record<TicketStatus, string> = {
  open: 'Open',
  in_progress: 'In Progress',
  waiting_on_customer: 'Waiting on Customer',
  waiting_on_agent: 'Waiting on Agent',
  escalated: 'Escalated',
  resolved: 'Resolved',
  closed: 'Closed',
  reopened: 'Reopened',
}

/**
 * Status colors
 */
export const STATUS_COLORS: Record<TicketStatus, string> = {
  open: '#3B82F6',
  in_progress: '#8B5CF6',
  waiting_on_customer: '#F59E0B',
  waiting_on_agent: '#F97316',
  escalated: '#EF4444',
  resolved: '#10B981',
  closed: '#6B7280',
  reopened: '#3B82F6',
}

/**
 * Priority labels (localized via i18n)
 */
export function getPriorityLabels(): Record<TicketPriority, string> {
  return {
    low: t('labels.priority.low'),
    medium: t('labels.priority.medium'),
    high: t('labels.priority.high'),
    urgent: t('labels.priority.urgent'),
    critical: t('labels.priority.critical'),
  }
}

/**
 * Priority labels (backward-compatible constant, English defaults)
 */
export const PRIORITY_LABELS: Record<TicketPriority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
  critical: 'Critical',
}

/**
 * Priority colors
 */
export const PRIORITY_COLORS: Record<TicketPriority, string> = {
  low: '#6B7280',
  medium: '#3B82F6',
  high: '#F59E0B',
  urgent: '#F97316',
  critical: '#EF4444',
}

/**
 * Priority weights
 */
export const PRIORITY_WEIGHTS: Record<TicketPriority, number> = {
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
  critical: 5,
}

/**
 * Check if a status can transition to another status
 */
export function canTransitionTo(from: TicketStatus, to: TicketStatus): boolean {
  const allowed = STATUS_TRANSITIONS[from] || []
  return allowed.includes(to)
}

/**
 * Check if a status is considered "open"
 */
export function isOpenStatus(status: TicketStatus): boolean {
  return !['resolved', 'closed'].includes(status)
}

/**
 * Configuration interface for the escalated package
 */
/** `config.mcp`; see EscalatedConfig.mcp and docs/mcp.md. */
export interface McpConfig {
  /** Default false (ESCALATED_MCP_ENABLED). */
  enabled?: boolean
  /** Default false (ESCALATED_MCP_ALLOW_CUSTOMER_REPLIES). */
  allowCustomerReplies?: boolean
  /** Default true (ESCALATED_MCP_ALLOW_TICKET_UPDATES). */
  allowTicketUpdates?: boolean
  /** Extra browser origins allowed to call the endpoint. Default []. */
  allowedOrigins?: string[]
}

export interface EscalatedConfig {
  visibility?: 'all' | 'department'
  accounts?: {
    enabled?: boolean
    scopeAgents?: boolean
    resolver?: (
      reference: import('./support/ticket_access.js').AccountReference
    ) =>
      | import('./support/ticket_access.js').TicketAccount
      | null
      | Promise<import('./support/ticket_access.js').TicketAccount | null>
  }
  targetedSlas?: boolean
  mode: 'self-hosted' | 'synced' | 'cloud'

  /**
   * The agent panel's rail counts, views and stat strip (the `inbox` prop on
   * `Agent/TicketIndex` and `Agent/TicketShow`) are count queries per agent
   * and queue, cached in memory per process for `cacheSeconds` (default 10);
   * 0 recomputes them on every request.
   */
  agentInbox?: { cacheSeconds?: number }

  /**
   * Customer online status on agent pages (ADR 2026-11-05-agent-panel-data):
   * online while the portal or the widget saw them within
   * `onlineWindowSeconds` (default 120, env ESCALATED_PRESENCE_ONLINE_WINDOW).
   */
  presence?: { onlineWindowSeconds?: number }

  /** The agents' in-app notifications feed and bell (default true). */
  agentNotifications?: boolean

  /**
   * Realtime push of new notifications (`notification.created` on the
   * agent's private channel `escalated.agents.{id}`), for the frontend's
   * Laravel Echo client: over the Pusher protocol (Pusher, Soketi, Reverb)
   * or a transport of your own. Off by default. See docs/agent-panel.md.
   */
  broadcasting?: import('./support/realtime.js').EscalatedBroadcastingConfig

  locale?: string

  /**
   * The host's user model: an import specifier resolved through the host's
   * import map (`'#models/user'`), the class itself, or a loader such as
   * `() => import('#models/user')`. See src/support/user_model.ts.
   */
  userModel: import('./support/user_model.js').UserModelReference

  hosted: {
    apiUrl: string
    apiKey?: string
  }

  routes: {
    enabled: boolean
    prefix: string
    /**
     * Middleware for customer routes. A string is the name of a middleware in
     * `router.named()` in the host's `start/kernel.ts`, e.g. `'auth'`.
     */
    middleware: ConfiguredMiddleware[]
    /**
     * Middleware for agent and admin routes, run before Escalated's own agent
     * and admin checks. Names resolve as for `middleware`.
     */
    adminMiddleware: ConfiguredMiddleware[]
    /**
     * Extra middleware for the customer portal and the customer knowledge
     * base, run after `middleware`. Default `[]`. Names resolve as for
     * `middleware`. For an install only staff use, add a staff check here
     * (see docs/access-control.md, "Staff-only installs").
     */
    customerMiddleware?: ConfiguredMiddleware[]
  }

  tablePrefix: string

  /**
   * The Lucid connection Escalated's own tables live on, named as in
   * `config/database.ts`. Omit it for the host's default connection,
   * which is the historical behaviour.
   *
   * This does not move your user table: that belongs to the host, and
   * Escalated stores host user ids as plain unconstrained columns so the
   * two can live on different connections.
   */
  connection?: string

  tickets: {
    allowCustomerClose: boolean
    autoCloseResolvedAfterDays: number
    maxAttachmentsPerReply: number
    maxAttachmentSizeKb: number
  }

  priorities: TicketPriority[]
  defaultPriority: TicketPriority

  statuses: TicketStatus[]

  sla: {
    enabled: boolean
    businessHoursOnly: boolean
    businessHours: {
      start: string
      end: string
      timezone: string
      days: number[]
    }
  }

  notifications: {
    channels: string[]
    webhookUrl?: string
    webhookSecret?: string
    /**
     * Email agents about ticket activity (default false). The
     * `notify_agents_by_email` setting (Admin > Settings > Email) wins once
     * saved. See docs/ticket-email.md.
     */
    notifyAgentsByEmail?: boolean
    /**
     * Email requesters about ticket activity (default false). The
     * `notify_requesters_by_email` setting wins once saved.
     */
    notifyRequestersByEmail?: boolean
    /**
     * Domain of the ticket emails' Message-IDs and signed Reply-To
     * (ESCALATED_EMAIL_DOMAIN). Unset: the host of `appUrl`.
     */
    mailDomain?: string
    /**
     * Delivers one ticket email. Defaults to `@adonisjs/mail`'s default
     * mailer; hosts may route it through their own.
     */
    sendMail?: import('./services/ticket_mail_notifier.js').TicketMailSender
  }

  storage: {
    /** A private Drive disk. Unset: the application's default disk. */
    disk?: string
    path: string
    /** Lifetime of attachment download links, in minutes (1 to 60, default 10). */
    downloadTtlMinutes?: number
  }

  /**
   * Install-level access switches (ADR 2026-10-29-configurable-access-features),
   * all off by default. Read from config only; no admin setting changes them.
   * Unset keys fall back to ESCALATED_ROLES_PERMISSIONS / ESCALATED_TWO_FACTOR /
   * ESCALATED_SSO. See docs/access-control.md.
   */
  access?: import('./support/access_features.js').AccessConfig

  /**
   * Two-factor options, used while `access.twoFactor` is on: `required`
   * (ESCALATED_TWO_FACTOR_REQUIRED; the `two_factor_required` setting wins once
   * saved), `issuer`, `verifyAttemptsPerMinute` (default 5) and
   * `rateLimitStore`. See docs/access-control.md.
   */
  twoFactor?: import('./support/two_factor.js').TwoFactorConfig

  /**
   * Single sign-on options, used while `access.sso` is on: `baseUrl`,
   * `spEntityId`, `acsUrl`, `allowIdpInitiated`, `jwtAudience`, `clockSkew`,
   * `createUsers`, `syncRoles`, `guard`, `redirectTo` and the `login` /
   * `findUserByEmail` / `createUser` hooks. Unset keys fall back to the
   * ESCALATED_SSO_* environment variables. See docs/access-control.md.
   */
  sso?: import('./support/sso.js').SsoConfig

  authorization: {
    isAgent: (user: any) => boolean | Promise<boolean>
    isAdmin: (user: any) => boolean | Promise<boolean>
  }

  ui: {
    enabled: boolean
    /**
     * Embed the admin in your own admin panel (optional, off by default; ADR
     * 2026-11-05-embeddable-admin). See docs/embedding-admin.md and
     * `embedAdmin()`.
     */
    embed?: import('./support/embed.js').EscalatedEmbedConfig
  }

  /**
   * Host-defined custom ticket actions. Each visible action renders as a button
   * on the agent ticket screen and, when triggered, emits the
   * `escalated:ticket:customActionTriggered` event.
   */
  ticketActions?: {
    actions?: (TicketAction | TicketActionConfig)[]
  }

  api?: {
    enabled: boolean
    rateLimit: number
    tokenExpiryDays: number | null
    prefix: string
  }

  /**
   * The MCP server (docs/mcp.md): a remote MCP endpoint at `{api.prefix}/mcp`
   * so an agent's own AI assistant can read and work tickets as that agent,
   * with a token the agent makes on the "Connect an AI assistant" page. It
   * does not need `api.enabled`.
   *
   * `enabled`, `allowCustomerReplies` and `allowTicketUpdates` are fallbacks:
   * the admin's choice on Admin > Settings > MCP server (`mcp_enabled`,
   * `mcp_allow_customer_replies`, `mcp_allow_ticket_updates`) wins once saved.
   * While it is off the endpoint and the agent page answer 404.
   *
   * `allowedOrigins` lists extra browser origins (`scheme://host[:port]`)
   * allowed to call the endpoint. Requests without an Origin header (desktop
   * and command-line clients) and from this app's own origin are always
   * allowed.
   */
  mcp?: McpConfig

  /**
   * Per-client-IP rate limits on the unauthenticated guest endpoints: ticket
   * creation (`POST guest`, `POST widget/tickets`) and guest replies
   * (`POST guest/:token/reply`). A request over the limit gets 429 with
   * `Retry-After`. The client IP is `request.ip()`; behind a proxy the host must
   * set `http.trustProxy` in `config/app.ts`, or every guest shares the proxy's
   * address. Defaults: enabled, 5 tickets and 10 replies per IP per minute,
   * counted in memory per process.
   */
  guestRateLimit?: GuestRateLimitConfig

  /**
   * Verified guest access (docs/guest-access.md): emailed codes for guest
   * tickets, chats and lookups, and expiring grants instead of permanent
   * guest tokens. Defaults: 24 h grants, 3 codes per mailbox per client IP
   * and 10 per mailbox per hour, legacy tokens refused.
   */
  guestAccess?: GuestAccessConfig

  /**
   * The guest portal (`{prefix}/guest/*`). `routesEnabled` defaults to true;
   * unset, ESCALATED_GUEST_ROUTES decides. False: none of its routes exists.
   * The `guest_tickets_enabled` admin setting still switches registered
   * routes on and off at runtime.
   */
  guest?: {
    routesEnabled?: boolean
  }

  /**
   * Embedding the widget on other sites. Nothing changes until an origin is
   * listed here or in the `widget_allowed_origins` admin setting.
   */
  widget?: {
    /**
     * Register the widget routes (`{prefix}/widget/*`: embed.js, the widget
     * API and widget chat). Default true; unset, ESCALATED_WIDGET_ENABLED
     * decides. False: none of them exists.
     */
    enabled?: boolean
    /**
     * Sites that may embed the widget: `scheme://host[:port]` origins, or
     * `https://*.example.com` for any subdomain. An array, or a comma
     * separated string such as ESCALATED_WIDGET_ALLOWED_ORIGINS.
     */
    allowedOrigins?: string[] | string
    /** Seconds a browser may cache a preflight answer. Default 600. */
    preflightMaxAge?: number
    /** Mount `{prefix}/widget/embed.js`. Default true. */
    serveScript?: boolean
  }

  /**
   * Outbound webhooks: admin webhooks and the workflow send_webhook action.
   */
  webhooks?: {
    /**
     * Allow webhook URLs that resolve to loopback, private-network, link-local
     * or other non-public addresses. Off by default: a webhook URL is typed in
     * by an admin, and unchecked it can make the server call its own internal
     * services.
     */
    allowPrivateUrls?: boolean
  }

  /**
   * AI assist (docs/ai-assist.md): Suggest reply, Summarize and Rewrite on the
   * agent ticket page, through a provider connection an admin adds under
   * Admin > Settings > AI assist. Off by default.
   *
   * Every key except `timeout` and `maxContextCharacters` is also an admin
   * setting (`ai_enabled`, `ai_feature_summarize`, ...). A value saved in the
   * admin wins; these are the fallbacks until one is saved.
   */
  ai?: AiAssistConfig

  /**
   * Host-app authentication callbacks for the general JSON API auth endpoints
   * (login/register/refresh/profile/logout) consumed by the Flutter app.
   * Escalated owns no credentials or sessions, so it ships no password hasher.
   * Each returns the JSON payload to send on success, or `null` for an auth
   * failure (401); an unconfigured callback responds `501`.
   */
  apiAuth?: {
    authenticate?: (
      params: Record<string, any>
    ) => Promise<Record<string, any> | null> | Record<string, any> | null
    register?: (
      params: Record<string, any>
    ) => Promise<Record<string, any> | null> | Record<string, any> | null
    validate?: (token: string) => Promise<Record<string, any> | null> | Record<string, any> | null
    refresh?: (token: string) => Promise<Record<string, any> | null> | Record<string, any> | null
    updateProfile?: (
      token: string,
      attrs: Record<string, any>
    ) => Promise<Record<string, any> | null> | Record<string, any> | null
    logout?: (token: string) => Promise<void> | void
  }

  plugins: {
    enabled: boolean
    path: string
  }

  activityLog: {
    retentionDays: number
  }

  /**
   * Host entities a ticket can be *about* (Project, Customer, asset, …).
   * `types` allowlists morph types for the agent/admin attach API.
   * `resolver` maps type/id to presentation data for serialization.
   */
  ticketSubjects?: {
    types?: string[] | Record<string, string>
    resolver?: (type: string, id: string) => Promise<TicketSubject | null>
  }

  /**
   * Master switch for newsletter routes, dispatch command, and shared UI feature flag.
   */
  enableNewsletters?: boolean

  /** Public app URL used in tracking links (defaults to APP_URL). */
  appUrl?: string

  appName?: string

  newsletters?: {
    defaultFrom?: string | null
    defaultReplyTo?: string | null
    defaultTheme?: string
    rateLimitPerMinute?: number
    batchSize?: number
    trackingEnabled?: boolean
    autoPauseBounceRate?: number
    autoPauseThreshold?: number
    claimTimeoutMinutes?: number
    brandAccent?: string
    brandLogoUrl?: string | null
    brandPhysicalAddress?: string | null
    themesDir?: string
  }

  inboundEmail: {
    enabled: boolean
    adapter: string
    address: string
    /**
     * HMAC key for signed Reply-To addresses (`reply+{id}.{hmac8}@domain`).
     * When set, inbound mail is matched to a ticket only through that
     * signed address; sign outbound mail with
     * `EmailThreadingService.buildSignedReplyTo()` using the same key.
     */
    replySecret?: string
    /**
     * Agent reply by email (docs/agent-email-replies.md). Each key can also be
     * changed in Admin > Settings; a saved setting wins over this config.
     */
    agentReplies?: {
      /** Staff copies carry a Reply-To bound to them (default false). Needs `replySecret`. */
      enabled?: boolean
      /** DMARC, or aligned SPF and DKIM, must pass (default true). */
      requireAuthentication?: boolean
      /** Sender domains allowed to reply, e.g. ['example.com']. Empty (default): any. */
      allowedDomains?: string[] | string
      /** Email the staff member when their reply is rejected (default true). At most 3 an hour. */
      notifyOnRejection?: boolean
      /**
       * Authentication-Results authserv-ids to trust (the name your own
       * receiving server writes, e.g. 'mx.example.com'). Empty (default):
       * header results never pass. SES verdicts do not need this.
       */
      trustedAuthservIds?: string[] | string
    }
    /**
     * What an emailed reply does to a resolved or closed ticket: 'always'
     * reopens both, 'resolved_only' reopens a resolved ticket, 'never' leaves
     * the status alone. Defaults: requester 'always' (as before), agent 'never'.
     */
    reopenOnReply?: {
      requester?: 'always' | 'resolved_only' | 'never'
      agent?: 'always' | 'resolved_only' | 'never'
    }
    /**
     * Cut quoted history from a requester's emailed reply (default false). An
     * agent's emailed reply is always cut.
     */
    stripQuotedRequesterReplies?: boolean
    mailgun: {
      signingKey?: string
    }
    postmark: {
      token?: string
    }
    ses: {
      region: string
      topicArn?: string
      /**
       * Verify the Amazon SNS signature of every SES webhook request against
       * the certificate AWS publishes (default true). False skips the check,
       * which lets anyone who knows the topic ARN post mail; keep it on.
       */
      verifySignature?: boolean
    }
    imap: {
      host?: string
      port: number
      encryption: string
      username?: string
      password?: string
      mailbox: string
    }
  }
}

/**
 * `config.ai` (docs/ai-assist.md). The admin settings with the same names
 * (`ai_enabled`, `ai_requests_per_minute`, ...) win once saved.
 */
export interface AiAssistConfig {
  /** Master switch. Default false (ESCALATED_AI_ENABLED). */
  enabled?: boolean
  /** The connection every feature uses; null means the oldest active one. */
  defaultConnectionId?: number | null
  featureSuggestReply?: boolean
  featureSummarize?: boolean
  featureRewrite?: boolean
  /** Added to every prompt: tone, company facts, sign-off rules. */
  instructions?: string
  includeInternalNotes?: boolean
  includeCustomerEmail?: boolean
  /** Up to 3 matching published articles in the suggest-reply context. */
  knowledgeBase?: boolean
  maxOutputTokens?: number
  temperature?: number
  /** Per agent. */
  requestsPerMinute?: number
  /** Keep the prompt and answer of each request in the usage log, encrypted. */
  logContent?: boolean
  /** Seconds to wait for the provider. Config only; default 60 (ESCALATED_AI_TIMEOUT). */
  timeout?: number
  /** Ticket text sent to the provider; oldest messages go first. Config only; default 24000. */
  maxContextCharacters?: number
}

/**
 * Inbound email message (normalized from any adapter)
 */
export interface InboundMessage {
  messageId?: string
  fromEmail: string
  fromName?: string
  toEmail: string
  subject: string
  bodyText?: string
  bodyHtml?: string
  inReplyTo?: string
  references?: string
  /** The message's headers, as the provider passed them on; a repeated header's values are joined by new lines. */
  rawHeaders?: Record<string, string>
  attachments: InboundAttachment[]
  /**
   * Sender-authentication results from the receiving side (SES receipt
   * verdicts, or the first Authentication-Results header), or null when the
   * provider gave none. See src/services/email/sender_authentication.ts.
   */
  authentication?:
    import('./services/email/sender_authentication.js').SenderAuthenticationResult | null
}

/**
 * Inbound email attachment
 */
export interface InboundAttachment {
  filename: string
  contentType: string
  content: Buffer | string
  size: number
}

/**
 * Macro action
 */
export interface MacroAction {
  type: 'status' | 'priority' | 'assign' | 'tags' | 'department' | 'reply' | 'note'
  value: any
}

/**
 * Escalation rule condition
 */
export interface EscalationCondition {
  operator?: string
  field: string
  value: any
}

/**
 * Escalation rule action
 */
export interface EscalationAction {
  type: 'escalate' | 'change_priority' | 'assign_to' | 'change_department'
  value?: any
}

/**
 * Bulk action request payload
 */
export interface BulkActionPayload {
  ticketIds: number[]
  action: 'status' | 'priority' | 'assign' | 'tags' | 'department' | 'delete'
  value?: any
}

/**
 * Blocked file extensions for inbound email
 */
export const BLOCKED_EXTENSIONS = [
  'exe',
  'bat',
  'cmd',
  'com',
  'msi',
  'scr',
  'pif',
  'vbs',
  'vbe',
  'js',
  'jse',
  'wsf',
  'wsh',
  'ps1',
  'psm1',
  'psd1',
  'reg',
  'cpl',
  'hta',
  'inf',
  'lnk',
  'sct',
  'shb',
  'sys',
  'drv',
  'php',
  'phtml',
  'php3',
  'php4',
  'php5',
  'phar',
  'sh',
  'bash',
  'csh',
  'ksh',
  'pl',
  'py',
  'rb',
  'dll',
  'so',
  'dylib',
]

/**
 * Allowed HTML tags for inbound email body sanitization
 */
export const ALLOWED_HTML_TAGS = [
  'p',
  'br',
  'b',
  'strong',
  'i',
  'em',
  'u',
  'a',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'img',
  'hr',
  'div',
  'span',
  'sub',
  'sup',
]

/**
 * Allowed sort columns for ticket listing
 */
export const ALLOWED_SORT_COLUMNS = [
  'created_at',
  'updated_at',
  'status',
  'priority',
  'subject',
  'reference',
  'assigned_to',
  'department_id',
  'resolved_at',
  'closed_at',
]

// ---- Plugin Types ----

/**
 * Plugin manifest (plugin.json)
 */
export interface PluginManifest {
  name: string
  description?: string
  version?: string
  author?: string
  author_url?: string
  requires?: string
  main_file?: string
}

/**
 * Plugin info returned by PluginService.getAllPlugins()
 */
export interface PluginInfo {
  slug: string
  name: string
  description: string
  version: string
  author: string
  authorUrl: string
  requires: string
  mainFile: string
  isActive: boolean
  activatedAt: string | null
  path: string
  source: string
  /** SDK plugins (definePlugin()) loaded by the bridge. */
  sdk?: boolean
  homepage?: string | null
  provides?: { menu_items: number; widgets: number; page_components: number }
}

/**
 * Plugin configuration section of EscalatedConfig
 */
export interface PluginConfig {
  enabled: boolean
  path: string
}
