import { isDeepStrictEqual } from 'node:util'
import { markChild } from './activity.js'
import { classify, grepExcerpt, prefix, spread, renderChange } from './presentation.js'
import { fileEvidence, uncertain } from './evidence.js'
import { truncated } from './complete.js'

export const name = 'infocus-code-tools'
export const inject = ['tools']

// A helper is itself a local PTC binding. Never access disk or invoke another
// definition directly. All nested calls must pass the host's policy pipeline.
export { isInternal } from './activity.js'

export function hostCalls(tools, exec) {
  if (!exec.agent?.session || !exec.parent?.token || exec.host || exec.parent.host) {
    throw new Error('InFocus code tools require local PTC.')
  }
  const root = tools.selectRoot?.(exec.agent)
  const pipeline = root?.pipeline
  let sequence = 0
  const call = async (name, args) => {
    exec.signal.throwIfAborted()
    const tool = root?.binding?.(name, exec.agent, exec.toolStep)
    if (!tool || !pipeline?.prepare || !pipeline.dispatch || !pipeline.complete) throw new Error(`Unavailable PTC binding: ${name}`)
    const prepared = await pipeline.prepare({
      name, arguments: args, agent: exec.agent, toolStep: exec.toolStep, parent: exec.parent,
      signal: exec.signal, rootCallId: exec.rootCallId, callId: `${exec.callId}:${name}:${++sequence}`,
      schema: { name, description: tool.description, parameters: structuredClone(tool.parameters) },
    })
    const child = prepared.exec
    markChild(child, exec)
    const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(child) : prepared
    const result = await pipeline.complete(child, outcome)
    for (const context of result.additionalContexts ?? []) exec.deferContext(context)
    if (result.concludesTurn) {
      exec.concludeTurn()
      throw new Error(`${name} ended the turn`)
    }
    exec.signal.throwIfAborted()
    if (result.isError) {
      const error = new Error(result.error.message)
      error.code = result.error.info?.code
      throw error
    }
    if (!isDeepStrictEqual(child.arguments, args) || child.definition !== tool || child.host || !tool.output?.render ||
        !isDeepStrictEqual(result.content, tool.output.render(args, result.value))) {
      throw new Error(`${name} result changed or filtered. Use the original tool directly.`)
    }
    return result.value
  }
  return Object.assign(call, { agent: exec.agent, signal: exec.signal,
    available: name => !!root?.binding?.(name, exec.agent, exec.toolStep) })
}

const string = { type: 'string' }
const integer = { type: 'integer' }
const array = items => ({ type: 'array', items })
function object(properties, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false }
}

// Desktop can clone a result before rendering it. Bind the extra text to
// the local execution, and require both the exact value and its plain host
// rendering before showing it. The default SDK keeps its original shape.
const displays = new WeakMap()

function displayChange(exec, args, value, hidePreview, rows) {
  let text
  if (hidePreview && value.status === 'preview' && value.changes[0]?.before) {
    text = renderChange(value, args)
    for (const change of value.changes) delete change.before
  } else if (rows) text = renderChange(value, args, rows)
  if (text) {
    const rendered = renderChange(value, args)
    if (text !== rendered) displays.set(exec, { text, rendered, original: structuredClone(value) })
  }
  return value
}

export function originalLines(exec, result) {
  const saved = displays.get(exec)
  if (!saved) return
  displays.delete(exec)
  if (exec.host || exec.parent?.host || result.isError || !isDeepStrictEqual(result.value, saved.original) ||
      !isDeepStrictEqual(result.content, [{ type: 'text', text: saved.rendered }])) return
  return [{ type: 'text', text: saved.text }]
}

function binding(tools, name, description, parameters, schema, run, render, changeView) {
  tools.register({
    name, description, parameters, host: 'bound',
    isConcurrencySafe: () => name !== 'rename_identifier' && name !== 'replace_many',
    output: { schema, render: (args, value) => [{ type: 'text', text: render(value, args) }] },
    execute(args, exec) {
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).some(key => !Object.hasOwn(parameters.properties, key))) throw new Error(`Invalid ${name} arguments`)
      for (const [key, spec] of Object.entries(parameters.properties)) {
        const value = args[key]
        if (value === undefined && !parameters.required.includes(key)) continue
        if (spec.type === 'array') {
          if (!Array.isArray(value) || !value.length || value.length > 32 ||
              key !== 'edits' && value.some(path => typeof path !== 'string' || !path.trim())) {
            throw new Error(key === 'edits' ? 'Use 1–32 edits.' : 'Use 1–32 nonempty file paths.')
          }
        } else if (spec.type === 'boolean') {
          if (typeof value !== 'boolean') throw new Error(`Invalid ${name} argument: ${key}`)
        } else if (spec.type === 'string' ? typeof value !== 'string' || !value.trim() : !Number.isSafeInteger(value)) {
          throw new Error(`Invalid ${name} argument: ${key}`)
        }
      }
      const call = hostCalls(tools, exec)
      // The PTC SDK is static. Resolve the implementation at first use,
      // inside the same authorized call, without an extra model request.
      const display = changeView?.readback && args.apply ? {} : undefined
      const result = import('./operations.js').then(operations => operations[run](args, call, display))
      return changeView ? result.then(value => displayChange(exec, args, value, changeView.hidePreview, display?.rows)) : result
    },
  })
}

function renderOutline({ path, totalLines, lines: entries }, budget) {
  const header = `${path} · ${totalLines} lines · ${entries.length} possible declarations/headings`
  const sample = new Map()
  let remaining = budget - Buffer.byteLength(header) - 96
  for (const entry of spread(entries)) {
    const row = prefix(`${entry.number}: ${entry.text}`, 240)
    const cost = Buffer.byteLength(row) + 1
    if (cost > remaining) continue
    remaining -= cost
    sample.set(entry.number, row)
  }
  const rows = [...sample].sort(([a], [b]) => a - b).map(([, row]) => row)
  if (rows.length < entries.length) rows.push(`[InFocus: ${entries.length - rows.length} entries omitted; inspect selected entries]`)
  return [header, ...rows].join('\n')
}

// An exact one-line lookup is often used to extract values. Pair the rows
// by their verified line numbers, even where two search windows overlap.
function adjacentRows(windows, count, path, include) {
  const scope = JSON.stringify({ path: path ?? '.', include })
  if (scope.length > 192) return
  const files = new Set(windows.map(w => w.path)).size
  const rows = ['grep ' + scope + '. All ' + count + ' returned hits checked in ' + files + ' matching files.']
  for (const { path, start, hits, lines } of windows) {
    if (/[\r\n\0\u2028\u2029]/.test(path) || lines.some(s => s.length > 1024 || /[\r\n\0\u2028\u2029]/.test(s))) return
    rows.push(path)
    for (const n of hits) {
      const i = n - start
      if (i < 0 || i >= lines.length || !i && n !== 1) return
      rows.push('>' + n + ': ' + lines[i],
        i ? '  prev ' + (n - 1) + ': ' + lines[i - 1] : '  prev: [start of file]',
        i + 1 < lines.length ? '  next ' + (n + 1) + ': ' + lines[i + 1] : '  next: [end of file]')
    }
  }
  const text = rows.join('\n')
  if (Buffer.byteLength(text) <= 4096) return text
}

function renderContext({ total, windows, incomplete }, { pattern, path, include, before = 2, after = 2, max_matches = 6 }, enhanced) {
  const count = windows.reduce((n, window) => n + window.hits.length, 0)
  const header = `Selected ${count} of ${total} matches (> marks hits)`
  const adjusted = before !== Math.min(10, Math.max(0, before)) || after !== Math.min(10, Math.max(0, after)) ||
    max_matches !== Math.min(12, Math.max(1, max_matches))
  if (enhanced && !adjusted && incomplete === undefined && count && count === total && before === 1 && after === 1) {
    const exact = adjacentRows(windows, count, path, include)
    if (exact) return exact
  }
  const limits = adjusted ? '\n[InFocus: ranges clamped to 0–10 lines before/after and 1–12 matches]' : ''
  const footer = incomplete === undefined ? '' : `\n[Incomplete search] ${incomplete}`
  const sections = []
  let remaining = 4096 - Buffer.byteLength(header + limits + footer) - 96
  let omitted = 0
  const candidates = []
  for (const { path, start, hits, lines } of windows) {
    const selected = new Map()
    sections.push({ path, selected })
    for (const [i, line] of lines.entries()) {
      const number = start + i
      const distance = Math.min(...hits.map(hit => Math.abs(hit - number)))
      const text = distance ? prefix(line, 240) : grepExcerpt(line, pattern)
      candidates.push({ selected, path, number, distance, row: `${distance ? ' ' : '>'}${number}: ${text}` })
    }
  }
  for (const { selected, path, number, row } of candidates.sort((a, b) => a.distance - b.distance)) {
    const cost = Buffer.byteLength(row) + 1 + (selected.size ? 0 : Buffer.byteLength(path) + 1)
    if (cost > remaining) { omitted++; continue }
    remaining -= cost
    selected.set(number, row)
  }
  const rows = [header + limits]
  for (const { path, selected } of sections) {
    if (selected.size) rows.push(path, ...[...selected].sort(([a], [b]) => a - b).map(([, row]) => row))
  }
  if (omitted) rows.push(`[InFocus: ${omitted} lines omitted; inspect selected windows]`)
  return rows.join('\n') + footer
}

function renderBatch(files, outputDenoise) {
  const outline = files[0]?.outline
  const budget = 4000
  const suffix = ' [InFocus: preview omitted]'
  const rows = files.map(file => {
    if (outline) {
      const text = renderOutline(file, budget)
      return { text, bytes: Buffer.byteLength(text) }
    }
    const { path, lines } = file
    const header = `${lines.length} lines · ${path}`
    const body = lines.map(line => line.text ?? line).join('\n')
    const text = header + '\n' + body
    return { text, bytes: Buffer.byteLength(text) }
  })
  const separators = Math.max(0, rows.length - 1)
  if (rows.reduce((total, row) => total + row.bytes, 0) + separators <= budget) {
    return rows.map(row => row.text).join('\n')
  }
  // Small files often leave most of an equal share unused. Show those files
  // in full first, then divide the remainder among the larger ones so the
  // model is less likely to spend another request rereading short files.
  const out = new Array(rows.length)
  let remaining = budget - separators
  const pending = rows.map((row, index) => ({ ...row, index })).sort((a, b) => a.bytes - b.bytes)
  for (const [position, row] of pending.entries()) {
    const left = pending.length - position
    const reserve = Math.min(128, Math.floor(remaining / left))
    if (row.bytes > remaining - reserve * (left - 1)) break
    out[row.index] = row.text
    remaining -= row.bytes
  }
  const clipped = pending.filter(row => out[row.index] === undefined)
  for (const [position, row] of clipped.entries()) {
    const left = clipped.length - position
    const share = Math.floor(remaining / left)
    const text = outline ? renderOutline(files[row.index], share) : row.text
    const file = files[row.index]
    if (!outline && !file.outline && !uncertain(file) && outputDenoise && row.bytes > share &&
        (file.offset ?? 1) === 1 && file.totalLines === file.lines.length &&
        file.lines.every((line, i) => line.number === i + 1 && typeof line.text === 'string' && !line.truncated && !truncated(line))) {
      const header = file.totalLines + ' lines · ' + file.path + '\n'
      const evidence = fileEvidence(file.lines.map(line => line.text), share - Buffer.byteLength(header), false, classify)
      if (evidence) out[row.index] = header + evidence
    }
    out[row.index] ??= Buffer.byteLength(text) <= share ? text
      : prefix(text, Math.max(1, share - Buffer.byteLength(suffix))) + suffix
    remaining -= share
  }
  return out.join('\n')
}

const flow = ' Preview by default (include_patch:true returns input). apply:true patches, verifies, then runs optional pwsh test.'
export const notes = Object.freeze({
  read_files: 'Returns an array of 1–32 whole files in path order, deduplicated. outline:true selects only likely declarations/headings.',
  grep_context: 'Regex with surrounding lines, merged windows. First 6 hits (1–12), 2 lines per side (0–10).',
  replace_many: '1–32 ordered single-line literal replacements. Exact count per edit defaults to 1.' + flow,
})
export function renameNote(search) {
  return 'Whole identifier text, including comments/strings. ' +
    (search ? 'File/dir path with optional include glob or ' : '') + '1–32 paths.' + flow
}

export function apply(ctx, { search, patch = true, outputDenoise = true, sdkHints = false }) {
  const bool = { type: 'boolean' }
  binding(ctx.tools, 'read_files', notes.read_files,
    object({ paths: array(string), outline: bool }, ['paths']),
    array(object({ path: string, totalLines: integer, outline: bool,
      lines: array(object({ number: integer, text: string })) })),
    'readFiles', value => renderBatch(value, outputDenoise))
  if (search) binding(ctx.tools, 'grep_context', notes.grep_context,
    object({ pattern: string, path: string, include: string, before: integer, after: integer, max_matches: integer }, ['pattern']),
    object({ total: integer, windows: array(object({ path: string, start: integer, hits: array(integer), lines: array(string) })), incomplete: string }, ['total', 'windows']),
    'searchContext', (value, args) => renderContext(value, args, outputDenoise))
  if (!patch) return
  const options = { apply: bool, include_patch: bool, test: string }
  const changeView = { hidePreview: !sdkHints, readback: outputDenoise }
  const result = object({ status: string, total: integer, checked: integer,
    changes: array(object({ path: string, numbers: array(integer), ...(sdkHints ? { before: array(string) } : {}) },
      ['path', 'numbers'])), input: string,
    remaining: integer, reused: bool, testResult: object({ exit: string, output: string }) },
    ['status', 'total', 'checked', 'changes'])
  binding(ctx.tools, 'rename_identifier', renameNote(search),
    object({ paths: array(string), ...(search ? { path: string, include: string } : {}), from: string, to: string,
      expected_count: integer, ...options }, search ? ['from', 'to'] : ['paths', 'from', 'to']),
    result, 'rename', renderChange, changeView)
  binding(ctx.tools, 'replace_many', notes.replace_many,
    object({ edits: array(object({ path: string, from: string, to: string, count: integer }, ['path', 'from', 'to'])), ...options }, ['edits']),
    result, 'change', renderChange, changeView)
}
