import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * What a staff API token was made for (docs/mcp.md). Null for every token
 * made so far and for tokens an admin makes on Admin > API Tokens; `mcp` for
 * tokens an agent makes on the "Connect an AI assistant" page, which work
 * only on the MCP endpoint. Additive: existing tokens keep working unchanged.
 */
export default class AddKindToEscalatedApiTokens extends BaseSchema {
  protected tableName = 'escalated_api_tokens'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('kind', 32).nullable()
      table.index(['kind'], 'escalated_api_tokens_kind_idx')
    })
  }

  async down() {
    this.schema.alterTable(this.tableName, (table) => {
      table.dropIndex(['kind'], 'escalated_api_tokens_kind_idx')
      table.dropColumn('kind')
    })
  }
}
