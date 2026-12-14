import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

test('hosts can schedule an inbox poll through Ace', async () => {
  const index = JSON.parse(
    await readFile(new URL('../src/commands/commands.json', import.meta.url))
  )
  assert.ok(index.commands.some((command) => command.commandName === 'escalated:poll-imap'))
})

const settings = {
  enabled: true,
  adapter: 'imap',
  imapHost: 'mail.example.org',
  imapUsername: 'help',
  imapPassword: 'example',
  imapPort: 993,
  imapEncryption: 'ssl',
  imapMailbox: 'INBOX',
}

test('a webhook installation never connects and plaintext polling is refused', async () => {
  const { pollImap } = await import('../build/src/services/email/imap.js')
  const fail = () => assert.fail('unexpected connection')
  for (const overrides of [{ enabled: false }, { adapter: 'mailgun' }]) {
    await pollImap({ ...settings, ...overrides }, fail, fail)
  }
  await assert.rejects(pollImap({ ...settings, imapEncryption: 'none' }, fail, fail), /TLS/)
})

test('keep the first authentication result and mark only completed UIDs seen', async () => {
  const { pollImap } = await import('../build/src/services/email/imap.js')
  const raw = Buffer.from(
    [
      'From: bob@example.org',
      'To: support@example.org',
      'Subject: =?UTF-8?Q?Hello_=C3=A9?=',
      'Authentication-Results: mx.example.org; dmarc=fail header.from=example.org',
      'Authentication-Results: mx.example.org; dmarc=pass header.from=example.org',
      'Delivered-To: a@example.org',
      'Delivered-To: b@example.org',
      'In-Reply-To: <parent@example.org>',
      'Content-Type: multipart/mixed; boundary=test',
      '',
      '--test',
      'Content-Type: text/plain',
      '',
      'Body',
      '--test',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename=file.pdf',
      'Content-Transfer-Encoding: base64',
      '',
      'YWJj',
      '--test--',
      '',
    ].join('\r\n')
  )
  const seen = []
  const messages = []
  let closed = false
  const client = {
    connect: async () => {},
    mailboxOpen: async () => ({ uidValidity: 9n }),
    search: async (query, opts) => {
      assert.deepEqual(query, { seen: false, deleted: false })
      assert.equal(opts.uid, true)
      return [41, 42, 43, 44, 45]
    },
    fetchOne: async (uid, query, opts) => {
      assert.equal(opts.uid, true)
      assert.ok(query.source.maxLength)
      return { source: raw, size: uid === '45' ? query.source.maxLength : raw.length }
    },
    messageFlagsAdd: async (uid, flags, opts) => {
      assert.equal(opts.uid, true)
      assert.deepEqual(flags, ['\\Seen'])
      seen.push(Number(uid))
      return true
    },
    logout: async () => {
      closed = true
    },
    close: () => {
      closed = true
    },
  }
  const receive = async (message) => {
    messages.push(message)
    return ['processed', 'failed', 'ignored', 'rejected'][messages.length - 1]
  }
  assert.deepEqual(await pollImap(settings, receive, () => client), { handled: 3, failed: 2 })
  assert.deepEqual(seen, [41, 43, 44])
  assert.equal(closed, true)
  const [first, second] = messages
  assert.equal(first.fromEmail, 'bob@example.org')
  assert.equal(first.subject, 'Hello é')
  assert.equal(first.authentication.dmarc, 'fail')
  assert.equal(first.rawHeaders['Delivered-To'], 'a@example.org\nb@example.org')
  assert.equal(first.inReplyTo, '<parent@example.org>')
  assert.equal(first.bodyText.trim(), 'Body')
  assert.equal(first.attachments[0].content.toString(), 'abc')
  assert.ok(first.messageId)
  assert.notEqual(first.messageId, second.messageId)
  await pollImap(settings, receive, () => client)
  assert.equal(messages[4].messageId, first.messageId)
})
