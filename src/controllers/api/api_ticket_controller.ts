import type { HttpContext } from '@adonisjs/core/http'
import { attachmentDownloadUrl } from '../../support/attachment_access.js'
import { DateTime } from 'luxon'
import { assignableAgents, ticketAssignee } from '../../support/assignable_agents.js'
import Ticket from '../../models/ticket.js'
import type Tag from '../../models/tag.js'
import Macro from '../../models/macro.js'
import ChatSession from '../../models/chat_session.js'
import TicketService from '../../services/ticket_service.js'
import CustomFieldService, { asApiErrors } from '../../services/custom_field_service.js'
import { builtInCategory } from '../../support/custom_statuses.js'
import AssignmentService from '../../services/assignment_service.js'
import MacroService from '../../services/macro_service.js'
import TicketActionRegistry from '../../services/ticket_action_registry.js'
import TicketSubjectService from '../../services/ticket_subject_service.js'
import { getConfig } from '../../helpers/config.js'
import { tokenPermissions } from '../../support/permissions.js'
import { STATUS_LABELS, PRIORITY_LABELS } from '../../types.js'
import type { TicketStatus, TicketPriority } from '../../types.js'
import emitter from '@adonisjs/core/services/emitter'
import { ESCALATED_EVENTS } from '../../events/index.js'

export default class ApiTicketController {
  protected ticketService = new TicketService()
  protected assignmentService = new AssignmentService()
  protected ticketSubjectService = new TicketSubjectService()
  protected customFields = new CustomFieldService()

  /**
   * GET /tickets — List tickets with pagination and filtering
   */
  async index(ctx: HttpContext) {
    const filters = ctx.request.only([
      'status',
      'priority',
      'ticket_type',
      'assigned_to',
      'unassigned',
      'department_id',
      'account_type',
      'account_id',
      'search',
      'sla_breached',
      'tag_ids',
      'sort_by',
      'sort_dir',
      'page',
      'open',
      'updated_since',
      'per_page',
      'following',
    ])

    for (const key of ['page', 'per_page'] as const) {
      const value = filters[key]
      if (value === undefined) continue
      if (
        !/^\d+$/.test(String(value)) ||
        Number(value) < 1 ||
        Number(value) > (key === 'per_page' ? 100 : 2147483647)
      ) {
        return ctx.response.unprocessableEntity({
          message: 'Validation failed.',
          errors: { [key]: ['Invalid pagination value.'] },
        })
      }
      filters[key] = Number(value)
    }
    if (
      filters.updated_since !== undefined &&
      (typeof filters.updated_since !== 'string' ||
        !DateTime.fromISO(filters.updated_since).isValid)
    ) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { updated_since: ['Invalid date.'] },
      })
    }
    const user = (ctx as any).auth?.user ?? null
    const tickets = await this.ticketService.list(filters, filters.following ? user : null)
    await Ticket.withCustomStatuses(tickets.all())

    return ctx.response.json({
      data: await Promise.all(
        tickets.all().map(async (ticket: Ticket) => ({
          ...this.formatTicketCollection(ticket),
          assignee: await ticketAssignee(ticket),
        }))
      ),
      meta: {
        current_page: tickets.currentPage,
        last_page: tickets.lastPage,
        per_page: tickets.perPage,
        total: tickets.total,
      },
    })
  }

  /**
   * GET /tickets/:ticket — Show ticket detail
   */
  async show(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket

    await Ticket.withCustomStatuses([ticket])
    await ticket.load('department')
    await ticket.load('tags')
    await ticket.load('satisfactionRating')
    await ticket.load((loader: any) => {
      loader.load('replies', (query: any) => {
        query.preload('attachments').orderBy('created_at', 'desc')
      })
      loader.load('activities', (query: any) => {
        query.orderBy('created_at', 'desc').limit(20)
      })
    })

    // Load associated chat session (if this ticket originated from chat)
    const chatSession = await ChatSession.query().where('ticket_id', ticket.id).first()

    // Load chat messages (replies with type 'chat_message')
    const chatMessages = ticket.replies?.filter((r: any) => r.type === 'chat_message') ?? []

    // Count requester's total tickets
    const { default: TicketModel } = await import('../../models/ticket.js')
    let requesterTicketCount = 0
    if (ticket.requesterId && ticket.requesterType) {
      const countResult = await TicketModel.query()
        .where('requester_type', ticket.requesterType)
        .where('requester_id', ticket.requesterId)
        .count('* as total')
        .first()
      requesterTicketCount = Number((countResult as any)?.$extras?.total ?? 0)
    }

    // Load related tickets (from split metadata links)
    const relatedTickets = await this.loadRelatedTickets(ticket)

    const data = await this.formatTicketDetail(ticket, {
      chatSession,
      chatMessages,
      requesterTicketCount,
      relatedTickets,
    })
    data.is_following = await ticket.isFollowedBy((ctx as any).auth.user.id)
    data.followers_count = await ticket.followersCount()
    data.custom_actions = this.customActionsForTicket(ticket, (ctx as any).auth?.user)

    return ctx.response.json({ data })
  }

  /**
   * Serialize the visible custom actions for a ticket, adding url + method.
   */
  protected customActionsForTicket(ticket: Ticket, user: any): Array<Record<string, any>> {
    const apiPrefix = getConfig().api?.prefix ?? 'support/api/v1'
    return new TicketActionRegistry().forTicket(ticket, user).map((action) => ({
      ...action,
      url: `/${apiPrefix}/tickets/${ticket.reference}/actions/${action.key}`,
      method: 'post',
    }))
  }

  /**
   * POST /tickets/:ticket/actions/:action — Trigger a custom ticket action
   */
  async customAction(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket
    const user = (ctx as any).auth.user
    const actionKey = ctx.params.action

    const registry = new TicketActionRegistry()
    const action = registry.find(actionKey)

    if (!action || !action.visible(ticket, user)) {
      return ctx.response.notFound({ message: 'Custom action not found.' })
    }
    if (!action.enabled(ticket, user)) {
      return ctx.response.forbidden({ message: 'Custom action is not enabled.' })
    }

    const { payload } = ctx.request.only(['payload'])

    await emitter.emit(ESCALATED_EVENTS.TICKET_CUSTOM_ACTION_TRIGGERED, {
      ticket,
      action: action.key(),
      user,
      payload: payload ?? {},
      metadata: action.metadata(ticket, user),
    })

    return ctx.response.json({ message: 'Custom action dispatched.', action: action.key() })
  }

  /**
   * POST /tickets — Create a new ticket
   */
  async store(ctx: HttpContext) {
    const user = (ctx as any).auth.user
    const data = ctx.request.only(['subject', 'description', 'priority', 'department_id', 'tags'])

    // Custom field values are checked before the ticket is written.
    const custom = await this.customFields.validateTicketInput(
      ctx.request.input('custom_fields'),
      'create'
    )

    if (!data.subject || !data.description || Object.keys(custom.errors).length > 0) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: {
          ...(!data.subject ? { subject: ['The subject field is required.'] } : {}),
          ...(!data.description ? { description: ['The description field is required.'] } : {}),
          ...asApiErrors(custom.errors),
        },
      })
    }

    const ticket = await this.ticketService.create(user, {
      subject: data.subject,
      description: data.description,
      priority: data.priority,
      departmentId: data.department_id ? Number(data.department_id) : null,
      tags: data.tags ? data.tags.map(Number) : undefined,
    })
    await this.customFields.saveTicketValues(ticket.id, custom.values)

    await ticket.load('department')
    await ticket.load('tags')

    return ctx.response.created({
      data: await this.formatTicketDetail(ticket),
      message: 'Ticket created.',
    })
  }

  /**
   * POST /tickets/:reference/reply — Reply or add internal note
   */
  async reply(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket
    const user = (ctx as any).auth.user
    const { body, is_internal_note: isInternalNote } = ctx.request.only([
      'body',
      'is_internal_note',
    ])

    if (!body) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { body: ['The body field is required.'] },
      })
    }

    const isNote = !!isInternalNote

    let reply
    if (isNote) {
      reply = await this.ticketService.addNote(ticket, user, body)
    } else {
      reply = await this.ticketService.reply(ticket, user, body)
    }

    return ctx.response.created({
      data: {
        id: reply.id,
        body: reply.body,
        is_internal_note: Boolean(reply.isInternalNote),
        author: { id: user.id, name: user.name ?? user.fullName ?? '' },
        created_at: reply.createdAt.toISO(),
      },
      message: isNote ? 'Note added.' : 'Reply sent.',
    })
  }

  /**
   * PATCH /tickets/:reference/status — Change ticket status
   */
  async status(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket
    const user = (ctx as any).auth.user
    const { status } = ctx.request.only(['status'])

    if (!status) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { status: ['The status field is required.'] },
      })
    }

    try {
      if (ticket.status !== status)
        await this.ticketService.changeStatus(ticket, status as TicketStatus, user)
    } catch (error: any) {
      return ctx.response.unprocessableEntity({
        message: error.message,
        errors: { status: [error.message] },
      })
    }

    return ctx.response.json({ message: 'Status updated.', status })
  }

  /**
   * PATCH /tickets/:reference/priority — Change ticket priority
   */
  async priority(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket
    const user = (ctx as any).auth.user
    const { priority } = ctx.request.only(['priority'])

    if (!priority) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { priority: ['The priority field is required.'] },
      })
    }

    const validPriorities = ['low', 'medium', 'high', 'urgent', 'critical']
    if (!validPriorities.includes(priority)) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { priority: ['The priority must be one of: low, medium, high, urgent, critical.'] },
      })
    }

    await this.ticketService.changePriority(ticket, priority as TicketPriority, user)

    return ctx.response.json({ message: 'Priority updated.', priority })
  }

  /**
   * POST /tickets/:reference/assign — Assign ticket to an agent
   */
  async assign(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket
    const user = (ctx as any).auth.user
    const { agent_id: agentId } = ctx.request.only(['agent_id'])

    if (!agentId) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { agent_id: ['The agent_id field is required.'] },
      })
    }

    const eligible = await assignableAgents(ticket)
    const candidate = eligible.find((a) => String(a.id) === String(agentId))
    if (!candidate)
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { agent_id: ['Select an eligible agent.'] },
      })
    await this.assignmentService.assign(ticket, candidate.id, user)

    return ctx.response.json({ message: 'Ticket assigned.' })
  }

  /**
   * POST /tickets/:reference/follow — Toggle follow/unfollow
   */
  async follow(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket
    const userId = (ctx as any).auth.user.id

    if (await ticket.isFollowedBy(userId)) {
      await ticket.unfollow(userId)
      return ctx.response.json({ message: 'Unfollowed ticket.', following: false })
    }

    await ticket.follow(userId)
    return ctx.response.json({ message: 'Following ticket.', following: true })
  }

  /**
   * POST /tickets/:reference/macro — Apply a macro
   */
  async applyMacro(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket
    const user = (ctx as any).auth.user
    const { macro_id: macroId } = ctx.request.only(['macro_id'])

    if (!macroId) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { macro_id: ['The macro_id field is required.'] },
      })
    }
    const id = typeof macroId === 'string' && /^\d+$/.test(macroId) ? Number(macroId) : macroId
    if (!Number.isSafeInteger(id)) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { macro_id: ['The macro_id field must be an integer.'] },
      })
    }

    // Unknown, or neither shared nor the caller's: the same 404 either way.
    const macro = await Macro.query()
      .withScopes((scopes) => scopes.forAgent(user.id))
      .where('id', id)
      .first()
    if (!macro) {
      return ctx.response.notFound({ message: 'Macro not found.' })
    }

    const macroService = new MacroService()
    await macroService.apply(macro, ticket, user, await tokenPermissions(user.id))

    return ctx.response.json({ message: `Macro "${macro.name}" applied.` })
  }

  /**
   * POST /tickets/:reference/tags — Update tags
   */
  async tags(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket
    const user = (ctx as any).auth.user
    const { tag_ids: tagIds } = ctx.request.only(['tag_ids'])

    if (!tagIds || !Array.isArray(tagIds)) {
      return ctx.response.unprocessableEntity({
        message: 'Validation failed.',
        errors: { tag_ids: ['The tag_ids field is required and must be an array.'] },
      })
    }

    const newTagIds = tagIds.map(Number)

    await ticket.load('tags')
    const currentTagIds = ticket.tags.map((tag: Tag) => tag.id)

    const toAdd = newTagIds.filter((id: number) => !currentTagIds.includes(id))
    const toRemove = currentTagIds.filter((id: number) => !newTagIds.includes(id))

    if (toAdd.length) await this.ticketService.addTags(ticket, toAdd, user)
    if (toRemove.length) await this.ticketService.removeTags(ticket, toRemove, user)

    return ctx.response.json({ message: 'Tags updated.' })
  }

  /**
   * DELETE /tickets/:reference — Soft-delete a ticket
   */
  async destroy(ctx: HttpContext) {
    const ticket = (ctx as any).escalatedTicket as Ticket

    ticket.deletedAt = DateTime.now()
    await ticket.save()

    return ctx.response.json({ message: 'Ticket deleted.' })
  }

  // ---- Private Formatters ----

  /**
   * Format a ticket for collection (list) responses.
   * Matches the Laravel TicketCollectionResource output.
   */
  protected formatTicketCollection(ticket: Ticket): Record<string, any> {
    return {
      id: ticket.id,
      reference: ticket.reference,
      ticket_type: ticket.ticketType,
      account_type: ticket.accountType,
      account_id: ticket.accountId,
      subject: ticket.subject,
      status: ticket.status,
      status_label: STATUS_LABELS[ticket.status as TicketStatus] ?? ticket.status,
      custom_status: ticket.customStatus ?? null,
      status_category: ticket.statusCategory ?? builtInCategory(ticket.status),
      priority: ticket.priority,
      priority_label: PRIORITY_LABELS[ticket.priority as TicketPriority] ?? ticket.priority,
      requester: {
        name: ticket.requesterName,
        email: ticket.requesterEmail,
      },

      department: ticket.department
        ? {
            id: ticket.department.id,
            name: ticket.department.name,
          }
        : null,
      is_live_chat: ticket.isLiveChat,
      is_snoozed: ticket.isSnoozed,
      last_reply_at: ticket.lastReplyAt,
      last_customer_reply_at: ticket.lastCustomerActivityAt?.toISO() ?? null,
      last_reply_author: ticket.lastReplyAuthor,
      sla_breached: Boolean(ticket.slaFirstResponseBreached || ticket.slaResolutionBreached),
      created_at: ticket.createdAt.toISO(),
      updated_at: ticket.updatedAt.toISO(),
    }
  }

  /**
   * Format a ticket for detail (show) responses.
   * Matches the Laravel TicketResource output.
   */
  protected async formatTicketDetail(
    ticket: Ticket,
    extras?: {
      chatSession?: ChatSession | null
      chatMessages?: any[]
      requesterTicketCount?: number
      relatedTickets?: { id: number; reference: string; subject: string; status: string }[]
    }
  ): Promise<Record<string, any>> {
    const data: Record<string, any> = {
      id: ticket.id,
      reference: ticket.reference,
      ticket_type: ticket.ticketType,
      account_type: ticket.accountType,
      account_id: ticket.accountId,
      subject: ticket.subject,
      description: ticket.description,
      status: ticket.status,
      status_label: STATUS_LABELS[ticket.status as TicketStatus] ?? ticket.status,
      custom_status: ticket.customStatus ?? null,
      status_category: ticket.statusCategory ?? builtInCategory(ticket.status),
      priority: ticket.priority,
      priority_label: PRIORITY_LABELS[ticket.priority as TicketPriority] ?? ticket.priority,
      channel: ticket.channel,
      metadata: ticket.metadata ?? null,
      external_reference: ticket.metadata?.external_reference ?? null,
      sla_breached: Boolean(ticket.slaFirstResponseBreached || ticket.slaResolutionBreached),
      requester: {
        kind: ticket.contactId ? 'contact' : ticket.requesterId ? 'user' : 'guest',
        id: ticket.contactId ?? ticket.requesterId ?? null,
        name: ticket.requesterName,
        email: ticket.requesterEmail,
      },
      assignee: await ticketAssignee(ticket),
      department: ticket.department
        ? {
            id: ticket.department.id,
            name: ticket.department.name,
          }
        : null,
      tags:
        ticket.tags?.map((tag: Tag) => ({
          id: tag.id,
          name: tag.name,
          color: tag.color,
        })) ?? [],
      subjects: await this.ticketSubjectService.serializeForTicket(ticket),
      custom_fields: await this.customFields.ticketValues(ticket.id),
      replies: await Promise.all(
        (ticket.replies ?? []).map(async (r: any) => ({
          id: r.id,
          body: r.body,
          is_internal_note: Boolean(r.isInternalNote),
          is_pinned: Boolean(r.isPinned),
          author: null, // Author loaded separately via user model
          attachments: await Promise.all(
            (r.attachments ?? []).map(async (a: any) => ({
              id: a.id,
              filename: a.filename,
              mime_type: a.mimeType,
              size: a.size,
              original_filename: a.originalFilename,
              url: await attachmentDownloadUrl(a),
            }))
          ),
          created_at: r.createdAt.toISO(),
        }))
      ),
      activities:
        ticket.activities?.map((a: any) => ({
          id: a.id,
          type: a.type,
          description: a.description ?? a.type,
          causer: null, // Causer loaded separately via user model
          created_at: a.createdAt.toISO(),
          created_at_human: a.createdAt.toRelative() ?? a.createdAt.toISO(),
        })) ?? [],
      sla: {
        first_response_due_at: ticket.firstResponseDueAt?.toISO() ?? null,
        first_response_at: ticket.firstResponseAt?.toISO() ?? null,
        first_response_breached: Boolean(ticket.slaFirstResponseBreached),
        resolution_due_at: ticket.resolutionDueAt?.toISO() ?? null,
        resolution_breached: Boolean(ticket.slaResolutionBreached),
      },
      is_live_chat: ticket.isLiveChat,
      is_snoozed: ticket.isSnoozed,
      last_reply_at: ticket.lastReplyAt,
      last_customer_reply_at: ticket.lastCustomerActivityAt?.toISO() ?? null,
      last_reply_author: ticket.lastReplyAuthor,
      resolved_at: ticket.resolvedAt?.toISO() ?? null,
      closed_at: ticket.closedAt?.toISO() ?? null,
      created_at: ticket.createdAt.toISO(),
      updated_at: ticket.updatedAt.toISO(),

      // Chat context fields
      chat_session_id: extras?.chatSession?.id ?? null,
      chat_started_at: extras?.chatSession?.createdAt?.toISO() ?? null,
      chat_messages:
        extras?.chatMessages?.map((m: any) => ({
          id: m.id,
          body: m.body,
          author_type: m.authorType,
          author_id: m.authorId,
          created_at: m.createdAt.toISO(),
        })) ?? [],
      chat_metadata: extras?.chatSession?.metadata ?? ticket.chatMetadata ?? null,

      // Requester context
      requester_ticket_count: extras?.requesterTicketCount ?? 0,

      // Related tickets (from splits / metadata links)
      related_tickets: extras?.relatedTickets ?? [],
    }

    return data
  }

  /**
   * Load tickets related to the given ticket via split metadata.
   */
  protected async loadRelatedTickets(
    ticket: Ticket
  ): Promise<{ id: number; reference: string; subject: string; status: string }[]> {
    const { default: TicketModel } = await import('../../models/ticket.js')
    const relatedIds: number[] = []

    const meta = ticket.metadata ?? {}

    // Ticket was split from another ticket
    if (meta.split_from_ticket_id) {
      relatedIds.push(Number(meta.split_from_ticket_id))
    }

    // Ticket was split into other tickets
    if (Array.isArray(meta.split_to_ticket_ids)) {
      relatedIds.push(...meta.split_to_ticket_ids.map(Number))
    }

    if (relatedIds.length === 0) return []

    const related = await TicketModel.query()
      .whereIn('id', relatedIds)
      .select('id', 'reference', 'subject', 'status')

    return related.map((linkedTicket: any) => ({
      id: linkedTicket.id,
      reference: linkedTicket.reference,
      subject: linkedTicket.subject,
      status: linkedTicket.status,
    }))
  }
}
