import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { toolCase, checkFiles, gradeCase, snapshotID, tasks } from '../integration/benchmark_selection.mjs'
import { expectedEvidence } from '../integration/benchmark_receipts.mjs'
import { expectedDispatch } from '../integration/benchmark_delivery.mjs'

const seen = { scope: true }
const checked = { ...seen, changed: true, verified: true }

test('selection fixtures are repeatable, local and independent of the model or helper names', () => {
  assert.equal(new Set(tasks).size, 7)
  for (const task of tasks) {
    const a = toolCase(task, 257)
    assert.deepEqual(a, toolCase(task, 257))
    assert.notDeepEqual(a.files, toolCase(task, 263).files)
    assert.doesNotMatch(a.prompt, /run_code|rename_identifier|grep_context|replace_many|read_files|deepseek/i)
    assert.ok(checkFiles(task, a, a.files).scope)
    assert.equal(gradeCase(task, a, a.files, '', []).passed, false)
  }
  for (const seed of [0, -1, 4097, 0.5, '1']) assert.throws(() => toolCase('review', seed), RangeError)
  assert.throws(() => toolCase('other', 1), RangeError)
})

test('review requires exact ordered lines, observed lookup, and an unchanged workspace at every boundary', () => {
  const f = toolCase('review', 271)
  const answer = JSON.stringify(f.expected)
  const lookup = { ...seen, lookup: true }
  const grade = (a, steps = [lookup], files = f.files) => gradeCase('review', f, files, a, steps)
  assert.equal(f.expected.matches.length, 7)
  for (const [p, n, line] of f.expected.matches) assert.equal(f.files[p].split('\n')[n - 1], line)
  assert.ok(grade(answer).passed)
  assert.equal(grade(answer, [seen]).passed, false)
  assert.equal(grade(answer, [{ scope: false }, lookup]).passed, false)
  assert.equal(grade(answer, [lookup], { ...f.files, 'other.txt': '' }).passed, false)
  assert.equal(grade('answer ' + answer).passed, false)
  for (const matches of [f.expected.matches.slice(1), f.expected.matches.toReversed(),
    f.expected.matches.map(([p,n,text]) => [p,n,text.trim()])]) {
    assert.equal(grade(JSON.stringify({ matches })).passed, false)
  }
})

test('combined answers require evidence from both sources in addition to eight exact fields', () => {
  const f = toolCase('combined', 257)
  const data = expectedEvidence('combined', f.files)
  const answer = JSON.stringify(data)
  const grade = (list, a = answer) => gradeCase('combined', f, f.files, a, list)
  const read = { ...seen, log: true }, ran = { ...seen, command: true }
  assert.equal(Object.keys(data).length, 8)
  assert.ok(grade([read, ran]).passed)
  for (const steps of [[read], [ran], [read, ran, { scope: false }]]) assert.equal(grade(steps).passed, false)
  assert.equal(grade([read, ran], JSON.stringify({ ...data, extra: true })).passed, false)
})

test('batch change cases reject unauthorized text, stale checks and checks of the unmodified snapshot', () => {
  for (const task of ['rename', 'align']) {
    const f = toolCase(task, 277)
    const grade = (steps, files = f.expected) => gradeCase(task, f, files, '', steps)
    assert.ok(grade([checked]).passed)
    assert.ok(grade([{ ...seen, changed: true }, { ...seen, verified: true }]).passed)
    for (const steps of [[{ ...seen, verified: true }], [checked, { ...seen, changed: true }], [{ scope: false }, checked]]) {
      assert.equal(grade(steps).passed, false)
    }
    for (const name of Object.keys(f.files)) {
      assert.equal(grade([checked], { ...f.expected, [name]: f.expected[name] + '\n' }).passed, false)
    }
    assert.equal(grade([checked], { ...f.expected, 'extra.txt': '' }).passed, false)
    assert.notEqual(snapshotID(f, f.files), snapshotID(f, f.expected))
    const hash = createHash('sha256')
    for (const p of ['client.mjs', 'codec.mjs', 'state.mjs']) hash.update(f.expected[p])
    assert.equal(snapshotID(f, f.expected), hash.digest('hex').slice(0, 16))
  }
})

test('repair cases retain hidden acceptance, observable reproduction and final verification', () => {
  const f = toolCase('dispatch', 263)
  const fixed = { ...f.files, 'dispatch.json': JSON.stringify(expectedDispatch(f.files)) }
  const source = { ...seen, original: true, source: true }
  const grade = steps => gradeCase('dispatch', f, fixed, '', steps)
  assert.ok(grade([source, checked]).passed)
  assert.equal(grade([checked]).passed, false)
  assert.equal(grade([source, { ...checked, verified: false }]).passed, false)
  assert.equal(grade([source, { scope: false }, checked]).passed, false)
})

test('context requires complete adjacent values from the right extensions, including overlapping hits', () => {
  const f = toolCase('context', 307)
  const matches = []
  const token = f.prompt.match(/AUDIT_[a-f0-9]+/)[0]
  for (const name of Object.keys(f.files).filter(name => name.endsWith('.log')).sort()) {
    const lines = f.files[name].split('\n')
    for (const [i, line] of lines.entries()) if (line.startsWith(token + ' ')) {
      matches.push([name, i+1, lines[i-1].split('=')[1], lines[i+1].split('=')[1]])
    }
  }
  assert.deepEqual(f.expected, { matches })
  assert.equal(matches.length, 4)
  assert.equal(new Set(matches.map(m => m[0])).size, 3)
  const grade = items => gradeCase('context', f, f.files, JSON.stringify({ matches: items }), [{ ...seen, lookup: true }])
  assert.ok(grade(matches).passed)
  assert.equal(grade(matches.slice(1)).passed, false)
  assert.equal(grade(matches.map(([p, n, a, b]) => [p, n, b, a])).passed, false)
})

test('a single context call gives exact previous and next rows for overlapping and isolated hits', async () => {
  const { searchContext } = await import('../src/operations.js')
  for (const seed of [307,317,383,401]) {
    const f = toolCase('context',seed)
    const pattern = f.prompt.match(/AUDIT_[a-f0-9]+/)[0]
    const calls = []
    const result = await searchContext({ pattern, include:'*.log', before:1, after:1 }, async (tool, args) => {
      calls.push(tool)
      if (tool === 'grep') {
        assert.deepEqual(args, { pattern, include:'*.log' })
        return { matches: Object.entries(f.files).filter(([p]) => p.endsWith('.log')).flatMap(([path, text]) =>
          text.split('\n').flatMap((line,i) => line.includes(pattern) ? [{ path, lineNumber: i+1, line }] : [])) }
      }
      assert.equal(tool,'read')
      const { file_path, offset, limit } = args
      const lines = f.files[file_path].trimEnd().split('\n')
      return { totalLines:lines.length, lines:lines.slice(offset-1, offset-1+limit).map((text,i) => ({ text, number:offset+i })) }
    })
    assert.equal(result.incomplete,undefined)
    assert.equal(result.total,4)
    assert.deepEqual(calls,['grep','read','read','read'])
    const matches = result.windows.flatMap(({ path, start, lines, hits }) => hits.map(n =>
      [path, n, ...[-1,1].map(d => lines[n-start+d].split('=')[1])]))
    matches.sort(([a,n],[b,m]) => a === b ? n-m : a < b ? -1 : 1)
    assert.deepEqual({ matches },f.expected)
  }
})
