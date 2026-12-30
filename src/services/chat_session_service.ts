import { agentCanTakeTicket, ticketTaker, withoutTicketAccess } from '../support/ticket_access.js'
import { DateTime } from 'luxon'
import { createHash, randomBytes } from 'node:crypto'
import { grantTtlMinutes } from '../support/guest_access.js'
import emitter from '@adonisjs/core/services/emitter'
import Ticket from '../models/ticket.js'
import Reply from '../models/reply.js'
import ChatSession from '../models/chat_session.js'
import ChatRoutingService from './chat_routing_service.js'
import type { ChatSessionStatus } from '../models/chat_session.js'
import { ESCALATED_EVENTS } from '../events/index.js'
import type { TicketStatus } from '../types.js'
import { affectedRows } from '../support/two_factor.js'
import type { UserId } from '../helpers/user_id_column.js'

/** Chat tokens are stored as their SHA-256, like guest grants. */
export function hashVisitorToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** Chat tokens live as long as guest grants (`guestAccess.ttlMinutes`), as in escalated-laravel. */
function visitorTokenExpiry(): DateTime {
  return DateTime.now().plus({ minutes: grantTtlMinutes() }).startOf('second')
}

export default class ChatSessionService {
  /**
   * Start a new chat session, creating a ticket with channel='chat'.
   *
   * The opening message is optional: without one the chat starts empty and
   * the visitor writes first through the message route.
   */
  async startChat(data: {
    visitorName?: string
    visitorEmail?: string
    visitorId?: number
    subject?: string
    message?: string | null
    departmentId?: number | null
    metadata?: Record<string, any>
  }): Promise<{
    ticket: Ticket
    session: ChatSession
    visitorToken: string
    visitorTokenExpiresAt: DateTime
    firstReply: Reply | null
  }> {
    const message =
      typeof data.message === 'string' && data.message.trim() !== '' ? data.message : ''
    // The visitor's only key to this chat: random, expiring, stored hashed.
    const visitorToken = randomBytes(32).toString('hex')
    const visitorTokenExpiresAt = visitorTokenExpiry()
    const reference = await Ticket.generateReference()

    const ticket = await Ticket.create({
      reference,
      requesterType: data.visitorId ? 'User' : null,
      requesterId: data.visitorId ?? null,
      guestName: data.visitorName ?? null,
      guestEmail: data.visitorEmail ?? null,
      guestToken: null,
      subject: data.subject || 'Live Chat',
      description: message,
      status: 'open' as TicketStatus,
      priority: 'medium',
      ticketType: 'question',
      channel: 'chat',
      departmentId: data.departmentId ?? null,
      metadata: { source: 'live_chat' },
      chatMetadata: data.metadata ?? null,
      slaFirstResponseBreached: false,
      slaResolutionBreached: false,
    })

    const session = await ChatSession.create({
      ticketId: ticket.id,
      visitorId: data.visitorId ?? null,
      visitorName: data.visitorName ?? null,
      visitorEmail: data.visitorEmail ?? null,
      visitorToken: hashVisitorToken(visitorToken),
      visitorTokenExpiresAt,
      status: 'waiting' as ChatSessionStatus,
      departmentId: data.departmentId ?? null,
      messagesCount: message ? 1 : 0,
      lastActivityAt: DateTime.now(),
      metadata: data.metadata ?? null,
    })

    // Store the opening message, if any, as a reply
    const firstReply = message
      ? await Reply.create({
          ticketId: ticket.id,
          authorType: data.visitorId ? 'User' : null,
          authorId: data.visitorId ?? null,
          body: message,
          isInternalNote: false,
          isPinned: false,
          type: 'chat_message',
        })
      : null

    await emitter.emit(ESCALATED_EVENTS.TICKET_CREATED, { ticket })
    await emitter.emit(ESCALATED_EVENTS.CHAT_STARTED, { ticket, sessionId: session.id })

    return { ticket, session, visitorToken, visitorTokenExpiresAt, firstReply }
  }

  /**
   * Assign an agent to a waiting chat session. Of two agents accepting
   * together, one gets it; the other is told with a 409.
   */
  async assignAgent(sessionId: number, agentId: UserId): Promise<ChatSession> {
    const session = await ChatSession.findOrFail(sessionId)
    if (!(await agentCanTakeTicket(agentId, { id: session.ticketId })))
      throw Object.assign(new Error('Agent cannot access this ticket'), { status: 403 })
    // The chat and its ticket together, so a failed write leaves the chat waiting.
    const ticket = await ChatSession.transaction(async (trx) => {
      // One statement, so the check and the claim cannot be split by another agent.
      const claimed = await ChatSession.query({ client: trx })
        .where('id', session.id)
        .where('status', 'waiting')
        .update({ status: 'active', agent_id: agentId })
      if (affectedRows(claimed) === 0)
        throw Object.assign(new Error('This chat is no longer waiting.'), { status: 409 })
      session.useTransaction(trx)
      await session.refresh()
      session.acceptedAt = DateTime.now()
      session.lastActivityAt = DateTime.now()
      await session.save()

      const assigned = await Ticket.findOrFail(session.ticketId, { client: trx })
      assigned.assignedTo = agentId
      assigned.status = 'in_progress'
      assigned.ticketStatusId = null
      await assigned.save()
      return assigned
    })

    await emitter.emit(ESCALATED_EVENTS.TICKET_ASSIGNED, {
      ticket,
      agentId,
    })
    await emitter.emit(ESCALATED_EVENTS.CHAT_ASSIGNED, { ticket, sessionId: session.id, agentId })

    return session.refresh()
  }

  /**
   * Give a waiting chat to the agent routing picked. False when an agent
   * accepted it first.
   */
  async routeTo(sessionId: number, agentId: UserId): Promise<boolean> {
    try {
      await this.assignAgent(sessionId, agentId)
      return true
    } catch (error) {
      if ((error as { status?: number }).status === 409) return false
      throw error
    }
  }

  /**
   * End a chat session.
   */
  async endChat(sessionId: number, causer?: any): Promise<ChatSession> {
    const session = await ChatSession.findOrFail(sessionId)
    session.status = 'ended'
    session.endedAt = DateTime.now()
    await session.save()

    const ticket = await Ticket.findOrFail(session.ticketId)
    ticket.chatEndedAt = DateTime.now()
    ticket.status = 'resolved'
    ticket.ticketStatusId = null
    ticket.resolvedAt = DateTime.now()
    await ticket.save()

    await emitter.emit(ESCALATED_EVENTS.TICKET_RESOLVED, { ticket, causer })
    await emitter.emit(ESCALATED_EVENTS.CHAT_ENDED, { ticket, sessionId: session.id, causer })

    return session.refresh()
  }

  /**
   * Transfer a chat to another agent and/or department.
   */
  async transfer(
    sessionId: number,
    newAgentId: UserId | null,
    _causer?: any,
    options: { departmentId?: number | null } = {}
  ): Promise<ChatSession> {
    const { ticketId } = await ChatSession.findOrFail(sessionId)
    const toAgentId = newAgentId === undefined || newAgentId === '' ? null : newAgentId
    const toDepartmentId = options.departmentId ?? null

    if (toAgentId === null && toDepartmentId === null)
      throw Object.assign(new Error('Provide an agent or a department'), { status: 400 })
    const canTake = toAgentId === null ? null : await ticketTaker(toAgentId)

    // As escalated-laravel's ChatSessionService::transferChat: an agent takes
    // the chat and its ticket; a department takes the ticket, and without an
    // agent the chat goes back to the queue and is routed again. Both are saved
    // together, so nobody accepts the chat before its ticket is free.
    const { session, ticket, previousAgentId, accepted } = await ChatSession.transaction(
      async (trx) => {
        const chat = await ChatSession.query({ client: trx })
          .where('id', sessionId)
          .forUpdate()
          .firstOrFail()
        const moved = await Ticket.findOrFail(ticketId, { client: trx })
        const previous = chat.agentId
        if (toDepartmentId !== null) {
          moved.departmentId = toDepartmentId
          chat.departmentId = toDepartmentId
        }
        // Against the department the ticket ends up in.
        if (canTake && !(await canTake(moved, moved.departmentId, trx)))
          throw Object.assign(new Error('Agent cannot access this ticket'), { status: 403 })
        const accepts = toAgentId !== null && chat.status === 'waiting'
        if (toAgentId === null) {
          chat.status = 'waiting'
        } else if (accepts) {
          // Accepted for the agent, as assignAgent() does.
          chat.status = 'active'
          chat.acceptedAt = DateTime.now()
          moved.status = 'in_progress'
          moved.ticketStatusId = null
        }
        chat.agentId = toAgentId
        moved.assignedTo = toAgentId
        chat.lastActivityAt = DateTime.now()
        await chat.save()
        await moved.save()
        return { session: chat, ticket: moved, previousAgentId: previous, accepted: accepts }
      }
    )

    // The ticket may have left the departments the caller sees; what follows a
    // completed transfer must not depend on that.
    return withoutTicketAccess(async () => {
      if (toAgentId !== null) {
        await emitter.emit(ESCALATED_EVENTS.TICKET_ASSIGNED, {
          ticket,
          agentId: toAgentId,
        })
        if (accepted) {
          await emitter.emit(ESCALATED_EVENTS.CHAT_ASSIGNED, {
            ticket,
            sessionId: session.id,
            agentId: toAgentId,
          })
        }
      }

      if (previousAgentId) {
        await emitter.emit(ESCALATED_EVENTS.TICKET_UNASSIGNED, {
          ticket,
          previousAgentId,
        })
      }

      await emitter.emit(ESCALATED_EVENTS.CHAT_TRANSFERRED, {
        ticket,
        sessionId: session.id,
        fromAgentId: previousAgentId ?? null,
        toAgentId,
        toDepartmentId,
      })

      if (toAgentId === null) {
        try {
          const routed = await new ChatRoutingService().findAvailableAgent({
            ticketId: ticket.id,
            departmentId: toDepartmentId,
          })
          if (routed) await this.routeTo(session.id, routed)
        } catch (error) {
          // The transfer is done: the chat waits in its new department.
          console.warn('[Escalated] chat could not be routed:', (error as Error).message)
        }
      }

      return session.refresh()
    })
  }

  /**
   * Send a chat message (creates a reply on the ticket).
   */
  async sendMessage(
    sessionId: number,
    author: { id: number; type: string },
    body: string
  ): Promise<Reply> {
    const session = await ChatSession.findOrFail(sessionId)
    session.messagesCount = (session.messagesCount || 0) + 1
    session.lastActivityAt = DateTime.now()
    await session.save()

    const reply = await Reply.create({
      ticketId: session.ticketId,
      authorType: author.type,
      authorId: author.id,
      body,
      isInternalNote: false,
      isPinned: false,
      type: 'chat_message',
    })

    await emitter.emit(ESCALATED_EVENTS.REPLY_CREATED, { reply })
    await emitter.emit(ESCALATED_EVENTS.CHAT_MESSAGE, {
      ticketId: session.ticketId,
      sessionId: session.id,
      replyId: reply.id,
      authorType: author.type ?? null,
      authorId: author.id ?? null,
      body,
    })

    return reply.refresh()
  }

  /**
   * Update typing indicator for a chat session.
   * Returns the channel to broadcast to and the typing state.
   */
  updateTyping(
    sessionId: number,
    userId: UserId,
    isTyping: boolean
  ): { channel: string; event: string; data: Record<string, any> } {
    return {
      channel: `escalated.chat.${sessionId}`,
      event: 'chat.typing',
      data: {
        session_id: sessionId,
        user_id: userId,
        is_typing: isTyping,
      },
    }
  }

  /**
   * Rate a chat session.
   */
  async rateChat(sessionId: number, rating: number, comment?: string): Promise<ChatSession> {
    const session = await ChatSession.findOrFail(sessionId)
    session.rating = Math.min(5, Math.max(1, rating))
    session.ratingComment = comment ?? null
    await session.save()

    return session.refresh()
  }

  /**
   * Get active chat sessions for an agent.
   */
  async getAgentChats(agentId: UserId): Promise<ChatSession[]> {
    return ChatSession.query()
      .where('agent_id', agentId)
      .where('status', 'active')
      .preload('ticket')
      .orderBy('last_activity_at', 'desc')
  }

  /**
   * Get the chat queue (waiting sessions).
   */
  async getQueue(departmentId?: number): Promise<ChatSession[]> {
    const query = ChatSession.query()
      .where('status', 'waiting')
      .preload('ticket')
      .orderBy('created_at', 'asc')

    if (departmentId) {
      query.where('department_id', departmentId)
    }

    return query
  }

  /**
   * The chat a visitor's unexpired token unlocks, or null (answered with 404).
   * A chat started before tokens were hashed holds its plain token and no
   * expiry: the first request with it stores the hash and gives it a full
   * lifetime, so chats in progress during an upgrade keep working.
   */
  async findByVisitorToken(token: unknown): Promise<ChatSession | null> {
    if (typeof token !== 'string' || token === '' || token.length > 255) return null
    let session = await ChatSession.query()
      .where('visitor_token', hashVisitorToken(token))
      .preload('ticket')
      .first()
    if (!session) {
      session = await ChatSession.query()
        .where('visitor_token', token)
        .whereNull('visitor_token_expires_at')
        .preload('ticket')
        .first()
      if (!session) return null
      session.visitorToken = hashVisitorToken(token)
    }
    if (!session.visitorTokenExpiresAt) {
      session.visitorTokenExpiresAt = visitorTokenExpiry()
      await session.save()
    }
    return session.visitorTokenExpiresAt > DateTime.now() ? session : null
  }
}
