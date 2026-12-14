import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

test('PTC registration stays light and concurrent first calls share one implementation load', async t => {
  const loaded = []
  const hook = registerHooks({
    load(url, context, next) {
      if (url.endsWith('/operations.js') || url.endsWith('/workflow.js')) loaded.push(url)
      return next(url, context)
    },
  })
  t.after(() => hook.deregister())
  const { apply } = await import('../src/code-tools.js')
  await Promise.all([import('../src/sdk.js'), import('../src/hooks.js'), import('../src/reads.js')])
  const bindings = new Map()
  apply({ tools: { register: tool => bindings.set(tool.name, tool) } }, { search: true })
  const tool = bindings.get('read_files')
  assert.deepEqual(loaded, [])
  assert.throws(() => tool.execute({ paths: [] }, {}), /file paths/)
  assert.deepEqual(loaded, [])
  // No mounted read binding. Resolving the implementation must still go
  // through the normal host check, even on concurrent first use.
  const exec = { agent: { session: {} }, parent: { token: Symbol() }, signal: new AbortController().signal }
  await Promise.all(['a', 'b'].map(path =>
    assert.rejects(tool.execute({ paths: [path] }, exec), /Unavailable PTC binding: read/)))
  assert.equal(loaded.filter(url => url.endsWith('/operations.js')).length, 1)
})
