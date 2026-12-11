import McpTool, { type Arguments, type ToolContext } from '../mcp_tool.js'
import { ToolError } from '../errors.js'
import { STATUS_TRANSITIONS } from '../../types.js'
import TicketService from '../../services/ticket_service.js'

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 50

const STATUSES = Object.keys(STATUS_TRANSITIONS)

export default class ListTickets extends McpTool {
  name() {
    return 'list_tickets'
  }

  title() {
    return 'List tickets'
  }

  description() {
    return 'List support tickets you can see, most recently active first. Filter by status, by tickets assigned to you, unassigned tickets, department or a search term. Snoozed tickets are left out. Returns summaries; call get_ticket for the conversation.'
  }

  protected properties() {
    return {
      status: { type: 'string', enum: STATUSES, description: 'Only tickets with this status.' },
      assigned_to_me: { type: 'boolean', description: 'Only tickets assigned to you.' },
      unassigned: { type: 'boolean', description: 'Only tickets with no assignee.' },
      department: { type: 'string', description: 'Department name, slug or id.' },
      search: {
        type: 'string',
        description: 'Words to match in the subject, reference or requester.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_LIMIT,
        description: `How many tickets to return (default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}).`,
      },
    }
  }

  rules() {
    return {
      status: { type: 'string', enum: STATUSES },
      assigned_to_me: { type: 'boolean' },
      unassigned: { type: 'boolean' },
      department: { type: 'string', max: 255 },
      search: { type: 'string', max: 255 },
      limit: { type: 'integer', min: 1, max: MAX_LIMIT },
    } as const
  }

  async handle(args: Arguments, { user, presenter }: ToolContext) {
    const limit = (args.limit as number | undefined) ?? DEFAULT_LIMIT
    const filters: Record<string, unknown> = {
      sort_by: 'updated_at',
      sort_dir: 'desc',
      per_page: limit,
    }

    if (args.status) filters.status = args.status
    if (args.assigned_to_me) filters.assigned_to = user.id
    if (args.unassigned) filters.unassigned = true
    if (typeof args.department === 'string' && args.department.trim() !== '') {
      filters.department_id = await this.departmentId(args.department.trim())
    }
    if (typeof args.search === 'string' && args.search.trim() !== '') {
      filters.search = args.search.trim()
    }

    const page = await new TicketService().list(filters)
    const tickets = []
    for (const ticket of page.all()) tickets.push(await presenter.summary(ticket))

    return {
      tickets,
      count: tickets.length,
      total: page.total,
      has_more: page.hasMorePages,
    }
  }

  protected async departmentId(department: string): Promise<number> {
    const { default: Department } = await import('../../models/department.js')
    const match =
      (await Department.query()
        .where((query) => {
          query.where('name', department).orWhere('slug', department)
          if (/^\d+$/.test(department)) query.orWhere('id', Number(department))
        })
        .first()) ??
      (await Department.query().whereRaw('LOWER(name) = ?', [department.toLowerCase()]).first())

    if (!match) throw new ToolError(`No department named "${department}".`)

    return match.id
  }
}
