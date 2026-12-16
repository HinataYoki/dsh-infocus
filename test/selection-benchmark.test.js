import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { toolCase } from '../integration/benchmark_selection.mjs'
import { csv, fmt, hash, key, read, sum, table } from './benchmark-tables.js'

const sessions = await csv('selection')
const calls = await csv('selection-requests')
const tools = await csv('selection-tools')
const doc = await read('selection.md')
const home = await readFile(new URL('../README.md', import.meta.url), 'utf8')
const byCase = s => [s.trial, s.task, s.seed, s.arm].join('/')
const traces = Map.groupBy(calls, byCase)
const plans = [
  ['sdk', 'I', 'K', 820, [227, 229, 233, 239, 241, 251]],
  ['confirm', 'I', 'M', 730, [257, 263, 269, 271, 277, 281]],
  ['routes', 'M', 'N', -46, [293, 299, 307, 311]],
  ['finalcheck', 'I', 'P', 730, [317, 331, 337, 347]],
  ['holdout', 'I', 'Q', 730, [367, 373, 379, 383, 389, 397]],
  ['stable', 'I', 'S', -5, [401, 409, 419, 421]],
  ['cache', 'I', 'U', 0, [431, 433]],
]
function row(text, cells) {
  assert.ok(text.includes(table(cells)), table(cells))
}

test('tool descriptions, real SDK sizes and observed dispatches are accounted for individually', async () => {
  const reference = await readFile(new URL('../docs/tool-reference.md', import.meta.url), 'utf8')
  assert.equal(tools.length, 29)
  const names = new Set(tools.map(r => r.tool))
  assert.equal(names.size, tools.length)
  const map = reference.split('## 选择工具')[1].split('## 工具参数')[0]
  for (const name of names) assert.ok(map.includes('\x60' + name + '\x60'), name)
  for (const [arm, args, results] of [['I', 16336, 5592], ['K', 12613, 5592], ['M', 13080, 5611], ['N', 13320, 5611], ['S', 16336, 5611]]) {
    const entry = k => k + arm
    for (const r of tools) {
      assert.equal(+r[entry('total')], +r[entry('description')] + +r[entry('args')] + +r[entry('out')])
      assert.equal(+r[entry('out')], +r.outI + (r.tool === 'rename_identifier' && 'MNS'.includes(arm) ? 19 : 0))
    }
    assert.equal(sum(tools, entry('total')) + 56, args + results)
    row(doc, [arm, fmt(args), fmt(results), '689', fmt(args + results + 7505), '4,750'])
    const rows = sessions.filter(r => r.arm === arm)
    for (const k of ['systemHash','packageHash']) assert.equal(new Set(rows.map(r => r[k])).size, 1)
    assert.ok(doc.includes(rows[0].packageHash))
  }
  assert.equal(sessions.find(s => s.arm === 'P').systemHash, sessions.find(s => s.arm === 'M').systemHash)
  for (const r of sessions.filter(s => ['P','Q'].includes(s.arm))) {
    assert.equal(r.systemHash, sessions.find(s => s.arm === 'M').systemHash)
    assert.ok(doc.includes(r.packageHash))
  }
  for (const r of sessions.filter(s => s.arm === 'U')) {
    assert.equal(r.systemHash, sessions.find(s => s.arm === 'I').systemHash)
    assert.ok(doc.includes(r.packageHash))
  }
  const linked = tools.filter(r => r.totalM !== r.totalN).map(r => r.tool).sort()
  assert.deepEqual(linked, ['apply_patch', 'edit', 'grep', 'read'])
  for (const [trial, a, b] of plans) for (const arm of [a,b]) {
    const passed = sessions.filter(r => r.trial === trial && r.arm === arm && r.passed === '1' &&
      sessions.some(t => t.trial === trial && t.arm !== arm && t.seed === r.seed && t.passed === '1'))
    const actions = passed.flatMap(s => traces.get(byCase(s)).flatMap(r => r.actions.split(' ').filter(Boolean)))
    for (const action of actions) assert.ok(names.has(action))
    for (const t of tools) assert.equal(+t[trial + arm], actions.filter(name => name === t.tool).length)
    assert.equal(sum(tools, trial + arm), sum(passed, 'dispatches'))
  }
})

test('tool coverage includes failed cases while usage comparisons retain only matched successes', () => {
  const programs = calls.filter(r => r.programs === '1').map(r => ({
    ...r, names: r.actions.split(' ').filter(Boolean)
  }))
  assert.equal(sum(calls, 'programs'), programs.length)
  const names = new Set(programs.flatMap(p => p.names))
  assert.equal(names.size, 10)
  assert.ok(!names.has('grep_context'))
  for (const name of names) assert.ok(tools.some(t => t.tool === name))
  const count = (p, name) => p.names.filter(t => t === name).length
  const multi = p => count(p, 'read') >= 2
  for (const task of [...new Set(sessions.map(r => r.task)), '合计']) {
    const inGroup = r => task === '合计' || r.task === task
    const part = programs.filter(inGroup)
    const total = name => part.reduce((n, p) => n + count(p, name), 0)
    row(doc, [task, sessions.filter(inGroup).length, part.length, sum(part, 'dispatches'),
      total('read'), part.filter(multi).length, total('pwsh'), total('read_files'),
      total('grep_context'), total('replace_many'), total('rename_identifier')])
  }
  assert.equal(programs.filter(multi).reduce((n, p) => n + count(p, 'read'), 0), 179)
  const extra = sessions.filter(r => r.task === 'combined' && +r.afterEvidencePrograms > 0)
  assert.equal(extra.length, 4)
  assert.equal(sum(extra, 'afterEvidencePrograms'), 11)
  const final = sessions.filter(s => s.trial === 'cache')
  assert.ok(final.every(r => r.passed === '1'))
  for (const arm of ['I','U']) {
    const pair = final.filter(s => s.arm === arm)
    assert.equal(sum(pair, 'firstUncached'), 1134)
    assert.equal(sum(pair, 'firstCached'), 17152)
    assert.equal(sum(pair, 'firstUncached') + sum(pair, 'postUncached'), arm === 'I' ? 9275 : 4687)
    assert.equal(+pair.find(s => s.task === 'rename').requests, 5)
  }
})

test('selection trials pair identical fixtures and stable host settings, with counterbalanced order', () => {
  assert.equal(new Set(sessions.map(r => r.toolsHash)).size, 1)
  assert.equal(new Set(sessions.map(r => r.systemHash)).size, 5)
  assert.equal(new Set(sessions.map(r => r.packageHash)).size, 8)
  assert.equal(sessions.length, plans.reduce((n,p) => n + 2 * p[4].length, 0))
  for (const [trial, a, b, delta, seeds] of plans) {
    const pairs = Map.groupBy(sessions.filter(r => r.trial === trial), r => +r.seed)
    assert.deepEqual([...pairs.keys()], seeds)
    assert.equal([...pairs.values()].filter(p => p[0].arm === a).length, pairs.size / 2)
    for (const [seed, pair] of pairs) {
      const [x, y] = [a,b].map(arm => pair.find(s => s.arm === arm))
      assert.deepEqual(pair.map(r => r.order), ['1','2'])
      assert.equal(x.task, y.task)
      assert.equal(x.normalizedInitial, y.normalizedInitial)
      assert.equal(+x.firstInput - +y.firstInput, delta)
      const { files, prompt } = toolCase(x.task, seed)
      for (const s of pair) {
        assert.equal(s.filesHash, key(files))
        assert.equal(s.promptHash, hash(prompt))
        assert.deepEqual([s.model, s.effort, s.preset, s.version],
          ['opencode-go/deepseek-v4.1-flash', 'high', 'focus_ptc', '0.3.0-rc.2'])
        for (const hash of [s.filesHash, s.promptHash, s.packageHash, s.toolsHash, s.systemHash, s.normalizedInitial]) {
          assert.match(hash, /^[0-9a-f]{64}$/)
        }
      }
    }
  }
})

test('selection per-request usage reconciles with each session and its verification boundaries', () => {
  assert.equal(traces.size, sessions.length)
  assert.equal(calls.length, sum(sessions, 'requests'))
  for (const s of sessions) {
    const rows = traces.get(byCase(s))
    assert.equal(+s.requests, rows.length)
    let verified = false, log = false, command = false
    for (const [i,r] of rows.entries()) {
      const prev = rows[i-1]
      assert.equal(+r.request, i+1)
      assert.equal(+r.previous, +(prev?.messages ?? 0))
      assert.equal(r.common, r.previous)
      assert.deepEqual([r.prefix,r.toolsChanged,r.systemChanged], ['1','0','0'])
      assert.equal(r.finish, i === rows.length-1 ? 'stop' : 'tool_calls')
      assert.equal(+r.input, +r.cached + +r.uncached + +r.cacheWrite)
      assert.equal(+r.cacheWrite, 0)
      assert.equal(+r.total, +r.input + +r.output)
      assert.ok(+r.reasoning >= 0 && +r.reasoning <= +r.output)
      assert.equal(+r.growth, i ? +r.input - +prev.input : 0)
      assert.equal(+r.tail, i ? +prev.input - +r.cached : 0)
      assert.equal(+r.dispatches, r.actions.split(' ').filter(Boolean).length)
      assert.equal(+r.afterCheck, Number(verified))
      verified ||= r.verified === '1'
      log ||= r.logProof === '1'
      command ||= r.commandProof === '1'
      assert.equal(+r.afterEvidence, Number(s.task === 'combined' && log && command))
    }
    for (const k of ['programs','dispatches','readbacks','errors','growth','tail','codeBytes','toolBytes',
      'output','reasoning','total','cacheWrite']) assert.equal(+s[k], sum(rows,k), byCase(s) + ' ' + k)
    for (const k of ['input','cached','uncached']) {
      const title = k[0].toUpperCase() + k.slice(1)
      assert.equal(s['first' + title], rows[0][k])
      assert.equal(+s['post' + title], sum(rows.slice(1),k))
    }
    assert.equal(s.finalOutput, rows.at(-1).output)
    assert.equal(+s.postUncached, +s.growth + +s.tail)
    assert.equal(+s.afterCheckPrograms, sum(rows.filter(r => +r.afterCheck), 'programs'))
    assert.equal(+s.afterEvidencePrograms, sum(rows.filter(r => +r.afterEvidence), 'programs'))
    assert.equal(+s.errorSteps, rows.filter(r => +r.errors).length)
    assert.equal(+s.changes, sum(rows, 'changed'))
    assert.equal(+s.editCheckOutput, sum(rows.filter(r => +r.changed || +r.verified), 'output'))
    assert.equal(+s.scope, Number(rows.every(r => +r.scope)))
    if (s.verified !== '') {
      const last = rows.findLastIndex(r => +r.changed)
      assert.equal(+s.verified, Number(last >= 0 && rows.some((r,i) => i >= last && +r.verified)))
      assert.equal(s.firstCorrect, rows.find(r => +r.changed)?.correctFiles ?? '0')
      assert.equal(s.firstEditCorrect, rows.find(r => +r.editCall)?.correctFiles ?? '0')
      assert.equal(s.exact, rows.at(-1).correctFiles)
    }
    if (s.task === 'combined') assert.equal(+s.source, Number(rows.some(r => +r.logCall) && rows.some(r => +r.commandCall)))
    assert.equal(+s.passed, Number([s.scope,s.exact,s.source,s.verified].every(v => v !== '0')))
  }
})

function compare(group, k) {
  return group.map(rows => fmt(sum(rows,k))).join(' → ')
}
function rate(rows) {
  return (sum(rows,'postCached') / sum(rows,'postInput') * 100).toFixed(2) + '%'
}

test('published comparisons use paired acceptances first, then token use and cold starts separately', () => {
  for (const [trial, a, b] of plans) {
    const all = [a,b].map(arm => sessions.filter(r => r.trial === trial && r.arm === arm))
    const ok = all.map(list => list.filter(r => r.passed === '1'))
    const valid = ok.map(list => list.filter(r => ok.every(group => group.some(q => q.seed === r.seed))))
    const label = a + ' → ' + b
    const scores = all.map((g,i) => ok[i].length + '/' + g.length).join(' → ')
    const stats = (...keys) => keys.map(k => compare(valid,k))
    row(doc, [label, scores, ...stats('requests','dispatches','codeBytes','toolBytes','output','reasoning')])
    row(home, [label, scores, ...stats('requests','postUncached','output'), valid.map(rate).join(' → ')])
    for (const [index, rows] of valid.entries()) {
      const arm = [a,b][index]
      const values = (...keys) => keys.map(k => fmt(sum(rows,k)))
      row(doc, [label + ' · ' + arm, ...values('firstInput','firstCached','firstUncached','growth','tail','postUncached','postCached','postInput'), rate(rows)])
      const changes = rows.filter(s => s.firstEditCorrect !== '')
      const n = k => sum(changes,k) + '/' + changes.length
      row(doc, [label + ' · ' + arm, n('firstEditCorrect'), n('firstCorrect'), ...values('errorSteps','editCheckOutput','finalOutput','readbacks','afterCheckPrograms')])
    }
    for (const s of valid[0]) {
      const pair = valid.map(rows => [rows.find(r => r.seed === s.seed)])
      row(doc, [label, s.task, s.seed, ...['requests','dispatches','toolBytes','postUncached','output'].map(k => compare(pair,k))])
    }
  }
})

test('the final pair attributes each full reply once, separating acquisition, checks and delivery', () => {
  const rows = calls.filter(r => r.trial === 'cache')
  const stage = r => {
    if (r.finish === 'stop') return (r.task === 'combined' ? '日志' : '改名') + ' · 交付'
    if (r.task === 'combined') {
      return +r.afterEvidence ? '日志 · 证据齐全后再调用' : '日志 · 取得两份证据'
    }
    if (+r.changed || +r.verified) return '改名 · 修改或终稿检查'
    if (+r.afterCheck) {
      assert.equal(r.actions, 'read read read')
      return '改名 · 终稿检查后复读'
    }
    return '改名 · 首次变更前'
  }
  const stages = Map.groupBy(rows, stage)
  assert.equal(stages.size, 7)
  stages.set('两题合计', rows)
  for (const [label, items] of stages) {
    const arms = ['I', 'U'].map(a => items.filter(r => r.arm === a))
    row(doc, [label, arms.map(g => g.length).join(' → '), compare(arms, 'output'), compare(arms, 'reasoning')])
  }
  const logs = calls.filter(r => r.task === 'combined')
  assert.equal(logs.filter(r => r.finish === 'stop' && +r.afterEvidence).length, 10)
  const extra = logs.filter(r => +r.afterEvidence && +r.programs)
  assert.equal(sum(extra, 'output'), 6876)
  assert.equal(sum(extra, 'reasoning'), 3176)
})

test('the two host replays cover all exact hits and adjacent IDs from the same captured programs', async () => {
  const paired = Map.groupBy(await csv('selection-replay'), r => r.style)
  assert.deepEqual([...paired.keys()], ['batch','numbered'])
  for (const [style, pair] of paired) {
    const name = style === 'batch' ? '直接展示批读' : '逐文件打印编号行'
    assert.deepEqual(pair.map(r => r.arm), ['M','P'])
    assert.equal(pair[0].codeHash, pair[1].codeHash)
    assert.match(pair[0].codeHash, /^[a-f0-9]{64}$/)
    assert.notEqual(pair[0].projectionHash, pair[1].projectionHash)
    const f = toolCase('context',307)
    for (const r of pair) {
      assert.equal(+r.seed, 307)
      assert.equal(+r.files, Object.keys(f.files).filter(p => p.endsWith('.log')).length)
      assert.ok(+r.hits >= +r.numberedTriples && +r.hits <= f.expected.matches.length)
    }
    const after = pair[1]
    assert.equal(+after.indexes, +after.files)
    assert.equal(+after.numberedTriples, f.expected.matches.length)
    row(doc, [name, ...pair.map(r => fmt(+r.bytes)), ...pair.map(r => r.numberedTriples + '/4')])
  }
})

test('controlled repairs compare both versions after the same fixed program and charge only real model calls', async () => {
  const rows = await csv('selection-controlled')
  assert.equal(rows.length, 10)
  const cases = Map.groupBy(rows, r => r.seed)
  assert.deepEqual([...cases.keys()], ['353','359'])
  assert.equal(new Set(rows.map(r => r.openingHash)).size, 1)
  assert.match(rows[0].openingHash, /^[a-f0-9]{64}$/)
  for (const [seed, pair] of cases) {
    const fixture = toolCase('dispatch', +seed)
    assert.equal(new Set(pair.map(r => r.normalizedInitial)).size, 1)
    assert.equal(pair[0].arm, seed === '353' ? 'P' : 'Q')
    for (const arm of ['P','Q']) {
      const group = pair.filter(r => r.arm === arm)
      const ref = sessions.find(s => s.arm === arm)
      assert.equal(group[0].sourceShown,'1')
      assert.equal(group[0].countsShown,arm === 'P' ? '0' : '1')
      const last = group.findLastIndex(r => +r.changed)
      assert.ok(last >= 0 && group.some((r,i) => +r.check && i >= last))
      assert.equal(group.at(-1).correct,'1')
      for (const [i,r] of group.entries()) {
        assert.equal(+r.request,i+1)
        assert.equal(r.filesHash,key(fixture.files))
        assert.equal(r.promptHash,hash(fixture.prompt))
        for (const k of ['model','effort','preset','version','systemHash','toolsHash','packageHash']) assert.equal(r[k],ref[k])
        for (const k of ['passed','scope','source','verified','exact','prefix']) assert.equal(r[k],'1')
        assert.equal(r.common,r.previous)
        if (i) assert.equal(r.previous,group[i-1].messages)
        assert.equal(+r.input, +r.uncached + +r.cached)
        assert.equal(+r.cacheWrite,0)
        assert.equal(+r.total,+r.input + +r.output)
        assert.equal(+r.dispatches,r.actions.split(' ').filter(Boolean).length)
        assert.equal(+r.growth,i ? +r.input - +group[i-1].input : 0)
        assert.equal(+r.tail,i ? +group[i-1].input - +r.cached : 0)
      }
    }
  }
  for (const arm of ['P','Q']) {
    const group = rows.filter(r => r.arm === arm)
    const first = group.filter(r => +r.request === 1)
    const later = group.filter(r => +r.request > 1)
    const values = (g,...fields) => fields.map(k => fmt(sum(g,k)))
    row(doc,[arm, '2/2', group.length, ...values(first,'toolBytes','input','cached','uncached'),
      ...values(later,'uncached'), ...values(group,'output')])
  }
  assert.ok(doc.includes('共 ' + fmt(calls.length + rows.length) + ' 次真实模型请求'))
})

test('offline diagnostics keep the failed task in the score and link its received evidence by hash', async () => {
  const checks = await csv('selection-diagnostics')
  const lookup = (style, arm) => checks.find(r => r.style === style && r.arm === arm)
  const failure = sessions.find(s => s.seed === '383' && s.arm === 'Q')
  assert.deepEqual([failure.passed, failure.exact, failure.scope, failure.source],['0','0','1','1'])
  const failedRows = traces.get(byCase(failure))
  assert.equal(failedRows.length,4)
  for (const [i,r] of failedRows.slice(1).entries()) {
    const step = 'originalStep' + (i+1)
    for (const a of ['Q','S']) {
      const proof = lookup(step,a)
      assert.equal(proof.projectionHash,r.toolHash)
      assert.equal(proof.bytes,r.toolBytes)
      assert.equal(proof.onlineMatch,'1')
    }
  }
  for (const a of ['I','Q','S']) {
    const end = lookup('originalStep3',a)
    assert.equal(end.evidence,'1')
    assert.equal(end.bytes,'681')
    assert.equal(lookup('computed',a).evidence,'1')
  }
  const footer = calls.find(r => r.seed === '367' && r.arm === 'Q' && +r.request === 2)
  assert.equal(footer.toolHash,lookup('trailingCount','Q').projectionHash)
  for (const a of ['Q','S']) {
    const r = lookup('trailingCount',a)
    assert.equal(r.evidence,'1')
    assert.ok(doc.includes(fmt(+r.bytes) + ' 字节'))
  }
  for (const a of ['P','Q','S']) {
    assert.equal(lookup('mixed',a).bytes,'13549')
    assert.equal(lookup('mixed',a).evidence,'0')
    for (const style of ['named','array','json']) {
      assert.equal(lookup(style,a).evidence, a === 'P' ? '0' : '1')
      if (a !== 'P') assert.ok(+lookup(style,a).bytes < +lookup(style,'P').bytes)
    }
  }
})
