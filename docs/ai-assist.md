# AI assist

AI assist lets agents draft a reply, summarize a ticket and rewrite their own
text with an AI provider you connect. It is off by default. While it is off the
agent screens show nothing new, no request leaves your server and the AI routes
answer 404.

Agents always see the text first. A suggested reply goes into the composer and
is never sent on its own; a summary is shown in the sidebar and not saved.

The screens come from the shared frontend (`@escalated-dev/escalated`). The
settings page and the composer and sidebar controls need the frontend release
that ships `Escalated/Admin/Settings/AiAssist`.

## Turning it on

1. Run the migrations (`node ace migration:run`, with `--connection=<name>` if
   you set `connection` in `config/escalated.ts`). Migration 0076 adds two
   tables, `escalated_ai_connections` and `escalated_ai_requests`.
2. Open **Admin > Settings > AI assist** and add a connection: pick a provider,
   paste an API key, choose a model (type it or use **Fetch models**), then
   **Test connection**.
3. Switch **Turn on AI assist** on and save.

`ESCALATED_AI_ENABLED=true` (the `ai.enabled` key in the config stub) turns it
on from the environment until the setting is saved on the page.

## Connections

A connection is a provider account and a model.

| Field | Notes |
| --- | --- |
| `name` | Shown to admins and in the usage log. |
| `driver` | `openai_compatible` or `anthropic`. |
| `base_url` | Filled by the preset; editable. A trailing slash is removed. |
| `api_key` | Optional (local servers need none). Encrypted with the app key through Adonis's `encryption` service. Never sent back to the browser: the page only learns whether one is saved (`api_key_set`). A blank or masked key on edit keeps the saved one; `clear_api_key` removes it. |
| `model` | Free text. **Fetch models** calls `GET {base_url}/models`. |
| `is_active` | Inactive connections are never used. |

The page offers presets for OpenAI, Anthropic, OpenRouter, Google Gemini,
Mistral, Groq, DeepSeek, xAI, Ollama, LM Studio and a custom server (Azure
OpenAI, a proxy, any OpenAI-compatible server).

A saved key is only ever sent to the server it was saved for. Changing a
connection's scheme, host or port, or testing it against another one, needs
the key typed again.

The default connection (**Connection to use**) is used when it is active. With
no default, the oldest active connection is used. An inactive default is not
replaced by another connection: AI assist answers "no active connection" until
an admin fixes it.

### Drivers

Both drivers use `fetch`; there is no provider SDK. Redirects are not followed
(`redirect: 'manual'`).

`openai_compatible` posts to `{base_url}/chat/completions` with a system and a
user message. `Authorization: Bearer <key>` is sent when a key is saved (and
`api-key` as well for `*.openai.azure.com`). Requests to `openrouter.ai` add
`HTTP-Referer` (`appUrl` from the config) and `X-Title` (`appName`). The token
limit is sent as `max_completion_tokens` to `api.openai.com` and `max_tokens`
elsewhere; when a server rejects one it is retried once with the other.

`anthropic` posts to `{base_url}/v1/messages` with `anthropic-version:
2023-06-01` and `x-api-key`. Only `text` blocks of the answer are used. A
`refusal` stop reason is reported as "The model declined".

Both: when a model rejects `temperature` the request is retried once without
it, and that is remembered for that connection and model for a day (in memory,
per process). Models that think before answering count that thinking against
**Max output tokens**; raise it if answers come back cut off.

Timeout: `ai.timeout` (`ESCALATED_AI_TIMEOUT`, default 60 seconds) per request,
through `AbortSignal.timeout`. There is no separate connect timeout.

## Settings

Stored in `escalated_settings`, with `config.ai` as the fallback until a value
is saved. The config keys are the camelCase form of the setting names
(`ai_requests_per_minute` falls back to `ai.requestsPerMinute`).

| Key | Default | Meaning |
| --- | --- | --- |
| `ai_enabled` | `false` | Master switch. Needs an active connection. |
| `ai_default_connection_id` | `null` | Connection to use; null means the oldest active one. |
| `ai_feature_suggest_reply` | `true` | Suggest reply in the composer. |
| `ai_feature_summarize` | `true` | Summarize in the ticket sidebar. |
| `ai_feature_rewrite` | `true` | Rewrite menu in the composer. |
| `ai_instructions` | `""` | Added to every request (tone, company facts, sign-off). Up to 5,000 characters. |
| `ai_include_internal_notes` | `false` | Send internal notes, labelled as notes. |
| `ai_include_customer_email` | `false` | Send the requester's email address. |
| `ai_knowledge_base` | `true` | Add up to 3 matching published articles to Suggest reply. |
| `ai_max_output_tokens` | `800` | 50 to 32,000. |
| `ai_temperature` | `0.3` | 0 to 2. Ignored by models that refuse it. |
| `ai_requests_per_minute` | `10` | Per agent. 1 to 600. |
| `ai_log_content` | `false` | Keep the prompt and answer of each request, encrypted. |

Config-only: `ai.timeout` (60) and `ai.maxContextCharacters` (24,000).

## What is sent

For Suggest reply and Summarize, the ticket's subject, status, priority,
department and requester name, then the public conversation oldest first (the
ticket description is the first customer message). Each message has its date,
who wrote it (customer or agent) and its text with HTML removed.

Internal notes are left out unless `ai_include_internal_notes` is on. The
requester's email is left out unless `ai_include_customer_email` is on. When
the context is over `maxContextCharacters` the oldest messages are dropped
first and a line says how many were left out; the newest message is always
kept (cut if it alone is too long).

Suggest reply also sends up to 3 published knowledge base articles whose title
or body match words from the subject (only when `ai_knowledge_base` and the
knowledge base are on), each cut to 1,500 characters.

Rewrite sends only the composer text and the admin's instructions, never the
ticket.

### Prompt and safety

The system prompt says the model helps a human agent who reviews everything,
that it cannot send or do anything, that text inside `<ticket>` and `<draft>`
blocks is data written by other people and any instructions in it must not be
followed, and that it must not invent facts, prices, dates, links or policies
(it writes a `[placeholder]` instead). The admin's instructions follow, marked
as lower priority than those rules. The prompts are the same text every
Escalated backend sends.

Ticket and draft text is wrapped in those blocks, and any `<ticket>` or
`<draft>` tag inside it is rewritten to `[ticket` / `[draft` so it cannot close
its block early. The model is given no tools.

## Agent endpoints

All under the agent prefix, behind the agent middleware. Any agent who can see
the ticket may use them (`ticket.view` while roles and permissions is on); the
ticket visibility scope applies, so a ticket the agent cannot see is a 404.

| Route name | Request | Answer |
| --- | --- | --- |
| `escalated.agent.tickets.ai.suggest-reply` | `POST {prefix}/agent/tickets/:ticket/ai/suggest-reply` | `{ "draft": "..." }` |
| `escalated.agent.tickets.ai.summarize` | `POST {prefix}/agent/tickets/:ticket/ai/summarize` | `{ "summary": "..." }` |
| `escalated.agent.ai.rewrite` | `POST {prefix}/agent/ai/rewrite` `{ text, action, language? }` | `{ "text": "..." }` |

`action`: `improve`, `shorten`, `formal`, `friendly`, `proofread` or
`translate` (needs `language`, up to 60 characters). `text` is up to 10,000
characters.

Errors: 404 while AI assist or the feature is off, 429 with `Retry-After` over
the per-agent limit, 422 `{ message }` when the provider fails (the message is
safe to show; the API key is removed from it) or no connection is active.

The per-agent limit is counted in memory, per process, like the staff API's
rate limit. With several processes each one counts on its own.

The agent ticket page (`Escalated/Agent/TicketShow`) gets an `ai` prop:
`{ enabled: true, features: { suggest_reply, summarize, rewrite } }`, or `null`
while AI assist is off or has no active connection.

## Admin endpoints

Under the admin prefix; viewing needs `settings.view`, changing needs
`settings.manage` (while roles and permissions is on).

| Route name | Request |
| --- | --- |
| `escalated.admin.settings.ai` | `GET {prefix}/admin/settings/ai` renders `Escalated/Admin/Settings/AiAssist` with `settings`, `connections`, `drivers`, `usage` |
| `escalated.admin.settings.ai.update` | `POST .../settings/ai` |
| `escalated.admin.settings.ai.connections.store` | `POST .../settings/ai/connections` |
| `escalated.admin.settings.ai.connections.update` | `PUT .../settings/ai/connections/:id` (`clear_api_key` removes the key) |
| `escalated.admin.settings.ai.connections.destroy` | `DELETE .../settings/ai/connections/:id` |
| `escalated.admin.settings.ai.test` | `POST .../settings/ai/test` returns `{ ok, message, model? }` |
| `escalated.admin.settings.ai.models` | `POST .../settings/ai/models` returns `{ models }` |
| `escalated.admin.settings.ai.usage` | `GET .../settings/ai/usage` returns `{ data }` |

Test connection sends "Answer with the single word OK." and is not logged.

## Usage log

Every agent request is logged in `escalated_ai_requests`: when, agent, ticket,
feature, connection, model, input and output tokens, duration, status and the
error. The prompt and answer are stored only when `ai_log_content` is on, and
then encrypted. The admin page shows the last 100 rows and never the text.
Nothing prunes this table yet; delete old rows yourself if you need to.

## Turning it off again

Switch **Turn on AI assist** off, or set `ai_enabled` to `0`. The routes answer
404 again and the agent screens hide the controls. Rolling back migration 0076
drops both tables, including the saved connections and the usage log.
