import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, outline, searchContext, isInternal, batchRead, planRename, rename, change } from '../src/code-tools.js'

const source = ['one', 'target two', 'three', 'target four', 'five', 'six', 'seven', 'target eight']
const match = (path, number) => ({ path, lineNumber: number, line: source[number - 1] })
const page = (offset = 1, limit = source.length) => ({
  path: 'f', totalLines: source.length, offset,
  lines: source.slice(offset - 1, offset - 1 + limit).map((text, i) => ({ number: offset + i, text })),
})
function toolsFixture(root, search = true) {
  const tools = {}
  apply({ tools: { register(tool) { tools[tool.name] = tool }, selectRoot: () => root } }, { search })
  return tools
}

test('batch reads are bounded and ordered, deduplicate paths and reject partial results', async () => {
  const paths = ['a','b','a','c','d','e','f']
  const seen = []
  let active = 0
  let peak = 0
  const read = async (name, { file_path }) => {
    assert.equal(name, 'read')
    seen.push(file_path)
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    return { ...page(), path: file_path }
  }
  const { files } = await batchRead({ paths }, read)
  assert.equal(peak, 4)
  assert.deepEqual(seen, [...new Set(paths)])
  assert.deepEqual(files.map(f => f.path), seen)
  assert.deepEqual(files[0].lines, source)
  seen.length = 0
  await assert.rejects(batchRead({ paths }, async (...args) => {
    const data = await read(...args)
    if (data.path === 'b') throw new Error('policy denied')
    return data
  }), /policy denied/)
  assert.equal(active, 0)
  assert.equal(seen.length, 4)
  await assert.rejects(batchRead({paths}, async () => page(1, 2)), /Incomplete/)
  for (const bad of [[], [''], [1], Array(33).fill('a')]) {
    assert.throws(() => toolsFixture().batch_read.execute({paths: bad}, {}), /file paths/)
  }
})

test('rename plans use Unicode identifier boundaries and reject incorrect counts and unsafe paths', async () => {
  const args = { paths: ['a','a','b'], from: 'key', to: '$new', expected_count: 4 }
  const read = async (name, { file_path }) => {
    assert.equal(name, 'read')
    return { path: file_path, totalLines: 1, lines: [{ number: 1, text: 'key(key, key字, key_1, 1key, $key, keyLegacy)' }] }
  }
  const plan = await planRename(args, read)
  assert.equal(plan.total, 4)
  assert.deepEqual(plan.changes, ['a','b'].map(path => ({ path, numbers: [1] })))
  assert.ok(plan.input.includes('+$new($new, key字, key_1, 1key, $key, keyLegacy)'))
  await assert.rejects(planRename({ ...args, expected_count: 3 }, read), /Found 4/)
  await assert.rejects(planRename({ ...args, paths: ['b\n*** Delete File: a'] }, read), /Invalid patch path/)
  await assert.rejects(planRename({ ...args, to: 'abc()' }, read), /different identifiers/)
  await assert.rejects(planRename(args, async () => read('read', {file_path: 'same'})), /Duplicate file/)
})

test('scoped rename searches once and refuses ambiguous, incomplete and oversized scopes', async () => {
  const args = { path: 'src', include: '*.js', from: '$key', to: 'newKey' }
  let reads = 0
  const plan = await planRename(args, async (name, request) => {
    if (name === 'grep') {
      assert.deepEqual(request, { path: 'src', include: '*.js', pattern: '\\$key' })
      return { matches: [{ path: 'src/a.js' }, { path: 'src/a.js' }] }
    }
    reads++
    return { path: request.file_path, lines: [{ number: 1, text: '$key' }], totalLines: 1 }
  })
  assert.equal(reads, 1)
  assert.equal(plan.total, 1)
  await assert.rejects(planRename({ ...args, paths: ['a'] }), /explicit files/)
  await assert.rejects(planRename(args, async () => ({ incomplete: '' })), /Incomplete search/)
  await assert.rejects(planRename(args, async () => ({ matches: Array.from({length:33}, (_, i) => ({ path: String(i) })) })), /33 candidate/)
})

test('rename previews by default and verifies changed and untouched candidate lines after one patch', async () => {
  const args = { path: 'src', from: 'task', to: 'work', expected_count: 2 }
  const tool = toolsFixture().rename
  assert.equal(tool.isConcurrencySafe(), false)
  assert.throws(() => tool.execute({ ...args, apply: 'true' }, {}), /Invalid/)
  for (const mode of ['preview', 'apply', 'partial', 'cancel', 'denied', 'stale', 'unrelated', 'read failed']) {
    let writes = 0
    const call = async (name, params) => {
      if (name === 'grep') {
        assert.deepEqual(params, { path: 'src', pattern: 'task' })
        return { matches: [{path: 'a.js'}, {path: 'b.js'}] }
      }
      if (name === 'apply_patch') {
        writes++
        assert.ok(params.input.includes('+work(work)'))
        assert.ok(!params.input.includes('b.js'))
        if (mode === 'denied') throw new Error('denied')
        return { phase: 'commit', cancelled: mode === 'cancel',
          operations: [{ kind: 'update', status: mode === 'partial' ? 'failed' : 'completed' }] }
      }
      assert.equal(name, 'read')
      if (writes && mode === 'read failed') throw new Error('read failed')
      const path = params.file_path
      const text = path === 'a.js' ? (writes && mode !== 'stale' ? 'work(work)' : 'task(task)') :
        (writes && mode === 'unrelated' ? 'bad' : 'taskLegacy()')
      return { path, lines: [{ number: 1, text }], totalLines: 1 }
    }
    const execute = rename(mode === 'preview' ? args : { ...args, apply: true }, call)
    if (mode === 'apply' || mode === 'preview') {
      const value = await execute
      assert.deepEqual(value, { status: mode === 'preview' ? 'preview' : 'verified',
        checked: mode === 'preview' ? 0 : 2, ...(mode === 'apply' ? { remaining: 0 } : {}), total: 2, changes: [{ path: 'a.js', numbers: [1] }] })
    } else await assert.rejects(execute, /Rename not verified/)
    assert.equal(writes, mode === 'preview' ? 0 : 1)
  }
})

test('a denied file never widens to a search and a mismatched count never writes', async () => {
  const args = { paths: ['f'], from: 'target', to: 'newValue', apply: true }
  await assert.rejects(rename(args, async name => {
    assert.equal(name, 'read')
    throw new Error('denied')
  }), /denied/)
  await assert.rejects(rename({ ...args, expected_count: 9 }, async name => {
    assert.equal(name, 'read')
    return page()
  }), /No files changed/)
})

test('context merges adjacent windows, preserves order by file and clamps to EOF', async () => {
  const calls = []
  const matches = [match('f', 4), match('g', 8), match('f', 2), match('f', 8)]
  const result = await searchContext({ pattern: 'target', before: 1, after: 1, max_matches: 3 }, async (tool, args) => {
    calls.push([tool, args])
    return tool === 'grep' ? { matches, incomplete: 'permission denied' } : page(args.offset, args.limit)
  })
  assert.deepEqual(calls, [
    ['grep', { pattern: 'target' }],
    ['read', { file_path: 'f', offset: 1, limit: 5 }],
    ['read', { file_path: 'g', offset: 7, limit: 3 }],
  ])
  assert.deepEqual(result, {
    total: 4, incomplete: 'permission denied',
    windows: [
      { path: 'f', start: 1, hits: [2, 4], lines: source.slice(0, 5) },
      { path: 'g', start: 7, hits: [8], lines: source.slice(6) },
    ],
  })
})

test('context rejects gaps, clipped lines, invalid ranges, or stale hits', async () => {
  for (const change of [
    rows => rows.pop(),
    rows => { rows[1].number++ },
    rows => { rows[0].text = 'one... (line truncated to 3 chars)' },
    rows => { rows[1].text = 'changed' },
  ]) {
    const result = page(1,4)
    change(result.lines)
    await assert.rejects(searchContext({ pattern: 'target' }, async tool =>
      tool === 'grep' ? { matches: [match('f',2)] } : result), /Incomplete or changed/)
  }
  for (const args of [{ before: -1 }, { after: 11 }, { max_matches: 13 }, { max_matches: 0 }]) {
    await assert.rejects(searchContext(args, () => assert.fail('no calls expected')), /0–10/)
  }
  const tools = toolsFixture()
  assert.throws(() => tools.search_context.execute({ pattern: 'x', max_matches: 1.5 }, {}), /Invalid/)
  assert.throws(() => tools.search_context.execute({ pattern: 'x', extra: 1 }, {}), /Invalid/)
  assert.throws(() => tools.outline.execute({ file_path: 'x' }, { host: {} }), /local PTC/)
  assert.deepEqual(Object.keys(toolsFixture(null, false)), ['batch_read', 'plan_rename', 'rename', 'change', 'outline'])
})

test('long context rendering spends its budget on hits before neighbors', () => {
  const { search_context: tool } = toolsFixture()
  const windows = Array.from({ length: 6 }, (_, i) => ({
    path: 'src/' + i, start: 1, hits: [11],
    lines: Array.from({ length: 21 }, (_, j) => '来源'.repeat(250) + (j === 10 ? 'target' : '')),
  }))
  const [block] = tool.output.render({ pattern: 'target' }, { windows, total: 120, incomplete: 'locked' })
  assert.ok(Buffer.byteLength(block.text) <= 4096)
  assert.equal(block.text.match(/>11: .*target/g).length, 6)
  assert.match(block.text, /lines omitted/)
  assert.match(block.text, /Incomplete search.*locked/)
})

test('outline finds common declarations, marks samples, fails on partial data', async () => {
  const code = ['# title', 'async def run():', '  if (test) {', 'func code() {', 'export interface A {',
    'class Engine {', '  async tick(t) {', 'const fn = a => a', 'fn main() {']
  const lines = code.map((text, i) => ({ number: i+1, text }))
  const result = await outline({ file_path: 'x' }, async () => ({ path: 'x', lines, totalLines: lines.length }))
  assert.deepEqual(result.entries.map(l => l.number), [1,2,4,5,6,7,8,9])
  await assert.rejects(outline({}, async () => page(1,1)), /Incomplete/)
  const entries = Array.from({ length: 2000 }, (_, i) => ({ number: i+1, text: 'function hello() {' }))
  const [block] = toolsFixture().outline.output.render({}, { ...result, entries, totalLines: entries.length })
  assert.ok(Buffer.byteLength(block.text) <= 4096)
  assert.match(block.text, /2000: function hello/)
  assert.match(block.text, /entries omitted/)
})

test('nested reads honor the mounted definition and complete the host pipeline even on denial', async () => {
  const calls = []
  const definition = { name: 'read', description: 'read', parameters: {}, output: { render: () => [{type:'text',text:'visible'}] } }
  const controller = new AbortController()
  const exec = { agent: { session: {} }, signal: controller.signal, parent: { token: Symbol() }, toolStep: {}, callId:'outer', rootCallId:'root',
    deferContext: ctx => calls.push(ctx), concludeTurn: () => calls.push('stop') }
  let mode
  const root = {
    binding: name => name === 'read' && mode !== 'missing' ? definition : undefined,
    pipeline: {
      async prepare(args) {
        assert.equal(args.name, 'read')
        assert.equal(args.schema.name, 'read')
        assert.equal(args.rootCallId, exec.rootCallId)
        assert.equal(args.agent, exec.agent)
        assert.equal(args.toolStep, exec.toolStep)
        assert.equal(args.parent, exec.parent)
        calls.push('prepare')
        return { exec: { ...args, definition }, kind: mode === 'denied' ? 'post-result' : 'dispatch' }
      },
      async dispatch(child) {
        assert.ok(isInternal(child))
        calls.push('dispatch')
      },
      async complete() {
        calls.push('complete')
        if (mode === 'denied') return { isError: true, error: { message: 'denied' } }
        if (mode === 'stop') return { concludesTurn: true, additionalContexts: ['forwarded'] }
        if (mode === 'abort') controller.abort(new Error('cancelled'))
        return { value: page(), content: mode === 'filtered' ? [] : definition.output.render() }
      },
    },
  }
  const tool = toolsFixture(root).outline
  const execute = () => tool.execute({ file_path: 'x' }, exec)
  mode = 'denied'
  await assert.rejects(execute(), /denied/)
  assert.deepEqual(calls, ['prepare','complete'])
  mode = 'filtered'
  await assert.rejects(execute(), /filtered/)
  mode = 'missing'
  await assert.rejects(execute(), /Unavailable/)
  mode = 'stop'
  await assert.rejects(execute(), /ended the turn/)
  assert.deepEqual(calls.slice(-5), ['prepare','dispatch','complete','forwarded','stop'])
  mode = 'abort'
  await assert.rejects(execute(), /cancelled/)
})

test('literal edits share a fresh plan only within the agent and revalidate before reuse', async () => {
  const edits = [{ path: 'a', from: 'old', to: '$&' }]
  let text = 'old'
  const call = Object.assign(async () => ({ path: 'a', totalLines: 1, lines: [{ number: 1, text }] }), { agent: {} })
  const preview = await change({ edits }, call)
  preview.changes.length = 0
  const again = await change({ edits }, call)
  assert.equal(again.reused, true)
  assert.equal(again.changes.length, 1)
  call.agent = {}
  assert.equal((await change({ edits }, call)).reused, undefined)
  text = 'new old'
  assert.equal((await change({ edits }, call)).reused, undefined)
  text = 'none'
  for (let i = 0; i < 2; i++) await assert.rejects(change({ edits }, call), /Too few/)
  text = 'old old'
  await assert.rejects(change({ edits }, call), /Too many/)
  await assert.rejects(change({ edits: [{ ...edits[0], to: 'a\nb' }] }, call), /Invalid/)
  assert.equal(toolsFixture().change.isConcurrencySafe(), false)
})

test('change verifies the batch before running one test and preserves verified edits on test failure', async () => {
  const edits = [{ path: 'a', from: 'x', to: '$&', count: 2 }, { path: 'b', from: 'y', to: 'z' }]
  for (const mode of ['ok', 'blocked', 'failed', 'signal', 'mismatch', 'missing']) {
    let writes = 0
    let tests = 0
    const call = async (name, args) => {
      if (name === 'read') {
        const path = args.file_path
        const text = path === 'a' ? (writes ? '$&$&' : 'xx') : (writes && mode !== 'mismatch' ? 'z' : 'y')
        return { path, totalLines: 1, lines: [{ number: 1, text }] }
      }
      if (name === 'apply_patch') {
        writes++
        assert.match(args.input, /\+\$&\$&/)
        return { phase: 'commit', cancelled: false, operations: edits.map(() => ({ kind: 'update', status: 'completed' })) }
      }
      assert.equal(name, 'pwsh')
      assert.equal(args.command, 'node check.js')
      tests++
      if (mode === 'blocked') throw new Error('denied')
      return { exitCode: mode === 'failed' ? 1 : 0, signal: mode === 'signal' ? 'SIGTERM' : null }
    }
    call.available = () => mode !== 'missing'
    const run = change({ edits, apply: true, test: 'node check.js' }, call)
    if (mode === 'mismatch' || mode === 'missing') {
      await assert.rejects(run, /Text mismatch|unavailable/)
      assert.equal(tests, 0)
    } else {
      const result = await run
      assert.equal(result.checked, 2)
      assert.equal(result.status, mode === 'ok' ? 'passed' : mode === 'blocked' ? 'test_error' : 'test_failed')
      assert.equal(tests, 1)
    }
    assert.equal(writes, mode === 'missing' ? 0 : 1)
  }
})

test('receipt separates verified scope from test status and includes the requested command', () => {
  const { change, rename } = toolsFixture()
  const verified = { status: 'verified', total: 4, checked: 3, changes: [{ path: 'demo', numbers: [1,2] }] }
  const text = rename.output.render({}, { ...verified, remaining: 0 })[0].text
  assert.match(text, /3 candidate files before tests.*remaining there: 0.*No test run/)
  assert.match(text, /Replacements: 4. Changed files: 1/)
  const failed = change.output.render({ test: 'node check.js' }, {
    ...verified, status: 'test_failed', testResult: { exit: '1', output: 'expected 42' },
  })[0].text
  assert.match(failed, /test_failed .*exit 1.*node check.js[\s\S]*expected 42/)
  assert.doesNotMatch(failed, /remaining|passed/)
})
