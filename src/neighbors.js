import { createHash } from 'node:crypto'
import { groupedMatches } from './evidence.js'
import { renderedRead } from './presentation.js'

// Keep only fixed-size digests between programs. A path alone, an old page
// or a grep-like string printed by the program is never enough.
const hash = text => createHash('sha256').update(text, 'utf16le').digest('hex')
const key = (cwd, path, number, text) => hash(JSON.stringify([cwd, path, number, text]))

export function searchEvidence(value, args, text, cwd) {
  if (typeof cwd !== 'string' || (args?.path && args.path !== '.') || !value.matches?.length ||
      value.matches.length > 12 || text.length > 4096 || groupedMatches(value, text, true, 1) !== text) return
  const hits = new Set(value.matches.map(m => key(cwd, m.path, m.lineNumber, m.line)))
  return { log: text + '\n', hits }
}

function wholeDisplay({ content, value }) {
  const logs = value?.logs
  return Array.isArray(logs) && logs.length && logs.length <= 12 &&
    content[0]?.type === 'text' && content[0].text.length <= 12 * 1024 && logs.join('') === content[0].text
}

export function visibleSearch(result, search) {
  if (search && wholeDisplay(result) && result.value.logs.includes(search.log)) {
    return { hits: search.hits, signature: hash(result.content[0].text) }
  }
}

export function sameSearch(previous, text) {
  return typeof text === 'string' && text.length <= 12 * 1024 && hash(text) === previous.signature
}

// Use only exact host pages from explicit short reads. Every prior hit
// must agree with a current line and be covered exactly once, with both
// neighbors where present. Keep the original rows, path and paging footer.
export function markNeighbors(previous, reads, result) {
  if (!previous || !reads?.length || !wholeDisplay(result) || reads.length !== result.value.logs.length) return
  const left = new Set(previous.hits)
  const pages = new Map()
  for (const { args, value, text, cwd } of reads) {
    const { offset, totalLines, lines } = value
    if (!cwd || !Number.isSafeInteger(args?.limit) || args.limit < 1 || args.limit > 32 ||
        !Number.isSafeInteger(offset) || offset < 1 || offset !== (args.offset ?? 1) ||
        !Number.isSafeInteger(totalLines) || !Array.isArray(lines) ||
        lines.length !== Math.min(args.limit, totalLines - offset + 1) ||
        lines.some((l, i) => l.number !== offset + i || typeof l.text !== 'string' ||
          /[\r\n\0\u2028\u2029]/u.test(l.text))) return
    const page = renderedRead(value, text)
    const end = offset + lines.length - 1
    const footer = end === totalLines ? 'End of file - total ' + totalLines + ' lines' :
      'Showing lines ' + offset + '-' + end + ' of ' + totalLines + '. Use offset=' + (end + 1) + ' to continue.'
    if (!page || page.tail !== '\n\n(' + footer + ')\n</content>') return
    const labels = lines.map(() => [])
    let found = false
    for (const [i, line] of lines.entries()) {
      const id = key(cwd, args.file_path, line.number, line.text)
      if (!previous.hits.has(id)) continue
      if (!left.delete(id) || (!i && offset > 1) || (i === lines.length - 1 && end !== totalLines)) return
      if (i) labels[i - 1].push('prev of ' + line.number)
      labels[i].push('grep hit')
      if (i + 1 < lines.length) labels[i + 1].push('next of ' + line.number)
      found = true
    }
    if (!found) return
    const rows = page.rows.map((row, i) => labels[i].length ? '[' + labels[i].join(', ') + '] ' + row : row)
    pages.set(text + '\n', page.head + rows.join('\n') + page.tail + '\n')
  }
  if (left.size || pages.size !== reads.length) return
  const marked = result.value.logs.map(log => {
    const text = pages.get(log)
    pages.delete(log)
    return text
  })
  if (pages.size || marked.includes(undefined)) return
  const text = marked.join('')
  if (Buffer.byteLength(text) > 12 * 1024) return
  return [{ ...result.content[0], text }, ...result.content.slice(1)]
}
