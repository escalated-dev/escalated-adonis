# Agent reply by email

Staff can answer a ticket email from their own mailbox. The reply posts on the ticket as them, and the customer is emailed as for a reply typed in the app. Off by default. This is a port of escalated-laravel's feature, with the same address format, checks, order and rejection codes.

## Turning it on

It needs [inbound email](inbound-email.md) receiving mail and [ticket email](ticket-email.md) sending it, then:

```env
ESCALATED_INBOUND_REPLY_SECRET=a-long-random-string   # inboundEmail.replySecret
ESCALATED_EMAIL_DOMAIN=support.example.com           # notifications.mailDomain: the domain your inbound provider receives
ESCALATED_AGENT_EMAIL_REPLIES=true                   # inboundEmail.agentReplies.enabled
```

The reply secret signs the reply addresses, so without it no agent address is issued and the agent reply switches on the Settings page are hidden with a note. The other options can be set in config or on **Admin > Settings > Replies by email**; a value saved there wins over config.

| Setting key | Config key (`inboundEmail.`) | Default |
|---|---|---|
| `agent_replies_enabled` | `agentReplies.enabled` (`ESCALATED_AGENT_EMAIL_REPLIES`) | `false` |
| `agent_replies_require_authentication` | `agentReplies.requireAuthentication` (`ESCALATED_AGENT_EMAIL_REPLIES_REQUIRE_AUTH`) | `true` |
| `agent_replies_allowed_domains` | `agentReplies.allowedDomains` | `[]` (any domain) |
| `agent_replies_notify_on_rejection` | `agentReplies.notifyOnRejection` | `true` |
| `agent_replies_trusted_authserv_ids` | `agentReplies.trustedAuthservIds` (`ESCALATED_AGENT_EMAIL_REPLIES_TRUSTED_AUTHSERV_IDS`, comma-separated) | `[]` (no header trusted) |
| `reopen_on_requester_reply` | `reopenOnReply.requester` | `always` |
| `reopen_on_agent_reply` | `reopenOnReply.agent` | `never` |
| `strip_quoted_requester_replies` | `stripQuotedRequesterReplies` (`ESCALATED_STRIP_QUOTED_REQUESTER_REPLIES`) | `false` |

A config that leaves a key out gets its default. A saved list counts even when empty: clearing the allowed domains on the page means any domain. The settings page receives these as `settings.*`, lists the keys it saves in `supported_settings`, and gets `agent_replies_notice` when no reply secret is set.

## What changes in outgoing mail

While the option is on, every ticket email sent to a staff member who is not the ticket's requester carries a Reply-To bound to that person:

```
reply+{ticketId}.a{userId}.{mac}@{domain}
mac = first 16 hex characters of HMAC-SHA256("{ticketId}|{userId}|agent", replySecret)
```

Customers, and staff who are the requester, keep the ticket's Reply-To (`reply+{ticketId}.{hmac8}@{domain}`), unchanged. With the option off, every email keeps exactly the Reply-To it had before. `EmailThreadingService.replyToFor()` builds the address per recipient.

Emails also start with a marker line, `##- Reply above this line -##`, and staff copies add: "Reply to this email to answer the customer, or start with #note for an internal note." The marker is added only while agent replies or requester stripping are on.

User ids are written into the address as they are, so they must match `[A-Za-z0-9-]{1,64}`; a user whose id does not keeps the ticket's Reply-To. With UUID ids the local part is about 70 characters, over the 64 that RFC 5321 allows. Many servers accept longer local parts, but send a test reply through your inbound provider and your agents' mail clients before relying on it.

## What happens to an incoming reply

A message whose provider recipient, `To`, `Delivered-To` or `X-Original-To` has the agent address shape is handled here and never opens a ticket. An automatic reply (`Auto-Submitted` other than `no`, `Precedence: bulk|junk|auto_reply`, `X-Autoreply`, `X-Autorespond`) is stored as `ignored`, with no notice. Otherwise, in order:

| Check | Rejection reason | Notice |
|---|---|---|
| The address MAC verifies | `invalid_address` | no |
| The user it names exists | `unknown_user` | no |
| The ticket it names exists | `ticket_not_found` | yes |
| The `From` header address equals the user's stored email (case-insensitive) | `sender_mismatch` | yes |
| The user passes the `isAgent` or `isAdmin` gate and can see the ticket (`visibility: 'department'` and account scoping apply), and holds `reply.create` while roles & permissions is on | `no_access` | yes |
| The `From` domain is in `allowed_domains`, when the list is set | `domain_not_allowed` | yes |
| Sender authentication passes, when `require_authentication` is on | `not_authenticated`, or `authentication_not_configured` for header results with no trusted authserv-id set | yes |
| Text is left after the quoted history is cut | `empty_body` | yes |

Identity comes from the signed address. `From` and sender authentication only confirm it. The `From` header is used rather than the envelope sender that Mailgun (`sender`) and SES (`mail.source`) report as `fromEmail`, since forwarders rewrite the envelope.

A rejected message is kept in `escalated_inbound_emails` with status `rejected` and the reason in `error_message`, and a warning is logged. The notice goes to the address stored on the user's account, never to the `From` address, at most three per person per hour (counted in `guestRateLimit.store` when the host supplies one, else in memory), and only while `notify_on_rejection` is on. It goes through the same sender as ticket email (`notifications.sendMail`, else `@adonisjs/mail`) whatever the ticket email switches say, is marked `Auto-Submitted: auto-generated` and has no Reply-To, so answering it cannot post anything.

An accepted reply is posted with `TicketService.reply()`, so `reply.created` fires and the requester is emailed as usual. Attachments are stored on the reply with the usual limits. The ticket's status then follows `reopen_on_agent_reply` (default `never`).

### Internal notes

If the first non-empty line of the reply is `#note` (on its own, any case), that line is removed and the rest is saved as an internal note with `TicketService.addNote()`. Notes email no customer and never reopen the ticket. While roles & permissions is on, a note needs `reply.create_internal`, else it is rejected as `no_access`.

### An agent writing to the ticket's address

A staff member who replies to the ticket's own Reply-To (for example a copy they received before the option was on) gets the behaviour from before: the message opens a new ticket. Only the agent address posts.

## Sender authentication

The rule: DMARC passes for the `From` domain, or SPF and DKIM both pass for domains aligned with it. "Aligned" is the `From` domain itself or a subdomain of it (DMARC's relaxed mode without the public suffix list).

Which results count:

- **SES receipt verdicts** count, once the SNS notification carrying them verifies against the certificate at its `SigningCertURL` (SignatureVersion 1 or 2). The SES webhook already turns away every request whose signature does not verify (see [inbound email](inbound-email.md), "Amazon SES"). For a message to an agent address while the option is on, the signature is checked again here, so the verdicts never count while `inboundEmail.ses.verifySignature` is false: if it fails, the verdicts are dropped and the reply is rejected as `not_authenticated`.
- **An `Authentication-Results` header** (Postmark, Mailgun) counts only when its authserv-id, the name at the start of the header, is listed in `trusted_authserv_ids`. Only the first such header on the message is read. With the list empty no header counts: while `require_authentication` is on, those replies are rejected as `authentication_not_configured` and the agent is told an administrator has to finish the setup.

This fails closed on purpose. A provider that does not add an `Authentication-Results` header of its own passes on the headers that came with the message, so the first one can be one the sender wrote, saying `dmarc=pass`.

Where each provider's results come from (all three now pass the message's headers on in `InboundMessage.rawHeaders`, and results in `InboundMessage.authentication`):

| Provider | Source |
|---|---|
| SES | The receipt verdicts in the SNS notification (`receipt.spfVerdict`, `dkimVerdict`, `dmarcVerdict`). The SPF domain is the envelope sender (`mail.source`); a DKIM domain is known only when the message has exactly one `DKIM-Signature`, so in practice SES replies pass on DMARC. |
| Postmark | The first `Authentication-Results` in the payload's `Headers` list. |
| Mailgun | The first `Authentication-Results` in `message-headers`. |
| [IMAP](inbound-email.md#imap-polling) | The first `Authentication-Results` header in the original message. |

### Setting up sender checks

- **SES:** works as it is, using the verdicts in the receipt; the server must be able to fetch the SNS signing certificate from `sns.<region>.amazonaws.com`. If a notification arrives with no SPF, DKIM or DMARC verdict at all, the reply is rejected as `authentication_not_configured`.
- **Postmark and Mailgun:** they may not add an `Authentication-Results` header that can be trusted. Either put a receiving mail server of your own in front that writes `Authentication-Results` and list its authserv-id (the first word of that header, before the `;`) under Trusted mail servers on the Settings page, or keep `require_authentication` on and take agent replies through SES. Turning `require_authentication` off leaves the signed address and the `From` check as the only protection.

## Quoted history

An agent's emailed reply is always cut at the quoted message. A requester's is cut when `strip_quoted_requester_replies` is on; new tickets are never cut, so a forwarded message keeps its history.

The cut is made at the first of:

1. the marker line (any line between `##-` and `-##`, so a translated marker works);
2. `-----Original Message-----`;
3. `On <date>, <name> wrote:`, also wrapped over two or three lines or quoted with `>`;
4. Outlook's `From:` line followed within four lines by `Sent:` or `Date:`, with the `____` rule above it.

Items 2 to 4 are also recognised in German, French, Spanish, Dutch and Italian. HTML-only replies are cut at Gmail's `gmail_quote`, Apple Mail's `blockquote type="cite"`, Outlook's `divRplyFwdMsg` / `appendonsend` or border-top header block, or text matching items 1 to 3; markup above the cut is kept and the elements open there are closed. If nothing is left above the cut, a requester's reply is kept whole and an agent's is rejected (`empty_body`).

## Code

- `src/services/email/message_id_util.ts`: `buildAgentReplyTo`, `verifyAgentReplyTo`, `isAgentReplyTo`.
- `src/services/email/sender_authentication.ts`: Authentication-Results parsing, the SES mapping and `evaluateSenderAuthentication`.
- `src/services/email/quoted_reply.ts`: the cut rules. Tests use the fixtures in `tests/fixtures/email-replies`.
- `src/support/inbound_email_settings.ts`: setting key, config key and default for every option.
- `src/support/sns_signature.ts`: the SNS signature check, used by the SES webhook and again for SES verdicts.
- `src/services/inbound_email_service.ts` (`processAgentReply`): the checks in the order above, the rejection codes and the notice limit.
