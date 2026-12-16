import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { scriptedControls, scriptedShared, scriptedViews } from '../integration/benchmark_shared.mjs'

const docs = new URL('../docs/', import.meta.url)
const read = file => readFile(new URL(file, docs), 'utf8')
const report = await read('benchmark-go-shared.md')
async function csv(suffix, stem = 'benchmark-go-shared') {
  const [header, ...lines] = (await read(stem + suffix + '.csv')).trimEnd().split(/\r?\n/)
  const keys = header.split(',')
  return lines.map(line => {
    const cells = line.split(',')
    assert.equal(cells.length, keys.length)
    return Object.fromEntries(keys.map((key, i) => [key, cells[i]]))
  })
}
const sum = (rows, key) => rows.reduce((n, row) => n + Number(row[key]), 0)
const id = row => [row.stage, row.task, row.preset, row.pair, row.shared, row.order, row.attempt].join('/')
const fmt = n => n.toLocaleString('en-US')

test('shared benchmark reconciles usage, actions, prefixes and both arms of each comparison', async () => {
  const sessions = await csv('')
  const requests = await csv('-requests')
  const groups = Map.groupBy(requests, id)
  assert.equal(sessions.length, 18)
  assert.equal(groups.size, sessions.length)
  assert.equal(requests.length, 67)
  assert.equal(sum(requests, 'total'), 1138849)
  assert.equal(sum(requests, 'proxyUsage'), 62)
  assert.equal(requests.filter(r => +r.request > 1).length, 49)
  const pairs = Map.groupBy(sessions, s => [s.task, s.preset, s.pair].join('/'))
  assert.equal(pairs.size, 9)
  for (const pair of pairs.values()) {
    for (const key of ['order', 'shared']) {
      assert.deepEqual(pair.map(s => +s[key]).sort(), key === 'order' ? [1, 2] : [0, 1])
    }
    for (const key of ['systemHash', 'toolsHash']) assert.equal(pair[0][key], pair[1][key])
  }
  for (const s of sessions) {
    const rows = groups.get(id(s))
    assert.equal(rows.length, +s.requests)
    assert.equal(+s.firstInput, +rows[0].input)
    for (const key of ['total', 'input', 'cached', 'uncached', 'cacheWrite', 'output', 'toolBytes']) {
      assert.equal(sum(rows, key), +s[key], key)
    }
    assert.equal(sum(rows.slice(1), 'uncached'), +s.postFirstUncached)
    assert.equal(s.reasoning, rows.some(r => !r.reasoning) ? '' : String(sum(rows, 'reasoning')))
    const actions = rows.flatMap(r => r.actions ? r.actions.split(' ') : [])
    assert.equal(actions.length, +s.rootCalls + +s.dispatches)
    assert.equal(+s.passed, Number(!!(+s.answerOK && +s.commandOK && +s.exactFiles)))
    for (const [i, r] of rows.entries()) {
      assert.equal(+r.request, i + 1)
      assert.equal(+r.total, +r.input + +r.output)
      assert.equal(+r.input, +r.cached + +r.uncached + +r.cacheWrite)
      assert.equal(r.commonMessages, r.previousMessages)
      assert.deepEqual([r.historyPreserved, r.toolsChanged, r.systemChanged], ['1', '0', '0'])
      if (!+r.proxyUsage) {
        assert.equal(r.stage, 'E')
        assert.equal(i, rows.length - 1)
        assert.equal(r.reasoning, '')
      } else assert.ok(r.reasoning && +r.reasoning <= +r.output)
      if (!i) {
        assert.deepEqual([r.toolBytes, r.previousMessages, r.inputDelta, r.inputMinusPreviousStep], ['0', '0', '', ''])
      } else {
        assert.equal(+r.inputDelta, +r.input - +rows[i - 1].input)
        assert.equal(+r.inputMinusPreviousStep, +r.inputDelta - +rows[i - 1].output)
      }
    }
  }
  for (const [stage, label] of [['E', '日志'], ['F', '配置']]) {
    const byStage = sessions.filter(s => s.stage === stage)
    for (const [preset, title] of [['standard', 'Standard'], ['ptc', 'PTC'], ['flash', 'Flash']]) {
      const rows = byStage.filter(s => s.preset === preset)
      const arms = ['0', '1'].map(k => rows.filter(s => s.shared === k))
      assert.equal(arms[0].length, stage === 'E' ? 2 : 1)
      const fields = ['passed', 'requests', 'toolBytes', 'uncached', 'output', 'total']
      const line = fields.map(k => arms.map(a => fmt(sum(a, k)) + (k === 'passed' ? '/' + a.length : '')).join(' → '))
      assert.ok(report.includes('| ' + stage + ' ' + label + ' · ' + title + ' | ' + line.join(' | ') + ' |'))
    }
  }
  const excluded = await csv('-excluded')
  assert.equal(excluded.length, 4)
  assert.equal(sum(excluded, 'total'), 232730)
  assert.equal(sum(excluded, 'requests') - sum(excluded, 'usageReported'), 1)
  for (const row of excluded) assert.equal(+row.total, +row.uncached + +row.cached + +row.cacheWrite + +row.output)
})

test('every archived replay has a matching fixture, preserved prefix and expected data policy', async () => {
  const rows = await csv('-replay')
  const expected = new Set()
  for (const profile of ['standard', 'ptc', 'flash', 'live']) {
    for (const item of scriptedShared(profile !== 'standard')) expected.add(['offline', profile, item.id].join('/'))
  }
  for (const profile of ['ptc', 'flash']) {
    for (const item of scriptedViews(profile === 'ptc' ? 'pwsh' : 'fl_bash')) expected.add(['views', profile, item.id].join('/'))
  }
  for (const item of scriptedControls()) expected.add('controls/ops/' + item.id)
  assert.equal(rows.length, 58)
  assert.equal(sum(rows, 'control'), 26)
  for (const row of rows) {
    assert.ok(expected.delete([row.suite, row.preset, row.scenario].join('/')))
    for (const field of ['valid', 'prefixOff', 'prefixOn', 'sameTools', 'sameSystem']) assert.equal(row[field], '1')
    for (const field of ['sameChildSizes', 'sameChildContent']) assert.equal(row[field], row.preset === 'standard' ? '' : '1')
    assert.equal(row.identical, row.control)
    if (+row.control) assert.equal(row.offBytes, row.onBytes)
    else assert.ok(+row.onBytes > 0 && +row.onBytes < +row.offBytes)
  }
  assert.equal(expected.size, 0)
})

test('historical opportunity counts use the same DeepSeek public sessions as benchmark-high', async () => {
  const rows = await csv('-coverage')
  const key = r => [r.package, r.version, r.preset, r.task].join('/')
  const archive = (await csv('', 'benchmark-high')).filter(r => r.suite === 'public' &&
    r.model === 'opencode-go/deepseek-v4.1-flash' && r.package !== 'dsh-infocus')
  const remaining = new Map(archive.map(r => [key(r), r]))
  assert.equal(remaining.size, 40)
  for (const row of rows) {
    const original = remaining.get(key(row))
    assert.ok(remaining.delete(key(row)))
    for (const field of ['model', 'input', 'requests', 'toolBytes']) assert.equal(row[field], original[field])
    const calls = ['read', 'grep', 'pwsh', 'bash', 'fl_bash', 'ops_discover_tool', 'ops_read_files', 'ops_grep', 'other']
    assert.equal(calls.reduce((n, k) => n + Number(row[k]), 0), +row.calls)
  }
  assert.equal(remaining.size, 0)
  for (const group of Map.groupBy(rows, r => r.profile).values()) {
    assert.equal(group.length, 8)
    const count = ['read', 'grep', 'pwsh', 'bash', 'fl_bash'].reduce((n, k) => n + sum(group, k), 0)
    const repeated = group.reduce((n, r) => n + r.firstInput * r.requests, 0)
    const percentage = (100 * repeated / sum(group, 'input')).toFixed(1)
    assert.ok(report.includes('| ' + count + ' / ' + sum(group, 'calls') + ' | ' + fmt(sum(group, 'toolBytes')) + ' | ' + percentage + '% |'))
  }
})
