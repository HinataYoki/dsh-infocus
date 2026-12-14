import { prepare, executeChange, renderChange } from './workflow.js'
import { isDeepStrictEqual } from 'node:util'
import { truncated } from './complete.js'
import { anchor, grepExcerpt, prefix, spread } from './presentation.js'

export const name = 'infocus-code-tools'
export const inject = ['tools']

// A helper is itself a local PTC binding. Never access disk or invoke another
// definition directly. All nested calls must pass the host's policy pipeline.
const internal = new WeakSet()
export const isInternal = exec => internal.has(exec)

export function hostCalls(tools, exec) {
  if (!exec.agent?.session || !exec.parent?.token || exec.host || exec.parent.host) {
    throw new Error('InFocus code tools require local PTC.')
  }
  const root = tools.selectRoot(exec.agent)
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
    internal.add(child)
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

function binding(tools, name, description, parameters, schema, run, render) {
  tools.register({
    name, description, parameters, host: 'bound',
    isConcurrencySafe: () => name !== 'rename' && name !== 'change',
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
      return run(args, hostCalls(tools, exec))
    },
  })
}

const method = /^\s*(?:(?:public|private|protected|static|async|override|get|set)\s+)*(?!(?:if|for|while|switch|catch|with|return)\b)[#\w$]+\s*\([^;{}]*\)\s*(?::\s*[^={;]+)?\s*\{/
const arrow = /^\s*(?:const|let|var)\s+[\w$]+\s*=\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/

async function wholeFile(file_path, call) {
  const { path, lines, totalLines } = await call('read', { file_path })
  if (!Array.isArray(lines) || lines.length !== totalLines ||
      lines.some((line, i) => line.number !== i + 1 || truncated(line))) throw new Error(`Incomplete read: ${file_path}`)
  return { path, lines, totalLines }
}

export async function outline({ file_path }, call) {
  const { path, lines, totalLines } = await wholeFile(file_path, call)
  const entries = lines.filter(({ text }) => anchor.test(text) || method.test(text) || arrow.test(text))
  return { path, totalLines, entries }
}

function renderOutline({ path, totalLines, entries }) {
  const header = `${path} · ${totalLines} lines · ${entries.length} possible declarations/headings`
  const sample = new Map()
  let remaining = 4096 - Buffer.byteLength(header) - 96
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

function ranges(matches, before, after) {
  const windows = []
  for (const [path, group] of Map.groupBy(matches, match => match.path)) {
    for (const hit of group.sort((a, b) => a.lineNumber - b.lineNumber)) {
      const start = Math.max(1, hit.lineNumber - before)
      const end = hit.lineNumber + after
      const last = windows.at(-1)
      if (last?.path === path && last.end + 1 >= start) {
        last.end = end
        last.hits.push(hit)
      } else windows.push({ path, start, end, hits: [hit] })
    }
  }
  return windows
}

export async function searchContext({ before = 2, after = 2, max_matches = 6, ...args }, call) {
  if (before < 0 || before > 10 || after < 0 || after > 10 || max_matches < 1 || max_matches > 12) {
    throw new Error('Use 0–10 lines before/after and 1–12 matches.')
  }
  const { matches, incomplete } = await call('grep', args)
  const windows = []
  for (const { path, start, end, hits } of ranges(matches.slice(0, max_matches), before, after)) {
    const { lines, totalLines } = await call('read', { file_path: path, offset: start, limit: end - start + 1 })
    if (lines.length !== Math.min(end, totalLines) - start + 1 ||
        lines.some((line, i) => line.number !== start + i || truncated(line)) ||
        hits.some(hit => lines[hit.lineNumber - start]?.text !== hit.line)) {
      throw new Error(`Incomplete or changed context in ${path} at ${start}. Recheck with grep and read.`)
    }
    windows.push({ path, start, hits: hits.map(hit => hit.lineNumber), lines: lines.map(line => line.text) })
  }
  return { total: matches.length, windows, ...(incomplete === undefined ? {} : { incomplete }) }
}

function renderContext({ total, windows, incomplete }, { pattern }) {
  const count = windows.reduce((n, window) => n + window.hits.length, 0)
  const header = `Selected ${count} of ${total} matches (> marks hits)`
  const footer = incomplete === undefined ? '' : `\n[Incomplete search] ${incomplete}`
  const sections = []
  let remaining = 4096 - Buffer.byteLength(header + footer) - 96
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
  const rows = [header]
  for (const { path, selected } of sections) {
    if (selected.size) rows.push(path, ...[...selected].sort(([a], [b]) => a - b).map(([, row]) => row))
  }
  if (omitted) rows.push(`[InFocus: ${omitted} lines omitted; inspect selected windows]`)
  return rows.join('\n') + footer
}

// Drain already-started reads on failure. Never schedule the next group or
// return a partial batch as usable data.
export async function batchRead({ paths }, call) {
  const unique = [...new Set(paths)]
  const files = []
  let bytes = 0
  let count = 0
  for (let i = 0; i < unique.length; i += 4) {
    const group = unique.slice(i, i + 4)
    const outcomes = await Promise.allSettled(group.map(path => wholeFile(path, call)))
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') throw outcome.reason
      const { path, lines } = outcome.value
      count += lines.length
      for (const line of lines) bytes += Buffer.byteLength(line.text) + 1
      if (count > 80_000 || bytes > 4 * 1024 * 1024) throw new Error('Batch too large. Split paths into smaller batches.')
      files.push({ path, lines: lines.map(line => line.text) })
    }
  }
  return { files }
}

function renderBatch({ files }) {
  const share = Math.floor(4000 / files.length)
  return files.map(({ path, lines }) => {
    const header = `${lines.length} lines · ${path}`
    const body = lines.map(line => line.text ?? line).join('\n')
    const text = header + '\n' + body
    return Buffer.byteLength(text) <= share ? text :
      prefix(text, share - 32) + ' [InFocus: preview omitted]'
  }).join('\n')
}

const identifier = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u
const words = /[$\u200c\u200d\p{ID_Continue}]+/gu

async function prepareRename({ paths, path, include, from, to, expected_count }, call) {
  if (!identifier.test(from) || !identifier.test(to) || from === to) throw new Error('Use two different identifiers.')
  if (paths && (path || include)) throw new Error('Choose explicit files or a search scope, not both.')
  if (expected_count !== undefined && expected_count < 1) throw new Error('Expected count must be positive.')
  let batch
  if (paths) {
    if (paths.some(p => p.trim() !== p || /[\r\n\0\u2028\u2029]/u.test(p))) throw new Error('Invalid patch path')
    try {
      batch = await batchRead({ paths }, call)
    } catch (error) {
      // Never turn denial, cancellation or a missing file into a broader search.
      if (paths.length !== 1 || error.code !== 'FS_NOT_REGULAR_FILE') throw error
      path = paths[0]
      paths = undefined
    }
  }
  if (!paths) {
    if (!path) throw new Error('Provide paths or a search path.')
    const search = await call('grep', { path, ...(include ? { include } : {}), pattern: from.replaceAll('$', '\\$') })
    if (search.incomplete !== undefined) throw new Error('Incomplete search. No rename planned.')
    paths = [...new Set(search.matches.map(hit => hit.path))]
    if (!paths.length || paths.length > 32) throw new Error(`Found ${paths.length} candidate files. Select 1–32 files.`)
  }
  if (paths.some(p => p.trim() !== p || /[\r\n\0\u2028\u2029]/u.test(p))) throw new Error('Invalid patch path')
  const { files } = batch ?? await batchRead({ paths }, call)
  const prepared = prepare(call.agent, files, ['rename', from, to], (line, _, count) =>
    line.replace(words, word => {
      if (word !== from) return word
      count()
      return to
    }))
  const { total } = prepared.plan
  if (!total || (expected_count !== undefined && total !== expected_count)) {
    throw new Error(`Found ${total} occurrences, expected ${expected_count ?? 'at least one'}. No files changed.`)
  }
  return prepared
}

export async function planRename(args, call) {
  return structuredClone((await prepareRename(args, call)).plan)
}

export async function rename(args, call) {
  return executeChange('Rename', args, await prepareRename(args, call), call, batchRead, files => {
    let remaining = 0
    for (const file of files) for (const line of file.lines) {
      for (const [word] of line.matchAll(words)) if (word === args.from) remaining++
    }
    return { remaining }
  })
}

export async function change(args, call) {
  const { edits } = args
  for (const edit of edits) {
    if (!edit || Object.keys(edit).some(k => !['path', 'from', 'to', 'count'].includes(k)) ||
      [edit.path, edit.from, edit.to].some(v => typeof v !== 'string' || /[\r\n\0\u2028\u2029]/u.test(v)) ||
      !edit.path.trim() || edit.path.trim() !== edit.path || !edit.from || edit.from === edit.to ||
      (edit.count !== undefined && (!Number.isSafeInteger(edit.count) || edit.count < 1))) {
      throw new Error('Invalid single-line edit.')
    }
  }
  const groups = Map.groupBy(edits, edit => edit.path)
  const paths = [...groups.keys()]
  const { files } = await batchRead({ paths }, call)
  const rules = edits.map(e => [e.path, e.from, e.to, e.count ?? 1])
  const remaining = new Map(edits.map(e => [e, e.count ?? 1]))
  let budget = 512 * 1024
  const prepared = prepare(call.agent, files, ['change', rules], (line, index, count) => {
    for (const edit of groups.get(paths[index])) {
      line = line.replaceAll(edit.from, () => {
        const left = remaining.get(edit) - 1
        if (left < 0) throw new Error('Too many matches in ' + edit.path)
        remaining.set(edit, left)
        budget -= Buffer.byteLength(edit.to)
        if (budget < 0) throw new Error('Replacement too large.')
        count()
        return edit.to
      })
    }
    return line
  }, plan => {
    if ([...remaining.values()].some(Boolean)) throw new Error('Too few matches. No files changed.')
    if (!plan.changes.length) throw new Error('Edits cancel out. No files changed.')
  })
  return executeChange('Change', args, prepared, call, batchRead)
}

const flow = ' Preview by default. apply:true patches, verifies, then runs optional pwsh test.'
export const notes = Object.freeze({
  batch_read: '1–32 files in order, deduplicated. Numbered lines or strings:true.',
  plan_rename: 'Read-only identifier patch preview.',
  change: '1–32 ordered single-line literal edits. Exact count defaults to 1.' + flow,
  outline: 'Heuristic declarations and headings.',
  search_context: 'Merged grep context. Hits 6 (1–12), lines per side 2 (0–10).',
})
export function renameNote(search) {
  return (search ? 'File/dir path with optional include glob or ' : '') +
    '1–32 paths. Whole identifiers incl. comments/strings.' + flow
}

export function apply(ctx, { search, patch = true }) {
  binding(ctx.tools, 'batch_read', notes.batch_read,
    object({ paths: array(string), strings: { type: 'boolean' } }, ['paths']),
    object({ files: array(object({ path: string, offset: integer, totalLines: integer,
      lines: array({ oneOf: [object({ number: integer, text: string }), string] }) })) }),
    async (args, call) => {
      const { files } = await batchRead(args, call)
      return { files: files.map(({ path, lines }) => ({ path, offset: 1, totalLines: lines.length,
        lines: args.strings ? lines : lines.map((text, i) => ({ number: i + 1, text })) })) }
    }, renderBatch)
  if (patch) binding(ctx.tools, 'plan_rename', notes.plan_rename,
    object({ paths: array(string), ...(search ? { path: string, include: string } : {}), from: string, to: string, expected_count: integer },
      search ? ['from', 'to'] : ['paths', 'from', 'to']),
    object({ total: integer, changes: array(object({ path: string, numbers: array(integer) })), input: string }),
    planRename, ({ total, changes }) => prefix([`Preview only: ${total} occurrences. No files changed.`,
      ...changes.map(({ path, numbers }) => path + ': ' + numbers.join(', '))].join('\n'), 4096))
  const options = { apply: { type: 'boolean' }, test: string }
  const result = object({ status: string, total: integer, checked: integer,
    changes: array(object({ path: string, numbers: array(integer) })),
    remaining: integer, reused: { type: 'boolean' }, testResult: object({ exit: string, output: string }) },
    ['status', 'total', 'checked', 'changes'])
  if (patch) binding(ctx.tools, 'rename', renameNote(search),
    object({ paths: array(string), ...(search ? { path: string, include: string } : {}), from: string, to: string,
      expected_count: integer, ...options }, search ? ['from', 'to'] : ['paths', 'from', 'to']),
    result, rename, renderChange)
  if (patch) binding(ctx.tools, 'change', notes.change,
    object({ edits: array(object({ path: string, from: string, to: string, count: integer }, ['path','from','to'])), ...options }, ['edits']),
    result, change, renderChange)
  binding(ctx.tools, 'outline', notes.outline,
    object({ file_path: string }),
    object({ path: string, totalLines: integer, entries: array(object({ number: integer, text: string })) }),
    outline, renderOutline)
  if (search) binding(ctx.tools, 'search_context', notes.search_context,
    object({ pattern: string, path: string, include: string, before: integer, after: integer, max_matches: integer }, ['pattern']),
    object({ total: integer, windows: array(object({ path: string, start: integer, hits: array(integer), lines: array(string) })), incomplete: string }, ['total', 'windows']),
    searchContext, renderContext)
}
