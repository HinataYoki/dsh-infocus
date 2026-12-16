import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from 'node:util'
import { apply } from '../src/hooks.js'
import { programBytes, ProgramOutput } from '../src/output.js'
import { renderChange } from '../src/presentation.js'

function setup() {
  let post
  apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
  const token = Symbol()
  const accept = { kind: 'accept' }
  async function read(path, args = {}, decision = accept, count = 240) {
    const lines = Array.from({ length: count }, (_, i) => ({ number: i+1, text: path + ' 📁来源 ' + i + ' data' }))
    const body = lines.map(l => l.number + ': ' + l.text).join('\n')
    const text = '<path>' + path + '</path>\n<type>file</type>\n<content>\n' + body + '\n</content>'
    const result = { value: { path, offset: 1, totalLines: count, lines }, content: [{ type: 'text', text }] }
    const exec = { name: 'read', arguments: { file_path: path, ...args }, parent: { token } }
    const outcome = await post(exec, result, () => decision)
    return {
      lines, raw: lines.map(row => row.text).join('\n') + '\n',
      display: (outcome.content ?? result.content)[0].text + '\n',
    }
  }
  async function finish(logs, overrides = {}, decision = accept, parent = token) {
    const content = [{ type: 'text', text: logs.join(''), metadata: 'original' }, { type: 'text', text: 'host warning' }]
    const result = { content, value: { logs }, ...overrides }
    const before = structuredClone(result)
    const outcome = await post({ name: 'run_code', token: parent }, result, () => decision)
    assert.deepEqual(result, before)
    if (outcome.content && outcome !== decision) {
      assert.equal(outcome.content[0].metadata, 'original')
      assert.equal(outcome.content[1], content[1])
      assert.equal(Object.hasOwn(outcome, 'value'), false)
    }
    return outcome
  }
  return { read, finish, accept }
}

test('only exact, complete inspections are shortened, including ordinary reads and arrays', async () => {
  const { read, finish } = setup()
  const { lines, raw, display } = await read('ordinary')
  const array = inspect(lines, { maxArrayLength: null }) + '\n'
  const computed = 'sum=1000\n'
  const logs = [computed, raw, computed, display, array, 'done\n']
  const text = (await finish(logs)).content[0].text
  assert.match(text, /file echo omitted/)
  assert.match(text, /lines array omitted/)
  assert.ok(Buffer.byteLength(text) <= programBytes)
  assert.equal(text.match(/sum=1000/g).length, 2)
  assert.ok(text.endsWith('done\n'))
  assert.ok(text.isWellFormed())
})

test('preserve transformed arrays, mixed strings, unrecognized output and exact small ranges', async () => {
  const { read, finish, accept } = setup()
  const { raw, lines } = await read('source')
  lines[120].text = 'changed'
  const array = inspect(lines, { maxArrayLength: null }) + '\n'
  const range = await read('range', { limit: 32 })
  const offset = await read('offset', { offset: 1 })
  const logs = [array, 'value=' + raw, raw + 'sum=1\n', range.display, range.raw, offset.raw, 'other'.repeat(5000)]
  assert.equal(await finish(logs), accept)
})

test('first instance stays visible, repeated logs collapse, state isolated and cleared at settlement', async () => {
  const { read, finish, accept } = setup()
  const { display } = await read('one')
  const logs = [display, 'value\n', ...Array(9).fill(display), 'value\n']
  assert.equal(await finish(logs, {}, accept, Symbol()), accept)
  const text = (await finish(logs)).content[0].text
  assert.ok(text.startsWith(display))
  assert.match(text, /9 repeated file preview omitted/)
  assert.equal(text.match(/value\n/g).length, 2)
  assert.equal(await finish(logs), accept)
})

test('fair output shares include medium reads and large batches signal missing entries', async () => {
  for (const [count, lines] of [[8, 240], [10, 80], [200, 50]]) {
    const { read, finish } = setup()
    const logs = []
    for (let i=0; i<count; i++) logs.push((await read('file-' + i, {}, undefined, lines)).display)
    const text = (await finish(logs)).content[0].text
    assert.ok(Buffer.byteLength(text) <= programBytes)
    assert.ok(text.isWellFormed())
    assert.ok(text.includes('file-0') && text.includes('file-' + (count-1)))
    if (count === 200) assert.match(text, /file outputs omitted/)
    else for (let i=0; i<count; i++) assert.ok(text.includes('<path>file-' + i + '</path>'))
  }
})

test('respect downstream policies, changed renderings, errors and media boundaries', async () => {
  for (const override of [
    { isError: true }, { value: {} }, { content: [{ type: 'text', text: 'edited' }] },
    { content: [{ type: 'text', text: 'filtered' }, { type: 'image' }] },
  ]) {
    const { read, finish, accept } = setup()
    const { raw } = await read('input')
    assert.equal(await finish([raw], override), accept)
    assert.equal(await finish([raw]), accept)
  }
  const { read, finish, accept } = setup()
  const changed = { ...accept, content: [{type: 'text', text: 'hidden'}] }
  const { raw } = await read('input', {}, changed)
  assert.equal(await finish([raw]), accept)
  await read('input')
  assert.equal(await finish([raw], {}, changed), changed)
  assert.equal(await finish([raw]), accept)
})

function testSession() {
  const events = []
  const session = {
    get seq() { return events.length },
    surface: { nodes: [] },
    async readEvents(start, end) { return events.slice(start, end) },
    deriveEventMessage(event) { return event.data.message },
    append(type, data, surfaceOp) {
      if (surfaceOp) session.surface.nodes.push(events.length)
      events.push({ type, data, seq: events.length, surfaceOp })
    },
    publish(content) {
      session.append('tool/result', { message: { role: 'tool', content } }, 'append')
      for (const type of ['step/end', 'step/start', 'assistant/message', 'tool/call', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch']) {
        session.append(type)
      }
    },
  }
  return session
}

test('only consecutive published full previews in the same session can fold, and refresh on retry', async () => {
  let post
  apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
  const session = testSession()
  const agent = { session }
  const next = () => ({ kind: 'accept' })
  async function run(suffix = '') {
    const token = Symbol()
    const text = 'Found 10 matches\n\n' + 'item\n'.repeat(180) + suffix + '\n'
    const content = [{ type: 'text', text }]
    await post({ name: 'grep', agent, parent: { token } }, { value: {}, content }, next)
    const result = await post({ name: 'run_code', token, agent }, { value: { logs: [text] }, content }, next)
    session.publish(result.content ?? content)
    return result.content?.[0].text
  }
  assert.equal(await run(), undefined)
  assert.match(await run(), /identical/)
  assert.equal(await run(), undefined)
  session.append('turn/end')
  assert.equal(await run(), undefined)
  assert.equal(await run('changed'), undefined)
})

test('cross-program reuse requires a whole preview, never a diagnostic or incomplete result', async () => {
  let post
  apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
  const text = 'evidence '.repeat(60)
  async function run({ name = 'grep', previous = text, current = text, value = {}, change, args } = {}) {
    const token = Symbol()
    const session = testSession()
    const agent = { session }
    session.publish([{ type: 'text', text: previous }])
    change?.(session)
    const next = () => ({ kind: 'accept' })
    await post({ name, agent, arguments: args, parent: { token } }, { value, content: [{ type: 'text', text }] }, next)
    const result = await post({ name: 'run_code', token, agent },
      { value: { logs: [current] }, content: [{ type: 'text', text: current }] }, next)
    return result.content?.[0].text ?? current
  }
  assert.match(await run(), /identical to an earlier preview/)
  assert.equal(await run({ previous: 'Error: ' + text }), text)
  assert.equal(await run({ current: 'Mismatch: ' + text }), 'Mismatch: ' + text)
  assert.equal(await run({ value: { incomplete: 'denied' } }), text)
  assert.equal(await run({ name: 'pwsh', value: { exitCode: 1 } }), text)
  assert.equal(await run({ name: 'read', args: { limit: 1 }, value: { lines: [{}], offset: 1, totalLines: 1 } }), text)
  // A sibling in the same step is already in the log, but no request has seen it.
  assert.equal(await run({ previous: 'different', change: s => {
    s.append('tool/result', { message: { content: [{ type: 'text', text }] } }, 'append')
  } }), text)
  for (const change of [
    s => s.append('user/message'),
    s => s.append('system/message', {}, { op: 'replace' }),
    s => { s.surface.nodes.length = 0 },
    s => { s.deriveEventMessage = () => null },
    s => { s.deriveEventMessage = () => ({ isError: true, content: [{ type: 'text', text }] }) },
    s => { s.deriveEventMessage = () => ({ content: [{ type: 'text', text: 'projected' }] }) },
    s => { s.readEvents = async () => { throw new Error('unavailable') } },
    s => {
      const read = s.readEvents
      s.readEvents = async (...args) => {
        const events = await read(...args)
        s.append('user/message')
        return events
      }
    },
    s => { for (let i = 0; i < 8; i++) s.publish([{ type: 'text', text: 'other' }]) },
    s => { for (let i = 0; i < 128; i++) s.append('tool/call') },
  ]) assert.equal(await run({ change }), text)
})

test('a large unchanged preview is reused across programs only while it remains in this turn', async () => {
  let post
  apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
  const session = testSession()
  const agent = { session }
  const next = () => ({ kind: 'accept' })
  const lines = Array.from({ length: 300 }, (_, i) => `row ${i + 1} ` + 'x'.repeat(32))
  const value = { path: 'src/large.js', offset: 1, totalLines: lines.length, lines }
  const full = '<path>src/large.js</path>\n<type>file</type>\n<content>\n' +
    lines.map(line => line.number + ': ' + line.text).join('\n') + '\n(End of file - total 300 lines)\n</content>'
  async function run() {
    const token = Symbol()
    const args = { file_path: 'src/large.js' }
    const child = await post({ name: 'read', agent, arguments: args, parent: { token } },
      { value, content: [{ type: 'text', text: full }] }, next)
    const original = child.content?.[0].text ?? full
    const content = [{ type: 'text', text: original }]
    const result = await post({ name: 'run_code', token, agent }, { value: { logs: [original] }, content }, next)
    const text = (result.content ?? content)[0].text
    session.publish(result.content ?? content)
    return text
  }
  const first = await run()
  assert.match(first, /<path>src\/large\.js<\/path>/)
  assert.ok(Buffer.byteLength(first) <= 4096)
  const repeated = await run()
  assert.match(repeated, /identical to an earlier preview in this turn/)
  assert.ok(Buffer.byteLength(repeated) < 256)
  assert.deepEqual(value.lines, lines)
  assert.equal(await run(), first)
  session.append('turn/end')
  assert.match(await run(), /<path>src\/large\.js<\/path>/)
  session.append('compaction/summary')
  assert.match(await run(), /<path>src\/large\.js<\/path>/)
  session.append('context/pruned')
  assert.match(await run(), /<path>src\/large\.js<\/path>/)
})

test('failed checks survive other logs, truncation and program errors without replacing host blocks', async () => {
  for (const outputDenoise of [false, true]) {
    for (const status of ['test_failed', 'test_error']) {
      let post
      apply({ on: (_, handler) => { post = handler } }, { outputDenoise })
      const accept = () => ({ kind: 'accept' })
      const value = { status, checked: 1, changes: [{ path: 'x', numbers: [1] }], total: 1,
        testResult: { exit: '1', output: 'failed check' } }
      const args = { test: 'check' }
      const rendered = renderChange(value, args)
      const child = { value, content: [{ type: 'text', text: rendered }] }
      const warning = { type: 'text', text: 'host warning' }
      async function run(logs, { count = 1, truncated = false, error = false, decision = accept } = {}) {
        const parent = { name: 'run_code', token: Symbol() }
        for (let i = 0; i < count; i++) {
          await post({ name: 'rename_identifier', parent, arguments: args }, child, accept)
        }
        const content = [{ type: 'text', text: logs.join('') }, warning]
        const result = await post(parent, { content, isError: error,
          value: error ? undefined : { logs, outputTruncated: truncated } }, decision)
        const shown = result.content ?? content
        assert.equal(shown.at(-1), warning)
        return shown.map(block => block.text).join('')
      }
      for (const options of [{}, { truncated: true }, { error: true }]) {
        const text = await run(['unrelated\n'], options)
        assert.match(text, new RegExp(status + ' .*exit 1'))
        assert.match(text, /failed check[\s\S]*Changed: x[\s\S]*unrelated/)
      }
      for (const text of [rendered, JSON.stringify(value), JSON.stringify(value, null, 2)]) {
        assert.equal(await run([text + '\n', 'end']), text + '\nendhost warning')
      }
      assert.equal((await run([rendered + '\n'], { count: 2 })).split(status).length, 3)
      assert.match(await run(['other'], { count: 10 }), /2 additional tests/)
      assert.equal(await run(['hidden'], { decision: () => ({ kind: 'blocked' }) }), 'hiddenhost warning')
    }
  }
})

test('compact whole grep arrays without altering inspected data or selected rows', async () => {
  let post
  apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
  const token = Symbol()
  const next = () => ({ kind: 'accept' })
  const matches = Array.from({ length: 25 }, (_, i) => ({ path: 'a', lineNumber: i+1, line: 'match'+i }))
  const original = JSON.stringify(matches)
  await post({ name: 'grep', parent: { token } }, { value: { matches }, content: [{type:'text', text:'Found 25 matches'}] }, next)
  const logs = [original+'\n', 'selected '+original+'\n']
  const result = await post({ name: 'run_code', token }, { value: { logs }, content: [{ type:'text', text:logs.join('') }] }, next)
  assert.ok(result.content[0].text.startsWith('a\n1: match0\n'))
  assert.ok(result.content[0].text.endsWith('25: match24\n'+logs[1]))
  assert.equal(JSON.stringify(matches), original)
})

test('large exact grep echoes retain diagnostics and counts without touching selections or incomplete searches', async () => {
  const matches = Array.from({ length: 500 }, (_, i) => ({
    path: 'a.js', lineNumber: i+1, line: i === 301 ? 'error: 数据' : 'sample ' + i + ' xyz'.repeat(12),
  }))
  matches[187].line = 'rare branch'
  const originals = structuredClone(matches)
  const numbered = matches.map(m => m.lineNumber + ': ' + m.line).join('\n') + '\n'
  for (const text of [numbered, JSON.stringify(matches)+'\n', inspect(matches, { maxArrayLength: null })+'\n']) {
    for (const incomplete of [undefined, 'unavailable']) {
      let post
      apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
      const token = Symbol()
      const accept = { kind: 'accept' }
      const next = () => accept
      await post({ name: 'grep', arguments: { pattern: 'sample|error|rare branch' }, parent: { token } }, {
        value: { matches, incomplete }, content: [{type:'text',text:'matches'}],
      }, next)
      const logs = [text, numbered.slice(0, 5000), 'total 500\n']
      const result = await post({ name: 'run_code', token }, {
        value: { logs }, content: [{ type:'text', text:logs.join('') }],
      }, next)
      if (incomplete) { assert.equal(result, accept); continue }
      const out = result.content[0].text
      assert.ok(out.endsWith(logs.slice(1).join('')))
      const preview = out.slice(0, -logs.slice(1).join('').length)
      assert.ok(Buffer.byteLength(preview) <= 4096)
      assert.match(preview, /302: error: 数据/)
      assert.match(preview, /188: rare branch/)
      assert.match(preview, /of 500 rendered matches/)
    }
  }
  assert.deepEqual(matches, originals)
})

test('short successful stdout folds repeated rows and retains host footer, but failures stay intact', async () => {
  let post
  apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
  const stdout = 'loading task\n'.repeat(90)
  const content = [{ type:'text', text:stdout+'footer' }]
  for (const exitCode of [0, 1]) {
    const value = { exitCode, stdout:{text:stdout}, stderr:{text:''} }
    const result = await post({name:'pwsh', parent:{token:Symbol()}}, {value,content}, () => ({kind:'accept'}))
    if (exitCode) assert.equal(result.content, undefined)
    else assert.match(result.content[0].text, /89 identical lines omitted\]\nfooter/)
    assert.equal(value.stdout.text, stdout)
  }
})

async function echo(name, value, logs, args = {}) {
  let post
  apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
  const token = Symbol()
  const next = () => ({kind:'accept'})
  const snapshot = structuredClone(value)
  await post({name, arguments:args, parent:{token}}, {value,content:[{type:'text', text:'ok'}]}, next)
  const content = [{type:'text', text:logs.join('')}]
  const result = await post({name:'run_code', token}, {value:{logs},content}, next)
  assert.deepEqual(value, snapshot)
  return (result.content ?? content)[0].text
}

test('recognize complete labeled file echoes but preserve transformations, partial reads and trailing calculations', async () => {
  const lines = Array.from({length: 400}, (_,i) => '中文 line '+i+' '.repeat(10))
  const raw = lines.join('\n')+'\n'
  const labeled = '===== src/a.js =====\n'+raw
  const mixed = ['total: 3\n'+raw, labeled+'total 4\n', labeled.replace('line 250','value 9')]
  const args = [{path:'src/a.js',lines}]
  assert.equal(await echo('read_files',args,mixed),mixed.join(''))
  const folded = await echo('read_files',args,[labeled,'total 400\n'])
  assert.match(folded,/file echo omitted/)
  assert.equal(await echo('read_files',[{ ...args[0], outline: true }],[labeled]),labeled)
  assert.match(await echo('read_files',args,['src/a.js '+raw]), /file echo omitted/)
  const extra = 'src/a.js result: '+raw
  assert.equal(await echo('read_files',args,[extra]),extra)
  assert.match(folded,/line 399 +\ntotal 400/)
  assert.equal(await echo('read',{lines:lines.map((text,i)=>({text,number:i+1})),offset:1,totalLines:400,path:'src/a.js'},[labeled],{limit:400}),labeled)
})

test('uppercase file labels require the actual basename and complete unmodified rows', async () => {
  const lines = Array.from({length: 600}, (_, i) => ({number:i+1, text:'row,'+i+',中文 value'}))
  const file = {path:'C:\\work dir\\inputs\\sales.csv', offset:1, totalLines:lines.length, lines}
  const log = 'SALES\n'+lines.map(l=>l.text).join('\n')+'\n'
  const result = await echo('read', file, [log, 'calculated answer=52\n'])
  assert.match(result, /^SALES\nrow,0,[\s\S]*file echo omitted[\s\S]*row,599,中文 value\ncalculated answer=52\n$/)
  for (const value of [log.replace('SALES','TOTAL'), log.replace('row,44,','new,'), log+'total: 2\n']) {
    assert.equal(await echo('read',file,[value]), value)
  }
  assert.equal(await echo('read', file, [log], {offset:1}), log)
})

test('counted numbered echoes retain real totals, diagnostic rows and unusual progress records', async () => {
  const lines = Array.from({length: 520}, (_, i) => ({number:i+1, text:'INFO worker seq='+i+' heartbeat OK'}))
  lines[151].text = 'WARN worker retry'
  lines[182].text = 'ERROR lost response'
  lines[264].text = 'INFO configuration changed port=444'
  lines[315].text = 'NOTICE check data'
  const file = {path:'run.log', offset:1, totalLines:lines.length, lines}
  const log = '520 '+lines.map(l=>l.number+': '+l.text).join('\n')+'\n'
  const result = await echo('read', file, [log])
  assert.ok(result.startsWith('520 1: INFO'))
  assert.ok(Buffer.byteLength(result)<=4096)
  assert.ok(result.endsWith('520: '+lines[519].text+'\n'))
  for (const i of [151,182,264,315]) assert.ok(result.includes((i+1)+': '+lines[i].text))
  for (const value of [log.replace(/^520 /,'521 '), log.replace('233: ','232: '), log+'answer=1\n']) {
    assert.equal(await echo('read', file, [value]), value)
  }
  assert.equal(await echo('read', file, [log], {limit:520}), log)
})

test('single and combined titled file outputs share one budget without clipping headings or computed logs', async () => {
  const files = Array.from({length:12}, (_, i) => ({
    path:'C:\\folder a\\unit-'+i+'.js', outline:false,
    lines:Array.from({length:i===3?2:100}, (_, j)=>({number:j+1,text:'source data '+i+' '+j+' 📁 等等'})),
  }))
  for (const joined of [false,true]) {
    const sections = files.map(f => {
      const title = joined ? '===== '+f.path+' ('+f.lines.length+' lines) =====' : '=== '+f.path+' ==='
      return title+'\n'+f.lines.map(l=>l.number+(joined?'\t':': ')+l.text).join('\n')
    })
    const logs = joined ? [sections.join(' ')+'\n'] : sections.map(s=>s+'\n')
    const result = await echo('read_files',files,['test failed\n',...logs,'sum=578\n'])
    assert.ok(Buffer.byteLength(result)<=programBytes)
    assert.ok(result.isWellFormed())
    assert.ok(result.startsWith('test failed\n'))
    assert.ok(result.endsWith('sum=578\n'))
    assert.equal(result.match(/numbered file omitted/g)?.length,11)
    for (const section of sections) {
      const rows = section.split('\n')
      assert.ok(result.includes(rows.slice(0,2).join('\n')))
      assert.ok(result.includes(rows.at(-1)))
    }
    const text = logs[0]
    for (const edited of [text.replace('unit-0.js','other.js'), text.replace('source data 0 23','total 23'),
      text+'answer=10\n', text.replace('18'+(joined?'\t':': '),'20: ')]) {
      assert.equal(await echo('read_files',files,[edited]),edited)
    }
    if (joined) {
      const badCount = text.replace('100 lines','101 lines')
      assert.equal(await echo('read_files', files, [badCount]),badCount)
    }
    assert.equal(await echo('read_files',[{...files[0],outline:true},...files.slice(1)],[text]),text)
  }
})

test('successful write snapshots preserve the entire changed span, line endings and metadata', async () => {
  const edge = 'steady\n'.repeat(500)
  const file = {path:'a.js',before:edge+'old\n'+edge.trimEnd(),after:edge+'new\n'+edge}
  for (const name of ['edit','write','apply_patch']) {
    const value = name === 'apply_patch' ? {phase:'commit',cancelled:false,operations:[{changes:[file],status:'completed'}]} : file
    const text = JSON.stringify(value,null,2)+'\n'
    const out = await echo(name,value,[text])
    assert.ok(out.length < 512)
    const json = JSON.parse(out)
    const result = json.operations?.[0].changes[0] ?? json
    assert.equal(result.path,file.path)
    assert.deepEqual(result.textDelta,{finalLF:{before:false,after:true},unchangedStartLines:500,unchangedEndLines:500,removed:['old'],added:['new']})
    assert.equal(await echo(name,value,[text+'computed\n']),text+'computed\n')
    assert.equal(await echo(name,value,[text.replace('old','different')]),text.replace('old','different'))
  }
  const failed = {phase:'commit',cancelled:false,operations:[{status:'failed',changes:[file],failure:'denied'}]}
  const text = JSON.stringify(failed,null,2)+'\n'
  assert.equal(await echo('apply_patch',failed,[text]),text)
})

test('whole structured results lose only formatting, never additional keys or duplicate JSON fields', async () => {
  const value = {paths: Array.from({length:100},(_,i)=>'src/'+i)}
  const text = JSON.stringify(value,null,2)+'\n'
  const dup = text.replace('{','{\n  "paths": [],')
  assert.deepEqual(JSON.parse(await echo('glob',value,[text])),value)
  assert.equal(await echo('glob',value,[dup]),dup)
})

test('multi-file fragments keep external annotations and ignore ambiguous matches', async () => {
  const files = ['a','b','c','d'].map(path => ({path, lines:Array.from({length:300},(_,i)=>({number:i+1,text:path+' line '+i+' value'}))}))
  const body = files.map(f=>f.lines.map(l=>l.text).join('\n'))
  const log = body.map((s,i)=>'computed '+i+'\n'+s).join('\n\n')+'\nanswer=1158\n'
  const result = await echo('read_files',files,[log])
  assert.match(result,/file fragment omitted/)
  for (let i=0;i<4;i++) assert.ok(result.includes('computed '+i))
  assert.ok(result.endsWith('answer=1158\n'))
  const modified = body[0].replace('line 150','answer 42')+'\n'+body[1]+'\n'
  assert.equal(await echo('read_files',files,[modified]),modified)
})

test('projected operations and nested changes preserve computed fields and modified snapshots', async () => {
  const common = 'unchanged\n'.repeat(200)
  const change = {path:'file',before:common+'old',after:common+'new'}
  const op = {index:1,path:'file',status:'completed',changes:[change]}
  const patch = {phase:'commit',cancelled:false,operations:[op]}
  const projected = [{path:'file',status:'completed',changes:[change]}]
  const logged = inspect(projected,{depth:null,maxStringLength:null,maxArrayLength:null})+'\n'
  assert.match(await echo('apply_patch',patch,[logged]), /textDelta/)
  const json = JSON.stringify([{count:12,summary:'keep',data:projected}],null,2)+'\n'
  const [result] = JSON.parse(await echo('apply_patch',patch,[json]))
  assert.equal(result.count,12)
  assert.equal(result.summary,'keep')
  assert.deepEqual(result.data[0].changes[0].textDelta.added,['new'])
  const altered = json.replace('old','analysis')
  assert.equal(await echo('apply_patch',patch,[altered]),altered)
})

test('verify consecutive labels against every original row, including padding and indentation', async () => {
  const lines = Array.from({length:300}, (_,i)=>({number:i+1,text:`  variable ${i} = 文字`}))
  const file = {path:'source data',offset:1,totalLines:lines.length,lines}
  for (const format of [l=>l.number+': '+l.text, l=>'['+String(l.number).padStart(3,'0')+'] '+l.text]) {
    const body = lines.map(format).join('\n')+'\n'
    const result = await echo('read',file,[body])
    assert.match(result,/numbered file omitted/)
    assert.ok(result.startsWith(format(lines[0])) && result.endsWith(format(lines.at(-1))+'\n'))
    for (const args of [{offset:1},{limit:300}]) assert.equal(await echo('read',file,[body],args),body)
    const altered = ['computed result: '+body,body.replace('variable 201','answer 42'),body.replace(format(lines[80]),format(lines[81])),body.slice(0,-80),body+'sum=42\n']
    for (const value of altered) assert.equal(await echo('read',file,[value]),value)
    assert.equal(await echo('read',{...file,totalLines:301},[body]),body)
    const named = file.path+' '+body
    const namedResult = await echo('read_files',[file],[named])
    assert.match(namedResult,/numbered file omitted/)
    assert.ok(namedResult.startsWith(file.path+'\n') && namedResult.includes(format(lines[0])) && namedResult.includes(format(lines.at(-1))))
  }
})

test('string and object arrays with paths share the budget, selected rows remain verbatim', async () => {
  const lines = Array.from({length:300},(_,i)=>'row '+i+' abcdefghijk')
  const file = {path:'my path/file.js',lines}
  const forms = [lines,lines.map((text,i)=>({number:i+1,text}))]
  for (const form of forms) {
    const show = a=>file.path+' '+inspect(a,{maxArrayLength:null})+'\n'
    const selected = show(form.slice(60,190))
    const result = await echo('read_files',[file],[show(form),selected])
    assert.match(result,/^my path\/file.js\n[\s\S]+lines array omitted/)
    assert.ok(result.endsWith(selected))
  }
})

test('fold only verified success runs, preserving diagnostics, totals, stderr and partial output', async () => {
  const pass = Array.from({length:40},(_,i)=>'ok '+(i+1)+' - example '+i+'\r\n').join('')
  const detail = 'not ok 41 - unusual\r\nok 42 - warning\r\nok 43 - # SKIP\r\n'
  const text = pass+detail+pass+'# final value 28\r\n'
  const result = {exitCode:0,stdout:{text},stderr:{text:''}}
  const log = text+'\n'
  for(const name of ['bash','pwsh']) {
    const output = await echo(name,result,[log])
    assert.equal(output.match(/38 ok rows omitted/g).length,2)
    assert.ok(output.includes(detail) && output.endsWith('# final value 28\r\n[exit code: 0] [stderr empty]\n'))
    for (const override of [{exitCode:1},{signal:'SIGTERM'},{stderr:{text:'error'}},{stdout:{text,truncated:true}},{stdout:{text,spillPath:'file'}}]) {
      assert.equal(await echo(name,{...result,...override},[log]),log)
    }
    const mixed = [pass, log+'sum=42',log.replace('example 25','user calculation')]
    assert.equal(await echo(name,result,mixed),mixed.join(''))
  }
})

test('output truncation has priority even for recognized repeated content', () => {
  const text = 'abc'.repeat(500)+'\n'
  const content = [{type:'text',text}]
  const output = new ProgramOutput()
  output.remember({ name:'grep' },{ value:{matches:[]},content:[] },content)
  const blocks = [{type:'text',text:text+text},{type:'text',text:'warning'}]
  assert.equal(output.compact({value:{logs:[text,text],outputTruncated:true},content:blocks}),blocks)
})

test('focus_ptc recognizes exact command objects and rejects conflicting failures and altered fields', async () => {
  const stdout = Array.from({ length: 60 }, (_, i) => 'PASS example ' + i + '\n').join('')
  const result = { exitCode: 0, kind: 'foreground', stdout: { text: stdout }, stderr: { text: '' }, signal: null }
  const view = { exitCode: 0, stdout, stderr: '' }
  const log = inspect(view, { maxStringLength: null }) + '\n'
  const json = JSON.stringify(result) + '\n'
  const changed = JSON.stringify({ ...view, status: 'computed' }) + '\n'
  const output = await echo('pwsh', result, [log, json, changed])
  assert.equal(output.match(/58 PASS rows omitted/g)?.length, 2)
  assert.ok(output.endsWith(changed))
  const mixed = new ProgramOutput()
  const content = [{ type: 'text', text: stdout }]
  for (const exitCode of [0, 1]) mixed.remember({ name: 'pwsh' }, { value: { ...result, exitCode }, content }, content)
  const full = [{ type: 'text', text: log + json }]
  assert.equal(mixed.compact({ content: full, value: { logs: [log, json] } }), full)
})

test('exit receipts stay local and honor the host projection', async () => {
  let post
  apply({ on: (_, handler) => { post = handler } }, { outputDenoise: true })
  const token = Symbol()
  const value = { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false,
    stdout: { text: 'ready', truncated: false }, stderr: { text: '', truncated: false } }
  const content = [{ type: 'text', text: 'ready' }]
  const accept = { kind: 'accept' }
  const call = (extra = {}, decision = accept) =>
    post({ name: 'pwsh', arguments: {}, parent: { token }, ...extra }, { content, value }, () => decision)
  assert.equal((await call()).content[0].text, 'ready\n[exit code: 0]')
  assert.equal(await call({ host: 'remote' }), accept)
  assert.equal(await call({ parent: { host: 'remote', token } }), accept)
  for (const decision of [{ kind: 'deny' }, { kind: 'accept', content }, { kind: 'accept', value }]) {
    assert.equal(await call({}, decision), decision)
  }
  assert.equal(content[0].text, 'ready')
  assert.equal(value.stdout.text, 'ready')
})

async function inspectNeighborPages(option = '') {
  let post, cwd = '/work'
  const session = testSession()
  const agent = { session }
  const ctx = { on: (_, handler) => { post = handler }, get: () => ({ get: () => cwd }) }
  apply(ctx, { outputDenoise: option !== 'off' })
  const next = () => ({ kind: 'accept' })
  const block = text => [{ type: 'text', text, category: 'output' }]
  const outer = async (token, logs, owner = agent) => {
    const raw = { value: { logs }, content: block(logs.join('')) }
    const copy = structuredClone(raw)
    const result = await post({ name: 'run_code', token, agent: owner }, raw, next)
    assert.deepEqual(copy, raw)
    return result.content ?? raw.content
  }
  const path = 'lib/data.txt'
  const regular = ['old', '  first', 'mark A', 'shared', 'mark B', '  last', 'extra']
  const hits = [4, 6].map(lineNumber => ({ path, lineNumber, line: regular[lineNumber - 2] }))
  const search = 'Found 2 matches\n\n' + path + '\nLine 4: mark A\nLine 6: mark B'
  const value = { matches: hits, ...(option === 'partial' ? { incomplete: 'more' } : {}) }
  const first = { token: Symbol() }
  const call = { name: 'grep', parent: first, agent, arguments: { pattern: 'mark' } }
  if (option === 'subdir') call.arguments.path = 'elsewhere'
  const content = block(option === 'altered' ? search + ' suffix' : search)
  const result = { value, content }
  await post(call, result, option === 'filtered' ? () => ({ ...next(), content }) : next)
  if (option === 'duplicate') await post(call, result, next)
  const published = await outer(first.token, [content[0].text + '\n'])
  if (option !== 'missing') session.publish(option === 'projected' ? block('other') : published)
  if (option === 'replaced') session.surface.nodes.length = 0
  if (option === 'another') session.publish(block('different program'))
  if (option === 'compact') session.append('session/compact')
  if (option === 'turn') session.append('turn/end')
  if (option === 'workspace') cwd = '/other'
  const parent = { token: Symbol() }
  if (option === 'command') await post({ agent, name: 'pwsh', parent }, { value: {}, content: block('') }, next)
  if (option === 'changed') regular[2] = 'mark newer'
  if (option === 'subset') regular.length = 4
  const lines = regular.map((text, i) => ({ number: i + 2, text }))
  const end = lines.at(-1).number
  const file = { path: cwd + '/' + path, offset: 2, lines, totalLines: 12 }
  if (option === 'alias') file.path = '/other/' + path
  if (option === 'clipped') lines[2].truncated = true
  const page = '<path>' + file.path + '</path>\n<type>file</type>\n<content>\n' +
    lines.map(l => l.number + ': ' + l.text).join('\n') +
    '\n\n(Showing lines 2-' + end + ' of 12. Use offset=' + (end + 1) + ' to continue.)\n</content>'
  const owner = option === 'agent' ? { session } : agent
  const exec = { name: 'read', parent, agent: owner, arguments: { file_path: path, offset: 2, limit: lines.length } }
  if (option === 'remote') exec.host = 'elsewhere'
  const read = { value: file, content: block(option === 'footer' ? page + ' edited' : page) }
  const original = structuredClone(read)
  await post(exec, read, next)
  const raw = read.content[0].text + (option === 'projection' ? ' custom' : '') + '\n'
  const logs = [raw]
  if (option === 'repeated') logs.push(raw)
  const view = await outer(parent.token, logs, owner)
  assert.deepEqual(read, original)
  assert.equal(view[0].category, 'output')
  return { shown: view[0].text, raw: logs.join('') }
}

test('mark overlapping neighbors using only current complete pages and a visible preceding search', async () => {
  const { shown, raw } = await inspectNeighborPages()
  assert.ok(shown.includes('2: old\n[prev of 4] 3:   first\n[grep hit] 4: mark A\n'))
  assert.ok(shown.includes('[next of 4, prev of 6] 5: shared\n[grep hit] 6: mark B\n[next of 6] 7:   last\n8: extra'))
  assert.equal(shown.replace(/^\[.*?\] /gm, ''), raw)
})

test('never mark incomplete, changed, unbound or stale neighbors, even in a repeated rendering', async () => {
  for (const option of ['off','partial','subdir','altered','filtered','duplicate','missing','projected','replaced',
    'another','compact','turn','workspace','command','changed','subset','alias','clipped','agent','remote','footer',
    'projection','repeated']) {
    const { shown, raw } = await inspectNeighborPages(option)
    assert.equal(shown, raw, option)
  }
})
