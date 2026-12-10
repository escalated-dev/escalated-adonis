import type { DateTime } from 'luxon'
import type Ticket from '../../models/ticket.js'
import Reply from '../../models/reply.js'
import Department from '../../models/department.js'
import Article, { likePattern } from '../../models/article.js'
import EscalatedSetting from '../../models/escalated_setting.js'
import { findHostUser } from '../../support/user_model.js'
import { getConfig } from '../../helpers/config.js'
import { isCustomerSide } from '../agent_panel.js'
import { aiMaxContextCharacters, aiSetting } from './ai_settings.js'
import { limitText, plainText } from './plain_text.js'

/*
|--------------------------------------------------------------------------
| The ticket text an AI assist prompt carries (docs/ai-assist.md)
|--------------------------------------------------------------------------
|
| Subject, status, priority, department, requester name (email only when the
| admin allows it), the public conversation oldest first, internal notes
| only when the admin allows them, and for suggest-reply up to three
| matching published knowledge base articles. The oldest messages are
| dropped first to stay under `ai.maxContextCharacters`.
|
*/

export const MAX_ARTICLES = 3
export const ARTICLE_CHARACTERS = 1500

/** The ticket's requester as a person: name and email address. */
export async function requesterOf(ticket: Ticket): Promise<{ name: string; email: string }> {
  if (ticket.isGuest || !ticket.requesterId) {
    return { name: ticket.guestName ?? ticket.requesterName, email: ticket.guestEmail ?? '' }
  }
  let user: any = null
  try {
    user = await findHostUser(ticket.requesterId)
  } catch {
    user = null
  }
  return {
    name: String(user?.name ?? user?.fullName ?? ticket.requesterName ?? ''),
    email: String(user?.email ?? ticket.requesterEmail ?? ''),
  }
}

/** A host user's display name, or null. */
export async function userDisplayName(id: unknown): Promise<string | null> {
  if (id === null || id === undefined || id === '') return null
  try {
    const user = await findHostUser(id as any)
    const name = user?.name ?? user?.fullName ?? null
    return typeof name === 'string' && name.trim() !== '' ? name : null
  } catch {
    return null
  }
}

function length(messages: string[]): number {
  return messages.reduce((sum, message) => sum + [...message].length, 0) + messages.length
}

function value(raw: unknown): string {
  return String(raw ?? 'none').replaceAll('_', ' ')
}

function stamp(at: DateTime | null | undefined): string {
  return at && typeof at.toUTC === 'function' ? at.toUTC().toFormat('yyyy-MM-dd HH:mm') : ''
}

export default class TicketContext {
  /**
   * @param origin `scheme://host` of the request, for knowledge base links.
   */
  constructor(protected origin: string | null = null) {}

  async build(ticket: Ticket, withKnowledgeBase = false): Promise<string> {
    const limit = aiMaxContextCharacters()

    const requester = await requesterOf(ticket)
    const header = await this.header(ticket, requester)
    const articles = withKnowledgeBase ? await this.articles(ticket) : ''
    const budget = limit - [...header].length - [...articles].length

    const messages = await this.messages(ticket, requester.name)
    let dropped = 0

    // Drop the oldest messages until the rest fit; the newest one always
    // stays, cut down if it alone is too long.
    while (messages.length > 1 && length(messages) > budget) {
      messages.shift()
      dropped++
    }
    if (messages.length > 0 && length(messages) > budget) {
      messages[0] = limitText(messages[0], Math.max(500, budget), ' [cut]')
    }

    let conversation = 'Conversation, oldest first:\n'
    if (dropped > 0) conversation += `(${dropped} earlier message(s) left out for length.)\n`
    conversation += messages.length === 0 ? '(no messages)\n' : messages.join('\n')

    return `${header}\n${conversation}${articles !== '' ? `\n${articles}` : ''}`.trim()
  }

  protected async header(
    ticket: Ticket,
    requester: { name: string; email: string }
  ): Promise<string> {
    const department = ticket.departmentId ? await Department.find(ticket.departmentId) : null
    const lines = [
      `Subject: ${plainText(ticket.subject)}`,
      `Status: ${value(ticket.status)}`,
      `Priority: ${value(ticket.priority)}`,
      `Department: ${department?.name ?? 'none'}`,
      `Customer: ${plainText(requester.name)}`,
    ]
    if ((await aiSetting('ai_include_customer_email')) && requester.email !== '') {
      lines.push(`Customer email: ${requester.email}`)
    }
    return lines.join('\n') + '\n'
  }

  protected async messages(ticket: Ticket, requesterName: string): Promise<string[]> {
    const entries: Array<[DateTime | null, string, string]> = []

    if (String(ticket.description ?? '').trim() !== '') {
      entries.push([
        ticket.createdAt,
        `Customer (${plainText(requesterName)})`,
        String(ticket.description),
      ])
    }

    const notes = await aiSetting('ai_include_internal_notes')
    const query = Reply.query().where('ticket_id', ticket.id)
    if (!notes) query.where('is_internal_note', false)
    const replies = await query.orderBy('created_at', 'asc').orderBy('id', 'asc')

    for (const reply of replies) {
      entries.push([
        reply.createdAt,
        await this.author(ticket, reply, requesterName),
        String(reply.body ?? ''),
      ])
    }

    const messages: string[] = []
    for (const [at, who, body] of entries) {
      const text = plainText(body)
      if (text === '') continue
      messages.push(`[${stamp(at)}] ${who}:\n${text}\n`)
    }
    return messages
  }

  protected async author(ticket: Ticket, reply: Reply, requesterName: string): Promise<string> {
    const customer = await isCustomerSide(reply, ticket)
    const isHostUser = !!reply.authorType && !['Guest', 'Contact'].includes(reply.authorType)
    const authorName = isHostUser ? await userDisplayName(reply.authorId) : null
    const hasAuthor = !!reply.authorType && reply.authorId !== null && reply.authorId !== undefined

    const name = authorName ?? (customer ? requesterName : hasAuthor ? 'Agent' : 'System')

    if (reply.isInternalNote) {
      return `Internal note by agent (${plainText(name)}), not visible to the customer`
    }

    return `${customer ? 'Customer' : 'Agent'} (${plainText(name)})`
  }

  protected async articles(ticket: Ticket): Promise<string> {
    if (!(await aiSetting('ai_knowledge_base'))) return ''
    if (!(await EscalatedSetting.getBool('knowledge_base_enabled', false))) return ''

    const words = [
      ...new Set(
        String(ticket.subject ?? '')
          .toLowerCase()
          .split(/[^\p{L}\p{N}]+/u)
          .filter((word) => [...word].length >= 4)
      ),
    ]
      .sort((a, b) => [...b].length - [...a].length)
      .slice(0, 5)

    if (words.length === 0) return ''

    const articles = await Article.query()
      .withScopes((scopes) => scopes.published())
      .where((query) => {
        for (const word of words) {
          const like = likePattern(word)
          query.orWhere((inner) => {
            inner
              .whereRaw("LOWER(title) LIKE ? ESCAPE '!'", [like])
              .orWhereRaw("LOWER(body) LIKE ? ESCAPE '!'", [like])
          })
        }
      })
      .withScopes((scopes) => scopes.titleMatchFirst(words[0]))
      .orderBy('updated_at', 'desc')
      .orderBy('id', 'desc')
      .limit(MAX_ARTICLES)

    if (articles.length === 0) return ''

    let text = 'Knowledge base articles that may help:\n'
    for (const article of articles) {
      text += `\nTitle: ${plainText(article.title)}\n`
      text += `Link: ${this.articleUrl(article.slug)}\n`
      text += `${limitText(plainText(article.body), ARTICLE_CHARACTERS, ' [cut]')}\n`
    }
    return text
  }

  protected articleUrl(slug: string): string {
    const prefix = getConfig().routes?.prefix ?? 'support'
    return `${this.origin ?? ''}/${prefix}/kb/${encodeURIComponent(slug)}`
  }
}
