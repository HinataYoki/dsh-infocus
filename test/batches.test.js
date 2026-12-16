import assert from 'node:assert/strict'
import test from 'node:test'
import { inspectionReplacements, printed } from '../src/inspections.js'
import { ProgramOutput } from '../src/output.js'
import { compactBlocks } from '../src/presentation.js'
import { fixedStep, gradeCase, toolCase } from '../integration/benchmark_batches.mjs'

const json = value => JSON.stringify(value) + '\n'
const asText = text => [{ type: 'text', text }]
function inspectProgram(items, log) {
  const original = structuredClone(items)
  const p = new ProgramOutput()
  for (const { name, value, args = {}, text, host } of items) {
    const content = asText(text)
    p.remember({ name, arguments: args, host }, { value, content }, compactBlocks(name, args, value, content), '/src')
  }
  const logs = typeof log === 'string' ? [log] : log
  const result = { value: { logs }, content: asText(logs.join('')) }
  const out = p.compact(result)
  assert.deepEqual(items, original)
  assert.deepEqual(result, { value: { logs }, content: asText(logs.join('')) })
  return out[0].text
}

function readItem(path, rows) {
  const lines = rows.map((text, i) => ({ number: i + 1, text }))
  const body = lines.map(line => line.number + ': ' + line.text).join('\n')
  const text = '<path>' + path + '</path>\n<type>file</type>\n<content>\n' + body +
    '\n\n(End of file - total ' + rows.length + ' lines)\n</content>'
  return { name: 'read', args: { file_path: path }, value: { path, offset: 1, lines, totalLines: rows.length }, text }
}
const data = Array.from({ length: 165 }, (_, i) =>
  ([0, 24, 26, 164].includes(i) ? 'NOTICE' : 'STEP') + ' id=' + (0x123456 + i).toString(16))
const log = readItem('job.log', data)
const source = readItem('source.js', ['', '  /* literal: ☃ */', ...Array.from({ length: 36 }, (_, i) =>
  "  let key" + i + " = '" + i + "';  "), '', '// end '])
const stream = Array.from({ length: 144 }, (_, i) =>
  'ok ' + (i + 1) + ' - phase=' + (i === 77 ? 'drain' : 'open')).join('\n') + '\n'
const command = {
  name: 'pwsh', text: stream,
  value: { kind: 'foreground', exitCode: 0, signal: null, durationMs: 319, aborted: false, timedOut: false,
    stdout: { text: stream, truncated: false }, stderr: { text: '', truncated: false } }
}

test('a batch preserves file identity, every ordinary line, log exceptions, neighbors and process metadata', () => {
  const items = [log, source, command]
  for (const render of [json, printed]) {
    for (const value of [items.map(i => i.value), { file: log.value, code: source.value, status: command.value }]) {
      const text = render(value)
      const out = inspectProgram(items, text)
      assert.ok(out.length < text.length / 2)
      for (const s of ['job.log', 'source.js', 'linesPreview', 'numberedLines', '165 lines checked',
        'including their IDs', 'phase counts open=143 drain=1', 'ok 78 - phase=drain', 'exitCode',
        'stderr', 'durationMs', '319']) assert.ok(out.includes(s), s)
      for (const i of [0,1,23,24,25,26,27,163,164]) assert.ok(out.includes((i+1) + ': ' + data[i]))
      if (render === json) {
        const parsed = JSON.parse(out)
        const file = parsed.code ?? parsed[1]
        assert.deepEqual(file.numberedLines, source.value.lines.map(row => row.number + ': ' + row.text))
        assert.equal(file.totalLines, source.value.totalLines)
        assert.equal(file.offset, 1)
      }
      assert.equal(inspectionReplacements([text], items)?.get(text), undefined)
    }
  }
})

test('batched output does not infer a file or a command from unrelated or changed wrapper members', () => {
  for (const render of [json, printed]) {
    const items = [source, log, command]
    const values = items.map(i => i.value)
    const expected = render(values)
    for (const change of [
      { ...log, host: 'remote' }, { ...log, args: { offset: 1 } }, { ...log, args: { limit: 165 } },
      { ...log, text: log.text.replace('165 lines', '164 lines') }, { ...log, text: 'redacted' },
      { ...log, value: { ...log.value, incomplete: 'capped' } },
    ]) assert.equal(inspectProgram([source, change, command], expected), expected)
    for (const view of [[...values, { computed: true }], [{ nested: log.value }, command.value],
      [{ ...source.value, path: 'other.js' }, log.value], [source.value, { ...command.value, exitCode: 9 }]]) {
      assert.equal(inspectProgram(items, render(view)), render(view))
    }
    for (const extra of [{ exitCode: 1 }, { timedOut: true }, { stderr: { text: 'failed' } }]) {
      const failure = { ...command, value: { ...command.value, ...extra } }
      for (const group of [[...items, failure], [failure, ...items]]) {
        assert.equal(inspectProgram(group, expected), expected)
      }
    }
  }
})

test('complete grep array inspections keep all positions instead of falling back to a sample', () => {
  const line = 'SHARED: compatibility with active clients and outstanding sessions in this service'
  const groups = [['green.js',25],['blue.js',32]].map(([path, size]) =>
    Array.from({ length: size }, (_, i) => ({ path, line, lineNumber: i*2+2 })))
  const matches = groups.flat()
  const text = 'Found 57 matches\n\n' + groups.map(hits => [hits[0].path,
    ...hits.map(h => 'Line ' + h.lineNumber + ': ' + h.line)].join('\n')).join('\n\n')
  const item = { name: 'grep', value: { matches }, text }
  const exact = compactBlocks('grep', {}, item.value, asText(text))[0].text
  for (const render of [json, printed]) {
    const out = inspectProgram([item], render(matches))
    assert.equal(out, exact + '\n')
    for (const group of groups) assert.ok(out.includes(group.map(h => h.lineNumber).join(',')))
    assert.doesNotMatch(out, /omitted/)
    assert.ok(Buffer.byteLength(out) < 600)
    for (const change of [matches.slice(1), matches.toReversed(), [...matches, { count: matches.length }]]) {
      assert.equal(inspectProgram([item], render(change)), render(change))
    }
    for (const incomplete of ['', 'too many hits']) {
      assert.equal(inspectProgram([{ ...item, value: { matches, incomplete } }], render(matches)), render(matches))
    }
    const changed = inspectProgram([{ ...item, text: text.replace('Found 57', 'Found 57 of 120') }], render(matches))
    assert.doesNotMatch(changed, /identical matches/)
  }
})

test('only the full local successful code, out, err projection may reuse a command summary', () => {
  const view = { code: 0, out: stream, err: '' }
  for (const render of [json, printed]) {
    for (const value of [view, { out: stream, err: '', code: 0 }]) {
      const log = render(value)
      const out = inspectProgram([command], log)
      assert.ok(out.includes('phase counts open=143 drain=1') && out.includes('ok 78 - phase=drain'))
      assert.equal(inspectionReplacements([log], [command])?.get(log), undefined)
      const conflict = { ...command, value: { ...command.value, exitCode: 2 } }
      assert.equal(inspectProgram([command, conflict], log), log)
    }
    for (const value of [{ ...view, custom: 4 }, { ...view, code: 2 }, { ...view, err: 'warning' },
      { ...view, out: stream.replace('drain','open') }, { out: stream, err: '' }]) {
      assert.equal(inspectProgram([command], render(value)), render(value))
    }
  }
})

test('known-file checks enforce order, environment fallback, exact results and read-only scope', () => {
  const fixture = toolCase('matrix', 461)
  const { files, expected, prompt } = fixture
  assert.deepEqual(fixture, toolCase('matrix', 461))
  assert.notDeepEqual(expected, toolCase('matrix', 463).expected)
  assert.doesNotMatch(prompt, /run_code|read_files|grep_context|replace_many|rename_identifier|deepseek/i)
  const steps = [{ scope: true, lookup: true }]
  const grade = (rows, state = files, calls = steps) =>
    gradeCase('matrix', fixture, state, JSON.stringify({ rows }), calls).passed
  const actual = ['worker', 'api', 'events', 'proxy', 'ingest'].map(name => {
    const { environments, defaults } = JSON.parse(files[name + '.json'])
    return [name, environments.production.id, environments.production.timeout ?? defaults.timeout]
  })
  assert.ok(grade(actual))
  assert.ok(!grade(actual.slice(1)))
  assert.ok(!grade(actual.toReversed()))
  assert.ok(!grade(actual.map(([name,id,n]) => [name,id,n+1])))
  assert.ok(!grade(actual, files, [{ scope:true, lookup:false }]))
  assert.ok(!grade(actual, files, [...steps, { scope:false }]))
  assert.ok(!grade(actual, { ...files, 'archive.json':'updated' }))
  assert.ok(!gradeCase('matrix', fixture, files, 'explanation ' + JSON.stringify(expected), steps).passed)
})

test('numbered file labels are bound to the entire authorized read and the literal path', () => {
  const file = readItem('/src/sub dir/job.log', data)
  const item = { ...file, args:{ file_path:'sub dir/job.log' } }
  const body = file.value.lines.map(r => r.number + ': ' + r.text).join('\n') + '\n'
  const text = item.args.file_path + ' ' + body
  const out = inspectProgram([item], text)
  assert.ok(out.startsWith('sub dir/job.log 1: ' + data[0] + '\n'))
  const withCount = text.replace('job.log ', 'job.log (165 lines) ')
  const batch = { name:'read_files', args:{ paths:['sub dir/job.log'] }, value:[file.value], text:'read all' }
  for (const call of [item,batch]) {
    assert.equal(inspectProgram([call],withCount), out.replace('job.log ', 'job.log (165 lines) '))
    for (const n of ['0165','164','166','-1']) {
      const wrong = withCount.replace('165 lines',n+' lines')
      assert.equal(inspectProgram([call],wrong),wrong)
    }
  }
  assert.ok(out.includes('165 lines checked') && out.includes('including their IDs'))
  for (const i of [0,1,23,24,25,26,27,163,164]) assert.ok(out.includes((i+1) + ': ' + data[i] + '\n'))
  for (const view of [
    'job.log ' + body, 'unknown ' + body, '../src/sub dir/job.log ' + body,
    text.replace('\n27: ', '\n26: '), text.replace(data[26], 'NEW'),
    text.slice(0,-5), text + 'user calculation\n', text.replace('\n3:', '\n3: '),
  ]) assert.equal(inspectProgram([item],view),view)
  for (const variant of [{ ...item, args:{ ...item.args, offset:1 } },
    { ...item, host:'remote' }, { ...item, value:{ ...item.value, incomplete:'partial' } },
    { ...item, value:{ ...item.value, path:'/other/sub dir/job.log' } }]) {
    assert.equal(inspectProgram([variant], text),text)
  }
  const changed = readItem(file.value.path, [...data.slice(0,100), 'NEW', ...data.slice(101)])
  assert.equal(inspectProgram([item, changed], text),text)
})

test('controlled first steps come entirely from the task and preserve the requested scope', () => {
  for (const task of ['align','context']) {
    const f = toolCase(task, 467)
    const step = fixedStep(task, f.prompt)
    assert.ok(!step.code.includes('read('))
    assert.deepEqual(fixedStep(task,f.prompt),step)
    assert.throws(() => fixedStep(task, 'different task'))
    if (task === 'align') {
      const args = JSON.parse(step.code.match(/replace_many\((.*)\)\)/)[1])
      assert.equal(args.test, f.after)
      assert.equal(args.apply, true)
      assert.deepEqual(args.edits.map(r => r.path), f.targets)
      for (const { path, from, to } of args.edits) {
        assert.equal(f.files[path].replace(from,to), f.expected[path])
      }
    } else {
      const args = JSON.parse(step.code.match(/grep_context\((.*)\)\)/)[1])
      assert.ok(f.prompt.includes(args.pattern))
      assert.equal(args.include, '*.log')
      assert.equal(args.before, 1)
      assert.equal(args.after, 1)
    }
  }
  assert.throws(() => fixedStep('matrix','anything'))
})

const counters = Array.from({ length: 143 }, (_, i) =>
  i === 11 || i === 127 ? 'WARN service=web busy' :
    i === 18 ? 'WARNING exiting' : 'INFO num=' + (8100 + i) + ' state=' + (i === 53 ? 'idle' : 'ok'))
const combined = stdout => ({
  ...command.value, stdout: { text: stdout, truncated: false },
})

test('a complete local batch proves log ranges and independent checks without discarding unclassified output', () => {
  for (const eol of ['\n', '\r\n']) {
    const rows = counters.join(eol) + eol
    const raw = 'run α\n' + rows + '=== boundary ===\r\n' + stream + 'STATUS: code=71\n' + rows + 'footer  9'
    const v = combined(raw)
    const input = asText(raw)
    const out = compactBlocks('pwsh', {}, v, input)[0].text
    assert.ok(Buffer.byteLength(out) < 4096)
    assert.ok(out.startsWith('run α\n1: INFO num=8100 state=ok' + eol))
    assert.ok(out.includes('stdout lines (range 2-144, labels and L relative to this range)'))
    assert.ok(out.includes('stdout lines (range 291-433, labels and L relative to this range)'))
    assert.equal(out.split('WARN=2 WARNING=1').length, 3)
    for (const i of [11, 18, 53, 127]) assert.equal(out.split((i + 1) + ': ' + counters[i] + eol).length, 3)
    for (const s of ['=== boundary ===\r\nok 1 - phase=open\n', 'stdout has 144 ok rows',
      'ok 78 - phase=drain', 'ok 144 - phase=open\nSTATUS: code=71\n', 'footer  9\n[exit code: 0]']) assert.ok(out.includes(s),s)
    assert.doesNotMatch(out, /excerpts follow|tests passed/)
    const echo = inspectProgram([{ name: 'pwsh', value: v, text: raw }], json({code:0,out:raw,err:''}))
    const parsed = JSON.parse(echo)
    assert.equal(parsed.out, out.slice(0, -'\n[exit code: 0]'.length))
    assert.equal(parsed.err, '')
    assert.equal(v.stdout.text, raw)
    assert.equal(input[0].text, raw)
    const item = { name: 'pwsh', text: raw, value: v }
    assert.equal(inspectionReplacements([json(v)], [item])?.get(json(v)), undefined)
  }
})

test('segmented proofs do not authorize partial data, an unknown status, a failed command or an oversized exception list', () => {
  const raw = counters.join('\n') + '\nplain\n' + stream + 'raw message\n'
  const v = combined(raw)
  const original = asText(raw)
  const proof = /relative to this range/
  const show = (data, blocks=original, enhanced=true, local=true) =>
    compactBlocks('pwsh', {}, data, blocks, enhanced, local)[0].text
  assert.match(show(v), proof)
  assert.doesNotMatch(show(v, original, false), proof)
  assert.doesNotMatch(show(v, original, true, false), proof)
  for (const patch of [
    { stdout: {text:raw} }, { stderr: {text:'', truncated:true} }, { stdout:{text:raw,truncated:true} },
    { stdout:{text:raw,truncated:false,spillPath:'output'} }, { stderr:{text:'failed',truncated:false} },
    { aborted:true }, { timedOut:true }, { signal:'SIGTERM' }, { sandbox:{runnerFailed:true} },
    { exitCode:2 }, { kind:'background' }, { incomplete:false }, { cancelled:true }, { status:'running' },
  ]) assert.doesNotMatch(show({...v,...patch}), proof)
  assert.doesNotMatch(show(v, asText(raw.replace('plain','edited'))), proof)
  const crowded = raw + 'unknown='.repeat(800)
  assert.doesNotMatch(show(combined(crowded), asText(crowded)), proof)
  const uneven = raw.replace('num=8102 state=ok\n', 'num=8102 state=ok\r\n')
  assert.doesNotMatch(show(combined(uneven), asText(uneven)), proof)
})

test('the controlled batch runs only the named local command and reads the requested file', () => {
  const {prompt} = toolCase('combined', 641)
  const opening = fixedStep('combined', prompt)
  assert.equal(opening.code, fixedStep('combined', toolCase('combined', 647).prompt).code)
  assert.match(opening.code, /Get-Content -Raw -Encoding UTF8 worker\.log/)
  assert.match(opening.code, /node inspect-routes\.cjs; Write-Output/)
  assert.throws(() => fixedStep('combined',prompt.replace('worker.log','other.log')))
  assert.throws(() => fixedStep('combined',prompt.replace('inspect-routes.cjs','other.cjs')))
})

test('a separately printed total must agree with every numbered row of one complete log', () => {
  const f = readItem('/src/server.txt', counters)
  const body = 'SERVICE ' + counters.map((r,i) => (i+1) + ': ' + r + '\n').join('')
  const total = 'TOTAL ' + counters.length + '\n'
  const logs = ['folders: 3\n', body, total, 'pending\n']
  const out = inspectProgram([f], logs)
  assert.ok(out.startsWith('folders: 3\nSERVICE 1: ' + counters[0]))
  assert.ok(out.endsWith(total + 'pending\n'))
  assert.ok(out.includes('143 lines checked') && out.includes('WARN=2 WARNING=1'))
  for (const i of [11,18,53,127]) assert.ok(out.includes((i+1) + ': ' + counters[i] + '\n'))
  for (const view of [
    [body], [body,total.trimEnd()], [body,'TOTAL 144\n'], [body,'estimate ' + total],
    [body,'summary\n',total], [body, total, 'LINES 22\n'], [body.replace('SERVICE','other.txt'),total],
    [body.replace('34: ','33: '),total], [body.replace('idle','modified'),total],
    [body, total, body], [body.replace('2: ','2:  '),total],
  ]) assert.equal(inspectProgram([f],view),view.join(''))
  for (const batch of [[f,source],[{ ...f, args:{offset:1} }],[{ ...f, host:'remote' }],
    [{ ...f, text:f.text+' filtered' }],[{ ...f, value:{ ...f.value, incomplete:true } }]]) {
    assert.equal(inspectProgram(batch,logs),logs.join(''))
  }
})

test('a numbered log with a leading count keeps the other files visible only with proof of complete coverage', () => {
  const item = readItem('/src/server.txt', counters)
  const request = { ...item, args: { file_path: 'server.txt', limit: counters.length + 10 } }
  const title = 'AUDIT total lines ' + counters.length + ' '
  const log = title + counters.map((r,i) => (i + 1) + ': ' + r + '\n').join('')
  const source = readItem('/src/module.js', ['function hello() {', '  return "abc"', '}'])
  const group = [source, request]
  const out = inspectProgram(group, [source.text + '\n', log])
  assert.ok(out.startsWith(source.text + '\n' + title + '1: ' + counters[0] + '\n'))
  assert.match(out, /143 lines checked.*WARN=2 WARNING=1/)
  for (const n of [11,18,53,127]) assert.ok(out.includes((n + 1) + ': ' + counters[n] + '\n'))
  for (const wrong of [log.replace('143 ', '144 '),log.replace('143 ', '0143 '),
    log.replace('12: ', '13: '),log.replace('idle','gone'),
    log.replace(title,'other.txt total 143 '),log.trimEnd(),log+'more\n']) {
    assert.equal(inspectProgram(group, wrong),wrong)
  }
  for (const args of [{offset:1,limit:200},{limit:counters.length},{limit:30},{limit:3.5}]) {
    assert.equal(inspectProgram([{...request,args}],log),log)
  }
  const partial = { ...request, value:{ ...item.value,totalLines:777 } }
  const ambig = readItem('/src/mirror.txt',counters)
  for (const items of [[partial],[{...request,text:item.text.replace('End of file','More lines')}],
    [request,ambig],[request,request],[{...request,host:'remote'}]]) {
    assert.equal(inspectProgram(items,log),log)
  }
})

test('individual full read_files members preserve metadata and exact exception neighborhoods', () => {
  const entry = ({value: { path, totalLines, lines }}) => ({ path, totalLines, outline: false, lines })
  const files = [entry(log), entry(source)]
  const batch = { name: 'read_files', args: {paths: files.map(f => f.path)}, value:files, text:'batch preview' }
  for (const render of [json,printed]) for (const all of [true,false]) {
    const views = all ? files : files.map(({ path, totalLines, lines }) => ({ path, totalLines, lines }))
    const logs = views.map(render)
    const shown = inspectProgram([batch],logs)
    assert.ok(shown.length < logs.join('').length * 0.7)
    assert.ok(shown.includes('linesPreview') && shown.includes('numberedLines'))
    assert.ok(shown.indexOf('job.log') < shown.indexOf('source.js'))
    assert.equal(shown.includes('outline'),all)
    for (const i of [0,1,23,24,25,26,27,163,164]) assert.ok(shown.includes((i+1) + ': ' + data[i]))
    if (render === json) {
      const [a,b] = shown.trimEnd().split('\n').map(s=>JSON.parse(s))
      assert.equal(a.totalLines, data.length)
      assert.deepEqual(b.numberedLines, files[1].lines.map(l => l.number + ': ' + l.text))
    }
    for (const wrong of [{...views[0], totalLines:9}, {...views[0], result:42},
      {...views[0], lines:views[0].lines.slice(1)}, {...views[0], path:'elsewhere'}]) {
      const page = render(wrong)
      assert.equal(inspectProgram([batch], page),page)
    }
    for (const bad of [
      { ...batch, host: 'remote' }, { ...batch, args: { ...batch.args, outline:true } },
      { ...batch, value: [{ ...files[0], outline:true }] },
      { ...batch, value: [{ ...files[0], incomplete:'more' }] },
      { ...batch, value: [{ ...files[0], info:'extra' }] },
      { ...batch, value: [files[0],files[0]] },
    ]) assert.equal(inspectProgram([bad],logs[0]),logs[0])
  }
})
