import { test } from '@japa/runner'
import { testApp } from './helpers/app.js'
import AiAssistMigration from '../../database/migrations/0076_create_escalated_ai_assist.js'
import TokenKindMigration from '../../database/migrations/0077_add_kind_to_escalated_api_tokens.js'

/*
|--------------------------------------------------------------------------
| AI assist and MCP migrations on every advertised database
|--------------------------------------------------------------------------
|
| Runs 0076 and 0077 up and down on their own connection: SQLite in memory by
| default, or the MySQL / PostgreSQL server in ESCALATED_TEST_DATABASE_URL
| (the CI database matrix), over an api tokens table that already holds a
| token, as an install upgrading from the last release has. The existing
| token keeps working (kind stays null) and both migrations roll back.
|
*/

test('AI assist and MCP token kind migrations run up and down', async ({ assert }) => {
  const running = await testApp()
  const name = 'ai_assist_mcp_migration'
  const url = process.env.ESCALATED_TEST_DATABASE_URL
  running.db.manager.add(
    name,
    url
      ? { client: url.startsWith('mysql') ? 'mysql2' : 'pg', connection: url }
      : {
          client: 'better-sqlite3',
          connection: { filename: ':memory:' },
          useNullAsDefault: true,
          pool: { min: 1, max: 1 },
        }
  )
  const connection = running.db.connection(name)
  const tables = ['escalated_ai_requests', 'escalated_ai_connections', 'escalated_api_tokens']

  try {
    for (const table of tables) await connection.schema.dropTableIfExists(table)
    await connection.schema.createTable('escalated_api_tokens', (table) => {
      table.increments('id')
      table.string('tokenable_type').notNullable()
      table.string('tokenable_id').notNullable()
      table.string('name').notNullable()
      table.string('token', 64).notNullable().unique()
    })
    await connection.table('escalated_api_tokens').insert({
      tokenable_type: 'User',
      tokenable_id: '1',
      name: 'Before the upgrade',
      token: 'a'.repeat(64),
    })

    await new AiAssistMigration(connection, 'ai-assist-up').execUp()
    await new TokenKindMigration(connection, 'token-kind-up').execUp()

    const token = await connection.from('escalated_api_tokens').first()
    assert.isNull(token.kind, 'existing tokens are ordinary staff API tokens')
    assert.isTrue(await connection.schema.hasTable('escalated_ai_connections'))
    assert.isTrue(await connection.schema.hasTable('escalated_ai_requests'))

    await connection.table('escalated_ai_connections').insert({
      name: 'OpenAI',
      driver: 'openai_compatible',
      base_url: 'https://api.openai.com/v1',
      api_key: 'x'.repeat(600),
      model: 'gpt-4o-mini',
    })
    const saved = await connection.from('escalated_ai_connections').first()
    assert.isTrue(Boolean(saved.is_active), 'connections are active by default')

    await connection.table('escalated_ai_requests').insert({
      user_id: 1,
      ticket_id: 1,
      ai_connection_id: saved.id,
      feature: 'suggest_reply',
      status: 'success',
      prompt: 'p'.repeat(70_000),
    })

    await new TokenKindMigration(connection, 'token-kind-down').execDown()
    await new AiAssistMigration(connection, 'ai-assist-down').execDown()

    assert.isFalse(await connection.schema.hasColumn('escalated_api_tokens', 'kind'))
    assert.isFalse(await connection.schema.hasTable('escalated_ai_connections'))
    assert.isFalse(await connection.schema.hasTable('escalated_ai_requests'))
    const [{ total }] = await connection.from('escalated_api_tokens').count('* as total')
    assert.equal(Number(total), 1, 'rolling back keeps the tokens')
  } finally {
    for (const table of tables) await connection.schema.dropTableIfExists(table)
    await running.db.manager.close(name)
  }
})
