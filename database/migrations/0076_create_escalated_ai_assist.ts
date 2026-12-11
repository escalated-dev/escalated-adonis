import { BaseSchema } from '@adonisjs/lucid/schema'
import { userIdColumn } from '../../src/helpers/user_id_column.js'

/**
 * AI assist (docs/ai-assist.md). Additive: nothing reads these tables while
 * AI assist is off.
 *
 * - `escalated_ai_connections`: the provider connections an admin adds. The
 *   API key is encrypted with the application key and never sent to the
 *   browser.
 * - `escalated_ai_requests`: one row per request an agent makes. Metadata
 *   only, unless the admin turns on `ai_log_content`; then the prompt and the
 *   answer are stored encrypted. No foreign keys: a row outlives the ticket,
 *   the connection and the user it names.
 */
export default class CreateEscalatedAiAssist extends BaseSchema {
  async up() {
    this.schema.createTable('escalated_ai_connections', (table) => {
      table.increments('id')
      table.string('name', 100).notNullable()
      table.string('driver', 32).notNullable()
      table.string('base_url', 500).notNullable()
      // Ciphertext, so longer than any provider key.
      table.text('api_key').nullable()
      table.string('model', 200).notNullable()
      table.boolean('is_active').notNullable().defaultTo(true)
      table.timestamp('created_at', { useTz: true }).nullable()
      table.timestamp('updated_at', { useTz: true }).nullable()
    })

    this.schema.createTable('escalated_ai_requests', (table) => {
      table.increments('id')
      userIdColumn(table, 'user_id').nullable()
      table.integer('ticket_id').unsigned().nullable()
      table.integer('ai_connection_id').unsigned().nullable()
      table.string('feature', 32).notNullable()
      table.string('model', 200).nullable()
      table.integer('input_tokens').unsigned().nullable()
      table.integer('output_tokens').unsigned().nullable()
      table.integer('duration_ms').unsigned().nullable()
      table.string('status', 16).notNullable()
      table.string('error', 500).nullable()
      table.text('prompt', 'longtext').nullable()
      table.text('response', 'longtext').nullable()
      table.timestamp('created_at', { useTz: true }).nullable()
      table.timestamp('updated_at', { useTz: true }).nullable()

      table.index(['created_at'], 'escalated_ai_requests_created_idx')
    })
  }

  async down() {
    this.schema.dropTableIfExists('escalated_ai_requests')
    this.schema.dropTableIfExists('escalated_ai_connections')
  }
}
