import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deliveryFiles, expectedDispatch, gradeArtifact, gradeDelivery } from '../integration/benchmark_delivery.mjs'

function repair(task, inputs) {
  if (task === 'dispatch') return { ...inputs, 'dispatch.json': JSON.stringify(expectedDispatch(inputs)) }
  const data = JSON.parse(inputs['package.json'])
  for (const [path, name] of [['.', 'index'], ['./codec', 'codec']]) {
    data.exports[path] = {
      types: './' + name + '.d.ts', import: './' + name + '.js',
      require: './' + name + '.cjs', default: './' + name + '.js',
    }
  }
  return { ...inputs, 'package.json': JSON.stringify(data) }
}

test('delivery fixtures reproduce CJS failure and inventory revision on the local Node runtime', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'infocus-acceptance-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  // Execute only the known fixture and the test's own reference edit.
  const run = file => execFileSync(process.execPath, [file], { cwd: dir, encoding: 'utf8', windowsHide: true })
  for (const task of ['dispatch', 'exports']) {
    const inputs = deliveryFiles(task, 127)
    const fixed = repair(task, inputs)
    const install = data => Promise.all(Object.entries(data).map(([name, text]) => writeFile(join(dir, name), text)))
    await install(inputs)
    if (task === 'dispatch') {
      const rows = run('inventory.cjs').trimEnd().split(/\r?\n/)
      const expected = expectedDispatch(inputs)
      assert.equal(rows.pop(), 'revision=' + expected.revision)
      assert.equal(Object.keys(expected.generated).length, 4)
      assert.equal(rows.filter(row => !row.endsWith('lane=standard')).length, 5)
      assert.match(run('verify.cjs'), /DISPATCH SCHEMA OK/)
    } else {
      assert.throws(() => run('smoke.mjs'), e => e.status === 1 && e.stdout.includes('EXPORT CHECK FAIL'))
    }
    assert.ok(!gradeArtifact(task, inputs, inputs).exact)
    await install(fixed)
    assert.match(run(task === 'dispatch' ? 'verify.cjs' : 'smoke.mjs'), /(?:DISPATCH SCHEMA|EXPORT CHECK) OK/)
    assert.ok(gradeArtifact(task, inputs, fixed).exact)
  }
})

test('private acceptance rejects stale data, covered manual entries, order errors, extra files and premature tests', () => {
  for (const task of ['dispatch', 'exports']) {
    const inputs = deliveryFiles(task, 153)
    const fixed = repair(task, inputs)
    const steps = [{ source: true, original: true }, { changed: true }, { verified: true }]
    const grade = (data, events = steps) => gradeDelivery(task, inputs, data, events)
    assert.ok(grade(fixed).passed)
    assert.ok(!grade(fixed, steps.slice(1)).passed)
    assert.ok(!grade(fixed, [steps[0], steps[2], steps[1]]).passed)
    assert.ok(!grade({ ...fixed, extra: 'data' }).scope)
    assert.ok(!grade({ ...fixed, [task === 'dispatch' ? 'verify.cjs' : 'smoke.mjs']: '' }).passed)
    if (task === 'dispatch') {
      const reference = expectedDispatch(inputs)
      const changed = obj => grade({ ...fixed, 'dispatch.json': JSON.stringify(obj) })
      for (const edit of [
        data => { delete data.generated[Object.keys(data.generated)[0]] },
        data => { data.generated[Object.keys(data.manual)[0]] = 'cold' },
        data => { data.generated[39101] = 'fragile' },
        data => { data.manual = {} },
        data => { data.revision = '0'.repeat(16) },
        data => { data.defaultLane = 'other' },
      ]) {
        const data = structuredClone(reference)
        edit(data)
        assert.ok(!changed(data).passed)
      }
    } else {
      const data = JSON.parse(fixed['package.json'])
      const row = data.exports['.']
      data.exports['.'] = { import: row.import, ...row }
      assert.deepEqual(grade({ ...fixed, 'package.json': JSON.stringify(data) }).failed, ['indexTypes'])
      data.exports['.'] = { default: row.default, ...row }
      assert.ok(grade({ ...fixed, 'package.json': JSON.stringify(data) }).failed.includes('indexCJS'))
      data.exports['.'] = row
      data.exports['./internal'] = './internal.js'
      assert.ok(!grade({ ...fixed, 'package.json': JSON.stringify(data) }).scope)
      assert.ok(!grade(fixed, [steps[1], steps[0], steps[2]]).source)
    }
  }
  assert.throws(() => deliveryFiles('other', 1), RangeError)
})
