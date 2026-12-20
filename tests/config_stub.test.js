import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compile } from 'tempura'

test('Ace can render the packaged configuration using the host application path', () => {
  const template = readFileSync(
    new URL('../build/stubs/config/escalated.stub', import.meta.url),
    'utf8'
  )
  let target
  const data = {
    app: { configPath: (name) => '/host/config/' + name },
    exports: ({ to }) => {
      target = to
      return ''
    },
  }
  const output = compile(template, { props: Object.keys(data) })(data)
  assert.equal(target, '/host/config/escalated.ts')
  assert.match(output, /export default/)
  assert.match(output, /#models\/user/)
})
