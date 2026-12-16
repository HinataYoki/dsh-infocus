import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { toolCase } from '../integration/benchmark_batches.mjs'
import { csv, fmt, hash, key, read, sum, table, verifyRequests } from './benchmark-tables.js'

const plan = [
  ['matrix', 787, 'AB'], ['combined', 797, 'BA'], ['context', 809, 'BA'], ['review', 811, 'AB'],
  ['align', 821, 'BA'], ['dispatch', 823, 'AB'], ['rename', 827, 'AB'], ['exports', 829, 'BA'],
]
const sessions = await csv('release')
const requests = await csv('release-requests')
const openings = await csv('release-openings')
const report = await read('release.md')
const guide = await readFile(new URL('../README.md', import.meta.url), 'utf8')
const arms = ['A', 'B']
const packages = {
  A: '9fa080ce6eed44ff9d086e45447e161bdf94198d5f6b1c357be1dc64ff387ce4',
  B: '45afaa3ae772d598592ee321bd3f6cb219bb0e03ea32bdcb82f4b93395673150',
}
const pair = task => arms.map(arm => sessions.find(s => s.task === task && s.arm === arm))
const both = plan.map(([task]) => pair(task)).filter(rows => rows.every(s => s.passed === '1'))
const check = cells => assert.ok(report.includes(table(cells)), table(cells))
const rate = runs => (100 * sum(runs, 'postCached') / sum(runs, 'postInput')).toFixed(2) + '%'

test('0.1.1 and 0.1.5 use identical default openings, fresh inputs and balanced order', async () => {
  assert.equal(sessions.length, 16)
  assert.deepEqual(openings.map(r => r.arm), arms)
  const [{ arm, packageHash, ...before }, { arm: next, packageHash: bundle, ...after }] = openings
  assert.deepEqual(before, after)
  assert.equal(before.entries, '29')
  assert.deepEqual([arm, next, packageHash, bundle], ['A', 'B', packages.A, packages.B])
  for (const sha of Object.values(packages)) assert.ok(report.includes(sha))
  const priorSeeds = new Set((await csv('batches')).map(s => +s.seed))
  for (const [task, seed, order] of plan) {
    assert.ok(!priorSeeds.has(seed))
    const f = toolCase(task, seed)
    const [a, b] = pair(task)
    assert.equal(a.normalizedInitial, b.normalizedInitial)
    assert.match(a.normalizedInitial, /^[a-f0-9]{64}$/)
    assert.equal(a.firstInput, b.firstInput)
    for (const s of [a, b]) {
      assert.deepEqual([+s.seed, s.order, s.filesHash, s.promptHash, s.openingHash],
        [seed, String(order.indexOf(s.arm) + 1), key(f.files), hash(f.prompt), ''])
      assert.deepEqual([s.trial, s.mode, s.model, s.effort, s.preset, s.version],
        ['acceptance', 'natural', 'opencode-go/deepseek-v4.1-flash', 'high', 'focus_ptc', '0.3.0-rc.2'])
      assert.equal(s.packageHash, packages[s.arm])
      assert.equal(s.systemHash, before.systemHash)
      assert.equal(s.toolsHash, before.toolsHash)
      assert.equal(s.passed, String(Number([s.scope, s.exact, s.source, s.verified].every(v => v === '1' || v === ''))))
      assert.equal(s.verified !== '', f.targets.length > 0)
      assert.equal(s.firstCorrect !== '', f.targets.length > 0)
      assert.equal(s.source !== '', !f.targets.length || ['dispatch', 'exports'].includes(task))
    }
  }
})

test('release receipts reconcile usage, cache prefixes and tool activity with all requests', async () => {
  verifyRequests(sessions, requests, new Set((await csv('selection-tools')).map(r => r.tool)))
  assert.equal(sum(requests, 'real'), requests.length)
  assert.ok(report.includes(`${sessions.length} 个会话、${requests.length} 次真实请求`))
})

test('release tables include all failures and only compare jointly passing pairs', () => {
  for (const [task, seed, order] of plan) {
    const p = pair(task)
    const metrics = p.every(s => +s.passed)
      ? ['requests', 'postUncached', 'output'].map(k => p.map(s => fmt(+s[k])).join(' → '))
      : ['—', '—', '—']
    check([`\`${task}\``, seed, order, ...p.map(s => +s.passed ? '通过' : '未通过'), ...metrics])
  }
  for (const [i, arm] of arms.entries()) {
    const all = sessions.filter(s => s.arm === arm)
    const runs = both.map(p => p[i])
    const version = i ? '0.1.5' : '0.1.1'
    const values = (...keys) => keys.map(k => fmt(sum(runs, k)))
    const edits = runs.filter(s => s.verified !== '')
    const summary = table([version, `${sum(all, 'passed')}/${all.length}`, `${sum(edits, 'sameStep')}/${edits.length}`,
      ...values('requests', 'postUncached', 'output'), rate(runs)])
    assert.ok(guide.includes(summary), summary)
    check([version, `${sum(all, 'passed')}/${all.length}`, runs.length,
      ...values('requests', 'programs', 'dispatches', 'postUncached', 'output'), rate(runs)])
    check([version, ...values('firstInput', 'firstCached', 'firstUncached', 'postInput', 'postCached', 'growth', 'tail')])
    check([version, ...values('toolBytes', 'reasoning', 'editCheckOutput', 'finalOutput', 'readbacks', 'afterCheckPrograms')])
  }
})

test('release findings separate checks, tool choices and the influence of the log task', () => {
  const groups = arms.map((_, i) => both.map(p => p[i]))
  const edits = groups.map(g => g.filter(s => s.verified !== ''))
  const reads = groups.map(g => g.filter(s => s.verified === ''))
  const other = groups.map(g => g.filter(s => s.task !== 'combined'))
  const compare = (sets, key) => sets.map(rows => fmt(sum(rows, key)))
  const mentions = (...values) => {
    for (const value of values) assert.ok(report.includes(value), value)
  }
  for (const g of groups) {
    assert.equal(sum(g, 'firstCorrect'), 4)
    assert.equal(sum(g, 'usedTarget'), 0)
    assert.equal(sum(g, 'allFive'), 1)
  }
  const share = edits.map(g => (100 * sum(g, 'editCheckOutput') / sum(g, 'output')).toFixed(1) + '%')
  const drop = k => (100 * (1 - sum(groups[1], k) / sum(groups[0], k))).toFixed(1) + '%'
  mentions(...compare(reads, 'postUncached'), ...compare(reads, 'output'), ...compare(edits, 'output'),
    ...compare(other, 'output'), ...compare(other, 'postUncached'), ...share, drop('postUncached'), drop('output'))
  mentions(...groups.map(g => fmt(sum(g, 'firstUncached') + sum(g, 'postUncached'))))
  assert.deepEqual(edits.map(g => sum(g, 'sameStep')), [3, 4])
  assert.deepEqual(edits.map(g => sum(g, 'afterCheckPrograms')), [3, 0])
  const actions = arms.map(arm => requests.filter(r => r.arm === arm).flatMap(r => r.actions.split(' ')))
  assert.deepEqual(actions.map(a => a.filter(t => t === 'read_files').length), [2, 1])
  assert.ok(actions.flat().every(t => !['rename_identifier', 'replace_many', 'grep_context'].includes(t)))
  for (const task of ['combined', 'rename']) {
    const [a, b] = pair(task)
    if (a.passed === '1' && b.passed === '1') mentions(fmt(Math.abs(+a.output - +b.output)))
  }
})
