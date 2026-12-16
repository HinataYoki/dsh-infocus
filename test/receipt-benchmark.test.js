import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { deliveryFiles, deliveryPrompt } from '../integration/benchmark_delivery.mjs'
import { evidenceFiles, evidenceOpening, evidencePrompt } from '../integration/benchmark_receipts.mjs'
import { scriptedControls, scriptedShared, scriptedViews } from '../integration/benchmark_shared.mjs'
import { csv, fmt, hash, key, read, sum, table } from './benchmark-tables.js'

const report = await read('receipts.md')
const pairID = row => [row.stage, row.task, row.seed, row.preset].join('/')
const sessionID = row => pairID(row) + '/' + row.arm

const receipts = await csv('receipts')
const delivery = (await csv('delivery')).map(r => ({ ...r, stage: 'delivery', fixed: '0' }))
const sessions = [...receipts, ...delivery]
const requests = [...await csv('receipts-requests'), ...(await csv('delivery-requests')).map(r => ({ ...r, stage: 'delivery' }))]
const bySession = Map.groupBy(requests, sessionID)

test('README reports only matched focus_ptc repairs and the independent free-choice holdout', async () => {
  const guide = await readFile(new URL('../README.md', import.meta.url), 'utf8')
  const focus = rows => ['G', 'I'].map(arm =>
    rows.filter(r => r.preset === 'focus' && r.arm === arm))
  const repairs = focus(delivery)
  const holdout = focus(receipts.filter(r => r.stage === 'holdout'))
  for (const rows of repairs) {
    assert.deepEqual(rows.map(r => r.task).sort(), ['dispatch', 'exports'])
    assert.equal(sum(rows, 'passed'), rows.length)
  }
  for (const rows of holdout) {
    assert.equal(rows.length, 1)
    assert.equal(rows[0].answerExact, '1')
    assert.equal(rows[0].correct, rows[0].fields)
  }
  function check(label, groups, value) {
    const expected = table([label, ...groups.map(value)])
    assert.ok(guide.includes(expected), expected)
  }
  check('两道修复题通过隐藏验收', repairs, rows => sum(rows, 'passed') + '/' + rows.length)
  check('日志与命令核对 · 正确字段', holdout, ([r]) => r.correct + '/' + r.fields)
  for (const [label, key] of [
    ['模型请求', 'requests'], ['首次取证的输出 Token', 'sourceOutput'], ['修改与验证的输出 Token', 'editCheckOutput'],
    ['辅助步骤的输出 Token', 'supportOutput'], ['最终作答的输出 Token', 'answerOutput'],
    ['首次请求之后的未缓存输入 Token', 'postUncached'],
  ]) check('修复 · ' + label, repairs, rows => fmt(sum(rows, key)))
  for (const [label, key] of [['工具文本字节', 'toolBytes'], ['模型请求', 'requests'], ['输出 Token', 'output']]) {
    check('核对 · ' + label, holdout, rows => fmt(sum(rows, key)))
  }
  const shares = repairs.map(rows => {
    const evidence = sum(rows, 'sourceOutput') + sum(rows, 'editCheckOutput')
    return (100 * evidence / sum(rows, 'output')).toFixed(1) + '%'
  })
  assert.ok(guide.includes(shares.join(' 增至 ')))
  const trace = await csv('receipts-trace')
  const after = trace.filter(r => r.arm === 'I' && +r.step > 3)
  assert.ok(guide.includes(`后续 ${after.length} 次工具调用对应 ${fmt(sum(after, 'liveOutput'))} 个输出 Token`))
})

test('every real request is counted once, excluding scripted openings and reconciling host totals', () => {
  assert.equal(sessions.length, 36)
  assert.equal(bySession.size, sessions.length)
  assert.equal(new Set(sessions.map(sessionID)).size, sessions.length)
  assert.equal(requests.length, 150)
  assert.equal(sum(requests,'total'), 2016331)
  assert.equal(sum(requests,'cacheWrite'), 0)
  assert.equal(requests.filter(r => r.request !== '1').length, 114)
  for (const s of sessions) {
    const rows = bySession.get(sessionID(s))
    assert.equal(s.model, 'opencode-go/deepseek-v4.1-flash')
    assert.equal(s.version, '0.3.0-rc.2')
    assert.equal(rows.length, +s.requests)
    assert.equal(s.firstInput, rows[0].input)
    assert.equal(s.firstUncached, rows[0].uncached)
    assert.equal(+s.postUncached, sum(rows.slice(1), 'uncached'))
    if (s.stage !== 'delivery') {
      assert.equal(+s.postInput, sum(rows.slice(1), 'input'))
      assert.equal(+s.postCached, sum(rows.slice(1), 'cached'))
      assert.equal(+s.rootErrors, rows.filter(r => r.failure).length)
    }
    for (const k of ['input','uncached','cached','cacheWrite','output','reasoning','total','rootCalls','dispatches','toolBytes']) {
      assert.equal(sum(rows,k), +s[k], sessionID(s) + ' ' + k)
    }
    for (const [i,r] of rows.entries()) {
      assert.equal(+r.request, i+1)
      assert.equal(+r.input, +r.cached + +r.uncached + +r.cacheWrite)
      assert.equal(+r.total, +r.input + +r.output)
      assert.ok(r.reasoning !== '' && +r.reasoning >= 0 && +r.reasoning <= +r.output)
      assert.equal(r.finish, i === rows.length-1 ? 'stop' : 'tool_calls')
      assert.equal(r.finish === 'stop', +r.rootCalls === 0)
      assert.equal(r.actions.split(' ').filter(Boolean).length, +r.rootCalls + +r.dispatches)
      assert.deepEqual([r.prefix,r.toolsChanged,r.systemChanged], ['1','0','0'])
      assert.equal(r.common,r.previous)
      if (i) assert.equal(r.previous,rows[i-1].messages)
      else if (s.fixed === '0') assert.deepEqual([r.previous,r.toolBytes],['0','0'])
      if (s.stage === 'delivery') continue
      assert.equal(+r.step,i+1+Number(s.fixed))
      assert.equal(+r.toolMessages,i ? +rows[i-1].rootCalls : +s.fixed)
      assert.equal(r.inputDelta,i ? String(r.input-rows[i-1].input) : '')
      assert.equal(r.deltaLessPriorOutput,i ? String(r.inputDelta-rows[i-1].output) : '')
    }
  }
  for (const k of ['uncached','cached','output','reasoning','total']) assert.ok(report.includes(fmt(sum(requests,k))))
})

test('paired fixtures, model openings and preset schemas match across arms', () => {
  const groups = Map.groupBy(sessions, pairID)
  assert.equal(groups.size,18)
  for (const pair of groups.values()) {
    assert.deepEqual(pair.map(s => s.order), ['1','2'])
    const [a,b] = pair
    const expected = a.stage === 'counts' ? ['H','I'] :
      ['coverage','combined'].includes(a.stage) ? ['G','H'] : ['G','I']
    assert.deepEqual([a.arm,b.arm].sort(),expected)
    assert.equal(a.changedInitial,'')
    assert.equal(b.changedInitial,'1')
    for (const k of ['filesHash','promptHash','systemHash','toolsHash','normalizedInitial']) {
      assert.match(a[k],/^[a-f0-9]{64}$/)
      assert.equal(a[k],b[k])
    }
    const editing = a.stage === 'delivery'
    const files = (editing ? deliveryFiles : evidenceFiles)(a.task,+a.seed)
    const prompt = (editing ? deliveryPrompt : evidencePrompt)(a.task)
    assert.equal(key(files),a.filesHash)
    assert.equal(hash(prompt),a.promptHash)
    assert.notEqual(a.packageHash,b.packageHash)
    for (const s of pair) assert.ok(report.includes(s.packageHash))
    if (editing) continue
    for (const s of pair) {
      assert.equal(s.unchanged,'1')
      assert.equal(s.answerExact,'1')
      assert.equal(s.correct,s.fields)
      assert.equal(s.readLog,s.task === 'checks' ? '0' : '1')
      assert.equal(s.commandSeen,['combined','checks'].includes(s.task) ? '1' : '0')
      const rows = bySession.get(sessionID(s))
      assert.equal(s.firstToolBytes,rows[1-Number(s.fixed)].toolBytes)
      if (s.fixed === '1') {
        assert.equal(a.firstActionHash,b.firstActionHash)
        assert.equal(s.openingHash,key(evidenceOpening(s.task,s.preset)))
        assert.equal(s.offlineBytes,s.firstToolBytes)
        assert.equal(s.firstComplete,s.missing ? '0' : '1')
        if (s.arm !== 'G') assert.equal(s.firstComplete,'1')
      } else assert.deepEqual([s.firstComplete,s.openingHash,s.offlineBytes],['','',''])
    }
  }
  assert.equal(sum(receipts,'tempRedirect'),1)
  assert.equal(receipts.filter(r => r.missing).length,3)
})

const compare = (rows, arms, keys) => keys.map(k => arms.split('').map(arm =>
  fmt(sum(rows.filter(r => r.arm === arm),k))).join(' → '))

test('the published stage tables and decisions reconcile with both work and cache usage', () => {
  for (const [stage, arms, title, pairs] of [
    ['coverage','GH','固定首步',6], ['combined','GH','自由组合',2], ['counts','HI','分类统计',4],
    ['holdout','GI','保留组合',2], ['delivery','GI','实际修复',4],
  ]) {
    const rows = sessions.filter(r => r.stage === stage)
    assert.equal(rows.length, pairs*2)
    const label = title + ' ' + pairs + ' 对 ' + arms.split('').join(' → ')
    const values = compare(rows,arms,['requests','firstUncached','postUncached','cached','output','reasoning','total'])
    assert.ok(report.includes(table([label,...values])),label)
    for (const pair of Map.groupBy(rows,pairID).values()) {
      const { task, preset } = pair[0]
      const name = { ledger:'单计数', shards:'双计数', checks:'成功记录', dispatch:'配送', exports:'包入口' }[task]
      const profile = { standard:'Standard', ptc:'PTC', focus:'InFocus' }[preset]
      const cols = stage === 'delivery' ? ['passed','requests','rootCalls','dispatches'] :
        task === 'combined' ? ['requests','rootCalls','toolBytes'] :
        stage === 'counts' ? ['rootCalls','firstToolBytes'] : ['firstComplete','rootCalls','firstToolBytes']
      const text = (name ?? arms.split('').join(' → ')) + ' · ' + profile
      assert.ok(report.includes(table([text,...compare(pair,arms,[...cols,'postUncached','output'])])),text)
    }
  }
  for (const arm of ['H','I']) {
    const subset = requests.filter(r => r.stage === 'counts' && r.arm === arm)
    for (const kind of ['stop','tool_calls']) {
      const total = sum(subset.filter(r => r.finish === kind),'output')
      assert.ok(report.includes(fmt(total)))
    }
  }
})

test('delivery phases preserve reproduction, final verification, snapshots and every output token', () => {
  const categories = { sourceOutput:['source'], editCheckOutput:['edit','edit+check','check'],
    supportOutput:['support'], answerOutput:['answer'] }
  for (const s of delivery) {
    const rows = bySession.get(sessionID(s))
    assert.deepEqual([s.passed,s.exact,s.scope,s.source,s.verified,s.failed],['1','1','1','1','1',''])
    assert.equal(+s.checks,s.task === 'dispatch' ? 6 : 12)
    assert.equal(s.fieldCounts,s.task === 'dispatch' && s.arm === 'I' ? '1' : '0')
    assert.equal(+s.fieldCounts,sum(rows,'fieldCounts'))
    assert.equal(+s.changes,sum(rows,'changed'))
    assert.ok(rows.every(r => r.scopeAfter === '1' && r.shownSource === r.source && r.shownVerified === r.verified))
    assert.ok(rows.findIndex(r => +r.source) <= rows.findIndex(r => +r.changed))
    assert.ok(rows.findLastIndex(r => +r.verified) >= rows.findLastIndex(r => +r.changed))
    assert.equal(rows.at(-1).validAfter,'1')
    assert.equal(rows.at(-1).phase,'answer')
    for (const [k,phases] of Object.entries(categories)) {
      assert.equal(+s[k],sum(rows.filter(r => phases.includes(r.phase)),'output'))
    }
    assert.equal(Object.keys(categories).reduce((n,k) => n+Number(s[k]),0),+s.output)
  }
  for (const [key,title] of Object.entries({sourceOutput:'首次取得依据',editCheckOutput:'修改与验证',
    supportOutput:'辅助步骤',answerOutput:'最终作答'})) {
    const columns = ['G','I'].map(a => fmt(sum(delivery.filter(r => r.arm === a),key)))
    assert.ok(report.includes(table([title,...columns])))
  }
  for (const arm of ['G','I']) {
    const rows = delivery.filter(r => r.arm===arm)
    const ratio = 100*(sum(rows,'sourceOutput')+sum(rows,'editCheckOutput'))/sum(rows,'output')
    assert.ok(report.includes(ratio.toFixed(2)+'%'))
  }
})

test('final host replay covers all 58 cases, immutable controls and all verified PTC dispatches', async () => {
  const rows = await csv('receipts-replay')
  const fixtures = new Set()
  for (const preset of ['standard','ptc','flash','live']) {
    for (const item of scriptedShared(preset!=='standard')) fixtures.add('offline/'+preset+'/'+item.id)
  }
  for (const preset of ['ptc','flash']) {
    for (const item of scriptedViews(preset==='ptc'?'pwsh':'fl_bash')) fixtures.add('views/'+preset+'/'+item.id)
  }
  for (const item of scriptedControls()) fixtures.add('controls/ops/'+item.id)
  assert.equal(rows.length,58)
  assert.equal(sum(rows,'control'),26)
  assert.equal(sum(rows,'sameChildContent'),50)
  for (const r of rows) {
    assert.ok(fixtures.delete([r.suite,r.preset,r.scenario].join('/')))
    for (const k of ['valid','sameTools','sameSystem','prefixOff','prefixOn']) assert.equal(r[k],'1')
    for (const k of ['sameChildContent','sameChildSizes']) assert.equal(r[k],r.preset==='standard'?'':'1')
    assert.equal(r.identical,r.control)
    if (+r.control) assert.equal(r.offBytes,r.onBytes)
    else assert.ok(+r.onBytes>0 && +r.onBytes<+r.offBytes)
  }
  assert.equal(fixtures.size,0)
  for (const [preset,name] of Object.entries({standard:'Standard',ptc:'官方 PTC',flash:'Flash',live:'Live Compact',ops:'OPS',all:'合计'})) {
    const group = rows.filter(r => preset==='all' || r.preset===preset)
    const values = ['control','offBytes','onBytes'].map(k=>fmt(sum(group,k)))
    assert.ok(report.includes(table([name,group.length,...values])))
  }
})

test('focused holdout replay separates observable errors from the live proof and reconciles every follow-up step', async () => {
  const trace = await csv('receipts-trace')
  assert.equal(trace.length,14)
  assert.equal(sum(trace,'liveHashMatched'),11)
  assert.equal(sum(trace,'sameNormalized'),11)
  for (const [arm,rows] of Map.groupBy(trace,r=>r.arm)) {
    const live = requests.filter(r => r.stage==='holdout' && r.preset==='focus' && r.arm===arm)
    assert.equal(rows.length+1,live.length)
    for (const [index,row] of rows.entries()) {
      assert.equal(+row.step,index+1)
      assert.equal(row.liveOutput,live[index].output)
      assert.equal(row.liveToolBytes,live[index+1].toolBytes)
      assert.equal(row.liveToolBytes,row['replay'+arm+'Bytes'])
      assert.equal(row.liveHashMatched,row.replay==='launch-diagnostic'?'0':'1')
      if (row.replay==='command') {
        assert.deepEqual([row.replayGDigest,row.replayIDigest,row.replayGIds,row.replayIIds],['1','1','0','1'])
      }
    }
    if (arm!=='I') continue
    assert.equal(rows[2].replay,'command')
    const rest = rows.slice(3)
    assert.equal(rest.length,6)
    assert.equal(sum(rest,'liveOutput'),4697)
    assert.equal(sum(rest,'liveToolBytes'),11316)
    const percent = (100*sum(rest,'liveOutput')/sum(live,'output')).toFixed(1)
    assert.ok(report.includes(percent+'%'))
    for (const group of ['1–2','3','4','5–6','7','8','9']) {
      const positions = group.split('–').map(Number)
      const part = rows.slice(positions[0]-1,positions.at(-1))
      const line = report.split(/\r?\n/).find(s => s.startsWith('| '+group+' | '))
      assert.ok(line?.endsWith(table([fmt(sum(part,'liveOutput')),fmt(sum(part,'liveToolBytes'))])))
    }
  }
})
