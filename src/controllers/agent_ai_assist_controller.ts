import type { HttpContext } from '@adonisjs/core/http'
import type Ticket from '../models/ticket.js'
import AiAssist, {
  MAX_REWRITE_CHARACTERS,
  REWRITE_ACTIONS,
  type RewriteAction,
} from '../services/ai/ai_assist.js'
import { AiProviderError } from '../services/ai/ai_drivers.js'
import { aiFeatureEnabled } from '../services/ai/ai_settings.js'
import { requireAuthUser } from '../support/auth_user.js'

/**
 * AI assist for agents (docs/ai-assist.md): Suggest reply, Summarize and
 * Rewrite. Each endpoint answers 404 while AI assist or its feature is off
 * (before anything is sent anywhere), 429 with Retry-After over the per-agent
 * rate limit and 422 with a readable message when the provider fails.
 * Nothing is saved on the ticket: the answer goes back to the agent only.
 *
 * The ticket routes run behind `resolveTicket` under the ticket visibility
 * scope, so a ticket the agent cannot see is a 404 before this runs, and
 * behind the route permissions (`ticket.view`) while roles and permissions
 * is on.
 */
export default class AgentAiAssistController {
  /** POST {prefix}/agent/tickets/:ticket/ai/suggest-reply */
  async suggestReply(ctx: HttpContext) {
    return this.answer(ctx, 'suggest_reply', async (assist, ticket, agent) => ({
      draft: await assist.suggestReply(ticket!, agent),
    }))
  }

  /** POST {prefix}/agent/tickets/:ticket/ai/summarize */
  async summarize(ctx: HttpContext) {
    return this.answer(ctx, 'summarize', async (assist, ticket, agent) => ({
      summary: await assist.summarize(ticket!, agent),
    }))
  }

  /** POST {prefix}/agent/ai/rewrite { text, action, language? } */
  async rewrite(ctx: HttpContext) {
    if (!(await aiFeatureEnabled('rewrite'))) {
      return ctx.response.notFound({ message: 'Not found.' })
    }

    const text = ctx.request.input('text')
    const action = ctx.request.input('action')
    const language = ctx.request.input('language')
    const errors: Record<string, string[]> = {}

    if (typeof text !== 'string' || text.trim() === '') {
      errors.text = ['The text field is required.']
    } else if ([...text].length > MAX_REWRITE_CHARACTERS) {
      errors.text = [
        `The text field must not be greater than ${MAX_REWRITE_CHARACTERS} characters.`,
      ]
    }
    if (typeof action !== 'string' || action === '') {
      errors.action = ['The action field is required.']
    } else if (!(REWRITE_ACTIONS as readonly string[]).includes(action)) {
      errors.action = ['The selected action is invalid.']
    }
    const hasLanguage = typeof language === 'string' && language.trim() !== ''
    if (language !== undefined && language !== null && typeof language !== 'string') {
      errors.language = ['The language field must be a string.']
    } else if (action === 'translate' && !hasLanguage) {
      errors.language = ['The language field is required when action is translate.']
    } else if (hasLanguage && [...language].length > 60) {
      errors.language = ['The language field must not be greater than 60 characters.']
    }

    if (Object.keys(errors).length > 0) {
      return ctx.response.unprocessableEntity({
        message: Object.values(errors)[0][0],
        errors,
      })
    }

    return this.answer(ctx, 'rewrite', async (assist, _ticket, agent) => ({
      text: await assist.rewrite(
        text as string,
        action as RewriteAction,
        hasLanguage ? (language as string) : null,
        agent
      ),
    }))
  }

  private async answer(
    ctx: HttpContext,
    feature: string,
    call: (assist: AiAssist, ticket: Ticket | null, agent: any) => Promise<Record<string, string>>
  ) {
    if (!(await aiFeatureEnabled(feature))) {
      return ctx.response.notFound({ message: 'Not found.' })
    }

    const ticket = feature === 'rewrite' ? null : ((ctx as any).escalatedTicket as Ticket | null)
    if (feature !== 'rewrite' && !ticket) {
      return ctx.response.notFound({ message: 'Not found.' })
    }

    const agent = requireAuthUser(ctx.auth)
    const assist = new AiAssist(`${ctx.request.protocol()}://${ctx.request.host()}`)

    if (!(await assist.attempt(agent))) {
      ctx.response.header('Retry-After', String(assist.retryAfter(agent)))
      return ctx.response.tooManyRequests({
        message: 'Too many AI requests. Try again in a minute.',
      })
    }

    try {
      return ctx.response.json(await call(assist, ticket, agent))
    } catch (error) {
      if (error instanceof AiProviderError) {
        return ctx.response.unprocessableEntity({ message: error.message })
      }
      throw error
    }
  }
}
