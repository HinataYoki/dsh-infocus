import assert from 'node:assert/strict'
import test from 'node:test'
import { checkEvidence, logEvidence } from '../src/evidence.js'
import { classify, compactBlocks, foldedStream } from '../src/presentation.js'
import { ProgramOutput } from '../src/output.js'
import { evidenceFiles, evidenceGrade, evidenceOpening, evidenceVisible, expectedEvidence } from '../integration/benchmark_receipts.mjs'

// Independently interpret only the documented decimal and literal grammar.
// Never execute a string from a receipt, including in the tests.
function expand(rule, variable, value) {
  let text = ''
  while (rule) {
    const term = /^("(?:[^"\\]|\\.)*"|zeroPad\([LN](?:[+-]\d+)?,\d+\)|\([LN][+-]\d+\)|[LN])(?= \+ |$)/u.exec(rule)?.[0]
    assert.ok(term, rule)
    if (term.startsWith('"')) text += JSON.parse(term)
    else {
      const [, name, offset, width] = /([LN])([+-]\d+)?(?:,(\d+))?/.exec(term)
      assert.equal(name, variable)
      text += String(value + Number(offset ?? 0)).padStart(Number(width ?? 1), '0')
    }
    rule = rule.slice(term.length + 3)
  }
  return text
}

function restoreLog(summary, count) {
  const lines = summary.split('\n')
  const [note] = lines.splice(1, 1)
  const recipe = /Exact unlisted line L = (.*)\]$/.exec(note)?.[1]
  assert.ok(recipe)
  const data = new Map()
  for (const line of lines) {
    const [, n, row] = /^(\d+)(?:: |\t)(.*)$/.exec(line)
    assert.ok(!data.has(+n))
    data.set(+n, row)
  }
  assert.ok(note.includes((count - data.size) + ' '))
  return Array.from({ length: count }, (_, i) => data.get(i + 1) ?? expand(recipe, 'L', i + 1))
}

test('independent decoder reproduces every source row including literals, padding, duplicates and late deviations', () => {
  let state = 73
  const draw = n => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) % n
  for (let k = 0; k < 96; k++) {
    const base = draw(1400)
    const rows = Array.from({ length: 125 + draw(510) }, (_, i) => {
      let row = 'INFO ["西 + 东"] \\worker\\02 🚀 '
      if (k % 4) row += 'pos=' + String(base + i).padStart(5, '0')
      if (k % 4 > 1) row += ' batch=' + (77987 + i)
      if (k % 4 > 2) row += ' v2 idx=' + String(i).padStart(3, '0') + ' end'
      return row
    })
    rows[0] = 'NOTICE launch'
    rows[16] = rows[59] = 'WARN unchanged'
    rows[62] += ' side effect'
    rows[105] = 'INFO ["西 + 东"] \\worker\\02 🚀 pos=123456'
    rows[111] = 'INFO unexpected\t field'
    if (k % 2) rows[rows.length - 1] = 'ERROR end'
    const numbered = k % 3 !== 0
    const printed = numbered ? rows.map((s, i) => i + 1 + (k % 2 ? ': ' : '\t') + s) : rows
    const shown = logEvidence(printed, 4096, numbered, classify)
    assert.ok(shown && Buffer.byteLength(shown) <= 4096)
    assert.deepEqual(restoreLog(shown, rows.length), rows)
    assert.equal(logEvidence(printed, Buffer.byteLength(shown) - 1, numbered, classify), undefined)
  }
})

test('verified command groups retain a rare ordinary success, a reset, a missing ID, a duplicate and interleaved lines', () => {
  const rows = Array.from({ length: 250 }, (_, i) => 'ok ' + (i + 51) + ' - region=东 batch=' + String(i).padStart(4,'0'))
  rows[44] = 'ok 95 - region=南 batch=0004'
  rows[72] = 'ok 123 - region=东 batch=1099'
  rows[81] += ' # SKIP'
  rows.splice(108, 1)
  rows.splice(155, 0, rows[155])
  rows.splice(190, 0, 'NOTICE cache reset')
  rows.push(...rows.slice(0, 42))
  for (const sep of ['\n', '\r\n']) {
    const source = rows.join(sep) + sep
    const shown = foldedStream({ kind: 'foreground', exitCode: 0, stdout: { text: source }, stderr: { text: '' } })
    assert.match(shown, /IDs not consecutive/)
    for (const row of [rows[44], rows[72], rows[81], rows[107], rows[108], rows[190]]) assert.ok(shown.includes(row))
    const recipe = /Omitted row for ID N = (.*)\]/.exec(shown)[1]
    const restored = []
    for (const row of shown.split(sep)) {
      const group = /^\[InFocus: (\d+) ok rows omitted \((\d+) rows in group\)/.exec(row)
      if (!group) restored.push(row)
      else {
        const first = Number(/^ok (\d+)/.exec(restored.at(-1))[1])
        assert.equal(Number(group[1]) + 2, Number(group[2]))
        for (let i = 1; i <= +group[1]; i++) restored.push(expand(recipe, 'N', first + i))
      }
    }
    assert.equal(restored.join(sep), source)
  }
})

test('one consecutive block exposes every exceptional ID and reconstructs both ends without subgroups', () => {
  for (const eol of ['\n', '\r\n']) for (const first of [1, 41]) for (const tail of ['', eol]) {
    const rows = Array.from({ length: 200 }, (_, i) => 'ok ' + (i + first) + ' - job=' + (i + 220) + ' pool=blue')
    for (const i of [0, 15, 16, 80, 199]) rows[i] = rows[i].replace('blue', i < 16 ? 'red' : 'gray')
    const source = 'setup' + eol + rows.join(eol) + eol + 'digest=73A' + tail
    const summary = foldedStream({ exitCode: 0, stdout: { text: source }, stderr: { text: '' } })
    assert.match(summary, /stdout has 200 ok rows/)
    assert.match(summary, /pool counts red=2 blue=195 gray=3\. 195 regular rows\. All 5 exceptions shown verbatim/)
    assert.ok(!summary.includes('job counts') && summary.startsWith('setup' + eol) && summary.endsWith('digest=73A' + tail))
    const rule = /Exact unlisted row for ID N = (.*)\]/.exec(summary)[1]
    const visible = new Map(summary.split(eol).flatMap(row => /^ok /.test(row) ? [[+row.split(' ')[1], row]] : []))
    assert.equal(visible.size, 5)
    assert.deepEqual(rows.map((_, i) => visible.get(i + first) ?? expand(rule, 'N', i + first)), rows)
  }
})

test('field totals are optional, case-sensitive and scoped to one complete record class', () => {
  const lines = Array.from({ length: 100 }, (_, i) => 'INFO pool=Blue id=' + i)
  lines[11] = 'WARN pool=RED id=11'
  lines[77] = 'INFO id=77 pool=blue'
  const shown = logEvidence(lines, 4096, false, classify)
  assert.match(shown, /INFO pool counts Blue=98 blue=1\./)
  assert.ok(!shown.includes('RED='))
  const tight = logEvidence(lines, Buffer.byteLength(shown) - 1, false, classify)
  assert.ok(!tight.includes('pool counts'))
  assert.deepEqual(restoreLog(tight, lines.length), lines)
  for (const invalid of ['id=2', 'bad=0 pool=Blue id=1', 'id=2 pool=a pool=a', 'pool="blue" id=1', 'pool=blue id=1 note']) {
    const changed = lines.with(21, 'INFO ' + invalid)
    const view = logEvidence(changed, 4096, false, classify)
    assert.ok(!view.includes('pool counts'))
    assert.deepEqual(restoreLog(view, changed.length), changed)
  }
})

test('a test-like prefix does not prove numeric continuity or permit hiding heterogeneous labels', () => {
  for (const prefix of ['ok ', 'PASS ', '✓ ']) {
    const texts = Array.from({ length: 150 }, (_, i) => prefix + (i + 1) + ' - step ' + (i * 37 % 59))
    assert.equal(checkEvidence(texts, classify), undefined)
    assert.equal(foldedStream({ exitCode: 0, stdout: { text: texts.join('\n') }, stderr: { text: '' } }), undefined)
  }
  const normal = Array.from({ length: 200 }, (_, i) => 'ok ' + (i + 1) + ' - item-' + i)
  for (const row of ['ok 0004 - bad numbering', 'ok 0 - zero', 'ok 9 - text\rprogress', 'ok 1x - ambiguous', 'PASS other suite']) {
    assert.equal(checkEvidence(normal.with(77, row), classify), undefined)
  }
})

test('an uncertain read cannot create full evidence or a reusable preview', () => {
  const rows = evidenceFiles('ledger')['worker.log'].trimEnd().split('\n')
  const lines = rows.map((text, i) => ({ number: i + 1, text }))
  const file = { path: 'worker.log', lines, offset: 1, totalLines: rows.length }
  const text = '<path>worker.log</path>\n<type>file</type>\n<content>\n' + rows.map((s,i) => i + 1 + ': ' + s).join('\n') + '\n</content>'
  const body = rows.join('\n') + '\n'
  const blocks = [{ type: 'text', text }]
  for (const flags of [{ truncated: true }, { aborted: true }, { canceled: true }, { sandbox: { denied: true } },
    { timedOut: true }, { status: 'pending' }, { lines: lines.with(16, { ...lines[16], truncated: true }) }]) {
    const value = { ...file, ...flags }
    const shown = compactBlocks('read', {}, value, blocks)
    assert.ok(!shown[0].text.includes('All level counts'))
    const program = new ProgramOutput()
    program.remember({ name: 'read' }, { value, content: blocks }, shown)
    const content = [{ type: 'text', text: body }]
    assert.equal(program.compact({ content, value: { logs: [body] } }), content)
  }
})

test('a partial parent or a second preview budget cannot preserve a misleading completeness claim', () => {
  const rows = evidenceFiles('ledger')['worker.log'].trimEnd().split('\n')
  const lines = rows.map((text, i) => ({ number: i + 1, text }))
  const program = new ProgramOutput(), logs = []
  for (let i = 1; i <= 24; i++) {
    const path = 'job-' + i + '.log'
    const value = { path, lines, offset: 1, totalLines: rows.length }
    const text = '<path>' + path + '</path>\n<type>file</type>\n<content>\n' +
      rows.map((s,i) => i + 1 + ': ' + s).join('\n') + '\n\n(End of file - total ' + rows.length + ' lines)\n</content>'
    const content = [{ type: 'text', text }]
    const shown = compactBlocks('read', {}, value, content)
    assert.ok(shown[0].text.includes('All exceptions shown.'))
    program.remember({ name: 'read', arguments: { file_path: path } }, { value, content }, shown)
    logs.push(shown[0].text + '\n')
  }
  const content = [{ type: 'text', text: logs.join('') }]
  for (const problem of [{ incomplete: 'limit' }, { cancelled: true }, { status: 'running' }, { truncated: true }]) {
    assert.equal(program.compact({ content, value: { logs, ...problem } }), content)
  }
  const shown = program.compact({ content, value: { logs } })[0].text
  assert.ok(Buffer.byteLength(shown) <= 12288 && shown.includes('bytes of file preview omitted'))
  assert.doesNotMatch(shown, /All exceptions shown|All level counts/)
})

test('silent successful edits disclose actual changed paths and verification scope without duplicating visible results', () => {
  const value = { status: 'passed', checked: 7, total: 3, changes: [{ path: 'routes/a.json' }, { path: 'b.json' }],
    testResult: { exit: '0', output: '3 passed' } }
  const content = [{ type: 'text', text: 'result' }]
  const program = new ProgramOutput()
  program.remember({ name: 'replace_many', arguments: { test: 'npm test' } }, { value, content }, content)
  const silent = program.withReceipts([], { value: { logs: [] } })[0].text
  assert.match(silent, /Text verified in 7 candidate files before tests\./)
  assert.match(silent, /passed \(exit 0\)[\s\S]*Changed: routes\/a.json, b.json/)
  assert.equal(program.withReceipts(content, { value: { logs: ['visible'] } }), content)
})

test('evidence trial separates observed facts from answer quality and protects the exact integer and string types', () => {
  for (const task of ['ledger', 'shards', 'checks', 'combined']) {
    const files = evidenceFiles(task)
    const answer = expectedEvidence(task, files)
    assert.ok(evidenceGrade(task, files, JSON.stringify(answer)).exact)
    assert.ok(!evidenceGrade(task, files, JSON.stringify({ ...answer, extra: true })).exact)
    assert.ok(!evidenceGrade(task, files, 'Answer ' + JSON.stringify(answer)).exact)
    if (task === 'combined') continue
    assert.ok(!Object.values(evidenceVisible(task, files, '')).some(Boolean))
    assert.equal(evidenceOpening(task, 'ptc').name, 'run_code')
    if (task === 'checks') {
      const text = '[InFocus: 275 passing tests omitted (' + answer.count + ' rows in group)]\ndigest=' + answer.digest + '\n[exit code: 0]'
      assert.deepEqual(evidenceVisible(task, files, text), { sampled: false, count: true, digest: true, status: true })
      assert.ok(!evidenceGrade(task, files, JSON.stringify({ ...answer, outside: answer.outside.toReversed() })).exact)
      assert.ok(!files['inspect-routes.cjs'].includes(answer.digest))
    }
    if (task === 'shards') assert.ok(!evidenceGrade(task, files, JSON.stringify({ ...answer, part: +answer.part })).exact)
    if (task === 'ledger') assert.ok(!evidenceGrade(task, files, JSON.stringify({ ...answer, warn: answer.warn + 1 })).exact)
  }
  assert.throws(() => evidenceFiles('unknown'), RangeError)
  assert.throws(() => evidenceOpening('combined', 'standard'), RangeError)
})
