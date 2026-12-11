import McpTool, { REFERENCE_PROPERTY, type Arguments, type ToolContext } from '../mcp_tool.js'
import TicketService from '../../services/ticket_service.js'
import { withReplySource } from '../../support/reply_source.js'
import { mcpAllowCustomerReplies } from '../../support/mcp_settings.js'

/**
 * A public reply the customer receives, as the agent. Off unless the admin
 * turns on mcp_allow_customer_replies.
 */
export default class ReplyToCustomer extends McpTool {
  name() {
    return 'reply_to_customer'
  }

  title() {
    return 'Reply to the customer'
  }

  description() {
    return 'Send a public reply on a ticket, as you. The customer receives it (usually by email), so only send text you have confirmed with the person you are helping.'
  }

  protected properties() {
    return {
      reference: REFERENCE_PROPERTY,
      body: {
        type: 'string',
        description: 'The reply text the customer will receive (plain text).',
      },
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
      openWorldHint: true,
    }
  }

  async enabled() {
    return mcpAllowCustomerReplies()
  }

  disabledMessage() {
    return 'Replying to customers from an AI assistant is turned off by your Escalated admin. Use add_internal_note to leave the reply as an internal note, and a person can send it from the ticket page.'
  }

  permissionsFor() {
    return ['reply.create']
  }

  async handle(args: Arguments, { user, presenter }: ToolContext) {
    const ticket = await this.findTicket(args.reference as string)
    const reply = await withReplySource('mcp', () =>
      new TicketService().reply(ticket, user, args.body as string)
    )

    return {
      reference: ticket.reference,
      reply: await presenter.message(ticket, reply),
      message: `Reply sent on ${ticket.reference}.`,
    }
  }
}
