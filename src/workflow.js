import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { commandIssue, foldedStream, prefix, shellSample } from './presentation.js'

// Only reuse derived data. Every invocation still obtains a fresh authorized
// snapshot, including discovery for directory scopes. One entry per agent.
const previews = new WeakMap()
export function prepare(agent, files, rules, transform, validate) {
  const key = createHash('sha256').update(JSON.stringify([rules, files])).digest('hex')
  const cached = previews.get(agent)
  if (cached?.key === key) return { ...cached.value, files, reused: true }
  if (agent) previews.delete(agent)
  const value = build(files, transform)
  validate?.(value.plan)
  if (agent) previews.set(agent, { key, value })
  return { ...value, files }
}

function build(files, transform) {
  const expected = []
  const seen = new Set()
  const patch = ['*** Begin Patch']
  const changes = []
  let total = 0
  for (const [fileIndex, { path, lines }] of files.entries()) {
    if (!path || path.trim() !== path || /[\r\n\0\u2028\u2029]/u.test(path)) throw new Error('Invalid patch path')
    if (seen.has(path)) throw new Error('Duplicate file target: ' + path)
    seen.add(path)
    const rows = []
    const numbers = []
    const after = []
    for (const [index, line] of lines.entries()) {
      if (/[\r\n\0]/.test(line)) throw new Error('Unsupported patch line in ' + path)
      const next = transform(line, fileIndex, () => { total++ })
      after.push(next)
      if (next === line) rows.push(' ' + line)
      else {
        numbers.push(index + 1)
        rows.push('-' + line, '+' + next)
      }
    }
    expected.push({ path, lines: after })
    if (numbers.length) {
      changes.push({ path, numbers })
      patch.push('*** Update File: ' + path, '@@', ...rows, '*** End of File')
    }
  }
  patch.push('*** End Patch')
  const input = patch.join('\n')
  if (Buffer.byteLength(input) > 512 * 1024) throw new Error('Patch too large. Split paths into smaller batches.')
  return { plan: { total, changes, input }, expected }
}

function verifyFiles(expected, actual) {
  const mismatches = []
  for (const [i, file] of expected.entries()) {
    const found = actual[i]
    if (isDeepStrictEqual(file, found)) continue
    if (found?.path !== file.path || !Array.isArray(found.lines)) {
      mismatches.push(file.path + ' (missing or different path)')
      continue
    }
    const index = file.lines.findIndex((line, n) => line !== found.lines[n])
    mismatches.push(file.path + ':' + (index < 0 ? file.lines.length + 1 : index + 1))
  }
  if (mismatches.length) throw new Error('Text mismatch: ' + prefix(mismatches.join(', '), 1000))
  if (actual.length !== expected.length) throw new Error('Unexpected file count on readback.')
}

function testReceipt(run) {
  const issue = commandIssue(run, { test: true })
  const failed = run.signal || (Number.isSafeInteger(run.exitCode) && run.exitCode !== 0)
  const status = failed ? 'test_failed' : issue ? 'test_error' : 'passed'
  const note = issue ? prefix(issue, 480) + '\n' : ''
  const stderr = run.stderr?.text ?? ''
  const stdout = foldedStream(run, 1800) ?? run.stdout?.text ?? run.output ?? ''
  const separator = stderr ? (stdout ? '\n' : '') + '[stderr]\n' : ''
  const budget = 1800 - Buffer.byteLength(note + separator)
  const share = Math.min(Buffer.byteLength(stdout), Math.max(Math.floor(budget / 2), budget - Buffer.byteLength(stderr)))
  const sample = (text, limit) => shellSample(text, limit, true, { test: true })
  const output = note + sample(stdout, share) + separator + sample(stderr, budget - share)
  return { status, testResult: { exit: String(run.signal || (run.exitCode ?? 'unknown')), output } }
}

// A proof must cover every changed line or none. The rows come from the
// authorized preview or from the verified readback, never from a later read.
function changeLines(changes, files) {
  let remaining = 1536
  const source = new Map(files.map(file => [file.path, file.lines]))
  const rows = []
  for (const { path, numbers } of changes) {
    const lines = source.get(path)
    const selected = []
    for (const number of numbers) {
      const line = lines[number - 1]
      remaining -= Buffer.byteLength(line) + 10
      if (remaining < 0) return
      selected.push(line)
    }
    rows.push(selected)
  }
  return rows
}

export async function executeChange(label, args, prepared, call, read, evidence, display) {
  const { plan: { input, total, changes }, expected, reused } = prepared
  const summary = { total, changes: structuredClone(changes), ...(reused ? { reused } : {}) }
  if (args.apply !== true) {
    const before = !args.include_patch && changeLines(summary.changes, prepared.files)
    if (before) for (const [i, change] of summary.changes.entries()) change.before = before[i]
    return { ...summary, status: 'preview', checked: 0, ...(args.include_patch ? { input } : {}) }
  }
  if (args.include_patch) throw new Error('include_patch is for preview only. No files changed.')
  if (args.test && call.available && !call.available('pwsh')) throw new Error('pwsh unavailable. No files changed.')
  try {
    const report = await call('apply_patch', { input })
    if (report.phase !== 'commit' || report.cancelled !== false || report.operations?.length !== changes.length ||
        report.operations.some(op => op.kind !== 'update' || op.status !== 'completed' || op.failure)) {
      const problems = report.operations?.filter(op => op.status !== 'completed' || op.failure)
        .map(op => op.path && op.path + ' (' + op.status + ')').filter(Boolean)
      throw new Error('Incomplete patch. Inspect the affected files.' + (problems?.length ? ' ' + prefix(problems.join(', '), 800) : ''))
    }
    const { files } = await read({ paths: expected.map(file => file.path) }, call)
    verifyFiles(expected, files)
    if (evidence) Object.assign(summary, evidence(files))
    if (display) display.rows = changeLines(summary.changes, files)
  } catch (error) {
    throw new Error(`${label} not verified. Changes may have applied. Check before retrying. ${error.message}`, { cause: error })
  }
  const result = { ...summary, status: 'verified', checked: expected.length }
  if (!args.test) return result
  // A denied or failed test cannot undo an already verified write.
  try {
    const run = await call('pwsh', { description: 'Test verified edits', command: args.test })
    return { ...result, ...testReceipt(run) }
  } catch (error) {
    call.signal?.throwIfAborted()
    return { ...result, status: 'test_error', testResult: { exit: 'unknown', output: prefix(error.message, 1000) } }
  }
}
