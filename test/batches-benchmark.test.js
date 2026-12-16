import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fixedStep, toolCase } from '../integration/benchmark_batches.mjs'
import { csv, fmt, hash, helpers, key, read, sum, table, tag, verifyRequests } from './benchmark-tables.js'

const cases = [
  ['pick', 'C', 'D', ['context','align','rename','matrix'], [443,449,457,461]],
  ['proof', 'D', 'E', ['context','align','context','align'], [463,467,479,487]],
  ['batch', 'F', 'G', ['matrix','rename','align','context'], [503,509,521,523]],
  ['holdout', 'B', 'G', ['review','matrix','combined','align','context','dispatch','rename','exports'],
    [541,547,557,563,569,571,577,587]],
  ['confirm', 'B', 'H', ['combined','matrix','rename','exports','dispatch','review','align','context'],
    [593,601,604,607,613,618,622,631]],
  ['mixed', 'H', 'J', ['combined','combined'], [641,647]],
  ['validation', 'B', 'J', ['context','align','matrix','rename','review','dispatch','combined','exports'],
    [653,659,661,668,673,677,683,691]],
  ['routing', 'J', 'L', ['context','review','context','review'], [701,709,719,727]],
  ['acceptance', 'B', 'Q', ['matrix','exports','review','align','combined','rename','context','dispatch'],
    [733,739,743,751,757,761,769,773]],
]
const sessions = await csv('batches')
const requests = await csv('batches-requests')
const openings = await csv('batches-openings')
const proof = await csv('batches-replay')
const report = await read('batches.md')
const home = await readFile(new URL('../README.md', import.meta.url), 'utf8')
const byCase = Map.groupBy(requests,tag)
const tools = new Set((await csv('selection-tools')).map(r => r.tool))
const targets = { matrix:'read_files', context:'grep_context', align:'replace_many', rename:'rename_identifier' }
const assertRow = (text, cells) => assert.ok(text.includes(table(cells)), table(cells))
const rate = rows => !sum(rows,'postInput') ? '—' : (100 * sum(rows,'postCached')/sum(rows,'postInput')).toFixed(2) + '%'
const both = (arms,k) => arms.map(rows => fmt(sum(rows,k))).join(' → ')

test('decision trials expose a stable 29-tool SDK and change only the end of the opening', () => {
  assert.equal(tools.size, 29)
  const seen = new Set(sessions.map(s => s.arm))
  assert.equal(seen.size, openings.length)
  assert.equal(new Set(openings.map(r => r.packageHash)).size, openings.length)
  for (const k of ['beforeHash','sdkHash','toolsHash']) assert.equal(new Set(openings.map(r => r[k])).size, 1)
  for (const r of openings) {
    assert.ok(seen.delete(r.arm))
    assert.deepEqual([r.before,r.args,r.results,r.tools,r.entries],['28744','16336','5592','4750','29'])
    assert.equal(+r.system,+r.before + +r.guidance)
    for (const k of ['systemHash','beforeHash','sdkHash','guidanceHash','toolsHash','packageHash']) {
      assert.match(r[k],/^[\da-f]{64}$/)
    }
    for (const other of openings) {
      assert.equal(r.guidanceHash === other.guidanceHash, r.systemHash === other.systemHash)
    }
    assert.ok(report.includes(r.packageHash))
    assertRow(report, [r.arm,fmt(+r.guidance),fmt(+r.system),fmt(+r.before),fmt(+r.tools)])
    for (const s of sessions.filter(x => x.arm === r.arm)) {
      for (const k of ['toolsHash','systemHash','packageHash']) assert.equal(s[k],r[k])
    }
  }
  assert.equal(seen.size,0)
  for (const group of ['BC','DEF','HJQ']) {
    assert.equal(new Set(openings.filter(r => group.includes(r.arm)).map(r => r.systemHash)).size,1)
  }
})

test('fresh pairs use identical tasks and settings, with a separate control for the fixed first step', () => {
  assert.equal(sessions.length,cases.reduce((n,c)=>n+c[4].length*2,0))
  assert.equal(byCase.size,sessions.length)
  const allSeeds = new Set()
  for (const [trial,a,b,tasks,seeds] of cases) {
    const runs = sessions.filter(s => s.trial === trial)
    assert.equal(runs.length,seeds.length * 2)
    assert.equal(runs.filter(s => s.order === '1' && s.arm === a).length,seeds.length / 2)
    const deltas = new Set()
    for (const [i,seed] of seeds.entries()) {
      assert.ok(!allSeeds.has(seed))
      allSeeds.add(seed)
      const pair = runs.filter(s => +s.seed === seed)
      assert.equal(pair.length,2)
      assert.deepEqual(pair.map(s => s.order),['1','2'])
      const [x,y] = [a,b].map(arm => pair.find(s => s.arm === arm))
      deltas.add(+x.firstInput - +y.firstInput)
      assert.equal(x.normalizedInitial,y.normalizedInitial)
      assert.match(x.normalizedInitial,/^[\da-f]{64}$/)
      for (const s of pair) {
        const fixed = trial === 'proof' || trial === 'mixed'
        assert.equal(s.task,tasks[i])
        const f = toolCase(s.task,seed)
        assert.equal(s.filesHash,key(f.files))
        assert.equal(s.promptHash,hash(f.prompt))
        assert.equal(s.openingHash,fixed ? key(fixedStep(s.task,f.prompt)) : '')
        assert.equal(s.target,targets[s.task] ?? '')
        assert.deepEqual([s.preset,s.model,s.version,s.effort,s.mode],
          ['focus_ptc','opencode-go/deepseek-v4.1-flash','0.3.0-rc.2','high',fixed?'controlled':'natural'])
        assert.equal(+s.passed,Number([s.scope,s.exact,s.source,s.verified].every(x => x === '' || x === '1')))
        assert.equal(s.firstCorrect === '',f.targets.length === 0)
        assert.equal(s.firstEditCorrect === '',f.targets.length === 0)
      }
    }
    if (trial !== 'proof' && trial !== 'mixed') assert.equal(deltas.size,1)
  }
})

test('real requests reconcile with host usage and program boundaries, excluding local openings', () => {
  verifyRequests(sessions, requests, tools)
})

test('rates and decision tables use successful pairs, with cold reads and local first steps separated', () => {
  for (const [trial,a,b] of cases) {
    const all = [a,b].map(arm => sessions.filter(r => r.trial === trial && r.arm === arm))
    const valid = all.map(arm => arm.filter(s => all.every(g => g.some(t => t.seed === s.seed && +t.passed))))
    const label = a + ' → ' + b
    const score = all.map(g => sum(g,'passed') + '/' + g.length).join(' → ')
    const stats = keys => keys.split(' ').map(k=>both(valid,k))
    const headline = [label,score,...stats('requests postUncached output'),valid.map(rate).join(' → ')]
    assertRow(report,headline)
    if (['holdout','confirm','mixed','validation','routing','acceptance'].includes(trial)) assertRow(home,headline)
    for (const [i,g] of valid.entries()) {
      const name = label + ' · ' + [a,b][i]
      const fields = keys => keys.split(' ').map(k=>fmt(sum(g,k)))
      assertRow(report,[name,...fields('firstInput firstCached firstUncached postInput postCached growth tail postUncached'),
        fmt(sum(g,'firstUncached')+sum(g,'postUncached'))])
      const eligible = g.filter(s => s.target)
      const edited = g.filter(s => s.firstCorrect !== '')
      const frac = (rows,k) => !rows.length ? '—' : sum(rows,k)+'/'+rows.length
      const choices = trial === 'proof' || trial === 'mixed' ? ['—','—','—'] :
        [frac(eligible,'usedTarget'),frac(edited,'sameStep'),frac(edited,'firstCorrect')]
      assertRow(report,[name,...fields('programs dispatches helperCount'),...choices,
        ...fields('afterCheckPrograms afterEvidencePrograms errorSteps')])
      assertRow(report,[name,...fields('toolBytes codeBytes output reasoning editCheckOutput finalOutput')])
      const rows = g.flatMap(s => byCase.get(tag(s))).filter(r => +r.real)
      const parts = [0,0,0,0]
      for (const r of rows) {
        const step = !+r.programs ? 3 : +r.verified || +r.changed ? 1 : +r.step === 1 ? 0 : 2
        parts[step] += +r.output
      }
      assertRow(report, [name,...parts.map(fmt),fmt(sum(g,'output'))])
      if (trial !== 'proof' && trial !== 'mixed') {
        const calls = rows.flatMap(r => r.actions.split(' '))
        const counts = ['read','grep','pwsh',...helpers].map(tool => calls.filter(n => n === tool).length)
        assertRow(report,[name,...counts,...fields('batchReads helperTest readbacks')])
      }
    }
    for (const r of valid[0]) {
      const group=valid.map(rows=>[rows.find(s => s.seed===r.seed)])
      assertRow(report,[label,r.task,r.seed,...['requests','dispatches','postUncached','output'].map(k=>both(group,k))])
    }
    for (const list of all) for (const s of list) {
      if (!+s.passed) assert.ok(report.includes(s.task+'-'+s.seed))
    }
  }
  const bad = sessions.find(s => s.arm === 'G' && s.seed === '557')
  assert.deepEqual([bad.passed,bad.exact,bad.scope,bad.source],['0','1','1','0'])
  assert.ok(!byCase.get(tag(bad)).some(s=>+s.commandCall))
})

test('offline display comparisons account for partial results, exceptions and exact replays', () => {
  assert.equal(proof.length,25)
  assert.equal(new Set(proof.map(r=>r.name)).size,proof.length)
  const lookup = name => proof.find(r=>r.name===name)
  for (const r of proof) {
    assert.ok(+r.keptAfter >= +r.keptBefore)
    assert.ok(+r.keptAfter <= +r.expected)
    if (r.name !== 'batchPreview') assert.equal(r.keptAfter, r.expected)
    assert.ok(+r.before>=+r.normalizedBefore && +r.after>=+r.normalizedAfter)
    for (const h of [r.beforeHash,r.afterHash]) assert.match(h,/^[0-9a-f]{64}$/)
    assertRow(report,[r.name, r.from+' → '+r.to,fmt(+r.before),fmt(+r.after),
      r.keptBefore+'/'+r.expected,r.keptAfter+'/'+r.expected])
  }
  assert.equal(lookup('grepArray').keptBefore,'42')
  assert.equal(lookup('grepArray').keptAfter,'57')
  assert.equal(lookup('extraField').beforeHash,lookup('extraField').afterHash)
  assert.equal(lookup('numbered').before,requests.find(r=>r.arm==='E' && r.seed==='463' && r.step==='3').toolBytes)
  assert.equal(lookup('numbered').beforeHash,requests.find(r=>r.arm==='E' && r.seed==='463' && r.step==='3').toolHash)
  const limited = lookup('prefixTotal')
  const source = requests.find(r => r.arm === 'Q' && r.seed === '757' && r.step === '3')
  assert.deepEqual([limited.before, limited.beforeHash], [source.toolBytes, source.toolHash])
  assert.deepEqual([limited.keptBefore, limited.keptAfter], ['3','14'])
  const batch = lookup('batchObjects')
  assert.equal(batch.before,requests.find(r => r.arm === 'Q' && r.seed === '769' && r.step === '3').toolBytes)
  assert.deepEqual([batch.keptBefore,batch.keptAfter],['4','4'])
  for (const row of [limited,batch]) {
    assert.equal(row.to,'S')
    assert.ok(home.includes(fmt(+row.before) + ' 降至 ' + fmt(+row.after) + ' 字节'))
  }
  const labelled = lookup('caption')
  const echoed = requests.find(r => r.arm === 'J' && r.seed === '683' && r.step === '2')
  assert.deepEqual([labelled.before, labelled.beforeHash], [echoed.toolBytes, echoed.toolHash])
  for (const seed of ['653','719']) {
    const r = lookup('paired' + seed)
    assert.deepEqual([r.keptBefore, r.keptAfter, r.expected], ['0','4','4'])
    assert.ok(+r.after > +r.before)
    assert.equal(r.before, requests.findLast(t => t.arm === 'J' && t.seed === seed).toolBytes)
  }
  const mixed = lookup('mixed')
  const original = requests.find(r => r.arm === 'H' && r.seed === '593' && r.step === '2')
  assert.deepEqual([mixed.before, mixed.beforeHash], [original.toolBytes, original.toolHash])
  assert.deepEqual([mixed.keptBefore, mixed.keptAfter, mixed.expected],['2','7','7'])
  assert.equal(lookup('counted').before,requests.find(r=>r.arm==='G' && r.seed==='557' && r.step==='2').toolBytes)
})
