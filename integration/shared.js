import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inspect as show } from 'node:util'
import { auditFiles } from './benchmark_evidence.mjs'
import { checkCommand, expectedMigration } from './benchmark_migration.mjs'

export async function verifyShared(ctx, load, workspace, configure, standardOnly) {
  const { createScope } = await load('dsh-scope')
  const { ToolStep } = await load('dsh-tools/pipeline')
  const mounts = ctx.agentPresets
  async function mount(preset, parent) {
    const id = randomUUID()
    const events = [{ type: 'sandbox/mode', data: { mode: 'workspace-write' } }]
    const session = { id, header: { id, cwd: workspace }, events, append(type, data) { events.push({ type, data }) } }
    const agent = { id, session }
    agent.ctx = createScope(ctx, agent).ctx
    if (parent) assert.equal(mounts.composeFrom(agent.ctx, parent.ctx), preset)
    else await mounts.mount(agent.ctx, preset)
    return agent
  }
  async function profile(scope) {
    const toolStep = ToolStep.capture(ctx.tools, scope)
    const { sections } = await ctx.systemPrompt.assemble({ scope, toolStep })
    return JSON.stringify([sections.map(s => [s.name, s.text]), toolStep.declarations])
  }
  async function execute(agent, name, args) {
    const batch = await ctx.tools.execute({ agent, toolStep: ToolStep.capture(ctx.tools, agent),
      signal: AbortSignal.timeout(15000),
      calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }] })
    const { result } = batch.results[0]
    assert.ok(!result.isError, result.content[0].text.slice(0, 500))
    return result
  }
  const log = { file_path: 'queue.log' }
  const command = { description: 'Verify the generated archive', command: 'node verify.cjs' }
  const program = (scope, code) => execute(scope, 'run_code', { description: 'Review archive evidence', code })
  const read = scope => execute(scope, 'read', log)
  const text = result => result.content[0].text
  const source = Array.from({ length: 320 }, (_, i) => 'export const sample' + i + ' = ' + i).join('\n')
  const repeat = Array.from({ length: 74 }, (_, i) => i === 28 ? 'retry other event' : 'retry processing in the same queue')
  // Separate fixtures use different field names and formats from the
  // live trials. No names or expected totals are passed to the plugin.
  const points = Array.from({ length: 184 }, (_, i) =>
    'TRACE meter=' + (i + 22) + ' port=' + String(i).padStart(3, '0') + ' mode=' + (i === 69 ? 'warm' : 'idle'))
  const changing = points.map((s,i) => s + ' time=' + (i * 19 % 29))
  const receiptScript = [
    "const items = Array.from({length:138}, (_,i)=>'ok '+(i+1101)+' - slot='+(i+70)+' lane='+(i===57?'B':'A'))",
    "for (const [i, line] of items.entries()) console.log(process.argv[2] ? line+' type='+(i*37%61) : line)",
    "console.log('units=138')",
  ].join('\n')
  const checkItems = { description: 'Inspect generated items', command: 'node print-items.cjs' }
  for (const [path, data] of Object.entries({ ...auditFiles(), 'shared.js': source, 'repeat.txt': repeat.join('\n'),
    'measurements.txt': points.join('\n'), 'changing.txt': changing.join('\n'), 'print-items.cjs': receiptScript })) {
    await writeFile(join(workspace, path), data)
  }
  const standard = await mount('standard')
  const before = await profile(standard)
  const measured = await execute(standard, 'read', { file_path: 'measurements.txt' })
  assert.match(text(measured), /TRACE mode counts idle=183 warm=1/)
  assert.ok(text(measured).includes('70: ' + points[69]))
  assert.deepEqual(measured.value.lines.map(l => l.text), points)
  const variable = await execute(standard, 'read', { file_path: 'changing.txt' })
  assert.ok(!text(variable).includes('InFocus') && changing.every((line,i) => text(variable).includes(i+1 + ': ' + line)))
  const summary = await read(standard)
  assert.equal(summary.value.lines.length, 480)
  assert.match(text(summary), /All level counts INFO=473 WARN=5 WARNING=1 NOTICE=1/)
  assert.match(text(summary), /337: INFO .*cursor=3336 paused/)
  assert.equal(text(await read(await mount('standard', standard))), text(summary))
  const full = await execute(standard, 'read', { ...log, offset: 1, limit: 480 })
  assert.ok(text(full).length > 20000 && !text(full).includes('InFocus'))
  const code = await execute(standard, 'read', { file_path: 'shared.js' })
  assert.ok(text(code).length > 8000 && !text(code).includes('InFocus'))
  if (!standardOnly) {
    const peer = await mount('other-native')
    assert.equal(text(await read(peer)), text(summary))
    const grep = await execute(peer, 'grep', { pattern: 'retry', path: 'repeat.txt' })
    assert.equal(grep.value.matches.length, 74)
    assert.match(text(grep), /Lines 1-28 \(28 identical matches\)/)
    assert.match(text(grep), /Line 29: retry other event/)
    assert.match(text(grep), /Lines 30-74 \(45 identical matches\)/)
    const checked = await execute(peer, 'pwsh', command)
    assert.match(text(checked), /ok rows omitted/)
    assert.match(text(checked), /NOTICE legacy index retained/)
    assert.ok(checked.value.stdout.text.length > 10000)
    const failed = await execute(peer, 'pwsh', { ...command, command: 'node verify.cjs; exit 1' })
    assert.equal(failed.value.exitCode, 1)
    assert.ok(text(failed).includes(failed.value.stdout.text))
    assert.match(text(failed), /exit code: 1/)
    const itemReceipt = await execute(peer, 'pwsh', checkItems)
    const checkReceipt = item => {
      assert.match(text(item), /138 ok rows \(IDs 1101-1238\)\. lane counts A=137 B=1\./)
      assert.match(text(item), /ok 1158 - slot=127 lane=B[\s\S]*units=138[\s\S]*exit code: 0.*stderr empty/)
    }
    checkReceipt(itemReceipt)
    assert.equal(itemReceipt.value.stdout.text.match(/^ok /gm).length, 138)
    const varied = await execute(peer, 'pwsh', { ...checkItems, command: 'node print-items.cjs variable' })
    assert.equal(text(varied), varied.value.stdout.text)
    const ptc = await mount('ptc')
    const start = 'const r=await tools.read({file_path:"queue.log"});'
    const inspect = start + 'inspect(r);inspect(r.lines.length,r.lines[173].text)'
    for (const scope of [ptc, await mount('ptc', ptc), await mount('other-program')]) {
      const result = await program(scope, inspect)
      assert.match(text(result), /All level counts/)
      assert.ok(text(result).includes('480 NOTICE generation=K97'))
      assert.ok(result.value.logs.join('').includes(text(full)))
      const event = scope.session.events.find(e => e.type === 'tool/ptc-dispatch')
      assert.equal(event.data.content[0].text, text(full))
      assert.ok(result.content.length > 1, 'host sandbox notice missing')
    }
    const raw = await program(ptc, start + "inspect(r.lines.map(l=>l.text).join('\\n'))")
    assert.match(text(raw), /All level counts/)
    const computed = await program(ptc, start + "inspect('user:' + r.lines.map(l=>l.text).join('\\n'))")
    assert.ok(text(computed).length > 15000 && !text(computed).includes('InFocus'))
    const shell = await program(ptc, 'const r=await tools.pwsh(' + JSON.stringify(command) +
      ');inspect(r.stdout.text,r.stderr.text,r.exitCode);inspect(r.stdout.text.length)')
    assert.match(text(shell), /ok rows omitted/)
    assert.ok(text(shell).includes(String(checked.value.stdout.text.length)))
    const wrapped = start + 'const source=await tools.read({file_path:"verify.cjs"});inspect({r,source})'
    const sharedRead = await program(ptc, wrapped)
    const wrappedText = text(sharedRead)
    assert.match(wrappedText, /linesPreview/)
    assert.match(wrappedText, /All exceptions shown/)
    assert.match(wrappedText, /const rows = require/)
    await mounts.recompose(peer.ctx, 'focus_ptc')
    const compactRead = await program(peer, wrapped)
    assert.deepEqual(compactRead.value.logs, sharedRead.value.logs)
    // The local formatter labels each ordinary source line. Compare the
    // whole render against an independent reconstruction, including the
    // unmodified shared log proof, file identity, metadata and every line.
    const original = (await execute(standard, 'read', { file_path:'verify.cjs' })).value
    const { lines, ...metadata } = original
    const numberedLines = lines.map(l => l.number + ': ' + l.text)
    const suffix = source => show({ source }, {
      depth:null, maxArrayLength:null, maxStringLength:null, customInspect:false,
    }).slice(2) + '\n'
    assert.ok(wrappedText.endsWith(suffix(original)))
    const first = wrappedText.slice(0, -suffix(original).length)
    assert.equal(text(compactRead), first + suffix({ ...metadata, numberedLines }))
    const focus = await program(peer, inspect)
    assert.equal(text(focus).match(/All level counts/g).length, 1)
    assert.ok(!focus.value.logs.join('').includes(text(full)))
    for (const scope of [ptc, peer]) {
      const item = await program(scope, 'const out=await tools.pwsh(' + JSON.stringify(checkItems) + ');inspect(out.stdout.text)')
      checkReceipt(item)
      assert.equal(item.value.logs.join('').match(/^ok /gm).length, 138)
    }
    const fixture = expectedMigration()
    for (const [path, data] of Object.entries(fixture)) await writeFile(join(workspace, path), data)
    // Restore one deliberately changed route and have the helper run the
    // real Node suite. No separate program to retrieve the test result.
    const delivery = fixture['delivery.json'].replace('"maxAttempts": 5', '"maxAttempts": 2')
    await writeFile(join(workspace, 'delivery.json'), delivery)
    const edit = { edits: [{ path: 'delivery.json', from: '"maxAttempts": 2', to: '"maxAttempts": 5' }],
      apply: true, test: checkCommand }
    const receipt = text(await program(peer, 'await tools.replace_many(' + JSON.stringify(edit) + ')'))
    assert.match(receipt, /passed \(exit 0\)/)
    assert.match(receipt, /118 passing test names omitted/)
    assert.match(receipt, /Changed: .*delivery\.json/)
    assert.match(receipt, /ℹ tests 120[\s\S]*ℹ pass 120[\s\S]*ℹ fail 0/)
    const check = JSON.stringify({ description: 'Verify the resulting policy', command: checkCommand })
    for (const scope of [ptc, peer]) {
      const structured = await program(scope, 'const r=await tools.pwsh(' + check + ');' +
        'inspect({exitCode:r.exitCode,stdout:r.stdout.text,stderr:r.stderr.text});' +
        'inspect(JSON.stringify({exitCode:r.exitCode,stdout:r.stdout,stderr:r.stderr}))')
      assert.equal(text(structured).match(/118 passing test names omitted/g)?.length, 2)
      assert.match(text(structured), /exitCode: 0[\s\S]*ℹ tests 120[\s\S]*ℹ pass 120[\s\S]*ℹ fail 0/)
      assert.ok(structured.value.logs.every(log => log.includes('delivery/sms') && !log.includes('InFocus')))
    }
    await mounts.recompose(peer.ctx, 'standard')
    assert.equal(text(await read(peer)), text(summary))
  }
  for (const config of [{ sharedOutput: true, outputDenoise: false }, {}, { sharedOutput: true }, null]) {
    await configure(config)
    assert.equal(await profile(standard), before)
    const enabled = config?.sharedOutput && config.outputDenoise !== false
    assert.equal(text(await read(standard)), text(enabled ? summary : full))
  }
  console.log('Passed shared receipts, subagent composition, prompt and tool stability, toggles and unloading' +
    (standardOnly ? ' with Standard alone.' : ' across Standard, PTC, custom presets and focus_ptc.'))
}
