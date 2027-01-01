import type { HttpContext } from '@adonisjs/core/http'
import EscalatedSetting from '../models/escalated_setting.js'
import AuditService from '../services/audit_service.js'
import { AUDIT_ACTIONS } from '../support/audit_events.js'
import { configuredRequired } from '../support/two_factor.js'
import { getRenderer } from '../rendering/renderer.js'
import { t } from '../support/i18n.js'
import { invalidOriginEntries, rememberWidgetOriginSetting } from '../support/widget_origins.js'
import { isMaskedSecret, maskSecret } from '../support/secret_mask.js'
import { schedulerStatusProp } from '../support/scheduler_health.js'
import { requestOrigin } from '../support/mcp_settings.js'
import { adminBasePath } from '../support/embed.js'
import {
  AGENT_REPLY_SETTING_KEYS,
  agentRepliesAllowedDomains,
  agentRepliesEnabled,
  agentRepliesNotifyOnRejection,
  agentRepliesRequireAuthentication,
  inboundEmailSettings,
  inboundReplySecret,
  invalidAuthservIds,
  invalidDomains,
  parseDomainList,
  REOPEN_MODES,
  REPLY_HANDLING_SETTING_KEYS,
  reopenOnReply,
  stripQuotedRequesterReplies,
  trustedAuthservIds,
} from '../support/inbound_email_settings.js'
import { flashFormErrors } from '../support/form_errors.js'

/** The keys `update` saves, sent to the shared page as `supported_settings`. */
const SAVED_KEYS = [
  'guest_tickets_enabled',
  'allow_customer_close',
  'auto_close_resolved_after_days',
  'max_attachments_per_reply',
  'max_attachment_size_kb',
  'ticket_reference_prefix',
  'inbound_email_enabled',
  'inbound_email_adapter',
  'inbound_email_address',
  'mailgun_signing_key',
  'postmark_inbound_token',
  'ses_region',
  'ses_topic_arn',
  'imap_host',
  'imap_port',
  'imap_encryption',
  'imap_username',
  'imap_password',
  'imap_mailbox',
  'show_powered_by',
  'widget_enabled',
  'widget_allowed_origins',
  'two_factor_required',
  ...AGENT_REPLY_SETTING_KEYS,
  ...REPLY_HANDLING_SETTING_KEYS,
]

const SWITCH_KEYS = [
  'agent_replies_enabled',
  'agent_replies_require_authentication',
  'agent_replies_notify_on_rejection',
  'strip_quoted_requester_replies',
]

const TRUE_VALUES = [true, 1, '1', 'true', 'on', 'yes']
const FALSE_VALUES = [false, 0, '0', 'false', 'off', 'no', '']

export default class AdminSettingsController {
  async index(ctx: HttpContext) {
    // Agent reply addresses are signed with the inbound reply secret; with
    // none set they cannot be issued, so the switches would do nothing.
    const secretSet = inboundReplySecret() !== ''
    const agentReplyKeys: readonly string[] = AGENT_REPLY_SETTING_KEYS

    return getRenderer().render(ctx, 'Escalated/Admin/Settings', {
      settings: await this.getSettings(),
      // The fields this backend saves; the shared page shows and posts only these.
      supported_settings: secretSet
        ? SAVED_KEYS
        : SAVED_KEYS.filter((key) => !agentReplyKeys.includes(key)),
      agent_replies_notice: secretSet ? null : t('admin.agent_replies_need_secret'),
      // Warns while the recurring jobs are not scheduled.
      scheduler: await schedulerStatusProp(),
      // Settings that have a page of their own, linked from this one.
      setting_pages: this.settingPages(ctx),
    })
  }

  /** Settings pages of their own, linked from the main settings page: `{key, label, description, url}`. */
  protected settingPages(ctx: HttpContext) {
    return [
      {
        key: 'mcp',
        label: 'MCP server',
        description:
          'Let agents connect AI assistants such as Claude, Cursor or VS Code to work tickets as themselves.',
        url: `${requestOrigin(ctx)}${adminBasePath()}/settings/mcp`,
      },
    ]
  }

  async update({ auth, request, response, session }: HttpContext) {
    const replyErrors = this.replySettingErrors(request)
    if (Object.keys(replyErrors).length > 0) {
      flashFormErrors(session, replyErrors)
      return response.redirect().back()
    }

    const data = request.only([
      'guest_tickets_enabled',
      'allow_customer_close',
      'auto_close_resolved_after_days',
      'max_attachments_per_reply',
      'max_attachment_size_kb',
      'ticket_reference_prefix',
      'inbound_email_enabled',
      'inbound_email_adapter',
      'inbound_email_address',
      'mailgun_signing_key',
      'postmark_inbound_token',
      'ses_region',
      'ses_topic_arn',
      'imap_host',
      'imap_port',
      'imap_encryption',
      'imap_username',
      'imap_password',
      'imap_mailbox',
      'show_powered_by',
      'widget_enabled',
      'widget_allowed_origins',
      'two_factor_required',
      ...AGENT_REPLY_SETTING_KEYS,
      ...REPLY_HANDLING_SETTING_KEYS,
    ])

    const sensitiveKeys = ['mailgun_signing_key', 'postmark_inbound_token', 'imap_password']
    if (
      data.imap_host !== undefined &&
      (!data.imap_password || isMaskedSecret(data.imap_password))
    ) {
      const current = await inboundEmailSettings()
      if (current.imapPassword && String(data.imap_host ?? '') !== current.imapHost) {
        session.flash('error', 'Enter the password again when changing the IMAP host.')
        return response.redirect().back()
      }
    }
    const prefix = String(data.ticket_reference_prefix ?? '')

    if (data.ticket_reference_prefix !== undefined && !this.isValidTicketReferencePrefix(prefix)) {
      session.flash('error', 'Ticket reference prefix cannot contain hyphens.')
      return response.redirect().back()
    }

    if (data.widget_allowed_origins !== undefined && data.widget_allowed_origins !== null) {
      const invalid = invalidOriginEntries(String(data.widget_allowed_origins))
      if (invalid.length > 0) {
        session.flash(
          'error',
          `Sites that can embed the widget must be origins such as https://shop.example.com ` +
            `or https://*.example.com, without a path. Not valid: ${invalid.join(', ')}`
        )
        return response.redirect().back()
      }
      data.widget_allowed_origins = String(data.widget_allowed_origins).trim()
    }

    const changed: Record<string, any> = {}

    for (let [key, value] of Object.entries(data) as Array<[string, any]>) {
      // Skip sensitive fields that contain masked placeholder
      if (sensitiveKeys.includes(key) && this.isMaskedValue(value as string)) {
        continue
      }

      if (value === undefined) continue

      if (SWITCH_KEYS.includes(key)) {
        value = TRUE_VALUES.includes(value) ? '1' : '0'
      } else if (
        key === 'agent_replies_allowed_domains' ||
        key === 'agent_replies_trusted_authserv_ids'
      ) {
        value = parseDomainList(value).join(', ')
      }

      const strValue = typeof value === 'boolean' ? (value ? '1' : '0') : String(value ?? '')
      await EscalatedSetting.set(key, strValue)
      // Record which keys changed; redact secret values from the audit trail.
      changed[key] = sensitiveKeys.includes(key) ? '[redacted]' : strValue
    }

    if ('widget_allowed_origins' in changed) {
      rememberWidgetOriginSetting(changed.widget_allowed_origins)
    }

    await AuditService.fromContext({ auth, request }, AUDIT_ACTIONS.SETTINGS_UPDATED, {
      auditableType: 'settings',
      newValues: changed,
    })

    session.flash('success', t('admin.settings_updated'))
    return response.redirect().back()
  }

  protected async getSettings(): Promise<Record<string, any>> {
    const inbound = await inboundEmailSettings()
    const allowedDomains = await agentRepliesAllowedDomains()
    const trustedServers = await trustedAuthservIds()

    return {
      guest_tickets_enabled: await EscalatedSetting.getBool('guest_tickets_enabled', true),
      allow_customer_close: await EscalatedSetting.getBool('allow_customer_close', true),
      auto_close_resolved_after_days: await EscalatedSetting.getInt(
        'auto_close_resolved_after_days',
        7
      ),
      max_attachments_per_reply: await EscalatedSetting.getInt('max_attachments_per_reply', 5),
      max_attachment_size_kb: await EscalatedSetting.getInt('max_attachment_size_kb', 10240),
      ticket_reference_prefix: await EscalatedSetting.get('ticket_reference_prefix', 'ESC'),
      show_powered_by: await EscalatedSetting.getBool('show_powered_by', true),
      // Defaults on, as the widget routes read it, so existing installs keep their widget.
      widget_enabled: await EscalatedSetting.getBool('widget_enabled', true),
      widget_allowed_origins: (await EscalatedSetting.get('widget_allowed_origins', '')) ?? '',
      // Used while the two-factor switch is on; the saved value wins over config.
      two_factor_required: await EscalatedSetting.getBool(
        'two_factor_required',
        configuredRequired()
      ),
      // Read as the inbound webhook reads them: saved value first, config as fallback.
      inbound_email_enabled: inbound.enabled,
      inbound_email_adapter: inbound.adapter,
      inbound_email_address: inbound.address,
      mailgun_signing_key: this.maskSecret(inbound.mailgunSigningKey),
      postmark_inbound_token: this.maskSecret(inbound.postmarkInboundToken),
      ses_region: inbound.sesRegion,
      ses_topic_arn: inbound.sesTopicArn,
      imap_host: inbound.imapHost,
      imap_port: inbound.imapPort,
      imap_encryption: inbound.imapEncryption,
      imap_username: inbound.imapUsername,
      imap_password: this.maskSecret(inbound.imapPassword),
      imap_mailbox: inbound.imapMailbox,
      // Agent reply by email, reopening and quoted history: saved value first,
      // config as fallback (docs/agent-email-replies.md).
      agent_replies_enabled: await agentRepliesEnabled(),
      agent_replies_require_authentication: await agentRepliesRequireAuthentication(),
      agent_replies_allowed_domains: allowedDomains.join(', '),
      agent_replies_notify_on_rejection: await agentRepliesNotifyOnRejection(),
      agent_replies_trusted_authserv_ids: trustedServers.join(', '),
      reopen_on_requester_reply: await reopenOnReply('requester'),
      reopen_on_agent_reply: await reopenOnReply('agent'),
      strip_quoted_requester_replies: await stripQuotedRequesterReplies(),
    }
  }

  /**
   * Field errors for the reply-by-email options in a settings post: switches
   * must be true or false, reopen modes one of always / resolved_only /
   * never, and the lists domain or mail server names. Nothing is saved while
   * any is wrong.
   */
  protected replySettingErrors(request: any): Record<string, string> {
    const errors: Record<string, string> = {}

    for (const key of SWITCH_KEYS) {
      const value = request.input(key)
      if (
        value !== undefined &&
        value !== null &&
        ![...TRUE_VALUES, ...FALSE_VALUES].includes(value)
      ) {
        errors[key] = `The ${key.replace(/_/g, ' ')} field must be true or false.`
      }
    }

    for (const key of ['reopen_on_requester_reply', 'reopen_on_agent_reply']) {
      const value = request.input(key)
      if (value !== undefined && !(REOPEN_MODES as readonly unknown[]).includes(value)) {
        errors[key] =
          `The ${key.replace(/_/g, ' ')} field must be one of: ${REOPEN_MODES.join(', ')}.`
      }
    }

    const domains = request.input('agent_replies_allowed_domains')
    if (domains !== undefined && domains !== null) {
      const invalid = typeof domains === 'string' ? invalidDomains(domains) : ['(not text)']
      if (String(domains).length > 2000) {
        errors.agent_replies_allowed_domains =
          'The allowed domains may not be longer than 2000 characters.'
      } else if (invalid.length > 0) {
        errors.agent_replies_allowed_domains = `Not a domain name: ${invalid.join(', ')}`
      }
    }

    const servers = request.input('agent_replies_trusted_authserv_ids')
    if (servers !== undefined && servers !== null) {
      const invalid = typeof servers === 'string' ? invalidAuthservIds(servers) : ['(not text)']
      if (String(servers).length > 2000) {
        errors.agent_replies_trusted_authserv_ids =
          'The trusted mail servers may not be longer than 2000 characters.'
      } else if (invalid.length > 0) {
        errors.agent_replies_trusted_authserv_ids = `Not a mail server name: ${invalid.join(', ')}`
      }
    }

    return errors
  }

  /**
   * Public-ticket guest policy settings page.
   *
   * Controls the identity assigned to tickets submitted via the public widget
   * or inbound email. Read at request time by the widget controller, so
   * admins can switch modes at runtime without a redeploy. Mirrors
   * escalated-laravel's `Admin\PublicTicketsSettingsController`.
   */
  async publicTickets(ctx: HttpContext) {
    const userIdRaw = await EscalatedSetting.get('guest_policy_user_id', '')

    return getRenderer().render(ctx, 'Escalated/Admin/Settings/PublicTickets', {
      settings: {
        guest_policy_mode: await EscalatedSetting.get('guest_policy_mode', 'unassigned'),
        guest_policy_user_id: userIdRaw ? userIdRaw : null,
        guest_policy_signup_url_template: await EscalatedSetting.get(
          'guest_policy_signup_url_template',
          ''
        ),
      },
    })
  }

  /**
   * POST (what the shared page sends) or PUT /admin/settings/public-tickets
   */
  async updatePublicTickets({ auth, request, response, session }: HttpContext) {
    const mode = request.input('guest_policy_mode')
    const userIdRaw = request.input('guest_policy_user_id')
    const template = request.input('guest_policy_signup_url_template')
    const errors: Record<string, string> = {}

    if (!['unassigned', 'guest_user', 'prompt_signup'].includes(mode)) {
      errors.guest_policy_mode =
        'The guest policy mode must be one of: unassigned, guest_user, prompt_signup.'
    }

    const hasUserId = userIdRaw !== undefined && userIdRaw !== null && userIdRaw !== ''
    if (hasUserId && !(/^\d+$/.test(String(userIdRaw)) && Number(userIdRaw) >= 1)) {
      errors.guest_policy_user_id = 'The guest user id must be a whole number of at least 1.'
    } else if (!hasUserId && mode === 'guest_user') {
      errors.guest_policy_user_id = 'The guest user id is required when the mode is guest_user.'
    }

    if (
      template !== undefined &&
      template !== null &&
      (typeof template !== 'string' || template.length > 500)
    ) {
      errors.guest_policy_signup_url_template =
        'The signup URL template may not be greater than 500 characters.'
    }

    if (Object.keys(errors).length > 0) {
      flashFormErrors(session, errors)
      return response.redirect().back()
    }

    await EscalatedSetting.set('guest_policy_mode', mode)
    await EscalatedSetting.set(
      'guest_policy_user_id',
      mode === 'guest_user' ? String(Number(userIdRaw)) : ''
    )
    await EscalatedSetting.set(
      'guest_policy_signup_url_template',
      mode === 'prompt_signup' ? String(template ?? '') : ''
    )

    await AuditService.fromContext({ auth, request }, AUDIT_ACTIONS.PUBLIC_TICKETS_UPDATED, {
      auditableType: 'settings',
      newValues: { guest_policy_mode: mode },
    })

    session.flash('success', 'Guest policy updated.')
    return response.redirect().back()
  }

  protected isMaskedValue(value: string | null): boolean {
    return isMaskedSecret(value)
  }

  protected isValidTicketReferencePrefix(value: string): boolean {
    return !value.includes('-')
  }

  /**
   * Mask a secret for display: shows whether it is set, and nothing of the
   * value itself.
   */
  protected maskSecret(value: string | null): string {
    return maskSecret(value)
  }
}
