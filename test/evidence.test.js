import assert from 'node:assert/strict'
import test from 'node:test'
import { apply as register } from '../src/code-tools.js'
import { fileEvidence, logEvidence, nodeTestEvidence } from '../src/evidence.js'
import { inspectionReplacements, printed } from '../src/inspections.js'
import { classify, compactBlocks, foldedStream } from '../src/presentation.js'
import { ProgramOutput } from '../src/output.js'
import { auditFiles } from '../integration/benchmark_evidence.mjs'

const raw = auditFiles()['queue.log']
const rows = raw.trimEnd().split('\n')
const path = '/project/queue.log'
const read = {
  path, offset: 1, totalLines: rows.length,
  lines: rows.map((text, i) => ({ number: i + 1, text })),
}
const block = text => [{ type: 'text', text }]
const numbered = read.lines.map(line => line.number + ': ' + line.text).join('\n')
const head = '<path>' + path + '</path>\n<type>file</type>\n<content>\n'
const tail = '\n\n(End of file - total 480 lines)\n</content>'
const host = head + numbered + tail
const counts = 'All level counts INFO=473 WARN=5 WARNING=1 NOTICE=1'
const wanted = [1, 32, 64, 151, 174, 175, 291, 297, 337, 366, 480]

function preview(calls, text) {
  const program = new ProgramOutput()
  const before = structuredClone(calls)
  for (const [name, value, args = {}] of calls) {
    const content = block('accepted')
    program.remember({ name, arguments: args }, { value, content }, content, '/project')
  }
  const result = { content: block(text), value: { logs: [text] } }
  const compact = program.compact(result)
  assert.deepEqual(result, { content: block(text), value: { logs: [text] } })
  assert.deepEqual(calls, before)
  return compact[0].text
}

function check(text) {
  assert.ok(Buffer.byteLength(text) < 900)
  assert.ok(text.includes(counts))
  assert.ok(text.includes('469 INFO rows omitted'))
  assert.equal(text.match(/WARN retry/g)?.length, 5)
  let position = -1
  for (const n of wanted) {
    const at = text.indexOf(rows[n - 1], position + 1)
    assert.ok(at > position, 'missing or reordered line ' + n)
    position = at
  }
}

test('verified raw, counted, numbered and titled file echoes include all exceptions in order', () => {
  const logs = [raw, '480 ' + raw, '480 480 ' + raw, numbered + '\n', '480 ' + numbered + '\n',
    '=== queue.log ===\n' + raw, '=== queue.log ===\n' + numbered + '\n']
  for (const text of logs) {
    const render = args => preview([['read', read, { file_path: 'queue.log', ...args }]], text)
    const compact = render()
    check(compact)
    for (const n of wanted) assert.ok(compact.includes(n + ': ' + rows[n - 1]))
    assert.ok(compact.includes('Exact unlisted line L = "INFO queue worker=west cursor=" + (L+2999) + " ready"'))
    for (const args of [{ offset: 1 }, { limit: 480 }]) assert.equal(render(args), text)
    const altered = text.replace('cursor=3010', 'cursor=8123')
    assert.equal(preview([['read', read, {file_path:'queue.log'}]], altered), altered)
  }
})

test('native whole reads keep host notices and never claim coverage on partial or filtered pages', () => {
  const render = (value, text, denoise = true) => compactBlocks('read', {}, value, block(text), denoise)[0].text
  const full = render(read, host)
  check(full)
  assert.ok(full.startsWith(head + '1: ' + rows[0]) && full.endsWith(tail))
  for (const change of [{ offset: 2 }, { totalLines: 481 }, { incomplete: 'denied' }, { cancelled: true }]) {
    assert.ok(!render({ ...read, ...change }, host).includes(counts))
  }
  assert.ok(!render(read, host, false).includes(counts))
  const filtered = host.replace('151: INFO', 'redacted')
  assert.equal(render(read, filtered), filtered)
})

test('a batch uses its own display allowance and does not enable summaries on outlines or opt-out', () => {
  function render(outputDenoise, files) {
    let tool
    register({ tools: { register(t) { if (t.name === 'read_files') tool = t } } }, { outputDenoise })
    return tool.output.render({}, files)[0].text
  }
  const files = [read, { ...read, path: '/project/other.log' }]
  const shown = render(true, files)
  assert.equal(shown.split(counts).length, 3)
  assert.ok(Buffer.byteLength(shown) <= 4000)
  assert.ok(!render(false, files).includes(counts))
  assert.ok(!render(true, [{ ...read, outline: true }]).includes(counts))
  const wide = render(true, Array.from({ length: 10 }, () => read))
  assert.ok(!wide.includes(counts))
  assert.ok(Buffer.byteLength(wide) <= 4000)
})

test('level counts fail closed on unknown records, diagnostics, varied data and inadequate space', () => {
  const evidence = (lines, limit = 4096) => logEvidence(lines, limit, false, classify)
  for (const item of ['', 'unclassified row', ' INFO broken', 'INFO invalid\rtext', 'WARN: ambiguous', 'foo INFO other']) {
    assert.equal(evidence(rows.with(122, item)), undefined)
  }
  assert.equal(evidence(rows, 256), undefined)
  assert.equal(evidence(Array(520).fill('WARN retry')), undefined)
  assert.equal(evidence(Array(520).fill('INFO job error')), undefined)
  assert.equal(evidence(rows.map((_, i) => 'INFO job ' + i + ' took ' + (i * 13 % 17))), undefined)
  const many = Array.from({ length: 520 }, (_, i) => i % 2 ? 'INFO ready' : 'NOTICE restart')
  assert.equal(evidence(many), undefined)
  assert.equal(logEvidence(numbered.split('\n').with(90, '93: INFO ready'), 4096, true, classify), undefined)
})

test('repeated text, padded counters and late jumps keep exact counts and source positions', () => {
  for (const line of [() => 'DEBUG alive', i => 'INFO task-' + String(i).padStart(3, '0') + ' 🧮',
    i => 'TRACE step=' + (800 + i) + ' completed']) {
    const source = Array.from({ length: 1100 }, (_, i) => line(i))
    source[0] = 'WARN slow'
    source[999] = 'WARN slow'
    source[1051] = line(8700) + ' changed'
    source[1099] = 'ERROR stopped'
    const summary = logEvidence(source, 2048, false, classify)
    assert.ok(summary.isWellFormed())
    assert.deepEqual(summary.split('\n').filter(s => !s.startsWith('[InFocus:')),
      [1,2,1000,1052,1100].map(n => n + ': ' + source[n - 1]))
    assert.ok(summary.includes('WARN=2') && summary.includes('ERROR=1'))
    assert.ok(summary.includes(source[1051]) && summary.endsWith(source.at(-1)))
  }
})

test('bracketed and timestamped levels must have one consistent layout', () => {
  for (const stamp of ['', '2026-12-15T11:02:05.120Z ', '2026-12-15 11:02:05+0800 ']) {
    const source = rows.map(line => stamp + line.replace(/^([A-Z]+)/, '[$1]'))
    const result = logEvidence(source, 4096, false, classify)
    assert.ok(result.includes(counts))
    assert.ok(result.includes(source[150]) && result.includes(source[336]))
    assert.equal(logEvidence(source.with(102, 'INFO elsewhere'), 4096, false, classify), undefined)
  }
})

test('every omitted record follows the source counter even across digit boundaries', () => {
  let seed = 479
  const next = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
  for (let trial = 0; trial < 48; trial++) {
    const size = 80 + next(320)
    const start = next(960)
    const ordinary = i => 'INFO 任务 id=' + String(start + i).padStart(3, '0') + ' ok'
    const source = Array.from({ length: size }, (_, i) => ordinary(i))
    for (const text of ['WARN same', 'WARN same', 'NOTICE changed', ordinary(size + 17), 'INFO off 🧮']) {
      source[next(size)] = text
    }
    const summary = logEvidence(source, 4096, false, classify)
    // A counter inferred after a padding boundary may not describe earlier
    // rows. In that case the ordinary preview is also a valid fallback.
    if (!summary) {
      assert.ok(start < 100 && start + size > 100)
      continue
    }
    const visible = summary.split('\n')
    visible.splice(1, 1)
    const numbers = visible.map(line => Number(/^(\d+): /.exec(line)[1]))
    assert.deepEqual(visible, numbers.map(n => n + ': ' + source[n - 1]))
    assert.deepEqual(numbers, [...new Set(numbers)].sort((a, b) => a - b))
    assert.equal(numbers[0], 1)
    assert.equal(numbers.at(-1), size)
    for (const [i, text] of source.entries()) {
      if (!numbers.includes(i + 1)) assert.equal(text, ordinary(i))
    }
    assert.equal(logEvidence(source, Buffer.byteLength(summary) - 1, false, classify), undefined)
  }
})

const passing = Array.from({ length: 120 }, (_, i) => 'ok ' + (i+1) + ' - sample ' + i + '\r\n').join('')
const details = 'NOTICE preserve me\r\nok 121 - # SKIP\r\nok 122 - warning\r\n'
const stdout = passing + details + passing + '# result 49\r\n'
const result = { exitCode: 0, stdout: { text: stdout }, stderr: { text: '' } }

test('the shell result and exact stream combinations keep diagnostics, wrappers and exit status', () => {
  const direct = compactBlocks('pwsh', {}, result, block(stdout))[0].text
  assert.ok(direct.includes(details) && direct.endsWith('[exit code: 0]'))
  assert.equal(direct.match(/118 ok rows omitted/g)?.length, 2)
  const frames = [['', '\n'], ['', '  0\n'], ['', ' 0\n'], ['0 ', ' \n'],
    ['exit 0 out ', ' err \n'], ['OUT: ', ' ERR:  EXIT: 0\n'], ['stdout ', ' stderr  exitCode 0\n']]
  for (const name of ['bash', 'pwsh']) for (const [left, right] of frames) {
    const compact = preview([[name, result]], left + stdout + right)
    const status = !left && right === '\n' ? '[exit code: 0] [stderr empty]' : ''
    assert.ok(compact.startsWith(left + 'ok 1 - sample 0') && compact.endsWith('# result 49\r\n' + status + right))
    assert.ok(compact.includes(details) && compact.includes('120 rows in group'))
    assert.equal(compact.match(/118 ok rows omitted/g)?.length, 2)
  }
})

test('short repeats and long progress groups keep every skipped check and notice', () => {
  for (const suffix of ['# SKIP', '# TODO', 'assert expected=3', 'NOTICE changed', 'not ok']) {
    const notices = ('progress ' + suffix + ' on record 83\n').repeat(20)
    const short = { ...result, stdout: { text: notices } }
    assert.equal(compactBlocks('pwsh', {}, short, block(notices))[0].text, notices)
    const combined = passing + notices + passing
    const long = { ...result, stdout: { text: combined } }
    for (const text of [compactBlocks('pwsh', {}, long, block(combined))[0].text,
      preview([['pwsh', long]], combined + '  0\n')]) {
      assert.ok(text.includes(notices))
      assert.equal(text.match(/118 ok rows omitted/g)?.length, 2)
    }
  }
})

const specRows = Array.from({ length: 180 }, (_, i) => '✔ verify row ' + (i + 1) + ' in the store (0.032ms)')
specRows[55] = '✔ NOTICE status changed (12ms)'
specRows[110] = '✔ assert expected: ready (0.8ms)'
const footer = ['ℹ tests 180', 'ℹ suites 0', 'ℹ pass 180', 'ℹ fail 0', 'ℹ cancelled 0',
  'ℹ skipped 0', 'ℹ todo 0', 'ℹ duration_ms 330.8']

test('a flat Node spec report retains its original totals and marked test names', () => {
  for (const separator of ['\n', '\r\n']) for (const end of ['', separator]) {
    const header = ['', '> app test', '> node --test', ''].join(separator) + separator
    const text = header + [...specRows, ...footer].join(separator) + end
    const value = { ...result, stdout: { text } }
    const native = compactBlocks('pwsh', {}, value, block(text))[0].text
    const echo = preview([['pwsh', value]], text + '  0\n')
    for (const shown of [native, echo]) {
      assert.ok(shown.startsWith(header + specRows[0]) && shown.includes(specRows.at(-1)))
      assert.ok(shown.includes(specRows[55]) && shown.includes(specRows[110]))
      assert.ok(shown.includes('176 passing test names omitted'))
      assert.ok(shown.includes(footer.join(separator) + end))
      assert.ok(Buffer.byteLength(shown) < 600)
    }
    assert.ok(native.endsWith('[exit code: 0]') && echo.endsWith('  0\n'))
    assert.equal(preview([['pwsh', value]], 'custom ' + text + '  0\n'), 'custom ' + text + '  0\n')
    assert.equal(compactBlocks('pwsh', {}, value, block(text), false)[0].text.includes('Full Node totals'), false)
  }
})

test('the Node report requires independent matching totals and unbroken timed records', () => {
  const report = [...specRows, ...footer]
  for (const [i, change] of ['ℹ tests 179', 'ℹ suites 1', 'ℹ pass 179', 'ℹ fail 1', 'ℹ cancelled 1',
    'ℹ skipped 1', 'ℹ todo 1', 'ℹ duration_ms incomplete'].entries()) {
    assert.equal(nodeTestEvidence(report.with(specRows.length + i, change)), undefined)
  }
  for (const row of ['✖ crash (0.3ms)', '✔ stale # SKIP (0.3ms)', '✔ # TODO (1ms)', '✔ not ok (3ms)',
    '✔ progress', '✔ x\0y (1ms)', 'NOTICE retrying', '', '✔ partial (3ms)...']) {
    const rows = report.with(42, row)
    assert.equal(nodeTestEvidence(rows), undefined)
    const text = rows.join('\n') + '\n'
    assert.equal(preview([['bash', { ...result, stdout: { text } }]], text), text)
  }
  for (const rows of [report.slice(1), ['unexpected', ...report], [...report, 'result: incomplete'], report.slice(0, -1)]) {
    assert.equal(nodeTestEvidence(rows), undefined)
  }
  const text = report.join('\n') + '\n'
  for (const change of [{ exitCode: 1 }, { stderr: { text: 'warning' } }, { outputTruncated: true }, { cancelled: true }]) {
    const value = { ...result, stdout: { text }, ...change }
    assert.equal(preview([['bash', value]], text), text)
  }
})

test('custom calculations, altered streams and ambiguous command results stay verbatim', () => {
  const text = stdout + '  0\n'
  for (const changed of ['sum 2 ' + text, text + 'output', stdout + '  1\n', 'OUT: ' + stdout + ' ERR: reason EXIT: 0\n',
    'exit 1 out ' + stdout + ' err \n', text.replace('sample 17', 'calculated'), text.slice(32)]) {
    assert.equal(preview([['pwsh', result]], changed), changed)
  }
  for (const change of [{exitCode: 1}, {signal: 'TERM'}, {timedOut: true}, {cancelled: true}, {incomplete: 'capped'},
    {kind:'background'}, {truncated:true}, {outputTruncated:true}, {failure:'killed'}, {status:'failed'},
    {stderr:{text:'warning'}}, {stdout:{text:stdout, truncated:true}}, {stderr:{text:'', spillPath:'left'}}]) {
    const bad = ['pwsh', { ...result, ...change }]
    const good = ['pwsh', result]
    for (const calls of [[bad], [bad, good], [good, bad]]) assert.equal(preview(calls, text), text)
  }
})

test('ID event evidence checks the entire template and keeps all exceptions with their neighbors', () => {
  const line = i => 'FETCH route=west requestId=' + (0x53510a + 37*i).toString(16) + ' state=done'
  const sample = Array.from({ length: 256 }, (_, i) => line(i))
  const outliers = [0, 55, 57, 169, 200, 255]
  sample[0] = 'first event'
  sample[55] = 'WARN requestId=ab123c'
  sample[57] = line(57).replace('west', 'east')
  sample[169] = line(169).replace('done', 'pending')
  sample[200] = line(200).replace('requestId=', 'requestId=0')
  sample[255] = '⚠ 最后一行'
  const keep = [1,2,55,56,57,58,59,169,170,171,200,201,202,255,256]
  const check = (rows, sep) => {
    const result = fileEvidence(rows, 1300, !!sep, classify)
    assert.match(result, /256 lines checked\. 250 match FETCH route=west requestId=<6 hex digits> state=done\./)
    assert.match(result, /241 matching lines omitted, including their IDs/)
    const original = result.split('\n').filter(l => !l.startsWith('[InFocus:'))
    assert.deepEqual(original, keep.map(n => n + (sep || ': ') + sample[n-1]))
    assert.ok(outliers.every(i => original.includes((i+1) + (sep || ': ') + sample[i])))
    assert.equal(fileEvidence(rows, Buffer.byteLength(result) - 1, !!sep, classify), undefined)
    assert.equal(logEvidence(rows, 1300, !!sep, classify), undefined)
  }
  check(sample)
  for (const sep of ['\t', ': ']) {
    const numbered = sample.map((row,i) => (i+1) + sep + row)
    check(numbered, sep)
    assert.equal(fileEvidence(numbered.with(93, '95' + sep + sample[93]), 1300, true, classify), undefined)
  }
})

test('ID event summaries decline mixed structures, diagnostics, untrusted numbering and short series', () => {
  const rows = Array.from({ length: 96 }, (_,i) => 'SYNC id=' + (0xa23ab001 + i).toString(16))
  const evidence = data => fileEvidence(data, 4096, false, classify)
  assert.match(evidence(rows), /96 match SYNC id=<8 hex digits>/)
  for (const template of ['WARN', 'FAILURE', 'ALERT', 'SYNC_ERROR', 'CRITICAL', 'NOTICE', 'cancelled']) {
    assert.equal(evidence(rows.map(l => l.replace('SYNC', template))), undefined, template)
  }
  for (const data of [rows.slice(0,31), rows.with(51, 'one\nline'), rows.with(28, 'line\u2028break'),
    rows.map((l,i) => i%4 ? l : l.replace('SYNC','START')),
    rows.map((l,i) => l + ' part=' + i), rows.map(l => l.replace('id=', 'valid=')),
    rows.map(l => l.replace('id=', 'id=' + 'a'.repeat(64))), rows.map(l => l + '\t')]) {
    assert.equal(evidence(data), undefined)
  }
})

test('full local ID log echoes keep the evidence while explicit ranges, changed bodies and opt-outs keep their own semantics', () => {
  const items = Array.from({ length: 350 }, (_,i) =>
    (i === 152 ? 'RETRY' : 'ACK') + ' trace_id=' + (0xa702a001 + i).toString(16))
  const value = { path, offset: 1, totalLines: items.length, lines: items.map((text,i) => ({ number:i+1, text })) }
  const data = value.lines.map(l => l.number + ': ' + l.text).join('\n')
  const full = head + data + tail.replace('480','350')
  const local = (args, v = value, enabled = true, here = true) => compactBlocks('read',args,v,block(full),enabled,here)[0].text
  const summary = '349 match ACK trace_id=<8 hex digits>'
  const program = args => preview([['read',value,args]],data+'\n')
  for (const text of [local({}),program({})]) {
    assert.ok(text.includes(summary))
    for (const n of [152,153,154]) assert.ok(text.includes(n + ': ' + items[n-1]))
  }
  assert.ok(!local({ offset: 1 }).includes(summary))
  assert.ok(!local({},value,false).includes(summary))
  assert.ok(!local({},value,true,false).includes(summary))
  assert.ok(!local({}, { ...value, incomplete: true }).includes(summary))
  assert.equal(program({ limit: 350 }), data+'\n')
  const changed = data.replace('RETRY', 'filtered')+'\n'
  assert.equal(preview([['read',value]],changed), changed)
})

test('named and array command inspections preserve labels and metadata and only shorten exact complete receipts', () => {
  const a = { ...result, kind: 'foreground', signal: null, timedOut: false, aborted: false, durationMs: 371 }
  const b = { ...a, stdout: { ...a.stdout, text: stdout.replace('# result 49', '# result 88') } }
  const groups = [['pwsh', a], ['pwsh', b]]
  const shown = value => ({ ...value, stdout: { ...value.stdout, text: foldedStream(value) } })
  const json = x => JSON.stringify(x) + '\n'
  for (const render of [printed, json]) {
    for (const build of [(x,y) => ({ inv: x }), (x,y) => [x,y], (x,y) => ({ a:x, second:y })]) {
      const text = render(build(a,b))
      const after = preview(groups,text)
      assert.equal(after, render(build(shown(a),shown(b))))
      assert.ok(after.includes('NOTICE preserve me') && after.includes('371') && after.includes('exitCode'))
      assert.ok(Buffer.byteLength(after) < Buffer.byteLength(text))
    }
    for (const unknown of [{ inv: a, custom: 7 }, [a,{ ...b, durationMs: 42 }], { result: { nested: a } },
      { inv: { ...a, stdout: { text: stdout + 'new' } } }, [a, { ...a, exitCode: 3 }]]) {
      const text = render(unknown)
      assert.equal(preview(groups,text), text)
    }
    const original = render({ command: a })
    assert.equal(preview([...groups, ['pwsh', { ...a, exitCode: 2 }]], original), original)
    for (const override of [{ exitCode: 2 }, { signal: 'SIGTERM' }, { aborted: true }, { stderr: { text: 'message' } },
      { stdout: { ...a.stdout, truncated: true } }]) {
      const changed = { ...a, ...override }, failure = render({ command: changed })
      assert.equal(preview([['pwsh', changed]], failure), failure)
    }
    // Optional cross-preset presentation still leaves these wrappers alone.
    const native = inspectionReplacements([original], [{ name:'pwsh', args:{}, value:a, text:stdout }])
    assert.equal(native?.get(original), undefined)
  }
})

test('trailing file totals require an exact full read and a complete proof, preserving the literal label', () => {
  const project = (text, args = {}) => preview([['read', read, args]], text)
  for (const suffix of [' TOTAL 480\n', ' totalLines=480\n', ' line_count: 480\n', ' lines 480\n']) {
    for (const body of [raw.slice(0,-1), numbered, numbered.replace(/^(\d+): /gm, '$1\t')]) {
      const text = body + suffix
      const compressed = project(text)
      check(compressed)
      assert.ok(compressed.endsWith(suffix))
      assert.equal(project(text, { offset: 1 }), text)
      assert.equal(project(text, { limit: 480 }), text)
    }
  }
  const count = numbered + ' TOTAL 480\n'
  for (const text of [count.replace('TOTAL 480','TOTAL 481'), count.replace('TOTAL 480','total price 480'),
    count.replace('339: ', '338: '), count.replace('cursor=3010','cursor=4910'), count + 'computed=42\n',
    count.replace('TOTAL 480', 'TOTAL 480 additional'), count.replace('TOTAL 480', 'TOTAL 0480')]) {
    assert.equal(project(text),text)
  }
})
