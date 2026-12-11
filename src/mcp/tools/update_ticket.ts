import McpTool, { REFERENCE_PROPERTY, type Arguments, type ToolContext } from '../mcp_tool.js'
import { ToolError } from '../errors.js'
import TicketService from '../../services/ticket_service.js'
import AssignmentService from '../../services/assignment_service.js'
import { mcpAllowTicketUpdates } from '../../support/mcp_settings.js'
import { CLOSING_STATUSES } from '../../support/route_permissions.js'
import {
  PRIORITY_WEIGHTS,
  STATUS_TRANSITIONS,
  canTransitionTo,
  type TicketPriority,
  type TicketStatus,
} from '../../types.js'

const STATUSES = Object.keys(STATUS_TRANSITIONS)
const PRIORITIES = Object.keys(PRIORITY_WEIGHTS)

/**
 * Status, priority and "assign to me", through the same services as the
 * agent UI. Off when the admin turns off mcp_allow_ticket_updates.
 */
export default class UpdateTicket extends McpTool {
  name() {
    return 'update_ticket'
  }

  title() {
    return 'Update a ticket'
  }

  description() {
    return "Change a ticket's status or priority, or assign it to yourself. Give at least one of status, priority or assign_to_me."
  }

  protected properties() {
    return {
      reference: REFERENCE_PROPERTY,
      status: { type: 'string', enum: STATUSES, description: 'The new status.' },
      priority: { type: 'string', enum: PRIORITIES, description: 'The new priority.' },
      assign_to_me: { type: 'boolean', description: 'true assigns the ticket to you.' },
    }
  }

  protected required() {
    return ['reference']
  }

  rules() {
    return {
      reference: { type: 'string', required: true, max: 255 },
      status: { type: 'string', enum: STATUSES },
      priority: { type: 'string', enum: PRIORITIES },
      assign_to_me: { type: 'boolean' },
    } as const
  }

  annotations() {
    return {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    }
  }

  async enabled() {
    return mcpAllowTicketUpdates()
  }

  disabledMessage() {
    return 'Changing tickets from an AI assistant is turned off by your Escalated admin. Use add_internal_note to suggest the change, and a person can make it from the ticket page.'
  }

  permissionsFor(args: Arguments) {
    const required: string[] = []
    if (args.status !== undefined || args.priority !== undefined) required.push('ticket.edit')
    if (
      typeof args.status === 'string' &&
      (CLOSING_STATUSES as readonly string[]).includes(args.status)
    ) {
      required.push('ticket.close')
    }
    if (args.assign_to_me === true || args.assign_to_me === 1 || args.assign_to_me === '1') {
      required.push('ticket.assign')
    }
    return required
  }

  /** Listed to an agent who may change tickets or take them. */
  visibleWith(granted: string[]) {
    return granted.includes('ticket.edit') || granted.includes('ticket.assign')
  }

  async handle(args: Arguments, { user, presenter }: ToolContext) {
    const status = (args.status as TicketStatus | undefined) ?? null
    const priority = (args.priority as TicketPriority | undefined) ?? null
    const assign = args.assign_to_me === true

    if (!status && !priority && !assign) {
      throw new ToolError('Nothing to change: give status, priority or assign_to_me.')
    }

    let ticket = await this.findTicket(args.reference as string)

    // Checked up front, as the staff API does, so nothing changes when the
    // status move is refused.
    if (status && ticket.status !== status && !canTransitionTo(ticket.status, status)) {
      throw new ToolError(
        `Cannot change the status of ${ticket.reference} from ${ticket.status} to ${status}.`
      )
    }

    const tickets = new TicketService()
    const changes: string[] = []

    if (status && ticket.status !== status) {
      ticket = await tickets.changeStatus(ticket, status, user)
      changes.push(`status set to ${status}`)
    }

    if (priority && ticket.priority !== priority) {
      ticket = await tickets.changePriority(ticket, priority, user)
      changes.push(`priority set to ${priority}`)
    }

    if (assign && String(ticket.assignedTo ?? '') !== String(user.id)) {
      ticket = await new AssignmentService().assign(ticket, user.id, user)
      changes.push('assigned to you')
    }

    await ticket.refresh()
    await ticket.load('department')
    await ticket.load('tags')

    return {
      ticket: await presenter.summary(ticket),
      changes,
      message:
        changes.length === 0
          ? `${ticket.reference} already had those values; nothing changed.`
          : `${ticket.reference}: ${changes.join(', ')}.`,
    }
  }
}
