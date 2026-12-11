import type Ticket from '../models/ticket.js'
import type TicketPresenter from './ticket_presenter.js'
import { ToolError } from './errors.js'

/** What a tool call runs with: the agent who owns the token, and how to present tickets. */
export interface ToolContext {
  user: any
  presenter: TicketPresenter
  origin: string
}

/**
 * One argument's validation, after Laravel's rules in escalated-laravel's
 * tools: `min`/`max` are a length for strings and a value for integers.
 */
export interface ArgumentRule {
  type: 'string' | 'boolean' | 'integer'
  required?: boolean
  enum?: readonly string[]
  min?: number
  max?: number
}

export type Arguments = Record<string, unknown>

/**
 * One MCP tool (docs/mcp.md). Tools run as the agent who owns the token:
 * ticket lookups go through the ticket visibility scope, and writes go
 * through the same services as the agent UI.
 */
export default abstract class McpTool {
  abstract name(): string

  abstract title(): string

  abstract description(): string

  /** JSON Schema properties of the arguments object. */
  protected abstract properties(): Record<string, Record<string, unknown>>

  protected required(): string[] {
    return []
  }

  abstract rules(): Record<string, ArgumentRule>

  /** Runs the tool with validated arguments; returns the structured result. */
  abstract handle(args: Arguments, context: ToolContext): Promise<Record<string, unknown>>

  /** MCP tool annotations. Hints only: clients must not rely on them. */
  annotations(): Record<string, boolean> {
    return { readOnlyHint: true, openWorldHint: false }
  }

  /** Whether the admin settings offer this tool. Off: not listed, and a call fails with disabledMessage(). */
  async enabled(): Promise<boolean> {
    return true
  }

  disabledMessage(): string {
    return `The ${this.name()} tool is turned off by your Escalated admin.`
  }

  /** The permission slugs a call with these arguments needs while roles & permissions is on. */
  permissionsFor(_args: Arguments): string[] {
    return ['ticket.view']
  }

  /** Whether tools/list shows the tool to an agent with these permissions. */
  visibleWith(granted: string[]): boolean {
    return this.permissionsFor({}).every((slug) => granted.includes(slug))
  }

  definition(): Record<string, unknown> {
    const schema: Record<string, unknown> = {
      type: 'object',
      properties: this.properties(),
      additionalProperties: false,
    }
    if (this.required().length > 0) schema.required = this.required()

    return {
      name: this.name(),
      title: this.title(),
      description: this.description(),
      inputSchema: schema,
      annotations: { title: this.title(), ...this.annotations() },
    }
  }

  /**
   * Checks the arguments against rules(). Returns the validated arguments
   * (unknown keys dropped, booleans and integers cast) or the messages.
   */
  validate(args: Arguments): { valid: Arguments } | { errors: string[] } {
    const errors: string[] = []
    const valid: Arguments = {}

    for (const [key, rule] of Object.entries(this.rules())) {
      const field = `The ${key.replace(/_/g, ' ')} field`
      const value = args[key]
      const missing =
        value === undefined || value === null || (typeof value === 'string' && value.trim() === '')

      if (missing) {
        if (rule.required) errors.push(`${field} is required.`)
        continue
      }

      if (rule.type === 'string') {
        if (typeof value !== 'string') {
          errors.push(`${field} must be a string.`)
          continue
        }
        const length = [...value].length
        if (rule.min !== undefined && length < rule.min) {
          errors.push(`${field} must be at least ${rule.min} characters.`)
          continue
        }
        if (rule.max !== undefined && length > rule.max) {
          errors.push(`${field} must not be greater than ${rule.max} characters.`)
          continue
        }
        if (rule.enum && !rule.enum.includes(value)) {
          errors.push(`The selected ${key.replace(/_/g, ' ')} is invalid.`)
          continue
        }
        valid[key] = value
      } else if (rule.type === 'boolean') {
        if (value === true || value === 1 || value === '1') valid[key] = true
        else if (value === false || value === 0 || value === '0') valid[key] = false
        else errors.push(`${field} must be true or false.`)
      } else {
        const number =
          typeof value === 'number'
            ? value
            : typeof value === 'string' && /^-?\d+$/.test(value.trim())
              ? Number(value)
              : Number.NaN
        if (!Number.isInteger(number)) {
          errors.push(`${field} must be an integer.`)
          continue
        }
        if (rule.min !== undefined && number < rule.min) {
          errors.push(`${field} must be at least ${rule.min}.`)
          continue
        }
        if (rule.max !== undefined && number > rule.max) {
          errors.push(`${field} must not be greater than ${rule.max}.`)
          continue
        }
        valid[key] = number
      }
    }

    return errors.length > 0 ? { errors } : { valid }
  }

  /**
   * The ticket with this reference (ESC-1042) or id, if the agent may see
   * it. A ticket that does not exist and one the agent may not see get the
   * same answer, so a call cannot tell them apart. Runs inside the request's
   * ticket visibility scope.
   */
  protected async findTicket(reference: string): Promise<Ticket> {
    const { default: TicketModel } = await import('../models/ticket.js')
    const wanted = reference.trim().replace(/^#+/, '')
    let ticket: Ticket | null = null

    if (wanted !== '') {
      ticket = await TicketModel.query().where('reference', wanted).first()
      if (!ticket && wanted.toUpperCase() !== wanted) {
        ticket = await TicketModel.query().where('reference', wanted.toUpperCase()).first()
      }
      if (!ticket && /^\d+$/.test(wanted)) {
        ticket = await TicketModel.query().where('id', Number(wanted)).first()
      }
    }

    if (!ticket) {
      throw new ToolError(`Ticket ${wanted} was not found, or you do not have access to it.`)
    }

    return ticket
  }
}

/** The `reference` argument every ticket tool takes. */
export const REFERENCE_PROPERTY = {
  type: 'string',
  description: 'The ticket reference, e.g. ESC-1042, or its numeric id.',
}
