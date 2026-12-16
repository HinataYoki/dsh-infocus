import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const docs = new URL('../docs/', import.meta.url)
const read = name => readFile(new URL('benchmark-go-' + name, docs), 'utf8')
const hash = s => createHash('sha256').update(s).digest('hex')
const key = value => hash(JSON.stringify(value))
const sum = (rows, k) => rows.reduce((n, row) => n + Number(row[k]), 0)
const fmt = n => n.toLocaleString('en-US')
const table = entries => '| ' + entries.join(' | ') + ' |'

// These public tables use plain, unquoted cells and contain no raw prompts or arguments.
async function csv(name) {
  const content = await read(name + '.csv')
  assert.doesNotMatch(content, /[\\:"\t]|(?:api[-_]?key|bearer|reasoning_content|argumentsDelta)/i)
  const [header, ...records] = content.trimEnd().split(/\r?\n/)
  const fields = header.split(',')
  assert.equal(new Set(fields).size, fields.length)
  return records.map(line => {
    const cells = line.split(',')
    assert.equal(cells.length, fields.length)
    return Object.fromEntries(fields.map((f,i) => [f,cells[i]]))
  })
}

// Both the prerelease trials and the release pair use this per-request schema.
const tag = r => [r.trial,r.seed,r.task,r.arm].join('/')
const helpers = new Set(['read_files','grep_context','replace_many','rename_identifier'])
function verifyRequests(sessions, requests, tools) {
  const byCase = Map.groupBy(requests, tag)
  assert.equal(byCase.size, sessions.length)
  assert.equal(sum(requests,'real'),sum(sessions,'requests'))
  for (const s of sessions) {
    const all = byCase.get(tag(s))
    const controlled = s.mode === 'controlled'
    const paid = all.filter(r => +r.real)
    assert.equal(paid.length,+s.requests)
    assert.equal(all.length,paid.length + Number(controlled))
    let checked=false, log=false, command=false
    for (const [i,r] of all.entries()) {
      const prev=all[i-1], fixed=controlled && !i
      assert.equal(+r.step,i+1)
      assert.equal(+r.request,i+1-Number(controlled))
      assert.equal(+r.real,Number(!fixed))
      assert.deepEqual([r.prefix,r.systemChanged,r.toolsChanged],['1','0','0'])
      assert.equal(+r.previous,+(prev?.messages??0))
      assert.equal(r.common,r.previous)
      assert.equal(r.finish,i===all.length-1?'stop':'tool_calls')
      assert.equal(+r.programs,Number(r.finish==='tool_calls'))
      assert.equal(+r.total,+r.input + +r.output)
      assert.equal(+r.input,+r.uncached + +r.cached + +r.cacheWrite)
      assert.equal(+r.cacheWrite,0)
      assert.ok(+r.reasoning>=0 && +r.reasoning<=+r.output)
      assert.equal(+r.input===0,fixed)
      if (fixed) {
        assert.equal(r.actions,s.trial === 'mixed' ? 'pwsh' : s.target)
        assert.equal(+r.output,0)
      }
      assert.equal(+r.growth,+r.request>1 ? +r.input - +prev.input : 0)
      assert.equal(+r.tail,+r.request>1 ? +prev.input - +r.cached : 0)
      assert.match(r.toolHash,/^[\da-f]{64}$/)
      const actions = r.actions.split(' ').filter(Boolean)
      assert.equal(+r.dispatches,actions.length)
      for (const tool of actions) assert.ok(tools.has(tool))
      if (+r.target) assert.ok(actions.includes(s.target))
      if (+r.helperTest) assert.ok(actions.some(t => ['replace_many','rename_identifier'].includes(t)))
      if (+r.allFive) {
        assert.equal(s.task,'matrix')
        assert.ok(+r.distinctReads>=5)
      }
      if (!actions.includes('read_files')) assert.ok(+r.distinctReads<=actions.filter(t => t==='read').length)
      assert.equal(+r.sameStep,Number(r.changed==='1' && r.verified==='1' && r.correctFiles==='1'))
      assert.equal(+r.afterCheck,Number(checked))
      checked ||= r.verified==='1'
      log ||= r.logProof==='1'
      command ||= r.commandProof==='1'
      assert.equal(+r.afterEvidence,Number(s.task==='combined' && log && command))
    }
    for (const k of ['programs','dispatches','codeBytes','readbacks','output','reasoning','toolBytes','growth','tail','cacheWrite','total']) {
      assert.equal(sum(paid,k),+s[k],tag(s)+' '+k)
    }
    for (const k of ['input','cached','uncached']) {
      const label=k[0].toUpperCase()+k.slice(1)
      assert.equal(s['first'+label],paid[0][k])
      assert.equal(+s['post'+label],sum(paid.slice(1),k))
    }
    assert.equal(+s.postUncached,+s.growth + +s.tail)
    assert.equal(+s.total,+s.firstInput + +s.postInput + +s.output)
    assert.equal(s.firstProofBytes,paid[0].toolBytes)
    assert.equal(+s.postToolBytes,sum(paid.slice(1),'toolBytes'))
    assert.equal(s.finalOutput,paid.at(-1).output)
    assert.equal(+s.editCheckOutput,sum(paid.filter(r => +r.changed || +r.verified),'output'))
    assert.equal(+s.changes,sum(all,'changed'))
    assert.equal(+s.errors,sum(all,'errors'))
    assert.equal(+s.errorSteps,all.filter(r => +r.errors).length)
    assert.equal(+s.helperCount,paid.flatMap(r=>r.actions.split(' ')).filter(t=>helpers.has(t)).length)
    assert.equal(+s.batchReads,paid.filter(r=>+r.distinctReads>1).length)
    for (const k of ['helperTest','allFive','sameStep']) assert.equal(+s[k],Number(paid.some(r=>+r[k])))
    assert.equal(+s.usedTarget,Number(paid.some(r => +r.target)))
    for (const k of ['afterCheck','afterEvidence']) assert.equal(+s[k+'Programs'],sum(paid.filter(r=>+r[k]),'programs'))
    if (s.firstCorrect!=='') {
      assert.equal(s.firstCorrect,all.find(r=>+r.changed)?.correctFiles ?? '0')
      assert.equal(s.firstEditCorrect,all.find(r=>+r.editCall)?.correctFiles ?? '0')
    }
  }
}

export { csv, fmt, hash, helpers, key, read, sum, table, tag, verifyRequests }
