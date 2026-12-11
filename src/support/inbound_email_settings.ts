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

  return {
    enabled: await inboundEmailEnabled(),
    adapter: await savedOr('inbound_email_adapter', inbound?.adapter ?? 'mailgun'),
    address: await savedOr('inbound_email_address', inbound?.address ?? ''),
    mailgunSigningKey: await mailgunSigningKey(),
    postmarkInboundToken: await postmarkInboundToken(),
    sesRegion: await savedOr('ses_region', inbound?.ses?.region ?? 'us-east-1'),
    sesTopicArn: await sesTopicArn(),
    imapHost: await savedOr('imap_host', inbound?.imap?.host ?? ''),
    imapPort: Number.isFinite(parsedPort) ? parsedPort : 993,
    imapEncryption: await savedOr('imap_encryption', inbound?.imap?.encryption ?? 'ssl'),
    imapUsername: await savedOr('imap_username', inbound?.imap?.username ?? ''),
    imapPassword: await savedOr('imap_password', inbound?.imap?.password ?? ''),
    imapMailbox: await savedOr('imap_mailbox', inbound?.imap?.mailbox ?? 'INBOX'),
  }
}
