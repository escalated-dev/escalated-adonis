import { BaseSchema } from '@adonisjs/lucid/schema'

export default class ExtensionConsent extends BaseSchema {
  async up() {
    this.schema.alterTable('escalated_api_tokens', (table) => {
      table.string('extension_id', 32).nullable()
    })
    this.schema.createTable('escalated_extension_codes', (table) => {
      table.string('digest', 64).primary()
      table.string('challenge', 43).notNullable()
      table.string('redirect_uri').notNullable()
      table.string('extension_id', 32).notNullable()
      table.string('client_name', 64).notNullable()
      table.bigInteger('user_id').notNullable()
      table.boolean('used').defaultTo(false).notNullable()
      table.bigInteger('issued_token_id').nullable()
      table.bigInteger('expires_at').notNullable().index()
    })
  }

  async down() {
    this.schema.dropTable('escalated_extension_codes')
    this.schema.alterTable('escalated_api_tokens', (table) => table.dropColumn('extension_id'))
  }
}
