import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { auditFiles } from './benchmark_evidence.mjs'

// Script the model only. Exercise real Session projections, step boundaries,
// PTC, and the frozen message list that reaches the provider adapter.
export async function verifyLoop(ctx, load, workspace, pluginUrl) {
  const { LlmAdapter, createUserMessage } = await load('dsh-llm')
  const requests = []
  const reports = []
  const tests = []
  const read = n => "inspect(await tools.read({file_path:'loop-" + n + ".txt'}))"
  const script = [read(40), read(40), read(40), read(500), read(500), read(500)]
  for (const n of [40, 500]) {
    const rows = Array.from({ length: n }, (_, i) => 'row-' + i + ' abcdefghijklmnopqrstuvwxyz')
    await writeFile(join(workspace, 'loop-' + n + '.txt'), rows.join('\n'))
  }
  for (const name of ['silent', 'mixed', 'direct']) {
    await writeFile(join(workspace, name + '.txt'), 'old')
    const call = "await tools.replace_many({edits:[{path:'" + name +
      ".txt',from:'old',to:'new'}],apply:true,test:'Write-Output CHECK_FAILED; exit 1'})"
    script.push(name === 'silent' ? call : name === 'mixed' ? call + ";inspect('other log')" : "inspect(" + call + ")")
  }
  const paths = ['sales.csv', 'first.js', 'second.js', 'third.js']
  const sales = Array.from({ length: 520 }, (_, i) => 'INFO reading record ' + i + ' in sales batch')
  for (const i of [170, 310, 430]) sales[i] = 'WARN check input'
  sales[270] = 'INFO different record'
  await writeFile(join(workspace, paths[0]), sales.join('\n'))
  for (const path of paths.slice(1)) {
    await writeFile(join(workspace, path), Array.from({ length: 280 }, (_, i) => 'const value' + i + ' = 123456').join('\n'))
  }
  const csv = "const r=await tools.read({file_path:'sales.csv'});"
  script.push(
    csv + "inspect('SALES\\n'+r.lines.map(l=>l.text).join('\\n'));inspect(r.lines.length)",
    csv + "inspect(r.totalLines,r.lines.map(l=>l.number+': '+l.text).join('\\n'))",
    'const fs=await tools.read_files({paths:'+JSON.stringify(paths.slice(1))+'});' +
      "inspect(...fs.map(f=>'===== '+f.path+' ('+f.totalLines+' lines) =====\\n'+f.lines.map(l=>l.number+'\\t'+l.text).join('\\n')));" +
      "inspect(fs.map(f=>f.lines[125].number).join(','))",
  )
  const relative = []
  for (const dir of ['one', 'two', 'three']) {
    await mkdir(join(workspace, dir))
    const path = dir + '/main.js'
    relative.push(path)
    const rows = Array.from({ length: 240 }, (_, i) => 'const item' + i + ' = "simple record"')
    rows[90] = '// ERROR check ' + dir
    rows[132] = 'export function action() { return "' + dir + '" }'
    rows[175] = '// NOTICE verify ' + dir
    await writeFile(join(workspace, path), rows.join('\n'))
  }
  const inputs = 'const paths=' + JSON.stringify(relative) + ';'
  script.push(
    inputs + "for (const file_path of paths) { const f=await tools.read({file_path});" +
      "inspect('=== '+file_path+' ===\\n'+f.lines.map(l=>l.text).join('\\n')) }",
    inputs + 'const files=await tools.read_files({paths});' +
      "inspect(...files.map((f,i)=>'=== '+paths[i]+' ===\\n'+f.lines.map(l=>l.number+': '+l.text).join('\\n')));" +
      "inspect(files.map(f=>f.lines[57].text).join('|'))",
    inputs + "const f=await tools.read({file_path:paths[0],offset:57,limit:3}); inspect(f.lines.map(l=>l.text).join('\\n'))",
    csv + "inspect(r.totalLines, r.lines.map(l=>l.text).join('\\n'))",
    'const paths=' + JSON.stringify(paths.slice(1).map(path => 'one/' + path)) + ';' +
      "for(const file_path of paths){const f=await tools.read({file_path});" +
      "inspect('=== '+file_path.slice(4)+' ===\\n'+f.lines.map(l=>l.number+': '+l.text).join('\\n'))}",
  )
  for (const path of paths.slice(1)) {
    const rows = Array.from({ length: 250 }, (_, i) => 'const item' + i + ' = "source text"')
    rows[126] = 'export function start() { return "' + path + '" }'
    await writeFile(join(workspace, 'one', path), rows.join('\n'))
  }
  for (const [name, data] of Object.entries(auditFiles())) await writeFile(join(workspace, name), data)
  const check = "const r=await tools.pwsh({description:'Check generated records',command:'node verify.cjs'});"
  script.push(
    "inspect(await tools.read({file_path:'queue.log'}))",
    "inspect(await tools.read_files({paths:['sales.csv','queue.log']}))",
    check + 'inspect(r.stdout.text,r.stderr.text,r.exitCode)',
    check + 'inspect(r)',
  )

  class Offline extends LlmAdapter {
    async *stream(options) {
      const index = requests.length
      const code = script[index]
      requests.push(options)
      const block = code ? { type: 'tool-call', id: 'probe-' + index, name: code.name ?? 'run_code',
        arguments: JSON.stringify(code.args ?? { description: 'Exercise the local fixtures', code }) }
        : { type: 'text', text: 'Done' }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield code
        ? { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
        : { type: 'text-delta', index: 0, text: block.text }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 100 + index, outputTokens: 25, cacheReadTokens: 10 * index,
        cacheWriteTokens: 2, reasoningTokens: 5 } }
      yield { type: 'finish', reason: { kind: code ? 'tool-calls' : 'stop' } }
    }
  }

  for (const [name, options] of [
    ['cordis-plugin-loader'], ['dsh-session-data-persisted'], ['dsh-session-store'], ['dsh-session-projection'],
    ['dsh-agent'], ['dsh-llm'], ['dsh-token-meter'], ['dsh-system-prompt'], ['dsh-tools'], ['dsh-agent-loop'],
    ['dsh-sandbox-policy', { mode: 'workspace-write', workspaceRoot: workspace }],
    ['dsh-fs-sandbox'], ['dsh-working-directory'], ['dsh-fs-observation-policy'],
    ['dsh-subprocess-local'], ['dsh-sandbox-local'], ['dsh-shell-env'], ['dsh-pwsh-sandbox'],
    ['dsh-agent-preset-registry', { default: 'ptc' }],
  ]) {
    const mod = await load(name)
    await ctx.plugin(mod.default ?? mod, options ?? {})
  }
  ctx.llm.registerAdapter(['offline'], new Offline())
  ctx.loader.builtins.group = (await load('cordis-plugin-loader')).Group
  const plugins = [
    { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' },
    { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh' },
    { id: 'registry', name: '@deepseek-ai/dsh-tool-registry-ptc' },
  ]
  await ctx.loader.root.update([
    { id: 'ptc-runtime', name: '@deepseek-ai/dsh-ptc-runtime-node' },
    { id: 'preset-ptc', name: '@deepseek-ai/dsh-agent-preset', config: { id: 'ptc', plugins } },
    { id: 'preset-standard', name: '@deepseek-ai/dsh-agent-preset', config: { id: 'standard',
      plugins: [structuredClone(plugins[0]), { id: 'registry', name: '@deepseek-ai/dsh-tool-registry-native' }] } },
    { id: 'dsh-infocus', name: pluginUrl, config: { metrics: true, sharedOutput: true } },
  ])
  await ctx.loader.await()
  ctx.on('infocus/request', report => { reports.push(report) })
  ctx.on('tools/result', (exec, result) => {
    if (exec.name === 'replace_many') tests.push(result.value?.status)
  })
  const handle = await ctx.agents.create({
    sessionId: randomUUID(), meta: { cwd: workspace },
    agentOptions: { provider: 'offline', model: 'fixture' },
    setup: async owner => { await ctx.agentPresets.mount(owner, 'focus_ptc') },
  })
  try {
    handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Check the fixtures.' }], source: { kind: 'user' } }))
    await handle.agent.whenIdle()
    assert.equal(requests.length, script.length + 1)
    assert.equal(reports.length, requests.length)
    for (const [i, report] of reports.entries()) {
      assert.equal(report.request, i + 1)
      assert.equal(report.usage.input, 102 + 11 * i)
      assert.equal(report.usage.otherOutput, 20)
      assert.equal(report.finish, i === script.length ? 'stop' : 'tool-calls')
      assert.equal(report.turnUsage.requests, i + 1)
      assert.equal(report.turnUsage.tools.output, Math.min(i + 1, script.length) * 25)
      assert.equal(report.turnUsage.firstUncached, 100)
      assert.equal(report.turnUsage.laterUncached, i * 100 + i * (i + 1) / 2)
      assert.equal(report.inputDelta, i ? 11 : null)
      assert.equal(report.profile.messages, requests[i].messages.length)
      assert.equal(report.profile.tools.count, requests[i].tools.length)
      assert.ok(report.profile.roles.system.estimate > 0)
      if (i > 0) {
        assert.equal(report.profile.prefix.historyPreserved, true)
        assert.equal(report.profile.prefix.toolsChanged, false)
        assert.equal(report.profile.suffix.tool.count, 1)
      }
    }
    assert.doesNotMatch(JSON.stringify(reports), /CHECK_FAILED|loop-40|abcde|Check the fixtures|probe-/)
    const results = requests.slice(1).map((request, index) => {
      const previous = requests[index]
      // Check that neither fix rewrites the existing cacheable prefix.
      assert.deepEqual(request.tools, previous.tools)
      assert.deepEqual(request.messages.slice(0, previous.messages.length), previous.messages)
      const result = request.messages.slice(previous.messages.length).find(m => m.role === 'tool')
      assert.ok(result && !result.isError)
      return result.content
    })
    for (const at of [0, 3]) {
      assert.match(results[at][0].text, /<path>/)
      assert.match(results[at + 1][0].text, /InFocus: identical/)
      assert.deepEqual(results[at + 1].slice(1), results[at].slice(1))
      assert.deepEqual(results[at + 2], results[at])
    }
    assert.deepEqual(tests, ['test_failed', 'test_failed', 'test_failed'])
    for (const blocks of results.slice(6, 9)) {
      const text = blocks.map(b => b.text).join('')
      assert.equal(text.match(/test_failed/g)?.length, 1)
      assert.match(text, /exit 1/)
    }
    assert.ok(results[7].some(b => b.text.includes('other log')))
    const [labeled, counted, batch] = results.slice(9).map(blocks => blocks[0].text)
    assert.match(labeled, /^SALES\n[\s\S]+file echo omitted[\s\S]+520\n$/)
    assert.match(counted, /^520 1: INFO[\s\S]+WARN check input[\s\S]+INFO different record/)
    assert.equal(counted.match(/WARN check input/g)?.length, 3)
    assert.equal(batch.match(/numbered file omitted/g)?.length, 3)
    assert.ok(batch.endsWith('126,126,126\n'))
    assert.ok(Buffer.byteLength(batch) <= 12 * 1024)
    for (const [i, kind] of ['file echo', 'numbered file'].entries()) {
      const text = results[12 + i][0].text
      assert.ok(Buffer.byteLength(text) <= 12 * 1024)
      assert.ok(text.includes(kind + ' omitted'))
      for (const path of relative) {
        const dir = path.split('/')[0]
        assert.ok(text.includes('=== ' + path + ' ==='))
        assert.ok(text.includes('// ERROR check ' + dir))
        assert.ok(text.includes('export function action() { return "' + dir + '" }'))
        assert.ok(text.includes('// NOTICE verify ' + dir))
      }
    }
    assert.ok(results[13][0].text.endsWith(Array(3).fill('const item57 = "simple record"').join('|') + '\n'))
    assert.equal(results[14][0].text, [56, 57, 58].map(i => 'const item' + i + ' = "simple record"\n').join(''))
    assert.match(results[15][0].text, /^520 1: INFO[\s\S]+171: WARN check input[\s\S]+271: INFO different record/)
    assert.equal(results[15][0].text.match(/^\d+: WARN check input$/gm)?.length, 3)
    assert.ok(Buffer.byteLength(results[15][0].text) <= 4096)
    assert.ok(Buffer.byteLength(results[16][0].text) <= 12 * 1024)
    for (const path of paths.slice(1)) {
      assert.ok(results[16][0].text.includes('=== ' + path + ' ==='))
      assert.ok(results[16][0].text.includes('127: export function start() { return "' + path + '" }'))
    }
    for (const blocks of results.slice(17, 19)) {
      const text = blocks[0].text
      assert.match(text, /INFO=473 WARN=5 WARNING=1 NOTICE=1/)
      assert.match(text, /cursor=9187 ready/)
      assert.match(text, /cursor=3336 paused/)
      assert.equal(text.match(/WARN retry/g)?.length, 5)
      assert.ok(Buffer.byteLength(text) < 1500)
    }
    for (const blocks of results.slice(19, 21)) {
      const text = blocks[0].text
      assert.match(text, /184 ok rows omitted[\s\S]+NOTICE legacy index[\s\S]+196 ok rows omitted/)
      assert.match(text, /# digest d9a006d9e95f/)
      assert.ok(Buffer.byteLength(text) < 512)
    }
    console.log('Passed real Session preview reuse, failure receipts, request metrics, relative echoes, range reads and stable prefixes.')
  } finally {
    await handle.dispose()
  }
  const streams = new Set([reports[0].stream])
  for (const preset of ['standard', 'ptc']) {
    requests.length = reports.length = 0
    script.splice(0, script.length, preset === 'standard' ? { name: 'read', args: { file_path: 'queue.log' } }
      : "inspect(await tools.read({file_path:'queue.log'}))")
    const peer = await ctx.agents.create({
      sessionId: randomUUID(), meta: { cwd: workspace },
      agentOptions: { provider: 'offline', model: 'fixture' },
      setup: async owner => { await ctx.agentPresets.mount(owner, preset) },
    })
    try {
      peer.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Inspect sample.' }], source: { kind: 'user' } }))
      await peer.agent.whenIdle()
      assert.equal(requests.length, 2)
      assert.equal(reports.length, 2)
      assert.equal(reports[0].stream, reports[1].stream)
      assert.ok(!streams.has(reports[0].stream))
      streams.add(reports[0].stream)
      assert.deepEqual(reports.map(r => r.request), [1, 2])
      assert.deepEqual(reports.map(r => r.finish), ['tool-calls', 'stop'])
      assert.deepEqual(reports[1].turnUsage.tools, { requests: 1, output: 25 })
      assert.deepEqual(reports[1].turnUsage.stop, { requests: 1, output: 25 })
      assert.equal(reports[1].usage.input, 113)
      assert.equal(reports[1].profile.prefix.historyPreserved, true)
      assert.equal(reports[1].profile.prefix.toolsChanged, false)
      assert.doesNotMatch(JSON.stringify(reports), /queue\.log|Inspect sample|generation=K97/)
      const result = requests[1].messages.findLast(m => m.role === 'tool')
      assert.match(result.content[0].text, /All exceptions shown/)
    } finally {
      await peer.dispose()
    }
  }
  console.log('Passed shared per-request metrics with three isolated streams and no duplicate reports.')
}
