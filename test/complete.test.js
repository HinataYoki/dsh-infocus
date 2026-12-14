import assert from 'node:assert/strict'
import test from 'node:test'
import { createReadLayer } from '../src/reads.js'
import { fileBytes } from '../src/complete.js'
import { apply } from '../src/hooks.js'

const target = { targetKey: 'local:table', displayPath: 'table' }
const line = (number, text) => ({ number, text })
const value = (lines, totalLines, offset = 1) => ({ path: 'table', offset, lines, totalLines })
const first = value([line(1, 'one')], 3)

function setup(t, text, options = {}) {
  const controller = new AbortController()
  const agent = { session: {} }
  const parent = { token: Symbol('program') }
  const info = { type: 'file', version: 'initial', size: Buffer.byteLength(text), ...options.info }
  const definition = { output: { render: () => [{ type: 'text', text: 'host' }] } }
  const counts = { stats: 0, reads: 0, pages: [], contexts: [] }
  const files = {
    stat() {
      counts.stats++
      return options.stat?.(counts.stats, info) ?? info
    },
    readText() { counts.reads++; return text },
    processPath: file => file.displayPath,
  }
  if (options.regular) files.readRegular = () => ({ status: 'file', content: text, info, target })
  const pipeline = {
    async prepare(exec) {
      assert.equal(exec.agent, agent)
      assert.equal(exec.parent, parent)
      assert.equal(exec.signal, controller.signal)
      counts.pages.push(exec.arguments.offset)
      return { kind: options.deny ? 'final-result' : 'dispatch', exec }
    },
    async dispatch(exec) {
      return layer.dispatch(exec, async () => {
        await layer.fs.stat(target, exec.signal)
        return { value: await options.page(exec.arguments.offset) }
      })
    },
    async complete(exec, outcome) {
      if (options.deny) return { isError: true, error: { message: 'page denied' } }
      return { ...outcome, additionalContexts: [exec.arguments.offset] }
    },
  }
  const root = { pipeline, binding: () => definition }
  const layer = createReadLayer(files, { selectRoot: () => root })
  let post
  apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
  t.after(layer.dispose)
  function read(data = first, args = {}, override = {}) {
    const exec = {
      name: 'read', agent, parent, definition, arguments: { file_path: 'table', ...args },
      signal: controller.signal, deferContext: context => counts.contexts.push(context), ...override,
    }
    const result = { isError: false, value: data, content: definition.output.render(), ...options.result }
    return layer.dispatch(exec, async () => {
      if (files.readRegular) await layer.fs.readRegular('table', { signal: exec.signal })
      else {
        await layer.fs.stat(target, exec.signal)
        if (!options.stream) await layer.fs.readText(target, exec.signal)
      }
      return result
    }).then(async outcome => {
      await post(exec, outcome, () => ({ kind: 'accept' }))
      return outcome
    })
  }
  const preview = (text, decision, token = parent.token) => post({ name: 'run_code', token },
    { value: { logs: [text] }, content: [{ type: 'text', text }] }, () => decision)
  return { read, controller, counts, preview }
}

test('the normal path, remote hosts, explicit defaults and modified presentations stay unchanged', async t => {
  const { read, counts } = setup(t, 'one\ntwo\nthree')
  const small = value([line(1, 'one')], 1)
  assert.equal((await read(small)).value, small)
  assert.equal((await read(first, { offset: 1 })).value, first)
  assert.equal((await read(first, { limit: 1 })).value, first)
  assert.equal((await read(first, {}, { host: {} })).value, first)
  assert.equal(counts.stats, 4)
  assert.equal(counts.reads, 4)
  for (const result of [{ isError: true }, { content: [{ type: 'text', text: 'filtered' }] }]) {
    const custom = setup(t, 'one\ntwo\nthree', { result })
    assert.equal((await custom.read()).value, first)
  }
})

test('concurrent defaults reuse the same text once, preserving CRLF, empty lines and final EOF', async t => {
  const { read, counts } = setup(t, 'one\r\n\r\n三📁\r\n')
  const results = await Promise.all([read(), read()])
  for (const result of results) assert.deepEqual(result.value, value([line(1, 'one'), line(2, ''), line(3, '三📁')], 3))
  assert.equal(counts.reads, 1)
  assert.equal(counts.stats, 4)
  assert.deepEqual(counts.pages, [])
  const regular = setup(t, 'one\n\n三📁', { regular: true })
  assert.deepEqual((await regular.read()).value, results[0].value)
})

test('line truncation is detected even when totalLines matches and a genuine marker is preserved', async t => {
  const wide = '界'.repeat(3000)
  const clipped = wide.slice(0, 2000) + '... (line truncated to 2000 chars)'
  const input = value([line(1, clipped)], 1)
  assert.equal((await setup(t, wide).read(input)).value.lines[0].text, wide)
  assert.equal((await setup(t, clipped).read(input)).value.lines[0].text, clipped)
  await assert.rejects(setup(t, wide, { stream: true }).read(input), /full text unavailable/)
  await assert.rejects(setup(t, 'wrong\ntwo\nthree').read(), /differ/)
})

test('streaming continuation uses actual line numbers, forwards contexts and checks each version', async t => {
  const stream = { stream: true, page: offset => value([line(offset, String(offset))], 3, offset) }
  const { read, counts } = setup(t, 'one\n2\n3', stream)
  assert.deepEqual((await read()).value.lines, [line(1, 'one'), line(2, '2'), line(3, '3')])
  assert.deepEqual(counts.pages, [2, 3])
  assert.deepEqual(counts.contexts, [2, 3])
  const stat = (n, info) => n === 2 ? { ...info, version: 'changed' } : info
  await assert.rejects(setup(t, 'one\n2\n3', { ...stream, stat }).read(), /file changed between pages/)
  await assert.rejects(setup(t, 'one\n2\n3', { stat }).read(), /file changed/)
  await assert.rejects(setup(t, 'one\n2\n3', { ...stream, deny: true }).read(), /page denied/)
})

test('gaps, stalled or clipped pages, excessive pagination and cancellation never yield a prefix', async t => {
  for (const part of [value([], 3, 2), value([line(3, '3')], 3, 2), value([line(2, 'x')], 4, 2),
    value([line(2, 'a... (line truncated to 1 chars)')], 3, 2)]) {
    await assert.rejects(setup(t, 'one\n2\n3', { stream: true, page: () => part }).read(), /Incomplete read/)
  }
  const pages = setup(t, 'one\n' + 'x\n'.repeat(29), { stream: true, page: i => value([line(i, 'x')], 30, i) })
  await assert.rejects(pages.read(value(first.lines, 30)), /page budget/)
  assert.equal(pages.counts.pages.length, 24)
  const canceled = setup(t, 'one\n2\n3', { stream: true, page(i) {
    canceled.controller.abort(new Error('cancel read'))
    return value([line(i, '2')], 3, i)
  } })
  await assert.rejects(canceled.read(), /cancel read/)
})

test('1 MiB and 20000 lines are inclusive, with separate cumulative program limits', async t => {
  const head = 'one\n'
  for (const [text, count] of [[head + 'a'.repeat(fileBytes - head.length), 2], [head + 'x\n'.repeat(19999), 20000]]) {
    const data = value(first.lines, count)
    const { read } = setup(t, text)
    const batch = await Promise.allSettled(Array.from({ length: 5 }, () => read(data)))
    assert.equal(batch.filter(result => result.status === 'fulfilled').length, 4)
    assert.match(batch.find(result => result.status === 'rejected').reason.message, /program budget/)
    assert.equal((await read(data, {}, { parent: { token: Symbol() } })).value.lines.length, count)
    await assert.rejects(setup(t, text + 'x').read(value(first.lines, count + 1)), /Incomplete read/)
  }
})

test('only an exact large file echo in the originating program is shortened, once', async t => {
  const text = 'one\n' + '📁'.repeat(1500) + '\nend'
  const accept = { kind: 'accept' }
  const { read, preview } = setup(t, text)
  await read()
  assert.equal(await preview(text, accept, Symbol()), accept)
  const output = (await preview(text + '\n', accept)).content[0].text
  assert.match(output, /file echo omitted/)
  assert.doesNotMatch(output, /�/)
  assert.ok(Buffer.byteLength(output) <= 4096)
  assert.equal(await preview(text, accept), accept)
  await read()
  assert.equal(await preview(text + '\nsum: 10', accept), accept)
  for (const decision of [{ kind: 'block' }, { ...accept, value: {} }, { ...accept, content: [] }]) {
    await read()
    assert.equal(await preview(text, decision), decision)
  }
})
