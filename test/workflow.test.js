import assert from 'node:assert/strict'
import test from 'node:test'
import { change } from '../src/operations.js'
import { receipt } from '../src/presentation.js'

const success = {
  kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false,
  stdout: { text: '', truncated: false }, stderr: { text: '', truncated: false },
}
const args = { apply: true, test: 'node --test', edits: [{ path: 'app.js', from: 'old', to: 'new' }] }

async function check(overrides, { mismatch, operation } = {}) {
  const calls = []
  let written = false
  const call = async (name, params) => {
    calls.push(name)
    if (name === 'read') {
      const rows = written ? mismatch ?? ['header', 'new', 'tail'] : ['header', 'old', 'tail']
      return { path: 'app.js', totalLines: rows.length, lines: rows.map((text, i) => ({ number: i + 1, text })) }
    }
    if (name === 'apply_patch') {
      written = true
      return { phase: 'commit', cancelled: false, operations: [{ path: 'app.js', kind: 'update', status: 'completed', ...operation }] }
    }
    assert.equal(name, 'pwsh')
    assert.equal(params.command, args.test)
    return { ...success, ...overrides }
  }
  try {
    return await change(args, call)
  } finally {
    const order = ['read', 'apply_patch', 'read', 'pwsh']
    assert.deepEqual(calls, order.slice(0, operation ? 2 : mismatch ? 3 : 4))
  }
}

test('verification failures identify the exact file and first differing line without another write or test', async () => {
  for (const [mismatch, line] of [[['header', 'different', 'tail'], 2], [['header', 'new'], 3],
    [['header', 'new', 'tail', 'secret'], 4]]) {
    await assert.rejects(check({}, { mismatch }), error =>
      error.message.includes('Text mismatch: app.js:' + line) && !error.message.includes('secret'))
  }
  await assert.rejects(check({}, { operation: { status: 'failed' } }), /Incomplete patch.*app.js \(failed\)/)
  await assert.rejects(check({}, { operation: { failure: { reason: 'conflict' } } }), /Incomplete patch/)
})

test('a zero exit is inconclusive for a pending, interrupted, denied or incompletely captured command', async () => {
  for (const [change, message] of [
    [{ kind: 'promoted', jobId: 'j17', output: 'queued' }, /Still running \(job j17\)/],
    [{ kind: 'background', jobId: 'x' }, /Still running/],
    [{ kind: 'new-state' }, /Unknown execution/],
    [{ sandbox: { denied: true } }, /Sandbox denied/],
    [{ timedOut: true }, /Timed out/], [{ aborted: true }, /Cancelled/],
    [{ stopped: 'request' }, /Stopped: request/], [{ cancelled: true }, /Cancelled/],
    [{ status: 'failed' }, /Execution failed/], [{ failure: {} }, /Execution failed/],
    [{ status: 'running' }, /Unconfirmed command status/],
    [{ stdout: { text: 'part', truncated: true, spillPath: 'receipt.txt' } }, /stdout incomplete .*receipt.txt/],
    [{ stderr: { text: 'part', spillPath: 'err.txt' } }, /stderr incomplete .*err.txt/],
    [{ stdout: { text: 'part', incomplete: 'page' } }, /stdout incomplete/],
    [{ stderr: { text: '', outputTruncated: true } }, /stderr incomplete/],
    [{ incomplete: '' }, /Incomplete output/], [{ outputTruncated: true }, /Incomplete output/],
    [{ exitCode: null }, /No final exit/], [{ exitCode: '0' }, /No final exit/],
  ]) {
    const result = await check(change)
    assert.equal(result.checked, 1)
    assert.equal(result.status, 'test_error')
    assert.match(receipt(result, args), message)
    assert.doesNotMatch(receipt(result, args), /passed|Fix affected parts/)
  }
})

test('PowerShell launch diagnostics invalidate an apparent zero-exit test while keeping the actual status and evidence', async () => {
  const marker = "ResourceUnavailable: Program 'node.exe' failed to run: Access is denied."
  const noise = 'warning: notice\n'.repeat(180)
  for (const diagnostic of [marker, '\x1b[31m' + marker + '\x1b[0m', '    + FullyQualifiedErrorId : NativeCommandFailed',
    '    + FullyQualifiedErrorId : CommandNotFoundException']) {
    const result = await check({ stdout: { text: 'TOTAL=0\n' }, stderr: { text: noise + diagnostic + '\n' + noise } })
    assert.equal(result.status, 'test_error')
    assert.equal(result.testResult.exit, '0')
    assert.equal(result.checked, 1)
    assert.ok(Buffer.byteLength(result.testResult.output) <= 1800)
    assert.ok(result.testResult.output.includes(diagnostic))
    assert.match(receipt(result, args), /test_error \(exit 0\)[\s\S]*launch failure[\s\S]*TOTAL=0[\s\S]*\[stderr\]/)
  }
  for (const warning of ['notice: diagnostics enabled', 'ResourceUnavailable: provider not ready',
    'sample: ' + marker, 'Expected CommandNotFoundException', 'warning: failed to run optional task']) {
    assert.equal((await check({ stderr: { text: warning } })).status, 'passed')
  }
  assert.equal((await check({ stdout: { text: marker } })).status, 'passed')
  assert.equal((await check({ exitCode: 1, stderr: { text: marker } })).status, 'test_failed')
})

test('a successful test receipt keeps totals, warnings and digest instead of hundreds of passing rows', async () => {
  const rows = Array.from({ length: 270 }, (_, i) => 'ok ' + (i + 1) + ' - example ' + i)
  rows.splice(170, 0, 'NOTICE migration 5')
  rows.push('# tests 270', '# pass 270', '# fail 0', 'digest e435')
  const result = await check({ stdout: { text: rows.join('\n') } })
  assert.equal(result.status, 'passed')
  const { output } = result.testResult
  assert.ok(output.length < 480)
  assert.match(output, /168 ok rows omitted \(170 rows in group\)/)
  assert.match(output, /NOTICE migration 5/)
  assert.match(output, /98 ok rows omitted \(100 rows in group\)/)
  assert.ok(output.endsWith('# tests 270\n# pass 270\n# fail 0\ndigest e435'))
})

test('oversized success proofs fall back to raw samples without claiming all exceptions are present', async () => {
  const rows = Array.from({ length: 350 }, (_, i) => 'ok ' + (i + 1) + ' - piece=' + (i+400))
  for (let i = 20; i < 340; i += 10) rows[i] += ' note=' + '接口'.repeat(21)
  const result = await check({ stdout: { text: rows.join('\n') } })
  assert.equal(result.status, 'passed')
  const { output } = result.testResult
  assert.ok(Buffer.byteLength(output) <= 1800)
  assert.match(output, /lines omitted/)
  assert.doesNotMatch(output, /stdout has|row for ID N|exceptions shown/)
})

test('large failing logs keep failure, location, expected, actual, stderr and final status in a bounded receipt', async () => {
  const noise = Array.from({ length: 500 }, (_, i) => 'warning: routine line ' + i).join('\n')
  for (const channel of ['stdout', 'stderr']) {
    const log = noise + '\nnot ok 4 - reads version\nlocation: app.test.js:71:5\nexpected: 版本二\nactual: 版本一\n' + noise + '\n# fail 1'
    const result = await check({ exitCode: 1, stdout: { text: noise }, stderr: { text: noise }, [channel]: { text: log } })
    assert.equal(result.status, 'test_failed')
    const { output } = result.testResult
    assert.ok(Buffer.byteLength(output) <= 1800)
    for (const text of ['not ok 4', 'app.test.js:71:5', 'expected: 版本二', 'actual: 版本一', '[stderr]', '# fail 1']) {
      assert.ok(output.includes(text), text)
    }
  }
})

test('signals and nonzero exits retain their failure status and spill references', async () => {
  const run = await check({ signal: 'SIGTERM', exitCode: null, stderr: { text: 'interrupted', spillPath: 'trace.txt' } })
  assert.equal(run.status, 'test_failed')
  assert.match(receipt(run, args), /SIGTERM[\s\S]+trace.txt[\s\S]+interrupted/)
})
