import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { configure } from '../build/configure.js'

test('published migrations resolve the user column helper outside the package', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'escalated-migrations-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await configure({
    app: { migrationsPath: () => dir },
    parsedFlags: {},
    logger: { success() {}, info() {}, action: () => ({ succeeded() {} }) },
    createCodemods: async () => ({ makeUsingStub: async () => {}, updateRcFile: async () => {} }),
  })

  const imports = new Set()
  for (const name of await readdir(dir)) {
    const source = await readFile(join(dir, name), 'utf8')
    const match = source.match(/import \{ userIdColumn \} from ['"]([^'"]+)['"]/)
    if (match) imports.add(match[1])
  }
  assert.deepEqual([...imports], ['@escalated-dev/escalated-adonis/helpers/user_id_column'])
  const { userIdColumn } = await import([...imports][0])
  assert.equal(typeof userIdColumn, 'function')
})
