import McpTool, { REFERENCE_PROPERTY, type Arguments, type ToolContext } from '../mcp_tool.js'
import TicketService from '../../services/ticket_service.js'
import { withReplySource } from '../../support/reply_source.js'

/** An internal note, as the agent, through the same service as the agent UI. */
export default class AddInternalNote extends McpTool {
  name() {
    return 'add_internal_note'
  }

  title() {
    return 'Add an internal note'
  }

  description() {
    return 'Add an internal note to a ticket, as you. Internal notes are seen by agents only, never by the customer. Use this for summaries, findings and draft replies for a person to review.'
  }

  protected properties() {
    return {
      reference: REFERENCE_PROPERTY,
      body: { type: 'string', description: 'The note text (plain text).' },
    }
  }

  protected required() {
    return ['reference', 'body']
  }

  rules() {
    return {
      reference: { type: 'string', required: true, max: 255 },
      body: { type: 'string', required: true, max: 65535 },
    } as const
  }

  annotations() {
    return {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    }
  }

  permissionsFor() {
    return ['reply.create_internal']
  }

  async handle(args: Arguments, { user, presenter }: ToolContext) {
    const ticket = await this.findTicket(args.reference as string)
    const note = await withReplySource('mcp', () =>
      new TicketService().addNote(ticket, user, args.body as string)
    )

    return {
      reference: ticket.reference,
      note: await presenter.message(ticket, note),
      message: `Internal note added to ${ticket.reference}.`,
    }
  }
}
