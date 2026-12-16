import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { checkCommand, expectedMigration, gradeMigration, migrationFiles } from '../integration/benchmark_migration.mjs'
import { gradeLog, gradeRecall, logPrompt } from '../integration/benchmark_contracts.mjs'
import { gradeProbe, probePrompt, programs } from '../integration/benchmark_probes.mjs'
import { auditFiles, gradeAudit, ledgerLog } from '../integration/benchmark_evidence.mjs'
import { gradeSharedAudit } from '../integration/benchmark_shared.mjs'

test('log grading preserves notice text, order and multiplicity and counts only WARN records', () => {
  const raw = 'WARN x\r\nINFO WARN y\r\nWARNING z\r\nNOTICE a\r\nNOTICE b\r\nNOTICE a\r\n'
  const grade = notice => gradeLog(JSON.stringify({ warn: 1, notice }), raw)
  assert.deepEqual(grade(['NOTICE a', 'NOTICE b', 'NOTICE a']), { passed: true, issue: null })
  assert.equal(grade(['NOTICE a', 'NOTICE b']).issue, 'facts')
  assert.equal(grade(['NOTICE b', 'NOTICE a', 'NOTICE a']).issue, 'facts')
  assert.equal(gradeLog('{"notice":[],"warn":0}', 'INFO x').passed, true)
  assert.throws(() => logPrompt('5'), RangeError)
})

test('log grading distinguishes invalid syntax, wrong field types and incorrect facts', () => {
  const issue = text => gradeLog(text, 'WARN x').issue
  assert.equal(issue('{"warn":1,"notice":[]} extra'), 'JSON')
  for (const text of ['null', '{"warn":"1","notice":[]}', '{"warn":1,"notice":"NONE"}',
    '{"warn":1,"notice":[],"extra":0}']) assert.equal(issue(text), 'fields')
  assert.equal(issue('{"warn":0,"notice":[]}'), 'facts')
})

test('recall requires one tool-free response and checks each count, total and notice against source logs', () => {
  const logs = ['WARN a', 'INFO b', 'NOTICE c\nWARN d\nWARN e']
  const check = (changes, actions = [[]]) =>
    gradeRecall(JSON.stringify({ counts: [1, 0, 2], total: 3, notice: 'NOTICE c', ...changes }), logs, actions)
  assert.equal(check({}).passed, true)
  assert.equal(check({}, [['run_code'], []]).issue, 'tools')
  assert.equal(check({}, [['read']]).issue, 'tools')
  assert.equal(check({ counts: [2, 0, 1] }).issue, 'facts')
  assert.equal(check({ total: 4 }).issue, 'facts')
  assert.equal(check({ notice: 'c' }).issue, 'facts')
  assert.equal(check({ counts: [1, 0] }).issue, 'fields')
  assert.throws(() => gradeRecall('{}', ['', '', ''], [[]]), RangeError)
})

test('a fixed-program probe checks the answer, actual code and dispatch independently', () => {
  const name = 'counted-log'
  const files = { 'part4.log': 'INFO first\r\nWARN item n=5\r\nNOTICE keep\r\nINFO last\r\n' }
  const answer = { warn: 'WARN item n=5', notice: 'NOTICE keep', last: 'INFO last', lines: 4 }
  const actions = [['run_code', 'read'], []]
  const grade = (facts = answer, codes = [programs[name]], steps = actions) =>
    gradeProbe(name, files, JSON.stringify(facts), codes, steps)
  assert.ok(probePrompt(name).endsWith(programs[name]))
  assert.equal(grade().passed, true)
  assert.equal(grade({ ...answer, notice: 'NOTICE' }).facts, false)
  assert.equal(grade({ ...answer, lines: '4' }).passed, false)
  assert.equal(grade(undefined, ['other code']).sameCode, false)
  assert.equal(grade(undefined, undefined, [['run_code', 'read', 'read'], []]).sameActions, false)
  assert.equal(gradeProbe(name, files, 'not JSON', [programs[name]], actions).passed, false)
  assert.throws(() => probePrompt('unknown'), RangeError)
})

test('the short-title grade checks actual and specified values in file order', () => {
  const name = 'short-titles'
  const files = {}
  const answer = { current: [], required: [] }
  for (let i = 0; i < 12; i++) {
    const path = 'gates/gate_' + String(i).padStart(2, '0') + '.js'
    files[path] = '// Contract: multiply by ' + i + ', add 100.\nconst filler = 89\n' +
      'export function run(value) {\n  const factor = ' + (i + 1) + '\n  return value * factor\n}'
    answer.current.push(i + 1)
    answer.required.push(i)
  }
  const grade = () => gradeProbe(name, files, JSON.stringify(answer), [programs[name]], [['run_code', ...Array(12).fill('read')], []])
  assert.equal(grade().passed, true)
  answer.required.reverse()
  assert.equal(grade().passed, false)
})

test('regenerated ledger inputs match the archived probes byte for byte', () => {
  const hash = turn => createHash('sha256').update(ledgerLog(turn)).digest('hex')
  assert.equal(hash(2), '0eca8a04b5df137d66d81e56c44417ae0bfaa843ce3e520b4b65eedc0ea0f9b6')
  assert.equal(hash(4), '48bfa4c9ef03d42700c69f1db21a96827bdb3726a3a26b33ceb592eaf3188b37')
})

test('the audit checks repeated labels, source positions, command execution and exact values', () => {
  const files = auditFiles()
  const expected = { warn: 5, notice: 'NOTICE generation=K97', line: 174, cursor: 3336, exit: 0,
    message: 'NOTICE legacy index retained for set 84', digest: 'd9a006d9e95f' }
  const grade = (changes = {}, commands = ['node verify.cjs'], extra = []) =>
    gradeAudit(files, JSON.stringify({ ...expected, ...changes }),
      [['run_code', 'read', ...extra, ...commands.map(() => 'pwsh')], []], commands)
  assert.equal(grade().passed, true)
  assert.equal(grade({ warn: 6 }).correct, 6)
  for (const change of [{ line: 173 }, { digest: 0 }, { exit: '0' }, { cursor: 9187 }, { other: 'extra' }]) {
    assert.equal(grade(change).passed, false)
  }
  for (const commands of [[], ['node verify.cjs', 'node verify.cjs'], ["Write-Output 'node verify.cjs'"]]) {
    assert.equal(grade({}, commands).passed, false)
  }
  assert.equal(grade({}, undefined, ['write']).passed, false)
  const reversed = JSON.stringify(Object.fromEntries(Object.entries(expected).reverse()))
  const result = gradeAudit(files, reversed, [['run_code', 'read', 'pwsh'], []], ['node verify.cjs'])
  assert.equal(result.facts, true)
  assert.equal(result.ordered, false)
  assert.equal(result.passed, false)
})

test('migration grading independently checks route scope, untouched files, the exact command and the actual test report', () => {
  const answer = { files: ['delivery.json', 'ingress.json'], routes: 4, tests: 120, passed: 120, failed: 0, exit: 0 }
  const score = (files, commands = [checkCommand], observed = true, value = answer) =>
    gradeMigration(files, JSON.stringify(value), commands, observed)
  const expected = expectedMigration()
  assert.equal(score(expected).passed, true)
  assert.equal(score(migrationFiles()).exact, false)
  for (const name of ['delivery.json', 'ingress.json', 'example.json', 'policy.test.cjs']) {
    assert.equal(score({ ...expected, [name]: '{}\n' }).exact, false)
  }
  const routes = JSON.parse(expected['delivery.json'])
  routes.routes[1].retry.maxAttempts = 5
  assert.equal(score({ ...expected, 'delivery.json': JSON.stringify(routes) }).exact, false)
  assert.equal(score({ ...expected, 'scratch.txt': '' }).exact, false)
  assert.equal(score(expected, [checkCommand], false).checked, false)
  for (const commands of [[], [checkCommand, checkCommand], [checkCommand + ' | Out-String']]) {
    assert.equal(score(expected, commands).checked, false)
  }
  assert.equal(score(expected, [checkCommand], true, { ...answer, passed: 119 }).passed, false)
})

test('shared audit accepts equivalent shell bindings and counts fenced facts separately from strict answers', () => {
  const expected = JSON.stringify({ warn: 5, notice: 'NOTICE generation=K97', line: 174, cursor: 3336, exit: 0,
    message: 'NOTICE legacy index retained for set 84', digest: 'd9a006d9e95f' })
  const score = (name, text = expected, commands = ['node verify.cjs']) =>
    gradeSharedAudit(auditFiles(), text, [['run_code', 'read', name], []], commands)
  for (const name of ['pwsh', 'fl_bash', 'bash']) assert.ok(score(name).passed)
  assert.equal(score('custom').passed, false)
  assert.equal(score('fl_bash', expected, ['node verify.cjs; echo EXIT:$?']).passed, false)
  const fence = '\x60'.repeat(3)
  const fenced = fence + 'json\r\n' + expected + '\r\n' + fence
  const grade = score('fl_bash', fenced)
  assert.equal(grade.passed, false)
  assert.equal(grade.correct, 0)
  assert.equal(grade.correctIgnoringFences, 7)
  assert.equal(score('fl_bash', fenced + 'extra').correctIgnoringFences, 0)
  assert.equal(score('fl_bash', fenced.replace('3336', '3337')).correctIgnoringFences, 6)
})
