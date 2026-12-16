import { prepare, executeChange } from './workflow.js'
import { truncated } from './complete.js'
import { anchor, prefix } from './presentation.js'

const method = /^\s*(?:(?:public|private|protected|static|async|override|get|set)\s+)*(?!(?:if|for|while|switch|catch|with|return)\b)[#\w$]+\s*\([^;{}]*\)\s*(?::\s*[^={;]+)?\s*\{/
const arrow = /^\s*(?:const|let|var)\s+[\w$]+\s*=\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/

async function wholeFile(file_path, call) {
  const { path, lines, totalLines } = await call('read', { file_path })
  if (!Array.isArray(lines) || lines.length !== totalLines ||
      lines.some((line, i) => line.number !== i + 1 || truncated(line))) throw new Error(`Incomplete read: ${file_path}`)
  return { path, lines, totalLines }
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

// Keep input order and drain active reads before propagating an error.
// An error in either the read or validation prevents the next group.
async function readGroups(items, read) {
  const values = []
  for (let i = 0; i < items.length; i += 4) {
    const outcomes = await Promise.allSettled(items.slice(i, i + 4).map(read))
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') throw outcome.reason
      values.push(outcome.value)
    }
  }
  return values
}

export async function searchContext({ before = 2, after = 2, max_matches = 6, ...args }, call) {
  if (![before, after, max_matches].every(Number.isSafeInteger)) {
    throw new Error('Use integer context ranges, 0–10 lines before/after and 1–12 matches.')
  }
  // Keep an otherwise useful request instead of spending another model round
  // trip on a limit violation. Explicitly pinned ranges still take precedence.
  before = Math.min(10, Math.max(0, before))
  after = Math.min(10, Math.max(0, after))
  max_matches = Math.min(12, Math.max(1, max_matches))
  const { matches, incomplete } = await call('grep', args)
  const selected = ranges(matches.slice(0, max_matches), before, after)
  const windows = await readGroups(selected, async ({ path, start, end, hits }) => {
    const { lines, totalLines } = await call('read', { file_path: path, offset: start, limit: end - start + 1 })
    if (lines.length !== Math.min(end, totalLines) - start + 1 ||
        lines.some((line, i) => line.number !== start + i || truncated(line)) ||
        hits.some(hit => lines[hit.lineNumber - start]?.text !== hit.line)) {
      throw new Error(`Incomplete or changed context in ${path} at ${start}. Recheck with grep and read.`)
    }
    return { path, start, hits: hits.map(hit => hit.lineNumber), lines: lines.map(line => line.text) }
  })
  return { total: matches.length, windows, ...(incomplete === undefined ? {} : { incomplete }) }
}

// Drain already-started reads on failure. Never schedule the next group or
// return a partial batch as usable data.
async function readWholeFiles(paths, call) {
  const unique = [...new Set(paths)]
  let bytes = 0
  let count = 0
  const files = await readGroups(unique, async file => {
    const result = await wholeFile(file, call)
    const { lines } = result
    count += lines.length
    for (const line of lines) bytes += Buffer.byteLength(line.text) + 1
    if (count > 80_000 || bytes > 4 * 1024 * 1024) throw new Error('Batch too large. Split paths into smaller batches.')
    return result
  })
  return files
}

// Keep the same numbered-line contract in both views. A structure view
// contains only heuristic matches, even when every line happened to match.
export async function readFiles({ paths, outline = false }, call) {
  const files = await readWholeFiles(paths, call)
  return files.map(({ path, totalLines, lines }) => ({
    path, totalLines, outline,
    lines: outline ? lines.filter(({ text }) => anchor.test(text) || method.test(text) || arrow.test(text)) : lines,
  }))
}

export async function batchRead({ paths }, call) {
  const files = await readWholeFiles(paths, call)
  return { files: files.map(({ path, lines }) => ({ path, lines: lines.map(line => line.text) })) }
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

export async function rename(args, call, display) {
  return executeChange('Rename', args, await prepareRename(args, call), call, batchRead, files => {
    let remaining = 0
    for (const file of files) for (const line of file.lines) {
      for (const [word] of line.matchAll(words)) if (word === args.from) remaining++
    }
    return { remaining }
  }, display)
}

export async function change(args, call, display) {
  const { edits } = args
  for (const edit of edits) {
    if (!edit || Object.keys(edit).some(k => !['path', 'from', 'to', 'count'].includes(k)) ||
      [edit.path, edit.from, edit.to].some(v => typeof v !== 'string' || /[\r\n\0\u2028\u2029]/u.test(v)) ||
      !edit.path.trim() || edit.path.trim() !== edit.path || !edit.from || edit.from === edit.to ||
      (edit.count !== undefined && (!Number.isSafeInteger(edit.count) || edit.count < 1))) {
      throw new Error('Invalid single-line edit.')
    }
  }
  // Track the request index rather than object identity. A caller can use
  // the same edit object more than once in an ordered sequence.
  const ordered = edits.map((edit, index) => ({ edit, index, left: edit.count ?? 1 }))
  const groups = Map.groupBy(ordered, item => item.edit.path)
  const paths = [...groups.keys()]
  const { files } = await batchRead({ paths }, call)
  const rules = edits.map(e => [e.path, e.from, e.to, e.count ?? 1])
  function mismatch({ edit, index, left }) {
    const expected = edit.count ?? 1
    const found = left < 0 ? 'at least ' + (expected + 1) : expected - left
    const reason = left < 0 ? 'Too many' : 'Too few'
    return new Error(`${reason} matches for edit ${index + 1} in ${prefix(edit.path, 300)}. Expected ${expected}, found ${found}. No files changed.`)
  }
  let budget = 512 * 1024
  const prepared = prepare(call.agent, files, ['change', rules], (line, index, count) => {
    for (const item of groups.get(paths[index])) {
      const { edit } = item
      line = line.replaceAll(edit.from, () => {
        if (--item.left < 0) throw mismatch(item)
        budget -= Buffer.byteLength(edit.to)
        if (budget < 0) throw new Error('Replacement too large.')
        count()
        return edit.to
      })
    }
    return line
  }, plan => {
    const missing = ordered.find(item => item.left)
    if (missing) throw mismatch(missing)
    if (!plan.changes.length) throw new Error('Edits cancel out. No files changed.')
  })
  return executeChange('Change', args, prepared, call, batchRead, undefined, display)
}
