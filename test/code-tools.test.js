import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, isInternal, originalLines } from '../src/code-tools.js'
import { readFiles, searchContext, batchRead, rename, change } from '../src/operations.js'

const planRename = (args, call) => rename({ ...args, include_patch: true }, call)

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
    assert.throws(() => toolsFixture().read_files.execute({paths: bad}, {}), /file paths/)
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
  const tool = toolsFixture().rename_identifier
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
        checked: mode === 'preview' ? 0 : 2, ...(mode === 'apply' ? { remaining: 0 } : {}), total: 2, changes: [{ path: 'a.js', numbers: [1], ...(mode === 'preview' ? { before: ['task(task)'] } : {}) }] })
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

test('context reads four windows concurrently in order and drains a failed group', async () => {
  const matches = Array.from('abcdef', path => match(path, 2))
  for (const fail of [false, true]) {
    let active = 0, peak = 0, reads = 0
    const result = searchContext({ pattern: 'target' }, async (tool, args) => {
      if (tool === 'grep') return { matches }
      peak = Math.max(peak, ++active)
      reads++
      if (args.file_path === 'b') await Promise.resolve()
      else await new Promise(resolve => setImmediate(resolve))
      active--
      if (fail && args.file_path === 'b') throw new Error('denied')
      return page(args.offset, args.limit)
    })
    if (fail) await assert.rejects(result, /denied/)
    else assert.equal((await result).windows.map(w => w.path).join(''), 'abcdef')
    assert.equal(peak, 4)
    assert.equal(active, 0)
    assert.equal(reads, fail ? 4 : 6)
  }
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
  for (const args of [{ before: 1.5 }, { after: '11' }, { max_matches: NaN }, { max_matches: 0.5 }]) {
    await assert.rejects(searchContext(args, () => assert.fail('no calls expected')), /integer context ranges/)
  }
  const bounded = []
  const clamped = await searchContext({ pattern: 'target', before: 6, after: 12, max_matches: 20 }, async (tool, args) => {
    bounded.push([tool, args])
    return tool === 'grep' ? { matches: [match('f', 2)] } : page(args.offset, args.limit)
  })
  assert.deepEqual(bounded, [['grep', { pattern: 'target' }], ['read', { file_path: 'f', offset: 1, limit: 12 }]])
  assert.equal(clamped.windows[0].lines.length, source.length)
  const [notice] = toolsFixture().grep_context.output.render(
    { pattern: 'target', before: 6, after: 12, max_matches: 20 }, clamped)
  assert.match(notice.text, /ranges clamped to 0–10 lines before\/after and 1–12 matches/)
  assert.equal(toolsFixture().grep_context.output.render(
    { pattern: 'target', before: 0, after: 10, max_matches: 12 }, clamped)[0].text.includes('ranges clamped'), false)
  const tools = toolsFixture()
  assert.throws(() => tools.grep_context.execute({ pattern: 'x', max_matches: 1.5 }, {}), /Invalid/)
  assert.throws(() => tools.grep_context.execute({ pattern: 'x', extra: 1 }, {}), /Invalid/)
  assert.throws(() => tools.read_files.execute({ paths: ['x'], outline: true }, { host: {} }), /local PTC/)
  assert.deepEqual(Object.keys(toolsFixture(null, false)), ['read_files', 'rename_identifier', 'replace_many'])
})

test('batch previews spend leftover space on larger files instead of rereading small ones', () => {
  const { read_files: tool } = toolsFixture()
  const small = Array.from({ length: 6 }, (_, file) => {
    const lines = Array.from({ length: 8 }, (_, row) => `small-${file}-row-${row} ` + 'x'.repeat(8))
    return { path: `small-${file}.txt`, text: lines.join('\n'), lines }
  })
  const large = Array.from({ length: 2 }, (_, file) => {
    const lines = Array.from({ length: 100 }, (_, row) => `large-${file}-row-${row} ` + 'y'.repeat(12))
    return { path: `large-${file}.txt`, text: lines.join('\n'), lines }
  })
  const [block] = tool.output.render({}, [...small, ...large].map(({ path, lines }) => ({ path, lines })))
  assert.ok(Buffer.byteLength(block.text) <= 4000)
  assert.ok(block.text.isWellFormed())
  assert.deepEqual([...block.text.matchAll(/^\d+ lines · (.+)$/gm)].map(match => match[1]),
    [...small, ...large].map(file => file.path))
  for (const file of small) {
    assert.ok(block.text.includes(`${file.lines.length} lines · ${file.path}\n${file.text}`))
    assert.ok(!block.text.includes(`${file.path} [InFocus`))
  }
  for (const file of large) {
    const start = block.text.indexOf(`${file.lines.length} lines · ${file.path}\n`)
    const end = block.text.indexOf(' [InFocus: preview omitted]', start)
    assert.ok(start >= 0 && end > start)
    assert.ok(block.text.slice(start, end).includes(file.lines[0]))
  }
  assert.equal((block.text.match(/\[InFocus: preview omitted\]/g) ?? []).length, large.length)
  const complete = small.map(({ path, lines }) => ({ path, lines }))
  assert.equal(tool.output.render({}, complete)[0].text,
    small.map(file => `${file.lines.length} lines · ${file.path}\n${file.text}`).join('\n'))
})

test('long context rendering spends its budget on hits before neighbors', () => {
  const { grep_context: tool } = toolsFixture()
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
  const read = async (_, {file_path}) => ({ path: file_path, lines, totalLines: lines.length })
  const paths = ['x', 'y', 'x']
  const full = await readFiles({ paths }, read)
  assert.ok(Array.isArray(full))
  const [first, second] = full
  assert.equal(first.outline, false)
  assert.equal(second.path, 'y')
  assert.deepEqual(full.map(f => f.path), ['x','y'])
  const result = await readFiles({ paths, outline: true }, read)
  assert.equal(result[0].outline, true)
  assert.deepEqual(full[0].lines, lines)
  assert.deepEqual(result[1].lines.map(l => l.number), [1,2,4,5,6,7,8,9])
  assert.equal(result[0].totalLines, 9)
  await assert.rejects(readFiles({ paths, outline: true }, async () => page(1,1)), /Incomplete/)
  const entries = Array.from({ length: 2000 }, (_, i) => ({ number: i+1, text: 'function hello() {' }))
  const [block] = toolsFixture().read_files.output.render({}, [{ outline: true, path: 'x', lines: entries, totalLines: entries.length }])
  assert.ok(Buffer.byteLength(block.text) <= 4096)
  assert.match(block.text, /2000: function hello/)
  assert.match(block.text, /entries omitted/)
})

test('mixed-size outline previews keep short files and sample both ends of long ones', () => {
  const files = ['a', 'tiny', 'b'].map((path, i) => {
    const lines = Array.from({ length: i === 1 ? 2 : 500 }, (_, k) =>
      ({ number: k + 1, text: 'function ' + path + k + '() {' }))
    return { path, totalLines: lines.length + 1, outline: true, lines }
  })
  const text = toolsFixture().read_files.output.render({}, files)[0].text
  assert.ok(Buffer.byteLength(text) <= 4000)
  assert.match(text, /1: function a0[\s\S]*500: function a499[\s\S]*entries omitted/)
  assert.match(text, /1: function tiny0[\s\S]*2: function tiny1/)
  assert.match(text, /1: function b0[\s\S]*500: function b499[\s\S]*entries omitted/)
  assert.equal(files[0].lines.length, 500)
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
  const tool = toolsFixture(root).read_files
  const execute = () => tool.execute({ paths: ['x'], outline: true }, exec)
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
  assert.equal(toolsFixture().replace_many.isConcurrencySafe(), false)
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
  const { replace_many: change, rename_identifier: rename } = toolsFixture()
  const verified = { status: 'verified', total: 4, checked: 3, changes: [{ path: 'demo', numbers: [1,2] }] }
  const text = rename.output.render({}, { ...verified, remaining: 0 })[0].text
  assert.match(text, /3 candidate files before tests.*remaining there: 0.*No test run/)
  assert.match(text, /Replacements: 4. Changed files: 1/)
  const failed = change.output.render({ test: 'node check.js' }, {
    ...verified, status: 'test_failed', testResult: { exit: '1', output: 'expected 42' },
  })[0].text
  assert.match(failed, /test_failed .*exit 1.*node check.js[\s\S]*expected 42/)
  assert.doesNotMatch(failed, /remaining|passed/)
  const passed = change.output.render({ test: 'node check.js' }, {
    ...verified, status: 'passed', testResult: { exit: '0', output: 'ok' },
  })[0].text
  assert.match(passed, /Covers this command only/)
  assert.doesNotMatch(passed, /Verification complete|Do not rerun/)
})

test('four direct bindings, scoped by the host capabilities, with one numbered read shape', () => {
  const all = toolsFixture()
  assert.deepEqual(Object.keys(all), ['read_files','grep_context','rename_identifier','replace_many'])
  assert.equal(all.read_files.isConcurrencySafe(), true)
  assert.equal(all.grep_context.isConcurrencySafe(), true)
  assert.throws(() => all.read_files.execute({ paths: ['src'], strings: true }, {}), /Invalid/)
  assert.throws(() => all.read_files.execute({ paths: ['src'], outline: 'false' }, {}), /Invalid/)
  const names = []
  apply({ tools: { register: tool => names.push(tool.name) } }, { search: false, patch: false })
  assert.deepEqual(names, ['read_files'])
})

test('patch details require explicit preview and cannot be combined with writes', async () => {
  const read = async name => {
    assert.equal(name, 'read')
    return page()
  }
  for (const [run, args] of [
    [rename, { paths: ['f'], from: 'target', to: 'sample' }],
    [change, { edits: [{ path: 'f', from: 'target', to: 'sample', count: 3 }] }],
  ]) {
    const preview = await run({ ...args, test: 'must not run' }, read)
    assert.equal(preview.status, 'preview')
    assert.ok(!Object.hasOwn(preview, 'input'))
    const details = await run({ ...args, include_patch: true, test: 'must not run' }, read)
    assert.match(details.input, /\+sample two/)
    assert.equal(details.total, 3)
    const rendered = toolsFixture().rename_identifier.output.render({}, details)[0].text
    assert.match(rendered, /Patch available in \.input/)
    assert.doesNotMatch(rendered, /Begin Patch/)
    await assert.rejects(run({ ...args, include_patch: true, apply: true }, read), /preview only/)
  }
})

test('small previews return numbered original lines from the same read without changing cached plans', async () => {
  const source = {
    'a.js': ['const item = 1', '  // item', 'const itemLegacy = 2', 'item + item'],
    'b.js': ['plain', '  const text = "item"'],
  }
  const reads = []
  const call = Object.assign(async (name, { file_path: path }) => {
    assert.equal(name, 'read')
    reads.push(path)
    return { path, totalLines: source[path].length, lines: source[path].map((text, i) => ({ number: i + 1, text })) }
  }, { agent: {} })
  const args = { paths: Object.keys(source), from: 'item', to: 'entry', test: 'must not run' }
  const a = await rename(args, call)
  assert.equal(a.total, 5)
  assert.deepEqual(a.changes, [
    { path: 'a.js', numbers: [1, 2, 4], before: [source['a.js'][0], source['a.js'][1], source['a.js'][3]] },
    { path: 'b.js', numbers: [2], before: [source['b.js'][1]] },
  ])
  const render = value => toolsFixture().rename_identifier.output.render(args, value)[0].text
  assert.match(render(a), /Original lines:\na\.js\n1: const item = 1\n2:   \/\/ item\n4: item \+ item\nb\.js\n2:   const text = "item"$/)
  assert.deepEqual(reads, args.paths)
  a.changes[0].before[0] = 'altered by caller'
  const b = await rename(args, call)
  assert.equal(b.reused, true)
  assert.equal(b.changes[0].before[0], 'const item = 1')
  const detail = await rename({ ...args, include_patch: true }, call)
  assert.equal(detail.reused, true)
  assert.ok(detail.input.includes('+entry + entry'))
  assert.ok(detail.changes.every(c => !Object.hasOwn(c, 'before')))
  assert.doesNotMatch(render(detail), /Original lines|altered by caller/)
  source['b.js'][1] = 'item // ' + '界'.repeat(500)
  const large = await rename(args, call)
  assert.ok(large.changes.every(c => !Object.hasOwn(c, 'before')))
  assert.doesNotMatch(render(large), /Original lines|const item|界/)
  assert.match(render(large), /a\.js: 1, 2, 4\nb\.js: 2/)
})

test('literal failures identify the precise ordered edit and never expose the matched source or write', async () => {
  const read = async (name, { file_path: path }) => {
    assert.equal(name, 'read')
    return { path, totalLines: 1, lines: [{ number: 1, text: 'private original + original + original' }] }
  }
  const item = { path: 'b.txt', from: 'original', to: 'changed', count: 3 }
  const first = { ...item, path: 'a.txt' }
  for (const [edits, reason] of [
    [[first, { ...item, count: 4 }], /Too few matches for edit 2 in b\.txt\. Expected 4, found 3\./],
    [[first, { ...item, count: 1 }], /Too many matches for edit 2 in b\.txt\. Expected 1, found at least 2\./],
    [[item, item], /Too few matches for edit 2 in b\.txt\. Expected 3, found 0\./],
  ]) {
    await assert.rejects(change({ edits, apply: true, test: 'must not run' }, read), error => {
      assert.match(error.message, reason)
      assert.match(error.message, /No files changed/)
      assert.doesNotMatch(error.message, /private|original/)
      return true
    })
  }
  const chain = await change({ edits: [item, { ...item, from: 'changed', to: 'again' }] }, read)
  assert.equal(chain.total, 6)
  assert.deepEqual(chain.changes[0].before, ['private original + original + original'])
})

test('default previews attach original lines to the exact host display while preserving the previous program schema', async () => {
  const definition = { name:'read', parameters:{}, description:'read',
    output: { render: () => [{ type:'text', text:'accepted' }] } }
  const root = {
    binding: name => name === 'read' ? definition : undefined,
    pipeline: {
      prepare: args => ({ kind:'dispatch', exec:{ ...args, definition } }),
      dispatch: () => ({}),
      complete: () => ({ value:page(), content:definition.output.render() }),
    },
  }
  for (const sdkHints of [false,true]) {
    const all = {}
    apply({ tools:{ register(tool) { all[tool.name] = tool }, selectRoot: () => root } }, { search:true, sdkHints })
    for (const [name,args] of [
      ['replace_many',{ edits:[{ path:'f', from:'two', to:'updated' }] }],
      ['rename_identifier',{ paths:['f'], from:'two', to:'updated' }],
    ]) {
      const binding = all[name]
      const fields = binding.output.schema.properties.changes.items.properties
      assert.equal(Object.hasOwn(fields,'before'),sdkHints)
      const controller = new AbortController()
      const exec = { agent:{ session:{} }, parent:{ token:Symbol() }, signal:controller.signal, toolStep:{},
        callId:'preview', rootCallId:'root' }
      const value = await binding.execute(args,exec)
      const content = binding.output.render(args,value)
      const view = { value:structuredClone(value), content }
      assert.equal(value.status,'preview')
      assert.equal(Object.hasOwn(value.changes[0],'before'),sdkHints)
      assert.equal(originalLines({ ...exec },view),undefined)
      const shown = originalLines(exec,view) ?? content
      assert.match(shown[0].text,/Original lines:\nf\n2: target two/)
      assert.equal(originalLines(exec,view),undefined)
      if (sdkHints) assert.deepEqual(value.changes[0].before,['target two'])
      else {
        assert.doesNotMatch(JSON.stringify(value),/target two/)
        assert.doesNotMatch(content[0].text,/Original lines|target two/)
        for (const kind of ['filtered','changed','error','remote','metadata']) {
          const next = { ...exec, agent:{ session:{} } }
          const current = await binding.execute(args,next)
          const sample = { value:current, content:binding.output.render(args,current) }
          if (kind === 'changed') current.changes[0].numbers[0] = 7
          if (kind === 'filtered') sample.content[0].text = 'filtered'
          if (kind === 'metadata') sample.content[0].hidden = true
          if (kind === 'error') sample.isError = true
          if (kind === 'remote') next.host = 'remote'
          assert.equal(originalLines(next,sample),undefined)
          assert.equal(originalLines(next,view),undefined)
        }
      }
    }
  }
})

test('one-line contexts associate immediate neighbors with the exact hit, including file boundaries', async () => {
  const data = ['hit-1', '', 'hit-2', '  tail ', 'hit-3']
  const hits = [1,3,5].map(n => ({ path: 'f', lineNumber:n, line:data[n-1] }))
  const args = { pattern:'hit', before:1, after:1 }
  const result = await searchContext(args, async (name, q) => {
    if (name === 'grep') return { matches:hits }
    return { path:'f', totalLines:5, offset:q.offset,
      lines:data.map((text,i) => ({ number:i+1, text })) }
  })
  const original = structuredClone(result)
  const render = (value, settings = args) => toolsFixture().grep_context.output.render(settings, value)[0].text
  const full = render(result)
  assert.match(full, /All 3 returned hits checked/)
  assert.ok(full.includes('>1: hit-1\n  prev: [start of file]\n  next 2: \n'))
  assert.ok(full.includes('>3: hit-2\n  prev 2: \n  next 4:   tail \n'))
  assert.ok(full.endsWith('>5: hit-3\n  prev 4:   tail \n  next: [end of file]'))
  assert.deepEqual(result, original)
  for (const value of [{ ...result, incomplete:'partial' }, { ...result, total:7 }]) {
    assert.doesNotMatch(render(value), /returned hits checked/)
  }
  assert.match(render({ ...result, incomplete:'partial' }), /Incomplete search/)
  assert.doesNotMatch(render(result, { ...args, max_matches: 200 }), /returned hits checked/)
  const oversized = structuredClone(result)
  oversized.windows[0].lines[1] = '字'.repeat(970)
  assert.doesNotMatch(render(oversized), /returned hits checked/)
  assert.ok(Buffer.byteLength(render(oversized)) <= 4096)
  const tools = {}
  apply({ tools:{ register(t){ tools[t.name] = t } } }, { search:true, outputDenoise:false })
  assert.doesNotMatch(tools.grep_context.output.render(args, result)[0].text, /returned hits checked/)
})

async function verifiedDisplay(name, { sdkHints = false, outputDenoise = true, test = true,
  exitCode = 0, long = false, wrong = false } = {}) {
  const source = ['first untouched', 'key = old' + (long ? ' '.repeat(1700) : ''), 'other']
  const calls = []
  const definitions = Object.fromEntries(['read', 'apply_patch', 'pwsh'].map(name =>
    [name, { name, parameters:{}, description:name, output:{ render:() => [{ type:'text', text:'accepted' }] } }]))
  const root = {
    binding:name => definitions[name],
    pipeline:{
      prepare:args => ({ kind:'dispatch', exec:{ ...args, definition:definitions[args.name] } }),
      dispatch:() => ({}),
      complete:({ name }) => {
        calls.push(name)
        let value
        if (name === 'read') value = { path:'f', totalLines:3, offset:1,
          lines:source.map((text, i) => ({ number:i+1, text })) }
        if (name === 'apply_patch') {
          source[1] = source[1].replace('old', wrong ? 'wrong' : 'updated')
          value = { phase:'commit', cancelled:false, operations:[{ kind:'update', path:'f', status:'completed' }] }
        }
        if (name === 'pwsh') {
          // A test is allowed to change the files after the readback.
          source[1] = 'written by test'
          value = { kind:'foreground', exitCode, signal:null, timedOut:false, aborted:false,
            stdout:{ text:'CHECKED', truncated:false }, stderr:{ text:'', truncated:false } }
        }
        return { value, content:definitions[name].output.render() }
      },
    },
  }
  const tools = {}
  apply({ tools:{ register(t){tools[t.name] = t}, selectRoot:() => root } }, { search:true, sdkHints, outputDenoise })
  const config = name === 'rename_identifier' ? { paths:['f'], from:'old', to:'updated' }
    : { edits:[{ path:'f', from:'old', to:'updated' }] }
  const args = { ...config, apply:true, ...(test && { test:'node check.cjs' }) }
  const exec = { agent:{ session:{} }, parent:{ token:Symbol() }, signal:new AbortController().signal,
    name, arguments:args, toolStep:{}, callId:'apply', rootCallId:'root' }
  const tool = tools[name]
  const value = await tool.execute(args,exec)
  const content = tool.output.render(args,value)
  return { value, content, exec, calls }
}

test('verified receipts expose a complete numbered readback without an extra call or a new return field', async () => {
  for (const name of ['rename_identifier','replace_many']) for (const sdkHints of [false,true]) {
    for (const test of [false,true]) {
      const { value, content, exec, calls } = await verifiedDisplay(name, { sdkHints, test })
      assert.deepEqual(calls, ['read','apply_patch','read',...(test ? ['pwsh'] : [])])
      assert.deepEqual(value.changes, [{ path:'f', numbers:[2] }])
      const rendered = originalLines(exec,{ value:structuredClone(value), content })[0].text
      assert.match(rendered, /all changed lines below, other text lines unchanged\.\nf\n2: key = updated/)
      assert.doesNotMatch(rendered, /first untouched|written by test/)
      if (test) {
        assert.match(rendered, /passed \(exit 0\).*node check.cjs/)
        assert.match(rendered, /CHECKED[\s\S]*Readback before test/)
      } else assert.match(rendered, /No test run/)
      assert.equal(originalLines(exec,{ value, content }), undefined)
    }
  }
})

test('readback details are all-or-nothing and cannot supersede host decisions or test failures', async () => {
  const run = options => verifiedDisplay('replace_many', options)
  for (const options of [{ outputDenoise:false }, { long:true }, { exitCode:1 }]) {
    const { value, content, exec } = await run(options)
    assert.equal(originalLines(exec,{ value, content }), undefined)
    if (options.exitCode) assert.match(content[0].text, /test_failed.*exit 1/)
  }
  for (const kind of ['error','changed','filtered','remote','metadata']) {
    const { value, content, exec } = await run()
    const result = { value, content }
    if (kind === 'error') result.isError = true
    if (kind === 'filtered') content[0].text = 'filtered'
    if (kind === 'changed') value.changes[0].numbers[0]++
    if (kind === 'remote') exec.parent.host = 'remote'
    if (kind === 'metadata') content[0].private = true
    assert.equal(originalLines(exec,result), undefined)
  }
  await assert.rejects(run({ wrong:true }), /not verified.*Text mismatch/)
})
