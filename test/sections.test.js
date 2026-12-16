import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../src/hooks.js'
import { programBytes } from '../src/output.js'

const root = 'C:\\project files'
const data = (id, n = 90) => Array.from({ length: n }, (_, i) => '记录 ' + id + ' item ' + i + ' ' + 'x'.repeat(28))
const file = (path, rows) => ({ path, totalLines: rows.length, lines: rows.map((text, i) => ({ text, number: i + 1 })) })
const section = (title, f, sep = '') => '=== ' + title + ' ===\n' +
  f.lines.map(row => (sep ? row.number + sep : '') + row.text).join('\n')

async function render(reads, logs, { enabled = true, cwd = root } = {}) {
  const before = structuredClone({ reads, logs })
  const session = {}
  let post
  apply({
    on(name, fn) { post = fn },
    get(name) {
      assert.equal(name, 'workingDirectory')
      return { get(s) { assert.equal(s, session); return cwd } }
    },
  }, { outputDenoise: enabled })
  const parent = { name: 'run_code', token: Symbol(), agent: { session } }
  const accept = () => ({ kind: 'accept' })
  for (const { path, value, args = {}, active = cwd, ...fields } of reads) {
    cwd = active
    const batch = Array.isArray(value)
    const exec = { parent, agent: parent.agent, name: batch ? 'read_files' : 'read',
      arguments: { ...(batch ? { paths: path } : { file_path: path }), ...args }, ...fields }
    const result = { value: batch ? value : { offset: 1, ...value }, content: [{ type: 'text', text: 'accepted' }] }
    await post(exec, result, accept)
  }
  const content = [{ type: 'text', text: logs.join('') }]
  const outcome = await post(parent, { value: { logs }, content }, accept)
  assert.deepEqual({ reads, logs }, before)
  assert.equal(Object.hasOwn(outcome, 'value'), false)
  return (outcome.content ?? content)[0].text
}

test('verified relative headers share a single budget across numbered, plain and batch inspections', async () => {
  const paths = Array.from({ length: 12 }, (_, i) => (i % 2 ? './' : '') + 'lib ' + i + '/index.js')
  const files = paths.map((p, i) => file(root + '\\lib ' + i + '\\index.js', data(i)))
  const reads = paths.map((path, i) => ({ path, value: files[i] }))
  const segments = files.map((f, i) => section(paths[i] + (i % 2 ? ' (90 lines)' : ''), f, ['', ': ', '\t'][i % 3]))
  const batch = [{ path: [paths[0], ...paths], value: files }]
  for (const calls of [reads, batch]) {
    for (const logs of [segments.map(s => s + '\n'), [segments.join(' ') + '\n']]) {
      const result = await render(calls, ['not ok 1 - failed\n', ...logs, 'total=12\n'])
      assert.ok(Buffer.byteLength(result) <= programBytes)
      assert.ok(result.isWellFormed())
      assert.ok(result.startsWith('not ok 1 - failed\n') && result.endsWith('total=12\n'))
      assert.equal(result.match(/omitted/g)?.length, files.length)
      for (const text of segments) {
        const rows = text.split('\n')
        assert.ok(result.includes(rows.slice(0, 2).join('\n')))
        assert.ok(result.includes(rows.at(-1)))
      }
      assert.equal(await render(calls, logs, { enabled: false }), logs.join(''))
    }
  }
})

test('a relative title is tied to the actual read in the current workspace, never a suffix guess', async () => {
  const path = 'lib/item.js'
  const value = file('/work/lib/item.js', data(1, 150))
  const log = section(path, value, ': ') + '\n'
  const run = (calls, text = log, cwd = '/work') => render(calls, [text], { cwd })
  assert.match(await run([{ path, value }]), /numbered file omitted/)
  for (const args of [{ limit: 150 }, { offset: 1 }]) assert.equal(await run([{ path, value, args }]), log)
  assert.equal(await run([{ path, value }], log, '/unrelated'), log)
  assert.equal(await run([{ path: value.path, value }]), log)
  for (const other of ['item.js', 'other/item.js', '../lib/item.js', './x/../lib/item.js', 'lib//item.js']) {
    const edited = log.replace(path, other)
    assert.equal(await run([{ path: other, value }], edited), edited)
  }
  assert.equal(await run([{ path, value }], log.replace(path, 'item.js')), log.replace(path, 'item.js'))
  for (const changed of [
    { ...value, path: '/elsewhere/lib/item.js' }, { ...value, totalLines: 151 },
    { ...value, incomplete: 'missing' }, { ...value, lines: value.lines.slice().reverse() },
  ]) assert.equal(await run([{ path, value: changed }]), log)
  assert.equal(await run([{ path, value, host: {} }]), log)
  assert.equal(await run([{ path: [path], value: [{ ...value, outline: true }] }]), log)
  assert.equal(await run([{ path, value }, { path, value: file(value.path, data(2, 150)) }]), log)
  assert.equal(await run([{ path, value }, { path, active: '/alt', value: { ...value, path: '/alt/lib/item.js' } }]), log)
})

test('empty files and literal leading numbers cannot shift the next section boundary', async () => {
  const paths = ['empty', 'single', 'blank', 'large']
  const files = [[], ['1'], [''], data('large', 200)].map((rows, i) => file('/work/' + paths[i], rows))
  const calls = [{ path: paths, value: files }]
  const parts = files.map((f, i) => section(paths[i] + ' (' + f.totalLines + ' lines)', f, i ? ': ' : ''))
  const log = parts.join(' ') + '\n'
  const preview = await render(calls, [log], { cwd: '/work' })
  assert.ok(preview.startsWith(parts.slice(0, 3).join(' ')))
  assert.match(preview, /numbered file omitted/)
  const bad = log.replace('empty (0 lines)', 'empty (1 lines)')
  assert.equal(await render(calls, [bad], { cwd: '/work' }), bad)
})

test('wrong headers, modified rows and extra computed data invalidate an entire titled inspection', async () => {
  const paths = ['a/report.txt', 'b/report.txt', 'c/report.txt']
  const files = paths.map((p, i) => file('/work/' + p, data(i, 130)))
  const calls = [{ path: paths, value: files }]
  const sections = files.map((f, i) => section(paths[i] + ' (130 lines)', f))
  const input = sections.join(' ') + '\n'
  for (const invalid of [input.replace('a/report', 'b/report'), input.replace('130 lines', '131 lines'),
    input.replace('item 51', 'updated'), input.replace(' ===\n', ' ===\n\n'), input.replace(' ===\n', ' ==\n'),
    input + 'total=1\n', sections.join('\n') + '\n', input.replace(' ===\n', ' ===\n1: ')]) {
    assert.equal(await render(calls, [invalid], { cwd: '/work' }), invalid)
  }
})

test('large titled previews retain mid-file diagnostics, notice and public API as well as edges', async () => {
  const path = '组件/worker.js'
  const rows = data('a', 500)
  rows[110] = 'WARN check the input'
  rows[160] = 'ERROR failed at 37'
  rows[220] = 'NOTICE short queue'
  rows[290] = 'export async function processItems(input) {'
  rows[385] = 'INFO 探测到异常记录'
  const value = file('/work/' + path, rows)
  for (const sep of ['', ': ', '\t']) {
    const log = section(path, value, sep) + '\n'
    const output = await render([{ path, value }], [log], { cwd: '/work' })
    assert.ok(Buffer.byteLength(output) <= 4096 + Buffer.byteLength(log.split('\n')[0]) + 2)
    assert.ok(output.isWellFormed())
    const lines = log.split('\n')
    for (const i of [0, 110, 160, 220, 290, 385, 499]) assert.ok(output.includes(lines[i + 1]), lines[i + 1])
  }
})

test('abbreviated headings must cover every verified sibling read exactly once', async () => {
  const calls = ['a.js', 'b.js', 'c.js'].map(name => ({
    path: 'lib/' + name, value: file(root + '\\lib\\' + name, data(name, 175)),
  }))
  const logs = calls.map(({ path, value }) => section(path.slice(4), value, ': ') + '\n')
  const output = await render(calls, logs)
  assert.equal(output.match(/numbered file omitted/g)?.length, 3)
  assert.ok(Buffer.byteLength(output) <= programBytes)
  const batch = [{ path: calls.map(c => c.path), value: calls.map(c => c.value) }]
  const combined = [logs.map(s => s.slice(0, -1)).join(' ') + '\n']
  assert.equal((await render(batch, combined)).match(/numbered file omitted/g)?.length, 3)
  const other = { path: 'else/a.js', value: { ...calls[0].value, path: root + '\\else\\a.js' } }
  for (const altered of [
    [other, ...calls.slice(1)], [...calls, other], [...calls, { ...other, args: { offset: 1 } }],
    [...calls, calls[0]], [...calls, { path: 'lib/missing.js', value: file(root + '\\lib\\missing.js', []) }],
  ]) assert.equal(await render(altered, logs), logs.join(''))
  for (const altered of [
    logs.slice(1), [...logs, logs[1]], [logs[0], logs[0], logs[1]],
    [logs[0].replace('item 67', 'new content'), ...logs.slice(1)],
    [logs[0].replace('a.js', 'd.js'), ...logs.slice(1)],
  ]) assert.equal(await render(calls, altered), altered.join(''))
})

test('plain counted files keep their verified counts, diagnostics and unusual records', async () => {
  const rows = data('p', 520)
  rows[150] = 'WARN do not lose this'
  rows[260] = 'NOTICE keep byte-for-byte'
  rows[380] = 'INFO changed format'
  const call = { path: 'status.log', value: file(root + '\\status.log', rows) }
  const body = rows.join('\n') + '\n'
  for (const prefix of ['520 ', '520 520 ']) {
    const output = await render([call], [prefix + body])
    assert.ok(output.startsWith(prefix + rows[0] + '\n'))
    assert.ok(output.endsWith(rows.at(-1) + '\n'))
    assert.ok(Buffer.byteLength(output) <= 4096 && output.isWellFormed())
    assert.match(output, /omitted/)
    for (const i of [150, 260, 380]) assert.ok(output.includes(rows[i]))
    for (const args of [{ offset: 1 }, { limit: 520 }]) {
      assert.equal(await render([{ ...call, args }], [prefix + body]), prefix + body)
    }
  }
  for (const text of ['520 519 ' + body, '00520 ' + body, '519 ' + body, '520  ' + body,
    '520 ' + body.replace('item 32', 'calc 32'), '520 ' + body + 'tail\n']) {
    assert.equal(await render([call], [text]), text)
  }
})

test('file previews keep separate occurrences of identical warnings when space permits', async () => {
  const rows = Array.from({ length: 520 }, (_, i) => 'INFO task=archive record=' + i + ' heartbeat ok')
  for (const i of [50, 210, 390]) rows[i] = 'WARN ledger drift n=5'
  rows[175] = 'WARN ledger drift n=51'
  rows[275] = 'INFO odd record 777'
  rows[327] = 'NOTICE window changed'
  const call = { path: 'status.log', value: file(root + '\\status.log', rows) }
  const evidence = lines => lines.filter(s => /^\d+: (WARN|NOTICE|INFO odd)\b/.test(s))
  for (const label of ['520 ', '520 520 ', '=== status.log ===\n']) {
    const output = await render([call], [label + rows.join('\n') + '\n'])
    assert.deepEqual(evidence(output.slice(label.length).split('\n')), evidence(rows.map((row, i) => i + 1 + ': ' + row)))
    assert.match(output, /omitted/)
    assert.ok(Buffer.byteLength(output) <= 4096 + Buffer.byteLength(label) + 1)
  }
})

test('a diagnostic at the edge does not hide an identical occurrence in the middle', async () => {
  const rows = data('ordinary', 520)
  rows[0] = rows[249] = 'WARN job skipped'
  const call = { path: 'status.log', value: file(root + '\\status.log', rows) }
  const result = await render([call], [section('status.log', call.value) + '\n'])
  assert.equal(result.split('\n').filter(line => line === rows[0]).length, 2)
})

test('a rare diagnostic survives repetitive warnings in a mixed-format counted log', async () => {
  const rows = Array.from({ length: 520 }, (_, i) => i % 2 ? 'WARN lost response' : 'INFO step ' + i)
  rows[249] = 'WARN request 592'
  rows[256] = 'NOTICE batch resumed'
  const call = { path: 'status.log', value: file(root + '\\status.log', rows) }
  const plain = '520 ' + rows.join('\n') + '\n'
  for (const log of [plain, section('status.log', call.value, ': ') + '\n']) {
    const result = await render([call], [log])
    assert.match(result, /WARN request 592/)
    assert.match(result, /NOTICE batch resumed/)
    assert.ok(Buffer.byteLength(result) <= 4096 + (log === plain ? 0 : 20))
  }
})
