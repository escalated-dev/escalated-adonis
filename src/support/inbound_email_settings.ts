import { getConfig } from '../helpers/config.js'
import EscalatedSetting from '../models/escalated_setting.js'

/*
|--------------------------------------------------------------------------
| Inbound email settings
|--------------------------------------------------------------------------
|
| Admin > Settings saves the inbound email fields as `escalated_settings`
| rows. Each value is read from that row first and from
| `config.inboundEmail` when no value is saved, so an install that never
| saved the page behaves exactly as its config says. A saved empty string
| counts as "not saved": a blank field never switches off a key the config
| provides.
|
| The settings page and the inbound webhook both read through here, so the
| page shows the values the webhook uses.
|
*/

export type InboundEmailSettings = {
  enabled: boolean
  adapter: string
  address: string
  mailgunSigningKey: string
  postmarkInboundToken: string
  sesRegion: string
  sesTopicArn: string
  imapHost: string
  imapPort: number
  imapEncryption: string
  imapUsername: string
  imapPassword: string
  imapMailbox: string
}

function text(value: unknown): string {
  return typeof value === 'string'
    ? value
    : value === undefined || value === null
      ? ''
      : String(value)
}

/** The saved value of `key`, or `fallback` when nothing (or an empty string) is saved. */
async function savedOr(key: string, fallback: unknown): Promise<string> {
  const saved = await EscalatedSetting.get(key, null)
  return saved !== null && saved !== '' ? saved : text(fallback)
}

/** Whether inbound email is on: the saved switch, else `inboundEmail.enabled`. */
export async function inboundEmailEnabled(): Promise<boolean> {
  return EscalatedSetting.getBool(
    'inbound_email_enabled',
    getConfig().inboundEmail?.enabled ?? false
  )
}

/** The Mailgun webhook signing key the inbound webhook verifies against. */
export async function mailgunSigningKey(): Promise<string> {
  return savedOr('mailgun_signing_key', getConfig().inboundEmail?.mailgun?.signingKey)
}

/** The Postmark inbound token (the basic-auth password Postmark sends). */
export async function postmarkInboundToken(): Promise<string> {
  return savedOr('postmark_inbound_token', getConfig().inboundEmail?.postmark?.token)
}

/** The SNS topic ARN an SES notification must come from. */
export async function sesTopicArn(): Promise<string> {
  return savedOr('ses_topic_arn', getConfig().inboundEmail?.ses?.topicArn)
}

/** Every inbound email setting, as Admin > Settings shows it (secrets unmasked). */
export async function inboundEmailSettings(): Promise<InboundEmailSettings> {
  const inbound = getConfig().inboundEmail
  const port = await savedOr('imap_port', inbound?.imap?.port ?? 993)
  const parsedPort = Number.parseInt(port, 10)
  const imapHost = await savedOr('imap_host', inbound?.imap?.host ?? '')

  return {
    enabled: await inboundEmailEnabled(),
    adapter: await savedOr('inbound_email_adapter', inbound?.adapter ?? 'mailgun'),
    address: await savedOr('inbound_email_address', inbound?.address ?? ''),
    mailgunSigningKey: await mailgunSigningKey(),
    postmarkInboundToken: await postmarkInboundToken(),
    sesRegion: await savedOr('ses_region', inbound?.ses?.region ?? 'us-east-1'),
    sesTopicArn: await sesTopicArn(),
    imapHost,
    imapPort: Number.isFinite(parsedPort) ? parsedPort : 993,
    imapEncryption: await savedOr('imap_encryption', inbound?.imap?.encryption ?? 'ssl'),
    imapUsername: await savedOr('imap_username', inbound?.imap?.username ?? ''),
    // Never forward the host application's password to a different server.
    imapPassword: await savedOr(
      'imap_password',
      imapHost === inbound?.imap?.host ? inbound.imap.password : ''
    ),
    imapMailbox: await savedOr('imap_mailbox', inbound?.imap?.mailbox ?? 'INBOX'),
  }
}

/*
|--------------------------------------------------------------------------
| Agent reply by email, reopening and quoted history
|--------------------------------------------------------------------------
|
| Port of escalated-laravel's Support/InboundEmailSettings. Each option reads
| the saved setting first and falls back to `config.inboundEmail`, so a host
| that never opens the Settings page keeps whatever its config says.
|
|   Setting key                           Config key (inboundEmail.)          Default
|   agent_replies_enabled                 agentReplies.enabled                false
|   agent_replies_require_authentication  agentReplies.requireAuthentication  true
|   agent_replies_allowed_domains         agentReplies.allowedDomains         [] (any)
|   agent_replies_notify_on_rejection     agentReplies.notifyOnRejection      true
|   agent_replies_trusted_authserv_ids    agentReplies.trustedAuthservIds     [] (none)
|   reopen_on_requester_reply             reopenOnReply.requester             always
|   reopen_on_agent_reply                 reopenOnReply.agent                 never
|   strip_quoted_requester_replies        stripQuotedRequesterReplies         false
|
| As in escalated-laravel, a saved list counts even when empty: clearing the
| allowed domains on the page means any domain.
|
*/

/** Reopen a resolved or closed ticket. */
export const REOPEN_ALWAYS = 'always'
/** Reopen a resolved ticket; leave a closed one closed. */
export const REOPEN_RESOLVED_ONLY = 'resolved_only'
/** Never change the status. */
export const REOPEN_NEVER = 'never'

export const REOPEN_MODES = [REOPEN_ALWAYS, REOPEN_RESOLVED_ONLY, REOPEN_NEVER] as const
export type ReopenMode = (typeof REOPEN_MODES)[number]
export type ReplyKind = 'requester' | 'agent'

const REOPEN_DEFAULTS: Record<ReplyKind, ReopenMode> = {
  requester: REOPEN_ALWAYS,
  agent: REOPEN_NEVER,
}

/** The agent reply settings, which also need `inboundEmail.replySecret`. */
export const AGENT_REPLY_SETTING_KEYS = [
  'agent_replies_enabled',
  'agent_replies_require_authentication',
  'agent_replies_allowed_domains',
  'agent_replies_notify_on_rejection',
  'agent_replies_trusted_authserv_ids',
] as const

/** Reopening and requester quote stripping, which work without a secret. */
export const REPLY_HANDLING_SETTING_KEYS = [
  'reopen_on_requester_reply',
  'reopen_on_agent_reply',
  'strip_quoted_requester_replies',
] as const

function inboundConfig(): Record<string, any> {
  return ((getConfig() as any).inboundEmail ?? {}) as Record<string, any>
}

async function savedValue(key: string): Promise<string | null> {
  try {
    return await EscalatedSetting.get(key, null)
  } catch {
    // No settings table yet (migrations not run): the config decides.
    return null
  }
}

async function savedBool(key: string, fallback: boolean): Promise<boolean> {
  const saved = await savedValue(key)
  if (saved === null) return fallback
  return saved === '1' || saved === 'true' || saved === 'yes'
}

/** The inbound reply secret that signs reply addresses ('' when unset). */
export function inboundReplySecret(): string {
  const secret = inboundConfig().replySecret
  return typeof secret === 'string' ? secret : ''
}

/** Whether staff get their own Reply-To and their emailed replies post (default off). */
export async function agentRepliesEnabled(): Promise<boolean> {
  return savedBool('agent_replies_enabled', inboundConfig().agentReplies?.enabled === true)
}

/** Whether an agent's emailed reply must pass sender authentication (default on). */
export async function agentRepliesRequireAuthentication(): Promise<boolean> {
  return savedBool(
    'agent_replies_require_authentication',
    inboundConfig().agentReplies?.requireAuthentication !== false
  )
}

/** Whether a rejected agent reply is reported to the agent (default on). */
export async function agentRepliesNotifyOnRejection(): Promise<boolean> {
  return savedBool(
    'agent_replies_notify_on_rejection',
    inboundConfig().agentReplies?.notifyOnRejection !== false
  )
}

/** Sender domains allowed to post agent replies, lower-cased. Empty means any domain. */
export async function agentRepliesAllowedDomains(): Promise<string[]> {
  const saved = await savedValue('agent_replies_allowed_domains')
  return parseDomainList(saved ?? inboundConfig().agentReplies?.allowedDomains ?? [])
}

/**
 * Authentication-Results authserv-ids to trust, lower-cased: the names your
 * own receiving mail server writes. Empty means no header is trusted, so
 * agent replies through Postmark or Mailgun cannot pass sender
 * authentication. SES verdicts do not need it.
 */
export async function trustedAuthservIds(): Promise<string[]> {
  const saved = await savedValue('agent_replies_trusted_authserv_ids')
  return parseDomainList(saved ?? inboundConfig().agentReplies?.trustedAuthservIds ?? [])
}

function isReopenMode(value: unknown): value is ReopenMode {
  return typeof value === 'string' && (REOPEN_MODES as readonly string[]).includes(value)
}

/** How an emailed reply of this kind changes a resolved or closed ticket. */
export async function reopenOnReply(kind: ReplyKind): Promise<ReopenMode> {
  const fallback = REOPEN_DEFAULTS[kind] ?? REOPEN_NEVER
  const configured = inboundConfig().reopenOnReply?.[kind]
  const saved = await savedValue(`reopen_on_${kind}_reply`)
  if (isReopenMode(saved)) return saved
  return isReopenMode(configured) ? configured : fallback
}

/** Whether quoted history is cut from a requester's emailed reply (default off). */
export async function stripQuotedRequesterReplies(): Promise<boolean> {
  return savedBool(
    'strip_quoted_requester_replies',
    inboundConfig().stripQuotedRequesterReplies === true
  )
}

/**
 * Whether ticket email carries the "Reply above this line" marker: only when
 * something cuts at it, so mail is unchanged for installs that use neither.
 */
export async function replyMarkerEnabled(): Promise<boolean> {
  return (await agentRepliesEnabled()) || (await stripQuotedRequesterReplies())
}

/**
 * A list of domains or server names from text (separated by commas,
 * semicolons, spaces or new lines) or an array: lower-cased, trimmed of
 * spaces, `@` and dots, without blanks or repeats.
 */
export function parseDomainList(value: unknown): string[] {
  const items = Array.isArray(value)
    ? value
    : String(value ?? '')
        .split(/[\s,;]+/)
        .filter((item) => item !== '')
  const out: string[] = []
  for (const item of items) {
    const cleaned = String(item ?? '')
      .trim()
      .replace(/^[\s@.]+|[\s@.]+$/g, '')
      .toLowerCase()
    if (cleaned !== '' && !out.includes(cleaned)) out.push(cleaned)
  }
  return out
}

const DOMAIN_NAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/
const SERVER_NAME = /^[a-z0-9](?:[a-z0-9._-]{0,251}[a-z0-9])?$/

/** The entries of an allowed-domains value that are not domain names. */
export function invalidDomains(value: unknown): string[] {
  return parseDomainList(value).filter((domain) => !DOMAIN_NAME.test(domain))
}

/** The entries of a trusted authserv-id value that are not mail server names. */
export function invalidAuthservIds(value: unknown): string[] {
  return parseDomainList(value).filter((id) => !SERVER_NAME.test(id))
}
