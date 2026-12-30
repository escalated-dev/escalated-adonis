import type Macro from '../models/macro.js'
import CustomStatus from '../models/custom_status.js'
import type Ticket from '../models/ticket.js'
import TicketService from './ticket_service.js'
import AssignmentService, { isNobody } from './assignment_service.js'
import { rolesPermissionsEnabled } from '../support/access_features.js'
import { userPermissions } from '../support/permissions.js'
import { macroActionPermissions } from '../support/route_permissions.js'
import { agentCanTakeTicket } from '../support/ticket_access.js'
import type { TicketStatus, TicketPriority } from '../types.js'

export default class MacroService {
  constructor(
    protected ticketService: TicketService = new TicketService(),
    protected assignmentService: AssignmentService = new AssignmentService()
  ) {}

  /**
   * Apply a macro's actions to a ticket. Permissions are checked first, so a
   * macro with an action the user may not take changes nothing.
   *
   * `granted` is the caller's permission list when it already has one (a staff
   * API token's); null means nothing is restricted.
   */
  async apply(
    macro: Macro,
    ticket: Ticket,
    causer: any,
    granted?: string[] | null
  ): Promise<Ticket> {
    await this.authorize(macro, ticket, causer, granted)

    for (const action of macro.actions) {
      const type = action.type
      const value = action.value

      switch (type) {
        case 'status':
          await this.ticketService.changeStatus(ticket, value as TicketStatus, causer)
          break
        case 'priority':
          await this.ticketService.changePriority(ticket, value as TicketPriority, causer)
          break
        case 'assign':
          await this.assignmentService.assign(ticket, value as string | number, causer)
          break
        case 'tags':
          await this.ticketService.addTags(ticket, Array.isArray(value) ? value : [value], causer)
          break
        case 'department':
          await this.ticketService.changeDepartment(ticket, Number(value), causer)
          break
        case 'reply':
          await this.ticketService.reply(ticket, causer, value as string)
          break
        case 'note':
          await this.ticketService.addNote(ticket, causer, value as string)
          break
      }

      await ticket.refresh()
    }

    return ticket
  }

  protected async authorize(macro: Macro, ticket: Ticket, causer: any, granted?: string[] | null) {
    if (granted === undefined) {
      granted = rolesPermissionsEnabled() ? await userPermissions(causer?.id) : null
    }
    // Where the actions before an assignment leave the ticket.
    let departmentId: number | undefined
    for (const { type, value } of macro.actions) {
      let missing: string | undefined
      if (granted) {
        // A custom status needs what the built-in status it stands for needs.
        const target = type === 'status' ? await CustomStatus.resolveTarget(value) : null
        missing = macroActionPermissions(type, target ? target.status : value).find(
          (slug) => !granted.includes(slug)
        )
      }
      if (missing) {
        throw Object.assign(new Error(`You do not have the required permission: ${missing}`), {
          status: 403,
        })
      }
      if (type === 'department') departmentId = Number(value)
      if (type === 'assign' && !isNobody(value)) {
        if (!(await agentCanTakeTicket(value as string | number, ticket, departmentId))) {
          throw Object.assign(new Error('That user cannot be assigned this ticket.'), {
            status: 403,
          })
        }
      }
    }
  }
}
