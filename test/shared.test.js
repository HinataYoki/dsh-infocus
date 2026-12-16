import assert from 'node:assert/strict'
import test from 'node:test'
import { registerPreset } from '../src/preset.js'
import { printed } from '../src/inspections.js'
import { listen } from '../src/shared.js'
import { markChild } from '../src/activity.js'
import { auditFiles } from '../integration/benchmark_evidence.mjs'

const blocks = text => [{ type: 'text', text }]
const moduleName = name => '@deepseek-ai/dsh-tool-' + name
const file = auditFiles()['queue.log'].trimEnd()
const fileResult = (raw = file) => {
  const lines = raw.split('\n').map((text, index) => ({ number: index + 1, text }))
  const text = '<path>queue.log</path>\n<type>file</type>\n<content>\n' +
    lines.map(l => l.number + ': ' + l.text).join('\n') + '\n\n(End of file - total ' + lines.length + ' lines)\n</content>'
  return { content: blocks(text), value: { path: 'queue.log', offset: 1, lines, totalLines: lines.length } }
}
const stdout = Array.from({ length: 100 }, (_, i) => 'ok ' + (i + 1) + ' - independent test ' + i + '\n').join('')
const shell = (changes = {}) => ({ content: blocks(stdout), value: {
  kind: 'foreground', stdout: { text: stdout }, stderr: { text: '' }, exitCode: 0, signal: null, ...changes,
} })
const run = (...logs) => ({ content: [...blocks(logs.join('')), ...blocks('[sandbox restriction]')], value: { logs } })
const string = { type: 'string' }
const stream = { properties: { text: string } }

function fixture(ptc = false) {
  const handlers = {}
  const entry = (name, parameters, schema) => [name, { name, parameters: { properties: parameters }, output: { schema } }]
  const definitions = new Map([
    entry('read', { file_path: string }, { properties: { lines: { type: 'array' } } }),
    entry('grep', { pattern: string }, { properties: { matches: { type: 'array' } } }),
    ...['pwsh', 'bash'].map(name => entry(name, { command: string }, {
      oneOf: [{ properties: { kind: { const: 'foreground' }, stdout: stream, stderr: stream } }],
    })),
    entry('run_code', { code: string }, { properties: { logs: { items: string }, outputTruncated: { type: 'boolean' } } }),
  ])
  const state = { id: 'custom', modules: ['fs', 'fs-search', 'pwsh', 'bash', ptc ? 'registry-ptc' : 'registry-native']
    .map(name => ({ moduleName: moduleName(name) })) }
  const lookup = name => definitions.get(name)
  const services = {
    agentPresets: { composedPreset: () => state.id, inspectCompositions: () => [state] },
    tools: { selectBaseRoot: () => ({ binding: lookup, get: lookup }), registered: lookup },
  }
  const agent = { ctx: {}, session: {} }
  const toolStep = { declares: def => def === lookup(def.name) }
  const exec = (name, parent, args = {}) => ({ name, definition: lookup(name), toolStep, token: Symbol(),
    agent, parent: parent && { token: parent.token }, arguments: args, signal: new AbortController().signal })
  listen({ get: key => services[key], on: (key, fn) => { handlers[key] = fn } })
  async function post(call, result, decision = { kind: 'accept' }, committed = result) {
    let next = 0
    const after = await handlers['tools/post-execute'](call, result, async () => { next++; return decision })
    assert.equal(next, 1)
    handlers['tools/result'](call, committed)
    return after
  }
  return { exec, post, services, state, definitions }
}

test('shared output is opt-in and works without an installed PTC preset', async () => {
  for (const [config, enabled] of [[{}, false], [{ sharedOutput: true, outputDenoise: false }, false], [{ sharedOutput: true }, true]]) {
    const events = []
    const owner = { get: () => ({ entries: () => [] }), logger: { warn() {} } }
    const ctx = { on: name => events.push(name), inject: (_, fn) => ({ await: () => fn(owner) }) }
    await registerPreset(ctx, config)
    assert.deepEqual(events.sort(), enabled ? ['tools/post-execute', 'tools/result'] : [])
  }
  await assert.rejects(registerPreset({}, { sharedOutput: 1 }), /boolean/)
})

test('a native read keeps all exceptions and source line numbers without changing the value', async () => {
  const { exec, post } = fixture()
  const result = fileResult()
  const copy = structuredClone(result)
  const decision = { kind: 'accept', additionalContexts: ['host'] }
  const shown = await post(exec('read'), result, decision)
  assert.deepEqual(result, copy)
  assert.equal(shown.additionalContexts, decision.additionalContexts)
  assert.equal(Object.hasOwn(shown, 'value'), false)
  const text = shown.content[0].text
  assert.ok(text.length < 1024)
  assert.match(text, /INFO=473 WARN=5 WARNING=1 NOTICE=1/)
  assert.match(text, /174: NOTICE generation=K97/)
  assert.match(text, /337: INFO .*3336 paused/)
  assert.match(text, /End of file - total 480 lines/)
  assert.equal(text.match(/: WARN retry/g).length, 5)
})

test('plain code, pinned reads, incomplete or replaced output and mixed media stay exact', async () => {
  const { exec, post } = fixture()
  const result = fileResult()
  for (const decision of [{ kind: 'block', feedback: [] }, { kind: 'accept', value: {} },
    { kind: 'accept', content: blocks('filtered') }, { kind: 'accept', content: undefined }]) {
    assert.equal(await post(exec('read'), result, decision), decision)
  }
  for (const args of [{ offset: 1 }, { limit: 480 }, { offset: 3, limit: 3 }]) {
    assert.equal((await post(exec('read', null, args), result)).content, undefined)
  }
  for (const candidate of [fileResult('export const label = 70\n'.repeat(500)), { ...result, isError: true },
    { ...result, content: [...result.content, { type: 'image' }] },
    { ...result, content: blocks(result.content[0].text + '\nfiltered') },
    ...[{ totalLines: 501 }, { offset: 2 }, { incomplete: '' }, { truncated: true }, { cancelled: true },
      { lines: result.value.lines.with(60, { number: 61, text: 'hidden' }) }].map(change =>
      ({ ...result, value: { ...result.value, ...change } }))]) {
    assert.equal((await post(exec('read'), candidate)).content, undefined)
  }
})

test('do not match a name alone, a stale definition, a remote host, a helper child or focus_ptc', async () => {
  const result = fileResult()
  for (const change of [
    (f, e) => { e.agent.session = undefined },
    (f, e) => { e.host = 'remote' },
    (f, e) => { e.signal = AbortSignal.abort() },
    (f, e) => markChild(e, {}),
    (f, e) => { e.definition = { ...e.definition } },
    (f, e) => { e.definition.origin = 'peer' },
    (f, e) => { e.definition.parameters.properties = {} },
    (f, e) => { e.definition.output.schema = {} },
    (f, e) => { e.toolStep.declares = () => false },
    f => { f.state.id = 'focus_ptc' },
    f => { f.state.modules.shift() },
    f => { f.state.modules.pop() },
    f => { f.services.tools.registered = () => undefined },
    f => { f.services.agentPresets.inspectCompositions = () => [] },
    f => { f.services.tools.selectBaseRoot = () => { throw new Error('unmounted') } },
  ]) {
    const f = fixture(), e = f.exec('read')
    change(f, e)
    assert.equal((await f.post(e, result)).content, undefined, String(change))
  }
})

test('native pwsh and bash fold only complete, successful, unmodified foreground output', async () => {
  const { post, exec } = fixture()
  for (const name of ['pwsh', 'bash']) {
    assert.match((await post(exec(name), shell())).content[0].text, /98 ok rows omitted/)
    for (const change of [{ kind: 'promoted' }, { kind: 'background' }, { signal: 'SIGTERM' }, { timedOut: true },
      { sandbox: { denied: true } }, { stopped: 'user' }, { aborted: true }, { canceled: true }, { exitCode: 1 },
      { exitCode: null }, { truncated: true }, { outputTruncated: true }, { stderr: { text: 'warning' } },
      { stderr: { text: '', truncated: true } }, { stdout: { text: stdout, spillPath: '/spill' } }]) {
      assert.equal((await post(exec(name), shell(change))).content, undefined)
    }
    assert.equal((await post(exec(name), { ...shell(), content: blocks(stdout + '[redacted]') })).content, undefined)
  }
})

test('log counts through a command describe stdout only, with exact positions and original line endings', async () => {
  const { post, exec } = fixture()
  const source = Array.from({ length: 156 }, (_, i) => '[DEBUG] partition=西 batch=' + (300 + i))
  source[28] = '[INFO] new queue'
  source[34] = source[71] = '[WARN] duplicate ⚠'
  source[77] = '[DEBUG] partition=西 batch=904'
  source[101] = '[ERROR] missing value'
  for (const end of ['\r\n', '\n']) for (const trailing of [end, '']) {
    const data = source.join(end) + trailing
    const result = { ...shell({ stdout: { text: data } }), content: blocks(data) }
    const text = (await post(exec('pwsh'), result)).content[0].text
    const [first, note, ...rest] = text.split('[exit code: 0]')[0].trimEnd().split(end)
    assert.match(note, /156 stdout lines checked\. All level counts DEBUG=152 INFO=1 WARN=2 ERROR=1/)
    assert.ok(note.includes('Exact unlisted line L = "[DEBUG] partition=西 batch=" + (L+299)'))
    assert.deepEqual([first, ...rest], [0, 28, 34, 71, 77, 101, 155].map(i => (i + 1) + ': ' + source[i]))
    assert.ok(text.endsWith('[exit code: 0] [stderr empty]'))
  }
  for (const data of [source.join('\n') + '\n\n', source.join('\r\n').replace('\r\n', '\n'),
    source.join('\r\n').replace('904', '904\rprogress'), source.join('\n') + '\nsummary: done',
    source.with(101, '[WARN] ' + 'Z'.repeat(5000)).join('\n')]) {
    const result = { ...shell({ stdout: { text: data } }), content: blocks(data) }
    assert.equal((await post(exec('pwsh'), result)).content, undefined)
  }
})

test('identical grep hits share their text while every line and intervening hit remains visible', async () => {
  const { post, exec } = fixture()
  const matches = [1, 2, 3, 4, 8, 12, 15, 18, 21, 39].map(n => ({
    path: 'a.js', lineNumber: n, line: n === 8 ? 'notice special' : '  return ' + 'x'.repeat(72),
  }))
  matches.push({ ...matches[0], path: 'b.js' })
  const rendered = 'Found 11 matches\n\n' + [...Map.groupBy(matches, m => m.path)]
    .map(([path, group]) => [path, ...group.map(m => 'Line ' + m.lineNumber + ': ' + m.line)].join('\n')).join('\n\n')
  const result = { value: { matches }, content: blocks(rendered) }
  const { content } = await post(exec('grep'), result)
  assert.match(content[0].text, /Lines 1-4 \(4 identical matches\):   return/)
  assert.match(content[0].text, /Line 8: notice special\nLines 12,15,18,21,39 /)
  assert.match(content[0].text, /\n\nb.js\nLine 1:   return/)
  for (const change of [{ content: blocks(rendered + '\nMore available') }, { value: { matches, incomplete: 'spill' } },
    { content: blocks(rendered.replace('Line 8:', 'Line 9:')) }, { value: { matches: matches.toReversed() } }]) {
    assert.equal((await post(exec('grep'), { ...result, ...change })).content, undefined)
  }
})

test('PTC changes only the final exact echoes in the correct program, never its child results or computed logs', async () => {
  const { exec, post } = fixture(true)
  const first = exec('run_code'), second = exec('run_code')
  const read = fileResult(), raw = read.content[0].text + '\n'
  assert.equal((await post(exec('read', first), read)).content, undefined)
  assert.equal((await post(exec('pwsh', first), shell())).content, undefined)
  assert.equal((await post(second, run(raw, stdout))).content, undefined)
  const result = run(raw, 'computed ' + raw, file + '\n', stdout + '  0\n', 'user note\n')
  const copy = structuredClone(result)
  const { content } = await post(first, result)
  assert.deepEqual(result, copy)
  assert.equal(content[1], result.content[1])
  assert.equal(content[0].text.match(/All level counts/g).length, 2)
  assert.ok(content[0].text.includes('computed ' + raw))
  assert.match(content[0].text, /98 ok rows omitted/)
  assert.ok(content[0].text.endsWith('  0\nuser note\n'))
  assert.equal((await post(first, result)).content, undefined)
})

test('PTC skips ambiguous streams, blocked or replaced children, mixed and incomplete programs', async () => {
  for (const mode of ['remote', 'failed', 'aborted', 'changed', 'blocked', 'mixed', 'truncated', 'composed',
    'sandbox', 'content', 'value', 'step', 'agent', 'mismatch', 'missingBinding']) {
    const { post, exec, state, services } = fixture(true)
    const parent = exec('run_code')
    const child = exec('bash', parent)
    const source = shell()
    if (mode === 'remote') child.parent.host = 'remote'
    if (mode === 'aborted') child.signal = AbortSignal.abort()
    if (mode === 'missingBinding') services.tools.selectBaseRoot = () => ({ binding: () => undefined })
    const accepted = { kind: 'accept' }
    await post(child, source, mode === 'blocked' ? { kind: 'block' } : accepted, mode === 'changed' ? shell() : source)
    if (mode === 'failed') await post(exec('bash', parent), shell({ exitCode: 1 }))
    if (mode === 'composed') state.id = 'focus_ptc'
    if (mode === 'step') parent.toolStep = { ...parent.toolStep }
    if (mode === 'agent') parent.agent = { ...parent.agent }
    const result = run(stdout)
    if (mode === 'mixed') result.content.push({ type: 'image' })
    if (mode === 'mismatch') result.content[0].text += 'extra'
    if (mode === 'sandbox') result.value.sandbox = { denied: true }
    if (mode === 'truncated') result.value.outputTruncated = true
    const decision = ['value', 'content'].includes(mode) ? { kind: 'accept', [mode]: {} } : accepted
    assert.equal(await post(parent, result, decision), decision, mode)
  }
})

function flatFixture(ptc) {
  const f = fixture(ptc)
  const name = 'project_runner'
  const properties = { stdout: string, stderr: string, exitCode: { type: 'integer' },
    timedOut: { type: 'boolean' }, truncated: { type: 'boolean' } }
  const schema = { type: 'object', additionalProperties: false, required: Object.keys(properties), properties }
  const parameters = { properties: { command: string }, required: ['command'] }
  f.definitions.set(name, { name, parameters, output: { schema } })
  const result = { content: blocks(stdout), value: { stdout, stderr: '', exitCode: 0, truncated: false, timedOut: false } }
  return { ...f, run: parent => f.exec(name, parent, { command: 'node test' }), result, schema, parameters }
}

test('compatible registered commands use an explicit closed stream schema independently of their name', async () => {
  for (const ptc of [false, true]) {
    const f = flatFixture(ptc)
    const parent = ptc ? f.exec('run_code') : undefined
    const first = await f.post(f.run(parent), f.result)
    if (parent) assert.equal(first.content, undefined)
    const shown = parent ? await f.post(parent, run(stdout)) : first
    assert.match(shown.content[0].text, /98 ok rows omitted[\s\S]*exit code: 0.*stderr empty/)
    assert.equal(f.result.value.stdout, stdout)
  }
  for (const change of [
    f => { f.result.value.sandbox = { denied: true } },
    f => { f.result.value.exitCode = 2 },
    f => { f.result.value.spillPath = 'file' },
    f => { f.result.value.stderr = 'oops' },
    f => { f.result.value.truncated = true },
    f => { f.result.value.timedOut = true },
    f => { f.result.value.status = 'unclassified' },
    f => { f.result.content = blocks(stdout + 'user-defined footer') },
    f => { f.schema.required.pop() },
    f => { f.schema.required = null },
    f => { f.schema.additionalProperties = true },
    f => { f.parameters.required = [] },
    f => { f.parameters.properties.command = { type: 'number' } },
    f => { f.services.tools.registered = () => undefined },
  ]) {
    const f = flatFixture(false)
    change(f)
    assert.equal((await f.post(f.run(), f.result)).content, undefined, String(change))
  }
})

test('structured command receipts fold only verified stdout, retaining all original fields and flags', async () => {
  for (const flat of [false, true]) {
    const f = flat ? flatFixture(true) : fixture(true)
    const parent = f.exec('run_code')
    const result = flat ? f.result : shell({ timedOut: false, aborted: false,
      stdout: { text: stdout, truncated: false }, stderr: { text: '', truncated: false } })
    const copy = structuredClone(result)
    const source = result.value
    await f.post(flat ? f.run(parent) : f.exec('pwsh', parent), result)
    const input = [], expected = []
    for (const show of [printed, value => JSON.stringify(value) + '\n']) {
      for (const view of [source, { exitCode: 0, stdout, stderr: '' },
        { stdout: source.stdout, stderr: source.stderr, exitCode: 0 }]) {
        input.push(show(view))
        const folded = 'ok 1 - independent test 0\n[InFocus: 98 ok rows omitted (100 rows in group). ' +
          'stdout has 100 ok rows (IDs 1-100). Omitted row for ID N = "ok " + N + " - independent test " + (N-1)]\nok 100 - independent test 99\n'
        const shorter = typeof view.stdout === 'string' ? folded : { ...view.stdout, text: folded }
        expected.push(show({ ...view, stdout: shorter }))
      }
    }
    const shown = await f.post(parent, run(...input))
    assert.equal(shown.content[0].text, expected.join(''))
    assert.deepEqual(result, copy)
  }
})

test('structured command receipts reject computed or ambiguous output and outer filters', async () => {
  const view = { exitCode: 0, stdout, stderr: '' }
  const logs = []
  for (const show of [printed, value => JSON.stringify(value) + '\n']) {
    for (const change of [{ exitCode: 1 }, { stdout: stdout.slice(1) }, { stderr: 'warning' },
      { timedOut: true }, { score: 42 }, { stdout: stdout.replace('test 30', 'test 28') }]) {
      logs.push(show({ ...view, ...change }))
    }
    logs.push('command ' + show(view), show({ stdout }), show(view) + 'another observation\n')
  }
  logs.push('{"exitCode":1,' + JSON.stringify(view).slice(1) + '\n')
  for (const mode of ['computed', 'failed', 'originallyFiltered', 'incomplete', 'cancelled']) {
    const { exec, post } = fixture(true)
    const parent = exec('run_code')
    const result = shell()
    const input = mode === 'computed' ? run(...logs) : run(printed(view), JSON.stringify(view) + '\n')
    const original = mode === 'originallyFiltered' ? { ...result, content: blocks('hidden') } : result
    await post(exec('pwsh', parent), original, { kind: 'accept' }, result)
    if (mode === 'failed') await post(exec('bash', parent), shell({ exitCode: 1 }))
    if (mode === 'incomplete') input.value.incomplete = 'partial'
    if (mode === 'cancelled') input.value.cancelled = true
    assert.equal((await post(parent, input)).content, undefined, mode)
  }
})

test('PTC wrapped files retain keys, total lines, all exceptions and a short ordinary code sibling', async () => {
  const a = fileResult()
  const b = fileResult('const keep = "原文";')
  b.value.path = 'small.js'
  b.content[0].text = b.content[0].text.replace('queue.log', b.value.path)
  for (const show of [printed, value => JSON.stringify(value) + '\n']) {
    for (const data of [[b.value, a.value], { taskLog: a.value, code: b.value }]) {
      const { exec, post } = fixture(true)
      const parent = exec('run_code')
      for (const item of [a, b]) await post(exec('read', parent), item)
      const original = show(data)
      const out = (await post(parent, run(original))).content[0].text
      assert.ok(out.length < 1400 && out.includes('linesPreview'))
      assert.match(out, /337: INFO .*3336 paused/)
      assert.ok(out.includes('原文') && out.includes('small.js') && out.includes('totalLines'))
      assert.equal(out.match(/: WARN retry/g).length, 5)
      if (!Array.isArray(data)) assert.ok(out.includes('taskLog') && out.includes('code'))
    }
  }
})

test('unverified wrappers, mixed computations, modified rows and explicit reads stay intact', async () => {
  const result = fileResult()
  const q = result.value
  const changed = structuredClone(q)
  changed.lines[65].text += ' changed'
  for (const text of [printed({ q, computed: 3 }), printed([changed]), printed({ q, x: changed }),
    JSON.stringify({ q, computed: 3 }) + '\n', JSON.stringify([changed]) + '\n',
    '{"q":false,"q":' + JSON.stringify(q) + '}\n', 'prefix ' + printed({ q })]) {
    const { exec, post } = fixture(true)
    const parent = exec('run_code')
    await post(exec('read', parent), result)
    assert.equal((await post(parent, run(text))).content, undefined)
  }
  const { exec, post } = fixture(true)
  const parent = exec('run_code')
  await post(exec('read', parent), result)
  await post(exec('read', parent, { limit: 480 }), result)
  assert.equal((await post(parent, run(printed({ q }), result.content[0].text + '\n', file + '\n'))).content, undefined)
})

test('exact full match arrays drop repeated field names, keeping unique hits and order', async () => {
  const { exec, post } = fixture(true)
  const matches = Array.from({ length: 54 }, (_, i) => ({
    path: i < 22 ? 'alpha.txt' : 'beta.txt', lineNumber: 3 * i + 1, line: 'unique ' + i,
  }))
  const rendered = 'Found 54 matches\n\n' + [...Map.groupBy(matches, m => m.path)].map(([path, group]) =>
    [path, ...group.map(m => 'Line ' + m.lineNumber + ': ' + m.line)].join('\n')).join('\n\n')
  const parent = exec('run_code')
  await post(exec('grep', parent), { content: blocks(rendered), value: { matches } })
  const original = printed(matches)
  const transformed = printed(matches.toReversed())
  const next = await post(parent, run(original, JSON.stringify(matches) + '\n', transformed))
  assert.equal(next.content[0].text, (rendered + '\n').repeat(2) + transformed)
})
