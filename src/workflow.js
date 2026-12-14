import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { prefix, shellSample } from './presentation.js'

// Only reuse derived data. Every invocation still obtains a fresh authorized
// snapshot, including discovery for directory scopes. One entry per agent.
const previews = new WeakMap()
export function prepare(agent, files, rules, transform, validate) {
  const key = createHash('sha256').update(JSON.stringify([rules, files])).digest('hex')
  const cached = previews.get(agent)
  if (cached?.key === key) return { ...cached.value, reused: true }
  if (agent) previews.delete(agent)
  const value = build(files, transform)
  validate?.(value.plan)
  if (agent) previews.set(agent, { key, value })
  return value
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

export async function executeChange(label, args, prepared, call, read, evidence) {
  const { plan: { input, total, changes }, expected, reused } = prepared
  const summary = { total, changes: structuredClone(changes), ...(reused ? { reused } : {}) }
  if (args.apply !== true) {
    return { ...summary, status: 'preview', checked: 0, ...(args.include_patch ? { input } : {}) }
  }
  if (args.include_patch) throw new Error('include_patch is for preview only. No files changed.')
  if (args.test && call.available && !call.available('pwsh')) throw new Error('pwsh unavailable. No files changed.')
  try {
    const report = await call('apply_patch', { input })
    if (report.phase !== 'commit' || report.cancelled !== false || report.operations?.length !== changes.length ||
        report.operations.some(op => op.kind !== 'update' || op.status !== 'completed')) {
      throw new Error('Incomplete patch. Inspect the affected files.')
    }
    const { files } = await read({ paths: expected.map(file => file.path) }, call)
    const mismatches = expected.filter((file, index) => !isDeepStrictEqual(file, files[index]))
    if (mismatches.length) throw new Error('Text mismatch: ' + mismatches.map(file => file.path).join(', '))
    if (evidence) Object.assign(summary, evidence(files))
  } catch (error) {
    throw new Error(`${label} not verified. Changes may have applied. Check before retrying. ${error.message}`, { cause: error })
  }
  const result = { ...summary, status: 'verified', checked: expected.length }
  if (!args.test) return result
  // A denied or failed test cannot undo an already verified write.
  try {
    const run = await call('pwsh', { description: 'Test verified edits', command: args.test })
    const passed = run.exitCode === 0 && !run.signal
    const output = [run.stdout?.text, run.stderr?.text].filter(Boolean).join('\n')
    return { ...result, status: passed ? 'passed' : 'test_failed',
      testResult: { exit: String(run.signal || (run.exitCode ?? 'unknown')), output: shellSample(output, 1800) } }
  } catch (error) {
    call.signal?.throwIfAborted()
    return { ...result, status: 'test_error', testResult: { exit: 'unknown', output: prefix(error.message, 1000) } }
  }
}
