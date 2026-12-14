import { createHash } from 'node:crypto'
import type { ImapFlow } from 'imapflow'
import type { InboundMessage } from '../../types.js'
import type { InboundEmailSettings } from '../../support/inbound_email_settings.js'
import { headersFromPairs } from './inbound_headers.js'
import { fromOrderedHeaders } from './sender_authentication.js'

const MAX_BYTES = 10 * 1024 * 1024

async function connectClient(config: InboundEmailSettings) {
  const { ImapFlow: Client } = await import('imapflow')
  const client = new Client({
    host: config.imapHost,
    port: config.imapPort,
    secure: config.imapEncryption === 'ssl',
    doSTARTTLS: config.imapEncryption === 'tls',
    auth: { user: config.imapUsername, pass: config.imapPassword },
    logger: false,
  })
  client.on('error', () => client.close())
  return client
}

async function parse(source: Buffer, fallbackId: string): Promise<InboundMessage> {
  const { default: PostalMime } = await import('postal-mime')
  const mail = await PostalMime.parse(source)
  const headers = mail.headers.map<[string, string]>(({ originalKey, value }) => [
    originalKey,
    value,
  ])
  if (mail.headers.filter(({ key }) => key === 'from').length !== 1 || !mail.from?.address) {
    throw new Error('Expected one sender')
  }
  return {
    messageId: mail.messageId?.trim() || fallbackId,
    fromEmail: mail.from.address,
    fromName: mail.from.name || undefined,
    toEmail: mail.to?.[0]?.address || mail.deliveredTo || '',
    subject: mail.subject ?? '',
    bodyText: mail.text,
    bodyHtml: mail.html,
    inReplyTo: mail.inReplyTo,
    references: mail.references,
    rawHeaders: headersFromPairs(headers),
    authentication: fromOrderedHeaders(headers),
    attachments: mail.attachments.map((file) => {
      const content =
        typeof file.content === 'string'
          ? Buffer.from(file.content)
          : Buffer.from(new Uint8Array(file.content))
      return {
        filename: file.filename || 'attachment',
        contentType: file.mimeType,
        content,
        size: content.length,
      }
    }),
  }
}

export async function pollImap(
  config: InboundEmailSettings,
  receive: (message: InboundMessage) => Promise<string>,
  makeClient: (config: InboundEmailSettings) => Promise<ImapFlow> = connectClient
) {
  const count = { handled: 0, failed: 0 }
  if (!config.enabled || config.adapter !== 'imap') return count
  if (!['ssl', 'tls'].includes(config.imapEncryption)) throw new Error('IMAP requires TLS')
  if (!config.imapHost || !config.imapUsername || !config.imapPassword) {
    throw new Error('Incomplete IMAP configuration')
  }

  const client = await makeClient(config)
  try {
    await client.connect()
    const mailbox = await client.mailboxOpen(config.imapMailbox)
    const byUid = { uid: true }
    const unread = await client.search({ seen: false, deleted: false }, byUid)
    if (!unread || !mailbox.uidValidity) throw new Error('Could not read mailbox')
    // Rotate the first page so a backlog of undeliverable mail cannot stop later arrivals.
    const offset =
      (Math.floor(Date.now() / 60000) % Math.max(1, Math.ceil(unread.length / 20))) * 20
    for (const uid of unread.slice(offset, offset + 20)) {
      try {
        const result = await client.fetchOne(
          String(uid),
          {
            size: true,
            source: { maxLength: MAX_BYTES + 1 },
          },
          byUid
        )
        if (
          !result ||
          !result.source?.length ||
          result.source.length > MAX_BYTES ||
          (result.size && result.size !== result.source.length)
        ) {
          throw new Error('Incomplete or oversized message')
        }
        const key = createHash('sha256')
          .update(
            [
              config.imapHost,
              config.imapUsername,
              config.imapMailbox,
              mailbox.uidValidity,
              uid,
            ].join('\0')
          )
          .digest('hex')
        const message = await parse(result.source, '<imap-' + key + '@escalated.local>')
        const status = await receive(message)
        if (
          ['processed', 'ignored', 'rejected', 'spam'].includes(status) &&
          (await client.messageFlagsAdd(String(uid), ['\\Seen'], byUid))
        ) {
          count.handled++
          continue
        }
      } catch {
        // Leave this UID unread. Never print a server response or message content.
      }
      count.failed++
    }
    await client.logout()
  } finally {
    client.close()
  }
  return count
}
