import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { guidance } from '../src/guidance.js'

function meteredFiles(files) {
  let counters
  const methods = {
    async stat(target, signal) {
      const info = await files.stat(target, signal)
      if (counters && basename(target.displayPath) === 'long.txt') {
        if (++counters.stats === 2) counters.ready.resolve()
        await counters.ready.promise
      }
      return info
    },
    async readText(target, signal) {
      if (counters && basename(target.displayPath) === 'long.txt') {
        counters.reads++
        await setImmediate()
      }
      return files.readText(target, signal)
    },
  }
  return {
    service: new Proxy(methods, {
      get(target, key) {
        if (Object.hasOwn(target, key)) return target[key]
        if (typeof key !== 'string') return undefined
        const value = files[key]
        return typeof value === 'function' ? value.bind(files) : value
      },
    }),
    async count(action) {
      counters = { stats: 0, reads: 0, ready: Promise.withResolvers() }
      const timeout = setTimeout(() => counters.ready.reject(new Error(`Expected two concurrent stat calls, got ${counters.stats}`)), 5000)
      try {
        await Promise.all([action(), counters.ready.promise])
        return { stats: counters.stats, reads: counters.reads }
      } finally {
        clearTimeout(timeout)
        counters = undefined
      }
    },
  }
}

async function boot(ctx, load, workspace, pluginUrl, config) {
  ctx.provide('agents', {})
  ctx.provide('sessionProjections', {
    async register(definition) {
      return {
        stateOf(session) {
          return session.events.reduce((state, event) => definition.apply(state, event), definition.init(session.header))
        },
      }
    },
  })
  let meter
  for (const [name, config] of [
    ['cordis-plugin-loader'], ['dsh-system-prompt'], ['dsh-tools'],
    ['dsh-sandbox-policy', { mode: 'workspace-write', workspaceRoot: workspace }],
    ['dsh-fs-sandbox'], ['dsh-working-directory'], ['dsh-fs-observation-policy'],
    ['dsh-subprocess-local'], ['dsh-sandbox-local'], ['dsh-shell-env'], ['dsh-ptc-runtime-node'],
    ['dsh-agent-preset-registry', { default: 'ptc' }],
  ]) {
    const service = await load(name)
    const owner = name === 'dsh-fs-sandbox' ? ctx.isolate('fs') : ctx
    await owner.plugin(service.default ?? service, config ?? {})
    if (owner !== ctx) {
      meter = meteredFiles(owner.get('fs'))
      ctx.provide('fs', meter.service)
    }
  }
  ctx.loader.builtins.group = (await load('cordis-plugin-loader')).Group
  function preset(id, registry) {
    const plugins = [
      { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: config ? { readStreamMinSize: 64000 } : {} },
      { id: 'tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: true } },
      { id: 'tool-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } },
      { id: 'registry', name: `@deepseek-ai/dsh-tool-registry-${registry}` },
    ]
    return { id: `preset-${id}`, name: '@deepseek-ai/dsh-agent-preset', config: { id, plugins } }
  }
  await ctx.loader.root.update([
    preset('ptc', 'ptc'), preset('standard', 'native'), { id: 'dsh-infocus', name: pluginUrl, config },
  ])
  await ctx.loader.await()
  assert.equal(ctx.agentPresets.defaultId, 'ptc')
  for (const id of ['standard', 'ptc', 'focus_ptc']) assert.deepEqual(await ctx.agentPresets.resolve(id), { id })
  return meter
}

async function verify(ctx, load, workspace, meter, config) {
  const { createScope } = await load('dsh-scope')
  const { ToolStep } = await load('dsh-tools/pipeline')
  function agent(mode = 'workspace-write') {
    const id = randomUUID()
    const dispatches = []
    const session = {
      id, header: { id, cwd: workspace }, events: [{ type: 'sandbox/mode', data: { mode } }],
      append(type, data) {
        if (type === 'tool/ptc-dispatch') dispatches.push(data)
      },
    }
    const subject = { id, session, dispatches }
    subject.ctx = createScope(ctx, subject).ctx
    return subject
  }
  const parent = agent()
  const child = agent()
  const official = agent()
  const standard = agent()
  const locked = agent('read-only')
  await ctx.agentPresets.mount(parent.ctx, 'focus_ptc')
  assert.equal(ctx.agentPresets.composeFrom(child.ctx, parent.ctx), 'focus_ptc')
  await ctx.agentPresets.mount(official.ctx, 'ptc')
  await ctx.agentPresets.mount(standard.ctx, 'standard')
  await ctx.agentPresets.mount(locked.ctx, 'focus_ptc')
  const capture = scope => ToolStep.capture(ctx.tools, scope)
  const native = capture(standard).declarations.map(tool => tool.name)
  assert.ok(native.includes('read') && !native.includes('run_code') && !native.some(name => name.startsWith('focus_')))
  const previousPrompts = new Map()
  for (let turn = 0; turn < 2; turn++) {
    let baseline
    let parentPrompt
    for (const scope of [official, parent, child]) {
      const toolStep = capture(scope)
      assert.deepEqual(toolStep.declarations.map(tool => tool.name).sort(), ['run_code'])
      const { sections } = await ctx.systemPrompt.assemble({ scope, toolStep })
      const sdk = sections.find(section => section.name === 'tools:sdk')?.text ?? ''
      for (const name of ['read', 'write', 'edit', 'apply_patch', 'grep', 'glob']) assert.match(sdk, new RegExp(`^  ${name}:`, 'm'))
      const prompt = sections.map(section => [section.name, section.text])
      assert.deepEqual(sections.filter(s => s.name.startsWith('infocus:')).map(s => s.name),
        scope === official ? [] : ['infocus:guidance'])
      const guidanceSections = sections.filter(section => section.name === 'infocus:guidance' && section.text.trim())
      assert.equal(guidanceSections.length, scope !== official ? 1 : 0)
      if (guidanceSections.length) assert.equal(guidanceSections[0].text, guidance)
      if (turn === 0) previousPrompts.set(scope, prompt)
      else assert.deepEqual(prompt, previousPrompts.get(scope))
      if (scope === parent) parentPrompt = prompt
      if (scope === child) assert.deepEqual(prompt, parentPrompt)
      const common = prompt.filter(([name]) => name !== 'infocus:guidance')
      baseline ??= common
      const compact = scope !== official && config?.compactTools !== false
      assert.equal(sdk.includes('Record and update a task list'), !compact)
      assert.ok(sdk.includes('The COMPLETE task list'))
      const withoutNotes = rows => rows.map(([key, text]) => [key, key === 'tools:sdk' ? text.replace(/^  \/\*\* .* \*\/\n/gm, '') : text])
      if (compact) assert.deepEqual(withoutNotes(common), withoutNotes(baseline))
      else assert.deepEqual(common, baseline)
    }
  }
  const noProgram = { agent: parent, declarations: [] }
  const { sections } = await ctx.systemPrompt.assemble({ scope: parent, toolStep: noProgram })
  assert.ok(!sections.some(section => section.name === 'infocus:guidance' && section.text))

  async function execute(subject, name, args) {
    const execution = await ctx.tools.execute({
      agent: subject, toolStep: capture(subject), signal: AbortSignal.timeout(15000),
      calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }],
    })
    return execution.results[0].result
  }

  async function run(subject, code, expectedError) {
    const result = await execute(subject, 'run_code', { description: 'Check filesystem behavior', code })
    const text = result.content.map(block => block.text).join('')
    if (expectedError) {
      const dispatch = subject.dispatches.at(-1)
      assert.ok(dispatch?.isError, text.slice(0, 600))
      assert.match(JSON.stringify(dispatch), expectedError)
    } else {
      assert.ok(!result.isError, text.slice(0, 600))
      assert.ok(!subject.dispatches.at(-1)?.isError, text.slice(0, 600))
    }
    return text
  }

  const rows = Array.from({ length: 500 }, (_, index) => `record-${index + 1} ${'details '.repeat(4)}end`)
  await writeFile(join(workspace, 'long.txt'), rows.join('\n'))
  await run(parent, `inspect(await tools.todo_write({todos:[{content:'Check files',status:'in_progress'}]}))`)
  for (const scope of [parent, child, official, parent]) {
    const { sections } = await ctx.systemPrompt.assemble({ scope, toolStep: capture(scope) })
    assert.deepEqual(sections.map(section => [section.name, section.text]), previousPrompts.get(scope))
  }
  const inspectAll = `const record = await tools.read({file_path:'long.txt'})
    inspect(record)
    inspect('selected', record.lines.length, record.lines[150].text)`
  const exact = `inspect(await tools.read({file_path:'long.txt',offset:151,limit:1}))`
  const concurrent = `const rows = await Promise.all([1,151].map(offset=>tools.read({file_path:'long.txt',offset,limit:1})))
    inspect(rows.map(row=>row.lines[0].text).join('|'))`
  const marker = /\[InFocus: .*omitted/
  const baseline = await run(official, exact)
  for (const scope of [official, parent, child, official]) {
    const text = await run(scope, inspectAll)
    if (scope === official) assert.doesNotMatch(text, marker)
    else assert.match(text, marker)
    assert.ok(text.includes(`selected 500 ${rows[150]}`))
    assert.equal(await run(scope, exact), baseline)
    const counts = await meter.count(async () => {
      const selected = await run(scope, concurrent)
      assert.ok(selected.includes(`${rows[0]}|${rows[150]}`), selected.slice(0, 500))
    })
    assert.deepEqual(counts, { stats: 2, reads: scope === official ? 2 : 1 })
  }

  const table = ['id,value', ...Array.from({ length: 8000 }, (_, i) => `${i + 1},${i + 1}`)]
  await writeFile(join(workspace, 'data.csv'), table.join('\r\n') + '\r\n')
  const readTable = `const r = await tools.read({file_path:'data.csv'})`
  const sum = `${readTable}; inspect('sum',r.lines.length,r.totalLines,r.lines.slice(1).reduce((s,l)=>s+Number(l.text.split(',')[1]),0))`
  assert.match(await run(official, sum), /sum 2000 8001 1999000/)
  assert.match(await run(parent, sum), /sum 8001 8001 32004000/)
  assert.match(await run(child, sum), /sum 8001 8001 32004000/)
  const page = `const r = await tools.read({file_path:'data.csv',offset:1}); inspect('page',r.lines.length,r.totalLines)`
  assert.equal(await run(parent, page), await run(official, page))
  const previewTable = await run(parent, `${readTable}; inspect(r)`)
  assert.match(previewTable, /8001: 8000,8000/)
  assert.ok(Buffer.byteLength(previewTable) < 4300)
  const echo = await run(parent, `${readTable}; inspect(r.lines.map(l=>l.text).join('\\n'))`)
  assert.match(echo, /file echo omitted/)
  assert.match(echo, /8000,8000/)
  assert.ok(Buffer.byteLength(echo) < 4300)
  const chinese = Array.from({ length: 1000 }, (_, i) => `${i + 1} ${'中文'.repeat(14)}`)
  await writeFile(join(workspace, 'bytes.txt'), chinese.join('\n'))
  const byteRead = `const r = await tools.read({file_path:'bytes.txt'}); inspect('bytes',r.lines.length,r.totalLines,r.lines.at(-1).number)`
  assert.doesNotMatch(await run(official, byteRead), /bytes 1000 1000 1000/)
  assert.match(await run(parent, byteRead), /bytes 1000 1000 1000/)
  if (config) {
    const stop = ctx.tools.guard(exec => exec.name === 'read' && exec.arguments.file_path === 'bytes.txt' &&
      exec.arguments.offset > 1 ? 'continuation denied' : undefined)
    try {
      await run(parent, byteRead, /continuation denied/)
    } finally {
      stop()
    }
  }
  await writeFile(join(workspace, 'wide.txt'), '界'.repeat(3000) + 'END\r\n')
  assert.match(await run(parent, `const r = await tools.read({file_path:'wide.txt'}); inspect('wide',r.lines[0].text.length,r.lines[0].text.slice(-3))`), /wide 3003 END/)
  await writeFile(join(workspace, 'over.txt'), 'x\n'.repeat(20001))
  await run(parent, `await tools.read({file_path:'over.txt'}); await tools.write({file_path:'wrong.txt',content:'partial'})`, /Incomplete read/)
  await assert.rejects(readFile(join(workspace, 'wrong.txt')), { code: 'ENOENT' })
  assert.match(await run(parent, `inspect(await tools.read({file_path:'over.txt',offset:20001,limit:1}))`), /20001: x/)
  console.log('Passed complete reads, pagination, previews, long lines and budget rejection.', config ? 'Streaming' : 'Whole text')

  const folder = join(workspace, 'examples')
  await mkdir(folder, { recursive: true })
  await Promise.all(Array.from({ length: 112 }, (_, index) => {
    const filename = `representative-example-with-long-filename-${index}.txt`
    return writeFile(join(folder, filename), 'tag one\ntag two\ntag three\n')
  }))
  for (const [code, expected, note] of [
    [`const result = await tools.glob({path:'examples',pattern:'*.txt'}); inspect(result); inspect('count',result.paths.length)`, 112, /Showing 100 of 112 paths/],
    [`const result = await tools.grep({path:'examples',pattern:'tag'}); inspect(result); inspect('count',result.matches.length)`, 336, /Found 250 of 336 matches/],
  ]) {
    const original = await run(official, code)
    const preview = await run(parent, code)
    assert.doesNotMatch(original, marker)
    assert.match(preview, marker)
    assert.ok(Buffer.byteLength(preview) < Buffer.byteLength(original))
    for (const text of [original, preview]) {
      assert.match(text, note)
      assert.match(text, /The complete result could not be saved/)
      assert.ok(text.includes(`count ${expected}`))
    }
  }

  for (const scope of [official, parent]) {
    const files = ['one', 'two'].map(label => `patch-${scope.id}-${label}.txt`)
    await Promise.all(files.map(file => writeFile(join(workspace, file), 'before\n')))
    const output = await run(scope, `const files = ${JSON.stringify(files)}
      const readFiles = () => Promise.all(files.map(file_path => tools.read({file_path})))
      const before = await readFiles()
      for (const file_path of files) await tools.edit({file_path, old_string:'before', new_string:'after'})
      const after = await readFiles()
      inspect([...before, ...after].map(record => record.lines[0].text).join('|'))`)
    assert.ok(output.includes('before|before|after|after'), output)
    assert.doesNotMatch(output, /\[InFocus: run /)
    for (const file of files) assert.equal(await readFile(join(workspace, file), 'utf8'), 'after\n')
  }

  const path = join(workspace, 'notes.txt')
  const readNotes = `inspect(await tools.read({file_path:'notes.txt'}))`
  const editNotes = `inspect(await tools.edit({file_path:'notes.txt',old_string:'before',new_string:'after'}))`
  await writeFile(path, 'before\n')
  await run(parent, editNotes, /NOT_OBSERVED|read .*first/i)
  assert.equal(await readFile(path, 'utf8'), 'before\n')
  await run(parent, readNotes)
  await run(parent, editNotes)
  assert.equal(await readFile(path, 'utf8'), 'after\n')
  await run(parent, `await tools.write({file_path:'notes.txt',content:'before again\\n'});${readNotes}`)
  assert.equal(await readFile(path, 'utf8'), 'before again\n')
  await writeFile(path, 'before external change\n')
  await run(parent, editNotes, /STALE|changed|modified|conflict/i)
  assert.equal(await readFile(path, 'utf8'), 'before external change\n')
  assert.match(await run(parent, readNotes), /before external change/)
  await run(locked, `inspect(await tools.write({file_path:'forbidden.txt',content:'blocked'}))`, /read-only|denied|sandbox|permission/i)
  await assert.rejects(readFile(join(workspace, 'forbidden.txt')), { code: 'ENOENT' })
  console.log('Passed static SDK and guidance checks, parent/child isolation, full values, 2-to-1 concurrent reads, search caps, fresh reads, write/edit, observation, stale and read-only guards.')
}

export async function verifyHost(project, pluginUrl) {
  assert.ok(project && isAbsolute(project), 'Usage: node integration/preset.js <absolute DSH dependency root>')
  const host = createRequire(join(project, 'package.json'))
  const load = name => import(pathToFileURL(host.resolve(`@deepseek-ai/${name}`)).href)
  const temporary = await realpath(tmpdir())
  const root = await mkdtemp(join(temporary, 'infocus-preset-'))
  const previous = process.env.DSH_HOME
  try {
    process.env.DSH_HOME = join(root, 'home')
    const workspace = join(root, 'workspace')
    await mkdir(process.env.DSH_HOME)
    await mkdir(workspace)
    const { Context } = await load('cordis')
    for (const config of [undefined, { compactTools: false }]) {
      const ctx = new Context()
      ctx.baseUrl = pathToFileURL(project + sep).href
      try {
        const meter = await boot(ctx, load, workspace, pluginUrl, config)
        await verify(ctx, load, workspace, meter, config)
      } finally {
        await ctx.fiber.dispose()
      }
    }
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    assert.equal(await realpath(root), root)
    assert.equal(dirname(root), temporary)
    assert.match(basename(root), /^infocus-preset-[a-z0-9]+$/i)
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await verifyHost(process.argv[2], new URL('../src/index.js', import.meta.url).href)
}
