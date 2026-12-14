import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../src/hooks.js'

const ptcToken = Symbol('ptc-program')

function install(config) {
  const handlers = []
  const ctx = {
    on(event, handler) {
      assert.equal(event, 'tools/post-execute')
      handlers.push(handler)
    },
  }
  apply(ctx, config)
  assert.equal(handlers.length, 1)
  return handlers[0]
}

test('shell presentation stays scoped and preserves execution output', async () => {
  const stdout = 'unclassified output\n'.repeat(500)
  const result = { value: { exitCode: 0, stdout: { text: stdout }, stderr: { text: '' } }, content: [{ type: 'text', text: stdout }] }
  const exec = { name: 'pwsh', parent: { token: ptcToken } }
  const accept = { kind: 'accept' }
  const output = (await evaluate(install(), exec, result, accept)).returned.content[0].text
  assert.match(output, /output omitted/)
  assert.doesNotMatch(output, /\[InFocus: run /)
})

function longRead() {
  const lines = Array.from({ length: 500 }, (unused, index) => ({
    number: index + 1,
    text: `export const value${index} = '${'line-content '.repeat(8)}'`,
  }))
  const body = lines.map(line => `${line.number}: ${line.text}`).join('\n')
  const content = [{
    type: 'text',
    text: `<path>source.js</path>\n<type>file</type>\n<content>\n${body}\n\n(End of file - total ${lines.length} lines)\n</content>`,
    metadata: { source: 'host' },
  }]
  return {
    exec: {
      name: 'read',
      arguments: {},
      parent: { token: ptcToken },
      signal: new AbortController().signal,
    },
    result: {
      value: { path: 'source.js', offset: 1, lines, totalLines: lines.length },
      content,
    },
  }
}

async function evaluate(handler, exec, result, decision) {
  let calls = 0
  const returned = await handler(exec, result, async () => {
    calls++
    return decision
  })
  return { returned, calls }
}

test('an accepted PTC read is compacted once without changing value or content', async () => {
  const handler = install()
  const input = longRead()
  const valueBefore = structuredClone(input.result.value)
  const contentBefore = structuredClone(input.result.content)
  const decision = { kind: 'accept', meta: { source: 'host' } }

  const evaluation = await evaluate(handler, input.exec, input.result, decision)

  assert.equal(evaluation.calls, 1)
  assert.equal(typeof input.exec.parent.token, 'symbol')
  assert.equal(evaluation.returned.kind, 'accept')
  assert.equal(evaluation.returned.meta, decision.meta)
  assert.notEqual(evaluation.returned, decision)
  assert.equal(Object.hasOwn(evaluation.returned, 'value'), false)
  assert.equal(Object.hasOwn(evaluation.returned, 'content'), true)
  assert.ok(Buffer.byteLength(evaluation.returned.content[0].text) <
    Buffer.byteLength(input.result.content[0].text))
  assert.match(evaluation.returned.content[0].text, /\[InFocus: (?:lines .* omitted|content omitted)/)
  assert.deepEqual(evaluation.returned.content[0].metadata, input.result.content[0].metadata)
  assert.deepEqual(input.result.value, valueBefore)
  assert.deepEqual(input.result.content, contentBefore)
  assert.deepEqual(decision, { kind: 'accept', meta: { source: 'host' } })
})

test('guard decisions and ineligible calls return unchanged after one next call', async () => {
  const controller = new AbortController()
  controller.abort(new Error('cancelled'))
  const cases = [
    ['existing content', {}, () => ({
      kind: 'accept',
      content: [{ type: 'text', text: 'replacement' }],
    })],
    ['existing value', {}, () => ({ kind: 'accept', value: { kept: true } })],
    ['blocked decision', {}, () => ({ kind: 'blocked', reason: 'permission' })],
    ['other decision kind', {}, () => ({ kind: 'reject', reason: 'policy' })],
    ['non-PTC call', { exec: { parent: undefined } }, () => ({ kind: 'accept' })],
    ['missing dispatch token', { exec: { parent: {} } }, () => ({ kind: 'accept' })],
    ['other tool', { exec: { name: 'write' } }, () => ({ kind: 'accept' })],
    ['failed result', { result: { isError: true } }, () => ({ kind: 'accept' })],
    ['cancelled call', { exec: { signal: controller.signal } }, () => ({ kind: 'accept' })],
    ['short accepted result', {
      result: { value: { lines: [{ number: 1, text: 'ok' }] }, content: [{ type: 'text', text: '1: ok' }] },
    }, () => ({ kind: 'accept' })],
  ]

  for (const [label, replacement, createDecision] of cases) {
    const handler = install()
    const input = longRead()
    const exec = { ...input.exec, ...replacement.exec }
    const result = { ...input.result, ...replacement.result }
    const decision = createDecision()
    const valueBefore = structuredClone(result.value)
    const contentBefore = structuredClone(result.content)
    const decisionBefore = structuredClone(decision)

    const evaluation = await evaluate(handler, exec, result, decision)

    assert.equal(evaluation.calls, 1, label)
    assert.equal(evaluation.returned, decision, label)
    assert.deepEqual(result.value, valueBefore, label)
    assert.deepEqual(result.content, contentBefore, label)
    assert.deepEqual(decision, decisionBefore, label)
  }
})

test('a compaction exception returns the accepted decision unchanged', async () => {
  const handler = install()
  const input = longRead()
  let errorReads = 0
  Object.defineProperty(input.result.value, 'error', {
    get() {
      errorReads++
      throw new Error('unreadable value')
    },
  })
  const contentBefore = structuredClone(input.result.content)
  const decision = { kind: 'accept', meta: { source: 'host' } }

  const evaluation = await evaluate(handler, input.exec, input.result, decision)

  assert.equal(evaluation.calls, 1)
  assert.equal(errorReads, 1)
  assert.equal(evaluation.returned, decision)
  assert.deepEqual(input.result.content, contentBefore)
})

test('a next failure propagates unchanged after one call', async () => {
  const handler = install()
  const input = longRead()
  const failure = new Error('next failed')
  let calls = 0

  await assert.rejects(
    handler(input.exec, input.result, async () => {
      calls++
      throw failure
    }),
    error => error === failure,
  )
  assert.equal(calls, 1)
})

test('default presentation leaves program output intact and enhanced mode preserves selected evidence', async () => {
  const lines = Array.from({ length: 500 }, (_, i) => ({ number: i + 1, text: 'record-' + i + ' data item' }))
  const value = { path: 'records.txt', offset: 1, totalLines: lines.length, lines }
  const numbered = lines.map(l => l.number + ': ' + l.text).join('\n') + '\n'
  const selected = 'selected ' + lines[250].text + '\n'
  for (const options of [undefined, { outputDenoise: false }, { outputDenoise: true }]) {
    const handler = install(options)
    const parent = { name: 'run_code', token: {} }
    const accept = () => ({ kind: 'accept' })
    const result = { value, content: [{ type: 'text', text: 'host preview' }] }
    const original = structuredClone(result)
    await handler({ name: 'read', arguments: {}, parent }, result, accept)
    const logs = [numbered, selected]
    const content = [{ type: 'text', text: logs.join('') }]
    const decision = await handler(parent, { value: { logs }, content }, accept)
    if (options?.outputDenoise) {
      assert.match(decision.content[0].text, /numbered file omitted/)
      assert.ok(decision.content[0].text.endsWith(selected))
    } else assert.deepEqual(decision, accept())
    assert.deepEqual(result, original)
    assert.equal(content[0].text, numbered + selected)
  }
})
