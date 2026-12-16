import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { batchGuidance, guidance } from '../src/guidance.js'
import { verifyLoop } from './loop.js'
import { verifyShared } from './shared.js'

function meteredFiles(files) {
  let counters
  const methods = {
    async stat(target, signal) {
      const info = await files.stat(target, signal)
      if (counters && basename(target.displayPath) === 'long.txt') {
        if (++counters.stats === 2) counters.ready.resolve()
        if (counters.parallel) await counters.ready.promise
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
    async count(action, parallel = true) {
      counters = { parallel, stats: 0, reads: 0, ready: Promise.withResolvers() }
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

async function boot(ctx, load, workspace, pluginUrl, config, standardOnly = false) {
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
    ['dsh-subprocess-local'], ['dsh-sandbox-local'], ['dsh-shell-env'], ['dsh-pwsh-sandbox'],
    ['dsh-agent-preset-registry', { default: standardOnly ? 'standard' : 'ptc' }],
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
      { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh' },
      { id: 'tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: true } },
      { id: 'tool-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } },
      ...(standardOnly ? [] : [id === 'other-program'
        ? { id: 'presentation', name: '@deepseek-ai/dsh-agent-tool-presentation', config: { mode: registry } }
        : { id: 'registry', name: `@deepseek-ai/dsh-tool-registry-${registry}` }]),
    ]
    return { id: `preset-${id}`, name: '@deepseek-ai/dsh-agent-preset', config: { id, plugins } }
  }
  const base = standardOnly ? [
    { id: 'global-native', name: '@deepseek-ai/dsh-tool-registry-native' }, preset('standard', 'native'),
  ] : [
    { id: 'ptc-runtime', name: '@deepseek-ai/dsh-ptc-runtime-node' },
    preset('ptc', 'ptc'), preset('standard', 'native'),
    ...(config?.sharedOutput ? [preset('other-native', 'native'), preset('other-program', 'ptc')] : []),
  ]
  const configure = async options => {
    await ctx.loader.root.update(structuredClone(options === null ? base :
      [...base, { id: 'dsh-infocus', name: pluginUrl, config: options }]))
    await ctx.loader.await()
  }
  await configure(config)
  assert.equal(ctx.agentPresets.defaultId, standardOnly ? 'standard' : 'ptc')
  const ids = standardOnly ? ['standard'] : ['standard', 'ptc', 'focus_ptc']
  for (const id of ids) assert.deepEqual(await ctx.agentPresets.resolve(id), { id })
  return { ...meter, configure }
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
      if (guidanceSections.length) {
        const batch = config?.batchGuidance && config.compactTools !== false && config.codeTools !== false && !config.sdkHints
        assert.equal(guidanceSections[0].text, batch ? batchGuidance : guidance)
      }
      if (turn === 0) previousPrompts.set(scope, prompt)
      else assert.deepEqual(prompt, previousPrompts.get(scope))
      if (scope === parent) parentPrompt = prompt
      if (scope === child) assert.deepEqual(prompt, parentPrompt)
      for (const name of ['read_files', 'grep_context', 'rename_identifier', 'replace_many']) {
        assert.equal(sdk.split('  ' + name + ': ').length - 1, scope === official || config?.codeTools === false ? 0 : 2, name)
      }
      assert.doesNotMatch(sdk, /^  (?:outline|search_context|batch_read|plan_rename|rename|change):/m)
      const added = /^(?:  \/\*\* [^\n]* \*\/\n)?  (?:read_files|grep_context|rename_identifier|replace_many): (?:\{\n[\s\S]*?^  \}(?:\[\])?|\{[^\n]*\}(?:\[\])?|ToolOutputMap\["\w+"\]);\n/gm
      const common = prompt.filter(([name]) => name !== 'infocus:guidance')
        .map(([key, text]) => [key, key === 'tools:sdk' ? text.replace(added, '') : text])
      baseline ??= common
      const compact = scope !== official && config?.compactTools !== false
      assert.equal(sdk.includes('replace_many: ToolOutputMap["rename_identifier"]'), compact && config?.codeTools !== false)
      assert.equal(sdk.includes('before?: string[]'), compact && config?.sdkHints === true && config?.codeTools !== false)
      assert.doesNotMatch(sdk, /For (?:multiple files or outlines|surrounding lines|identifier text|counted literals) see /)
      assert.equal(sdk.includes('Record and update a task list'), !compact)
      assert.ok(sdk.includes('The COMPLETE task list'))
      const withoutNotes = rows => rows.map(([key, text]) => {
        if (key !== 'tools:sdk') return [key, text]
        const [args, output] = text.split('interface ToolOutputMap {')
        const fields = new Map(output.split(/\n(?=  \w+: |})/).map(field => {
          const split = field.indexOf(': ')
          return [field.slice(2, split), field.slice(split + 2)]
        }))
        const expanded = output.replace(/^  (\w+): ToolOutputMap\["(\w+)"\];$/gm,
          (_, name, source) => `  ${name}: ${fields.get(source)}`)
        return [key, args.replace(/^ +\/\*\* .* \*\/\n/gm, '') + 'interface ToolOutputMap {' + expanded]
      })
      if (compact) {
        const experimental = config?.sdkHints === true
        for (const note of ['One UTF-8 file or line range.', 'Check incomplete before concluding absence.',
          'Narrowest wider mode, one user-approved retry of the exact operation.', 'Use known paths directly.']) {
          assert.equal(sdk.includes(note), experimental, note)
        }
        assert.equal(sdk.includes('For an authorized exact change,'), experimental && config?.codeTools !== false)
        if (sdk.includes('  list_agents: Record<')) {
          assert.ok(sdk.includes(experimental ? 'Inspect the reachable tree' : 'List the reachable agent tree'))
        }
        assert.deepEqual(withoutNotes(common), withoutNotes(baseline))
      }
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

  const short = await run(parent, "const c=await tools.pwsh({description:'Print a short result',command:'Write-Output 42'});inspect(c);inspect('raw',c.kind,c.exitCode,c.stdout.text.trim())")
  assert.match(short, /raw foreground 0 42/)
  assert.equal(short.includes('[exit code: 0]'), config?.outputDenoise !== false)
  const rows = Array.from({ length: 500 }, (_, index) => `record-${index + 1} ${'details '.repeat(4)}end`)
  await writeFile(join(workspace, 'long.txt'), rows.join('\n'))
  if (config?.metrics) {
    const reports = []
    const off = ctx.on('infocus/metrics', report => { reports.push(report) })
    const paths = Array.from({ length: 12 }, (_, i) => 'parallel-' + i + '.txt')
    for (const file of paths) await writeFile(join(workspace, file), file)
    const before = parent.dispatches.length
    await run(parent, `const inputs=${JSON.stringify(paths)}
      await Promise.all([0,4,8].map(i=>tools.read_files({paths:inputs.slice(i,i+4)})))`)
    const report = reports.at(-1)
    assert.equal(parent.dispatches.length - before, 3)
    assert.deepEqual([report.total, report.internal, report.reads], [15,12,12])
    assert.ok(report.peakReads > 1 && report.peakReads <= 10)
    const batches = report.calls.filter(c => c.name === 'read_files')
    for (const batch of batches) assert.equal(report.calls.filter(c => c.parent === batch.id).length, 4)
    assert.doesNotMatch(JSON.stringify(report), /parallel-|long\.txt|record-/)
    console.log('Nested read accounting passed.', report.peakReads)
    off()
  }
  const source = ['// preamble', 'export class Example {', '  show() {', '    return "Needle"', '  }', '}', '// Needle', '// end']
  await writeFile(join(workspace,'compat.js'), 'function one() {\nfooLegacy\n}\n')
  const fix = "await tools.read({file_path:'compat.js'});await tools.apply_patch({input:'*** Begin Patch\\n*** Update File: compat.js\\n@@\\n-fooLegacy\\n+foo\\n}\\n*** End of Patch'})"
  await run(locked, fix, /denied|read-only|sandbox|permission/i)
  await run(parent, fix)
  assert.equal(await readFile(join(workspace,'compat.js'),'utf8'),'function one() {\nfoo\n}\n')
  assert.match(await run(parent, "const g=await tools.grep({path:'compat.js',pattern:'foo(?!Legacy|Async)'});inspect('found',g.matches.length)"),/found 1/)
  if (config?.codeTools !== false) {
    assert.match(await run(parent, "const [file]=await tools.read_files({paths:['compat.js']});inspect(file.lines.map(l=>l.text).join('|'))"),/foo\|/)
    const renameFiles = ['first.js', 'second.js']
    for (const path of renameFiles) await writeFile(join(workspace, path), 'const demo = demoLegacy()\nexport { demo }\n')
    const plan = "const paths=['first.js','second.js'];const p=await tools.rename_identifier({include_patch:true,paths,from:'demo',to:'renamed',expected_count:4});"
    assert.match(await run(parent, "const p=await tools.rename_identifier({include_patch:true,path:'.',include:'*.js',from:'demo',to:'renamed',expected_count:4});inspect('scoped',p.total,p.changes.length)"), /scoped 4 2/)
    await run(parent, plan + 'inspect(p)')
    assert.match(await readFile(join(workspace, 'first.js'), 'utf8'), /const demo =/)
    await run(locked, plan + 'await tools.apply_patch({input:p.input})', /denied|read-only|sandbox|permission/i)
    const changed = await run(parent, plan + "await tools.apply_patch({input:p.input}); const r=await tools.read_files({paths});inspect(r.map(f=>f.lines[1].text).join('|'))")
    assert.match(changed, /export \{ renamed \}\|export \{ renamed \}/)
    for (const path of renameFiles) assert.equal(await readFile(join(workspace, path), 'utf8'), 'const renamed = demoLegacy()\nexport { renamed }\n')
    const folderName = 'rename-scope'
    await mkdir(join(workspace, folderName), { recursive: true })
    for (const path of renameFiles) await writeFile(join(workspace, folderName, path), 'const active = activeLegacy()\n')
    const change = "inspect(await tools.rename_identifier({path:'rename-scope',from:'active',to:'current',apply:true,expected_count:2}))"
    const scope = await run(parent, "inspect(await tools.rename_identifier({paths:['rename-scope'],from:'active',to:'current'}))")
    assert.match(scope, /Preview only[\s\S]*Original lines:/)
    assert.equal(scope.match(/1: const active = activeLegacy\(\)/g)?.length, 2)
    await run(locked, change, /read-only|denied|sandbox|permission/i)
    const denyPatch = ctx.tools.guard(exec => exec.name === 'apply_patch' ? 'nested patch denied' : undefined)
    try {
      await run(parent, change, /nested patch denied/)
    } finally {
      denyPatch()
    }
    for (const path of renameFiles) assert.equal(await readFile(join(workspace, folderName, path), 'utf8'), 'const active = activeLegacy()\n')
    const renamed = await run(parent, change)
    assert.match(renamed, /Text verified in 2 candidate files/)
    assert.equal(renamed.match(/1: const current = activeLegacy\(\)/g)?.length ?? 0, config?.outputDenoise === false ? 0 : 2)
    for (const path of renameFiles) assert.equal(await readFile(join(workspace, folderName, path), 'utf8'), 'const current = activeLegacy()\n')
    const literal = "const edits=[{path:'rename-scope/first.js',from:'activeLegacy()',to:'42'}];"
    await run(parent, literal + "edits[0].count=2;await tools.replace_many({edits,apply:true})",
      /Too few matches for edit 1 in rename-scope\/first\.js\. Expected 2, found 1\. No files changed\./)
    assert.equal(await readFile(join(workspace, folderName, 'first.js'), 'utf8'), 'const current = activeLegacy()\n')
    assert.match(await run(parent, literal + "inspect(await tools.replace_many({edits}))"), /Preview only[\s\S]*1: const current = activeLegacy\(\)/)
    const verified = await run(parent, literal + "inspect(await tools.replace_many({edits,apply:true,test:'Write-Output 42'}))")
    assert.match(verified, /Reused plan[\s\S]*passed .*exit 0/)
    assert.equal(verified.includes('Readback before test:'), config?.outputDenoise !== false)
    if (config?.outputDenoise !== false) assert.match(verified, /1: const current = 42/)
    const around = await run(parent, "inspect(await tools.grep_context({pattern:'renamed',path:'first.js',before:1,after:1}))")
    assert.equal(around.includes('returned hits checked'), config?.outputDenoise !== false)
    if (config?.outputDenoise !== false) assert.match(around, />1: const renamed = demoLegacy\(\)[\s\S]*next 2: export \{ renamed \}/)
    assert.equal(await readFile(join(workspace, folderName, 'first.js'), 'utf8'), 'const current = 42\n')
    await writeFile(join(workspace, 'receipt.txt'), 'old')
    const receipt = await run(parent, "await tools.replace_many({edits:[{path:'receipt.txt',from:'old',to:'new'}],apply:true,test:'Write-Output verified42'})")
    assert.match(receipt, /verified42/)
    // Exercise a zero-exit shell with an explicit launch diagnostic in stderr.
    const diagnostic = "ResourceUnavailable: Program 'node.exe' failed to run: Access is denied."
    await writeFile(join(workspace, 'receipt-diagnostic.cjs'), 'console.error(' + JSON.stringify(diagnostic) + ')')
    const options = { edits: [{ path: 'receipt.txt', from: 'new', to: 'checked' }], apply: true, test: 'node receipt-diagnostic.cjs' }
    const uncertain = await run(parent, 'await tools.replace_many(' + JSON.stringify(options) + ');inspect("other")')
    assert.match(uncertain, /test_error \(exit 0\)[\s\S]*launch failure[\s\S]*\[stderr\][\s\S]*ResourceUnavailable:/)
    // DSH applies a line patch and may add the final newline. Verify the
    // edited row survived the test error without claiming byte preservation.
    assert.match(await readFile(join(workspace, 'receipt.txt'), 'utf8'), /^checked(?:\r?\n)?$/)
    const denyTest = ctx.tools.guard(exec => exec.name === 'pwsh' ? 'nested test denied' : undefined)
    try {
      assert.match(await run(parent, literal.replace('first.js', 'second.js') +
        "inspect(await tools.replace_many({edits,apply:true,test:'Write-Output 42'}))"), /test_error[\s\S]*nested test denied/)
    } finally {
      denyTest()
    }
    assert.equal(await readFile(join(workspace, folderName, 'second.js'), 'utf8'), 'const current = 42\n')
    await writeFile(join(workspace, 'example.ts'), source.join('\r\n'))
    const outline = await run(parent, "const r = await tools.read_files({paths:['example.ts'],outline:true}); inspect(r); inspect('positions',r[0].lines.map(l=>l.number).join(','))")
    assert.match(outline, /positions 2,3/)
    const search = "const r = await tools.grep_context({pattern:'Needle',path:'example.ts'}); inspect(r); inspect('selected',r.total,r.windows.length,r.windows[0].hits.join(','))"
    assert.match(await run(parent, search), /selected 2 1 4,7/)
    const guard = ctx.tools.guard(exec => exec.name === 'read' && exec.arguments.file_path.endsWith('example.ts') ? 'blocked nested read' : undefined)
    try {
      await run(parent, search, /blocked nested read/)
      await run(parent, "await tools.read_files({paths:['first.js','example.ts']})", /blocked nested read/)
      await run(parent, "await tools.read_files({paths:['example.ts'],outline:true})", /blocked nested read/)
    } finally {
      guard()
    }
  }
  if (config?.outputDenoise !== false) {
    const repeated = await run(parent, "const r=await tools.read({file_path:'long.txt'}); for (let i=0;i<8;i++) inspect(r); inspect('sum',r.lines.length)")
    assert.match(repeated, /7 repeated file preview omitted/)
    assert.match(repeated, /sum 500/)
    assert.ok(Buffer.byteLength(repeated) < 4300)
    const direct = await run(parent, "const r=await tools.read({file_path:'long.txt'}); inspect(r.lines); inspect(r.lines.map(l=>l.text).join('\\n')); inspect('sum',r.lines.length)")
    assert.match(direct, /lines array omitted/)
    assert.match(direct, /file echo omitted/)
    assert.match(direct, /sum 500/)
    assert.ok(Buffer.byteLength(direct) < 8300)
    const numbered = await run(parent, "const r=await tools.read({file_path:'long.txt'}); inspect(r.lines.map(l=>l.number+': '+l.text).join('\\n')); inspect('count',r.lines.length)")
    assert.match(numbered, /numbered file omitted[\s\S]*500: record-500[\s\S]*count 500/)
    const passes = await run(parent, `const r=await tools.pwsh({description:'Produce test records',command:'1..100 | ForEach-Object { "ok $_ - test" }; "result=42"'}); inspect(r.stdout.text)`)
    assert.match(passes, /98 ok rows omitted[\s\S]*result=42/)
    for (let i = 0; i < 8; i++) await writeFile(join(workspace, 'copy' + i + '.txt'), rows.join('\n'))
    const readBatch = config?.codeTools === false
      ? "Promise.all(paths.map(file_path=>tools.read({file_path})))"
      : "tools.read_files({paths})"
    const batch = await run(parent, "const paths=Array.from({length:8},(_,i)=>'copy'+i+'.txt');const b=await " +
      readBatch + ";for(const f of b) inspect('===== '+f.path+' =====\\n'+f.lines.map(l=>l.text).join('\\n'));inspect('total',b.reduce((n,f)=>n+f.lines.length,0))")
    assert.match(batch, /file echo omitted/)
    assert.match(batch, /total 4000/)
    assert.ok(Buffer.byteLength(batch) <= 12 * 1024 + 80)
    const joined = await run(parent, "for(let i=0;i<8;i++){const f=await tools.read({file_path:'copy'+i+'.txt'});inspect(f.path,f.lines.map(l=>l.text).join('\\n'))}")
    assert.match(joined, /file echo omitted/)
    assert.ok(Buffer.byteLength(joined) <= 12 * 1024 + 80)
    const receiptJson = await run(parent, "const r=await tools.read({file_path:'copy0.txt'});const p=await tools.apply_patch({input:'*** Begin Patch\\n*** Update File: copy0.txt\\n@@\\n-'+r.lines[10].text+'\\n+replacement\\n*** End Patch'});inspect(JSON.stringify(p,null,2))")
    assert.match(receiptJson, /textDelta/)
    assert.match(receiptJson, /replacement/)
    assert.ok(Buffer.byteLength(receiptJson) < 2048)
    const many = await run(parent, "for(let i=0;i<8;i++) inspect(await tools.read({file_path:'copy'+i+'.txt'}))")
    assert.ok(Buffer.byteLength(many) <= 12 * 1024 + 80)
    for (let i=0;i<8;i++) assert.ok(many.includes('copy'+i+'.txt'))
    console.log(config?.codeTools === false
      ? 'Passed native-only parallel reads, patch summaries, file echoes and program output budget.'
      : 'Passed outlines, merged search windows, nested read guards, file echoes and program output budget.')
  } else {
    const numbered = await run(parent, "const r=await tools.read({file_path:'long.txt'}); inspect(r.lines.map(l=>l.number+': '+l.text).join('\\n')); inspect('count',r.lines.length)")
    assert.ok(numbered.includes('250: '+rows[249]) && numbered.includes('count 500'))
    assert.doesNotMatch(numbered, /numbered file omitted/)
  }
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
    assert.deepEqual(counts, { stats: 2, reads: scope === official ? 2 : 0 })
  }

  const sequential = await meter.count(async () => {
    const second = config?.codeTools === false
      ? "const b=await tools.read({file_path:'long.txt',offset:51,limit:1}); inspect(b.lines[0].text)"
      : "const b=await tools.read_files({paths:['long.txt']}); inspect(b[0].lines[50].text)"
    const selected = await run(parent, "await tools.read({file_path:'long.txt',offset:1,limit:1}); " + second)
    assert.ok(selected.includes(rows[50]))
  }, false)
  assert.deepEqual(sequential, { stats: 2, reads: 0 })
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
  if (config?.outputDenoise !== false) {
    const echo = await run(parent, "const r=await tools.grep({path:'examples',pattern:'tag'}); inspect(r.matches); inspect('total',r.matches.length)")
    assert.match(echo, /of 336 rendered matches/)
    assert.match(echo, /total 336/)
    assert.ok(Buffer.byteLength(echo) < 4200)
  }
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
    const loop = new Context()
    loop.baseUrl = pathToFileURL(project + sep).href
    try {
      await verifyLoop(loop, load, workspace, pluginUrl)
    } finally {
      await loop.fiber.dispose()
    }
    for (const config of [undefined, { batchGuidance: true }, { sdkHints: true }, { compactTools: false }, { codeTools: false }, { codeTools: false, outputDenoise: false },
      { outputDenoise: false }, { metrics: true }]) {
      const ctx = new Context()
      ctx.baseUrl = pathToFileURL(project + sep).href
      try {
        const meter = await boot(ctx, load, workspace, pluginUrl, config)
        await verify(ctx, load, workspace, meter, config)
      } finally {
        await ctx.fiber.dispose()
      }
    }
    for (const standardOnly of [false, true]) {
      const ctx = new Context()
      ctx.baseUrl = pathToFileURL(project + sep).href
      try {
        const { configure } = await boot(ctx, load, workspace, pluginUrl, { sharedOutput: true }, standardOnly)
        await verifyShared(ctx, load, workspace, configure, standardOnly)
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
