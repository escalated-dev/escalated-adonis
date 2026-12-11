# Ticket email

Escalated can email agents and requesters about ticket activity. Both kinds are off by default, so an install that upgrades sends no new mail until an admin switches them on.

## Switching it on

| Setting (Admin > Settings > Email) | Config fallback | Env in the config stub | Default |
|---|---|---|---|
| `notify_agents_by_email` | `notifications.notifyAgentsByEmail` | `ESCALATED_NOTIFY_AGENTS_BY_EMAIL=true` | off |
| `notify_requesters_by_email` | `notifications.notifyRequestersByEmail` | `ESCALATED_NOTIFY_REQUESTERS_BY_EMAIL=true` | off |

A saved setting wins over the config value. The email settings page receives the current values as the `notifyAgentsByEmail` and `notifyRequestersByEmail` props and saves the `notify_agents_by_email` and `notify_requesters_by_email` fields when the form posts them; a form that leaves them out does not change them.

Mail goes through the host's default `@adonisjs/mail` mailer, so configure `config/mail.ts`, including a global `from` address. To send through something else, set `notifications.sendMail` to a function that receives each email (`TicketMail`: `to`, `subject`, `text`, `html`, `replyTo`, `headers`).

## Who gets what

| Event | Requesters (`notify_requesters_by_email`) | Agents (`notify_agents_by_email`) |
|---|---|---|
| Ticket created | the requester | the assignee, when the ticket starts assigned |
| Public reply by an agent or the system | the requester | the assignee (unless they wrote it) and followers |
| Public reply by the customer | nobody | the assignee and followers (on an unassigned ticket, followers only) |
| Ticket assigned | nobody | the new assignee, unless they assigned it to themselves |
| Status changed | the requester | followers |

- These are escalated-laravel's recipients, kept the same in every backend. An unassigned ticket emails no agent until someone is assigned or follows it.
- The requester is the guest email for a guest ticket, otherwise the requester user's email.
- The person who caused the change is not emailed about it, and an agent is only emailed about a ticket they can see (`visibility`).
- Internal notes are never emailed. Live chat tickets are not emailed while the chat is open.
- Each person gets a message of their own; nobody sees the other recipients.

## Threading and Reply-To

Every email carries the ticket's threading headers, so mail clients keep a ticket in one thread:

- the new-ticket email has `Message-ID: <ticket-{id}@{domain}>`, the thread root;
- a reply email has `Message-ID: <ticket-{id}-reply-{replyId}@{domain}>`;
- every later email has `In-Reply-To` and `References` set to the root.

Emails that carry nobody's words (new ticket, assignment, status, system replies) are marked `Auto-Submitted: auto-generated`, so out-of-office responders do not answer them.

With `inboundEmail.replySecret` (`ESCALATED_INBOUND_REPLY_SECRET`) set, each email's Reply-To is the signed `reply+{id}.{hmac8}@{domain}` address that [inbound email](inbound-email.md) matches replies by. The domain is `notifications.mailDomain` (`ESCALATED_EMAIL_DOMAIN`), else the host of `appUrl`. Point that domain's inbound mail at your inbound provider so replies reach the webhook.

With [agent reply by email](agent-email-replies.md) on, a staff recipient's Reply-To is an address bound to them instead, and email starts with a `##- Reply above this line -##` marker line. Requesters keep the address above.

## Links

Each email links to the ticket: agents to the agent ticket page, a requester user to the customer ticket page, and a guest to the guest page where they confirm their email (no access link is put in email). Links use `appUrl` (`APP_URL`) and `routes.prefix`, and are left out when the UI routes are off.
