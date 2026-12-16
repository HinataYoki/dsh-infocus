import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { deliveryFiles, deliveryPrompt } from '../integration/benchmark_delivery.mjs'
import { evidenceFiles, evidencePrompt } from '../integration/benchmark_receipts.mjs'
import { csv, fmt, hash, key, read, sum, table } from './benchmark-tables.js'

const sessions = await csv('guidance')
const requests = await csv('guidance-requests')
const report = (await read('guidance.md')).replaceAll('\r\n', '\n')
const arms = ['I', 'J']
const logTask = r => r.task === 'combined'
const session = r => [r.task, r.seed, r.arm].join('/')
const traces = Map.groupBy(requests, session)
const row = (doc, cells) => assert.ok(doc.includes(table(cells)), table(cells))

test('guidance comparison changes only the intended part of the opening', async () => {
  const tools = await csv('guidance-tools')
  assert.equal(new Set(tools.map(r => r.tool)).size, 29)
  for (const r of tools) {
    assert.equal(+r.totalBytes, +r.commentBytes + +r.argumentBytes + +r.returnBytes)
  }
  const own = ['read_files', 'grep_context', 'rename_identifier', 'replace_many']
  assert.equal(sum(tools.filter(r => own.includes(r.tool)), 'totalBytes'), 1711)
  assert.equal(sum(tools, 'totalBytes') + 56, 16336 + 5592)
  const texts = [...report.matchAll(/```text\n([\s\S]*?)\n```/g)].map(m => m[1])
  assert.deepEqual(texts.map(text => Buffer.byteLength(text)), [689, 669])
  assert.equal(new Set(sessions.map(s => s.toolsHash)).size, 1)
  for (const prop of ['systemHash', 'packageHash']) {
    assert.equal(new Set(sessions.map(s => s[prop])).size, 2)
    for (const arm of arms) {
      assert.equal(new Set(sessions.filter(s => s.arm === arm).map(s => s[prop])).size, 1)
    }
  }
  const pairs = Map.groupBy(sessions, s => s.seed)
  assert.deepEqual([...pairs.keys()], ['191', '197', '199', '211'])
  const tasks = { combined: '核对', dispatch: '配送', exports: '包入口' }
  for (const [seed, pair] of pairs) {
    const [a, b] = arms.map(arm => pair.find(s => s.arm === arm))
    assert.equal(pair.length, 2)
    assert.deepEqual(pair.map(r => r.order), ['1', '2'])
    assert.equal(a.task, b.task)
    assert.equal(a.normalizedInitial, b.normalizedInitial)
    assert.equal(a.firstInput - b.firstInput, 6)
    for (const s of pair) {
      const files = logTask(s) ? evidenceFiles : deliveryFiles
      const prompt = logTask(s) ? evidencePrompt : deliveryPrompt
      assert.equal(s.filesHash, key(files(s.task, +seed)))
      assert.equal(s.promptHash, hash(prompt(s.task)))
      assert.ok(report.includes(s.packageHash))
      assert.deepEqual([s.model, s.version], ['opencode-go/deepseek-v4.1-flash', '0.3.0-rc.2'])
    }
    const fields = ['requests', 'dispatches', 'toolBytes', 'postUncached', 'output']
    row(report, [tasks[a.task] + ' ' + seed, pair[0].arm, ...fields.map(k => fmt(+a[k]) + ' → ' + fmt(+b[k]))])
  }
})

test('every response preserves the previous prefix and reconciles with the workload and usage', () => {
  assert.equal(sessions.length, 8)
  assert.equal(traces.size, sessions.length)
  assert.equal(requests.length, 35)
  for (const s of sessions) {
    const rows = traces.get(session(s))
    assert.equal(rows.length, +s.requests)
    assert.equal(s.checks, s.correct)
    assert.deepEqual([s.passed, s.exact, s.source, s.scope], ['1', '1', '1', '1'])
    assert.equal(s.firstInput, rows[0].input)
    assert.equal(s.firstUncached, rows[0].uncached)
    assert.equal(+s.postUncached, sum(rows.slice(1), 'uncached'))
    let log = false, command = false, logProof = false, commandProof = false
    for (const [i, r] of rows.entries()) {
      assert.equal(+r.request, i + 1)
      assert.deepEqual([r.prefix, r.toolsChanged, r.systemChanged], ['1', '0', '0'])
      assert.equal(r.previous, r.common)
      assert.equal(r.previous, rows[i - 1]?.messages ?? '0')
      assert.equal(r.finish, i === rows.length - 1 ? 'stop' : 'tool_calls')
      assert.equal(+r.input, +r.cached + +r.uncached + +r.cacheWrite)
      assert.equal(+r.total, +r.input + +r.output)
      assert.ok(r.reasoning && +r.reasoning >= 0 && +r.reasoning <= +r.output)
      assert.equal(r.actions.split(' ').filter(Boolean).length, +r.rootCalls + +r.dispatches)
      assert.equal(+r.afterSources, Number(log && command))
      assert.equal(+r.afterProof, Number(logProof && commandProof))
      log ||= r.logCall === '1'
      command ||= r.commandCall === '1'
      logProof ||= r.logProof === '1'
      commandProof ||= r.commandProof === '1'
    }
    if (logTask(s)) {
      assert.ok(log && command && logProof && commandProof)
      assert.equal(s.checks, '8')
    } else {
      assert.equal(s.verified, '1')
      assert.ok(rows.every(r => r.scopeAfter === '1'))
      const first = rows.findIndex(r => +r.changed)
      assert.ok(first >= 0 && rows.slice(0, first + 1).some(r => +r.source))
      assert.ok(rows.slice(rows.findLastIndex(r => +r.changed)).some(r => +r.verified))
      assert.equal(rows.at(-1).validAfter, '1')
      assert.equal(rows[first].validAfter, s.task === 'dispatch' && s.arm === 'J' ? '0' : '1')
    }
    for (const k of ['input', 'cached', 'uncached', 'cacheWrite', 'output', 'reasoning', 'total', 'toolBytes',
      'programBytes', 'rootCalls', 'dispatches', 'readPaths', 'newPaths']) assert.equal(+s[k], sum(rows, k), k)
    const phases = { sourceOutput: ['source', 'collect'], editCheckOutput: ['edit', 'edit+check', 'check'],
      supportOutput: ['support'], followupOutput: ['followup'], answerOutput: ['answer'] }
    for (const [k, names] of Object.entries(phases)) {
      assert.equal(+s[k], sum(rows.filter(r => names.includes(r.phase)), 'output'))
    }
    assert.equal(+s.output, Object.keys(phases).reduce((n, k) => n + Number(s[k]), 0))
  }
})

test('follow-up uncached input reconciles with input growth separately from cold starts', () => {
  for (const arm of arms) {
    for (const checks of [true, false]) {
      const runs = sessions.filter(s => s.arm === arm && logTask(s) === checks)
      let growth = 0, difference = 0, input = 0, cached = 0, count = 0
      for (const s of runs) {
        const rows = traces.get(session(s))
        for (const [i, r] of rows.slice(1).entries()) {
          assert.equal(r.cacheWrite, '0')
          growth += r.input - rows[i].input
          difference += rows[i].input - r.cached
          input += +r.input
          cached += +r.cached
          count++
        }
      }
      const uncached = sum(runs, 'postUncached')
      assert.equal(uncached, growth + difference)
      row(report, [(checks ? '核对 ' : '修复 ') + arm, count, fmt(growth), fmt(difference), fmt(uncached),
        (100 * cached / input).toFixed(2) + '%'])
    }
  }
})

test('guide keeps evidence checks and repairs separate and reports both directions', async () => {
  const guide = await readFile(new URL('../README.md', import.meta.url), 'utf8')
  const byArm = rows => arms.map(a => rows.filter(s => s.arm === a))
  const checks = byArm(sessions.filter(logTask))
  const fixes = byArm(sessions.filter(s => !logTask(s)))
  const fields = ['requests', 'firstUncached', 'postUncached', 'cached', 'output', 'reasoning', 'total']
  for (const [label, groups] of [['核对', checks], ['修复', fixes]]) {
    for (const group of groups) row(report, [label + ' ' + group[0].arm, ...fields.map(k => fmt(sum(group, k)))])
    const score = label === '核对' ? '各 16/16 个字段' : '各 2/2 题'
    const name = label === '核对' ? '日志与命令核对' : '配送与包入口修复'
    const diff = k => groups.map(g => fmt(sum(g, k))).join(' → ')
    row(guide, [name, score, ...['requests', 'postUncached', 'output'].map(diff)])
  }
  for (const [title, k] of [['首次取得任务指定的依据', 'sourceOutput'], ['修改与验证', 'editCheckOutput'],
    ['辅助步骤', 'supportOutput'], ['最终作答', 'answerOutput']]) row(report, [title, ...fixes.map(g => fmt(sum(g, k)))])
  const tools = byArm(requests.filter(r => logTask(r) && r.finish === 'tool_calls'))
  for (const [title, metric] of [['两个来源都已访问后的工具调用', 'afterSources'], ['两份证据均可直接核对后的工具调用', 'afterProof']]) {
    row(report, [title, ...tools.map(g => sum(g.filter(r => +r[metric]), 'rootCalls'))])
  }
  row(report, ['这些工具回复的输出 Token', ...checks.map(g => fmt(sum(g, 'followupOutput')))])
  row(report, ['模型写出的程序字节', ...checks.map(g => fmt(sum(g, 'programBytes')))])
  row(report, ['最终作答的输出 Token', ...checks.map(g => fmt(sum(g, 'answerOutput')))])
})
