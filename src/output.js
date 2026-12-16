import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { batchInspections, commandInspections, localGroups, printed, withExit } from './inspections.js'
import { anchor, classify, completePage, foldedStream, matchPreview, prefix, receipt, shellSample } from './presentation.js'
import { truncated } from './complete.js'
import { markNeighbors, searchEvidence, visibleSearch } from './neighbors.js'
import { fileEvidence, groupedMatches, uncertain } from './evidence.js'

export const programBytes = 12 * 1024
const entryBytes = 4096
const trailingCount = / (?:total(?:[ _-]?lines)?|line[ _-]?count|lines)(?:[:=] ?| )([1-9]\d{0,4})\n$/i
const reusable = new Set(['read', 'read_files', 'glob', 'grep', 'grep_context'])
const digest = text => createHash('sha256').update(text, 'utf16le').digest('hex')
const clippedRead = value => Array.isArray(value?.lines) && value.lines.some(line =>
  typeof line === 'object' && (line?.truncated || (typeof line?.text === 'string' && truncated(line))))

function plainBatchFile(file) {
  return file.totalLines <= 4096 && typeof file.path === 'string' && file.lines.length === file.totalLines &&
    Object.keys(file).length === 4 && file.lines.every(line =>
      typeof line === 'object' && Object.keys(line).length === 2 && !/[\r\n\0\u2028\u2029]/u.test(line.text))
}

// A caption is not a filename. Match its complete numbered body to one
// authorized page, with an independent total before it or immediately after.
// The title, total and other inspections keep their original order.
function countedLog(logs, reads, replace) {
  if (!reads?.length || reads.length > 32 || logs.length > 128) return
  let pair
  for (const [i, body] of logs.entries()) {
    if (body.length < 512 || !body.endsWith('\n')) continue
    const start = body.slice(0, 90).indexOf(' 1: ')
    if (start < 2) continue
    const title = body.slice(0, start + 1)
    const label = /^[A-Z][A-Z0-9_-]{1,31} /.exec(title)?.[0]
    if (!label) continue
    const inline = title.length !== label.length
    const total = inline ? title.slice(label.length, -1) + '\n' : logs[i + 1]
    if (!total || total.length > 48) continue
    const count = trailingCount.exec(' ' + total)
    if (!count || count.index !== 0) continue
    if (pair || logs.indexOf(body) !== logs.lastIndexOf(body)) return
    pair = { body, title, inline, total: +count[1] }
  }
  if (!pair || (!pair.inline && reads.length !== 1)) return
  const singles = logs.filter(t => t.length <= 48 && trailingCount.exec(' ' + t)?.index === 0)
  if (singles.length !== Number(!pair.inline)) return
  const candidates = reads.filter(r => r.value.totalLines === pair.total)
  if (candidates.length !== 1 || new Set(reads.map(r => r.value.path)).size !== reads.length) return
  const { args, value, text } = candidates[0]
  // An explicit offset or a page ending at the requested limit stays raw.
  // A larger limit can only qualify with the host's verified EOF footer.
  if (args?.offset !== undefined || (args?.limit !== undefined &&
      (!Number.isSafeInteger(args.limit) || args.limit <= Math.max(32, pair.total)))) return
  const view = completePage(value, text)
  if (view?.detail && pair.body === pair.title + view.body + '\n') {
    replace(pair.body, pair.title + view.detail + '\n')
  }
}

// Bind the literal argument of a successful read before considering any
// abbreviated group of titles. Never resolve a path against process.cwd().
function relativeTitle(cwd, requested, returned) {
  if (typeof cwd !== 'string' || typeof requested !== 'string' || requested.length > 320 ||
      /[\0\r\n:]/.test(requested)) return false
  const paths = /^[A-Za-z]:[\\/]/.test(cwd) ? win32 : posix
  if (!paths.isAbsolute(cwd) || paths.isAbsolute(requested) || (paths === posix && requested.includes('\\'))) return false
  const parts = requested.split(/[\\/]/)
  if (parts[0] === '.') parts.shift()
  return parts.length > 0 && parts.every(p => p && p !== '.' && p !== '..') &&
    paths.join(cwd, requested) === returned
}

// A file dominated by one repeated progress record may have important
// exceptions at any severity. Compare shapes only for ranking, never to
// prove an echo or to replace the original rows with normalized strings.
function outliers(lines) {
  if (lines.length < 16) return
  const shape = line => line.slice(0, 256).replace(/\d+/g, '#')
  let candidate
  let balance = 0
  for (const line of lines) {
    const key = shape(line)
    if (!balance) candidate = key
    balance += key === candidate ? 1 : -1
  }
  const unusual = line => shape(line) !== candidate
  if (balance > 0 && lines.filter(unusual).length <= lines.length / 4) return unusual
}

function countedPreview(text, share, kind) {
  const start = (text.indexOf(' ') + 1) * (kind === 'file with two counts' ? 2 : 1)
  const body = text.slice(start, -1)
  const rows = body.split('\n')
  const summary = fileEvidence(rows, share - start - 1, kind === 'counted numbered file', classify)
  if (summary) return text.slice(0, start) + summary + '\n'
  const unusual = outliers(rows)
  const prioritize = line => /^\s*(?:\d+(?:: |\t))?NOTICE\b/.test(line) || unusual?.(line)
  const sample = shellSample(body, share - start - 1, true, { prioritize })
  return text.slice(0, start) + sample + '\n'
}

function sectionPreview({ body, kind }, share) {
  const lines = body.split('\n', 80001)
  const summary = fileEvidence(lines, share, kind === 'numbered file', classify)
  if (summary) return summary
  const edges = excerpt(body, kind, share)
  if (lines.length < 2 || lines.length > 80000) return edges
  const unusual = outliers(lines)
  const source = line => kind === 'numbered file' ? line.replace(/^\d+(?:: |\t)/, '') : line
  const exported = line => /^\s*(?:export|public)\s+/.test(source(line))
  const landmark = lines.some(exported) ? exported : line => anchor.test(source(line))
  const important = line => /^\s*NOTICE\b/.test(source(line)) || landmark(line) || unusual?.(line)
  // Keep contiguous source and indentation when the edges already cover
  // the evidence. Otherwise sample the original rows in their original order.
  const visible = new Map()
  for (const line of edges.split('\n')) visible.set(line, (visible.get(line) ?? 0) + 1)
  for (const line of lines) {
    const count = visible.get(line)
    if (count) visible.set(line, count - 1)
    else if (important(line) || classify(source(line))) {
      return shellSample(body, share, true, { kind, prioritize: important })
    }
  }
  return edges
}

// PTC separates inspect() arguments with one literal space. Check both
// boundaries of the exact stdout, keeping the empty stderr and zero exit.
function streamEcho(text, stdout, folded) {
  const at = text.indexOf(stdout)
  if (at < 0) return
  const left = text.slice(0, at)
  const right = text.slice(at + stdout.length)
  const plain = !left && ['', '\n', ' \n', ' 0\n', '  0\n'].includes(right)
  const reversed = left === '0 ' && (right === '\n' || right === ' \n')
  const labeled = /^(?:(?:exit(?:Code)?|code):? 0 )?(?:stdout|out):? $/i.test(left) &&
    /^(?: (?:stderr|err):? )?(?: (?:exit(?:Code)?|code):? 0)?\n$/i.test(right)
  if (plain && !right.includes('0')) return withExit(folded) + right
  if (plain || reversed || labeled) return left + folded + right
}

// Remove only the common edges of a pair of text snapshots. Keep the
// complete changed span, including whitespace, and all other metadata.
function delta(value) {
  const { before, after } = value
  if (typeof before !== 'string' || typeof after !== 'string' ||
      Object.hasOwn(value, 'textDelta') || before.length + after.length < 512) return value
  const a = before.split('\n')
  const b = after.split('\n')
  const finalLF = { before: before.endsWith('\n'), after: after.endsWith('\n') }
  if (finalLF.before) a.pop()
  if (finalLF.after) b.pop()
  let first = 0
  let tail = 0
  while (first < a.length && a[first] === b[first]) first++
  while (tail < Math.min(a.length, b.length) - first && a.at(-1-tail) === b.at(-1-tail)) tail++
  if (!first && !tail) return value
  const { before: old, after: next, ...other } = value
  return { ...other, textDelta: { finalLF, unchangedStartLines: first,
    removed: a.slice(first, a.length-tail), added: b.slice(first, b.length-tail), unchangedEndLines: tail } }
}

function concise(value, write) {
  if (!write) return JSON.stringify(value)
  const compact = value.operations ? {
    ...value, operations: value.operations.map(op => Array.isArray(op.changes)
      ? { ...op, changes: op.changes.map(delta) } : op),
  } : delta(value)
  return JSON.stringify(compact)
}

// Only recognize complete tool values from this program. Spacing may differ,
// and only independently verified fragments can be reduced inside mixed logs.
class EchoIndex {
  #json = new Map()
  #bodies = new Map()
  #sources = new Set()
  #collections = new Map()
  #byPath = new Map()
  #relative = new Map()
  #readCount = 0
  #batchFiles = []
  #streams = new Map()
  #changes = new Map()
  #reports = []
  #work = 64 * 1024 * 1024
  #remaining = 8 * 1024 * 1024

  record(name, value, args, cwd) {
    if (name === 'read') {
      this.#readCount++
      if (args?.offset !== undefined || args?.limit !== undefined) return
    } else if (name === 'read_files') this.#readCount += value.length
    if (name === 'pwsh' || name === 'bash') {
      const out = value.stdout?.text
      if (typeof out !== 'string' || out.length < 512) return
      // A failed command with the same stdout makes its provenance ambiguous.
      if (this.#streams.has(out)) {
        if (this.#streams.get(out) && !foldedStream(value, undefined, true)) this.#streams.set(out, null)
        return
      }
      const bytes = Buffer.byteLength(out)
      if (this.#streams.size >= 128 || bytes > this.#remaining) return
      this.#remaining -= bytes
      const folded = foldedStream(value, undefined, true)
      this.#streams.set(out, folded ? { value, folded } : null)
      return
    }
    if (this.#remaining <= 0 || this.#json.size >= 256 || uncertain(value) ||
        (name === 'read' && clippedRead(value))) return
    const patch = name === 'apply_patch'
    if (patch && (value.phase !== 'commit' || value.cancelled !== false ||
        !value.operations?.length || !value.operations.every(op => op.status === 'completed' && !op.failure))) return
    const json = JSON.stringify(value)
    const bytes = Buffer.byteLength(json)
    if (bytes > this.#remaining) return
    this.#remaining -= bytes
    if (bytes >= 256) this.#json.set(digest(json), patch || name === 'edit' || name === 'write')
    if (patch || name === 'edit' || name === 'write') {
      const changes = patch ? value.operations.flatMap(op => op.changes ?? []) : [value]
      for (const change of changes) {
        const reduced = delta(change)
        if (reduced !== change) this.#changes.set(digest(JSON.stringify(change)), reduced)
      }
      if (patch && this.#changes.size && bytes <= 512 * 1024) this.#reports.push(structuredClone(value.operations))
    }
    if (name === 'read' && (value.offset !== 1 || value.lines?.length !== value.totalLines)) return
    if (name === 'read_files' || name === 'read') {
      const files = name === 'read' ? [value] : value
      // read_files returns the first occurrence of each input path in order.
      const inputs = name === 'read' ? [args?.file_path] : [...new Set(args?.paths)]
      for (const [index, { path, lines, offset, totalLines, outline }] of files.entries()) {
        if (outline || uncertain(files[index]) || !Array.isArray(lines) || (offset ?? 1) !== 1 || (totalLines ?? lines.length) !== lines.length ||
            lines.some((l,i) => typeof l === 'string' ? l.includes('\n') :
              l?.number !== i+1 || typeof l.text !== 'string' || l.text.includes('\n') || l.truncated || truncated(l))) continue
        this.file(path, lines, inputs.length === files.length ? inputs[index] : undefined, cwd)
        if (name === 'read_files' && !args?.outline && outline === false && this.#batchFiles.length < 32 &&
            this.#byPath.get(path) && plainBatchFile(files[index])) {
          this.#batchFiles.push({ path, ...this.#byPath.get(path) })
        }
      }
    }
  }

  file(path, lines, requested, cwd) {
    if (typeof path !== 'string' || !path || /[\0\r\n]/.test(path)) return
    const raw = lines.map(l => l.text ?? l).join('\n')
    // Even a tiny file can occur between two large sections of one inspect().
    if (path.length <= 320 && (this.#byPath.size < 128 || this.#byPath.has(path))) {
      const prior = this.#byPath.get(path)
      const same = prior === undefined || (prior?.raw === raw && prior.count === lines.length)
      this.#byPath.set(path, same ? { raw, count: lines.length } : null)
      if ((this.#relative.size < 128 || this.#relative.has(requested)) && relativeTitle(cwd, requested, path)) {
        const previous = this.#relative.get(requested)
        this.#relative.set(requested, previous === undefined || previous === path ? path : null)
      }
    }
    if (Buffer.byteLength(raw) < 512) return
    if (this.#collections.size < 128) {
      const paths = this.#collections.get(raw) ?? new Set()
      paths.add(path)
      this.#collections.set(raw, paths)
    }
    if (raw.length >= 1024 && this.#sources.size < 128) this.#sources.add(raw)
    const key = digest(raw + '\n')
    const paths = this.#bodies.get(key) ?? new Set()
    paths.add(path)
    this.#bodies.set(key, paths)
    // PTC joins multiple inspected strings with a space. Bind the entire
    // label and body together, including paths containing literal spaces.
    for (const sep of [' ', ': ']) this.#bodies.set(digest(path + sep + raw + '\n'), new Set())
  }

  // Permit a batch of abbreviated titles only as a one-to-one match for a
  // complete set of sibling reads. A range, duplicate or missing file vetoes it.
  siblingNames() {
    if (this.#readCount < 2 || this.#readCount !== this.#byPath.size || this.#readCount !== this.#relative.size) return
    const names = new Map()
    let directory
    for (const path of this.#relative.values()) {
      if (!path) return
      const split = path.lastIndexOf(path.startsWith('/') ? '/' : '\\') + 1
      directory ??= path.slice(0, split)
      const name = path.slice(split)
      if (!split || path.slice(0, split) !== directory || names.has(name)) return
      names.set(name, path)
    }
    return names
  }

  titled(logs) {
    const names = this.siblingNames()
    const sections = new Map()
    const used = []
    for (const [i, log] of logs.entries()) {
      const parts = this.sections(log, names)
      if (!parts) continue
      sections.set(i, parts)
      for (const part of parts) if (part.short) used.push(part.short)
    }
    if (used.length && (used.length !== names.size || new Set(used).size !== names.size)) {
      for (const [i, parts] of sections) if (parts.some(p => p.short)) sections.delete(i)
    }
    return sections
  }

  // PTC joins the arguments of one inspect() with a space. Only split at
  // boundaries proved by replaying every row and the complete path header.
  // Keep the headers and separators outside the file budget's clipped spans.
  sections(text, names) {
    if (!this.#byPath.size || !text.startsWith('===') || !text.endsWith('\n')) return
    const parts = []
    let pos = 0
    while (pos < text.length && parts.length < 32) {
      const header = /^(={3,5}) ([^\r\n]{1,340}) \1\n/.exec(text.slice(pos, pos + 360))
      if (!header) return
      const title = header[2]
      const count = / \((\d+) lines\)$/.exec(title)
      const path = count ? title.slice(0, count.index) : title
      const absolute = this.#relative.get(path)
      if (absolute === null || (absolute && this.#byPath.has(path))) return
      const short = !absolute && !this.#byPath.has(path) ? names?.get(path) : undefined
      const file = this.#byPath.get(absolute ?? short ?? path)
      if (!file || (count && count[1] !== String(file.count))) return
      const { raw } = file
      this.#work -= raw.length
      if (this.#work < 0) return
      pos += header[0].length
      const start = pos
      const end = pos + raw.length
      const plain = text.startsWith(raw, pos) && (text[end] === ' ' || text[end] === '\n')
      if (plain) pos += raw.length
      else {
        if (!file.count) return
        const rows = raw.split('\n')
        const sep = text.startsWith('1\t', pos) ? '\t' : ': '
        for (const [i, line] of rows.entries()) {
          const row = (i + 1) + sep + line
          if (!text.startsWith(row, pos)) return
          pos += row.length
          if (i + 1 < rows.length && text[pos++] !== '\n') return
        }
      }
      if (pos === text.length - 1 ? text[pos] !== '\n' : text[pos] !== ' ') return
      parts.push({ header: header[0], body: text.slice(start, pos), separator: text[pos++], short,
        kind: plain ? 'file echo' : 'numbered file' })
    }
    if (pos === text.length) return parts
  }

  // Preserve every separator and computed annotation. Never trim across
  // boundaries. A lone mixed log is left intact to protect targeted output.
  fragments(text) {
    if (!this.#sources.size || text.length < 3000) return text
    const spans = []
    for (const raw of this.#sources) {
      this.#work -= text.length
      if (this.#work < 0) return text
      for (let at = text.indexOf(raw); at !== -1; at = text.indexOf(raw, at + raw.length)) {
        const end = at + raw.length
        if ((at === 0 || text[at-1] === '\n') && (end === text.length || text[end] === '\n')) {
          spans.push({ at, end })
          if (spans.length > 128) return text
        }
      }
    }
    if (spans.length < 2) return text
    spans.sort((a,b) => a.at-b.at)
    let position = 0
    let out = ''
    const share = Math.min(entryBytes, Math.max(256, Math.floor(programBytes / spans.length)))
    for (const { at, end } of spans) {
      if (at < position) return text
      const raw = text.slice(at, end)
      out += text.slice(position, at) + (Buffer.byteLength(raw) > share ? excerpt(raw, 'file fragment', share) : raw)
      position = end
    }
    return out + text.slice(position)
  }

  // Register forms by their complete row sequence, not by the code that
  // produced them. Only construct expensive array forms if an array was shown.
  sequences(logs, known, substitutions) {
    if (!this.#collections.size) return
    const arrays = logs.some(t => t.length >= 256 && /^(?:[^\r\n]{1,320} )?\[\s*[{'"`]/.test(t.slice(0, 512)))
    const labels = new Map()
    for (const log of logs) {
      if (log.length < 256) continue
      if (log.length > this.#work) return
      this.#work -= log.length
      // Infer the counter from adjacent rows and require an exact match,
      // including indentation, leading zeros and any known file path.
      const rows = log.split('\n', 3)
      for (let i = 0; i < rows.length - 1 && labels.size < 8; i++) {
        const first = /^([ \t|[(#>*]{0,10})(0{0,6}[12])([ \t|)\]:.>-]{1,10})/.exec(rows[i])
        if (!first) continue
        const [, left, n, right] = first
        const next = left + String(Number(n)+1).padStart(n.length,'0')
        for (let j = 1; j <= right.length && labels.size < 8; j++) {
          const sep = right.slice(0,j)
          if (rows[i+1].startsWith(next + sep)) labels.set(left+'1'.padStart(n.length,'0')+sep, { left, width:n.length, sep })
        }
      }
    }
    if (!arrays && !labels.size) return
    const wanted = new Set(logs.filter(t => Buffer.byteLength(t) >= 512).map(digest))
    for (const [raw, paths] of this.#collections) {
      const rows = raw.split('\n', 80001)
      if (rows.length > 80000) continue
      const register = (form, kind, replacement) => {
        const key = digest(form)
        if (!wanted.has(key)) return
        known.set(key, kind)
        if (replacement && replacement.length <= form.length) substitutions.set(key, replacement)
      }
      if (arrays) {
        const plain = raw + '\n'
        const numbered = rows.map((text, i) => ({ number:i+1, text }))
        const labeled = numbered.map(l => l.number + ': ' + l.text).join('\n') + '\n'
        for (const [items, body] of [[rows, plain], [numbered, labeled]]) {
          for (const render of [printed, v => JSON.stringify(v)+'\n', v => JSON.stringify(v,null,2)+'\n']) {
            if (raw.length > this.#work) return
            const form = render(items)
            this.#work -= form.length
            if (this.#work < 0) return
            register(form, 'lines array', body)
            for (const path of paths) {
              this.#work -= form.length
              if (this.#work < 0) return
              register(path+' '+form, 'lines array', path+'\n'+body)
            }
          }
        }
      }
      for (const { left, width, sep } of labels.values()) {
        this.#work -= raw.length + (left.length + width + sep.length + 4) * rows.length
        if (this.#work < 0) return
        const body = rows.map((s,i) => left + String(i+1).padStart(width,'0') + sep + s).join('\n') + '\n'
        register(body, 'numbered file')
        register(rows.length + ' ' + body, 'counted numbered file')
        if (body.length >= 1024 && this.#sources.size < 256) this.#sources.add(body.slice(0,-1))
        for (const path of paths) {
          this.#work -= 2 * body.length
          if (this.#work < 0) return
          register(path+' '+body, 'numbered file', path+'\n'+body)
          register(path+'\n'+body, 'numbered file')
        }
      }
    }
  }

  logPreview(text, kind, share) {
    if (!text.endsWith('\n') || (kind !== 'file echo' && kind !== 'numbered file')) return
    const body = text.slice(0, -1)
    if (kind === 'file echo' && !this.#collections.has(body)) return
    const summary = fileEvidence(body.split('\n', 80001), share - 1, kind === 'numbered file', classify)
    if (summary) return summary + '\n'
  }

  projections(logs, substitutions, reads) {
    const replace = (source, text) => substitutions.set(digest(source), text)
    commandInspections(logs, this.#streams, replace, true)
    localGroups(logs, this.#streams, reads, replace)
    if (this.#readCount === this.#byPath.size) batchInspections(logs, this.#batchFiles, replace)
    if (this.#readCount === reads?.length) countedLog(logs, reads, replace)
    if (!this.#reports.length || !logs.some(t => t.startsWith('[') && t.includes('changes:'))) return
    for (const ops of this.#reports) {
      // Match the complete Node inspection, never parse JS-like log text.
      for (const rows of [ops, ops.map(({ path, status, changes }) => ({ path, status, changes }))]) {
        const original = printed(rows)
        const shorter = printed(rows.map(op => ({...op, changes: op.changes?.map(delta)})))
        if (shorter.length + 64 < original.length) substitutions.set(digest(original), shorter)
      }
    }
  }

  // inspect(body, label, totalLines) appends the count to the final line.
  // A count alone is never a reason to cut the text. Verify a whole read,
  // the optional one-based labels, the total and the complete log proof.
  countedSuffix(text) {
    if (!this.#collections.size || text.length > this.#work) return
    const suffix = trailingCount.exec(text.slice(-48))
    if (!suffix || +suffix[1] > 80000) return
    this.#work -= text.length
    const body = text.slice(0, -suffix[0].length)
    const rows = body.split('\n', 80001)
    if (rows.length !== +suffix[1]) return
    const numbered = !this.#collections.has(body)
    if (numbered) {
      const sep = body.startsWith('1\t') ? '\t' : ': '
      const raw = []
      for (const [i, row] of rows.entries()) {
        const label = (i + 1) + sep
        if (!row.startsWith(label)) return
        raw.push(row.slice(label.length))
      }
      if (!this.#collections.has(raw.join('\n'))) return
    }
    const summary = fileEvidence(rows, entryBytes - suffix[0].length, numbered, classify)
    if (summary && summary.length + suffix[0].length + 96 < text.length) return summary + suffix[0]
  }

  // inspect(requestedPath, numberedBody) renders a single space. Verify the
  // exact request-to-absolute-path binding and every line, including spaces.
  // A basename, a displayed subset, or a conflicting read is not evidence.
  numberedReceipt(text) {
    if (this.#readCount !== this.#byPath.size || !text.endsWith('\n')) return
    const label = /^([^\r\n\0]{1,340})[ \n](?=1(?:: |\t))/.exec(text.slice(0, 346))
    if (!label) return
    const count = / \(([1-9]\d{0,4}) lines\)$/.exec(label[1])
    if (count && (this.#relative.has(label[1]) || this.#byPath.has(label[1]))) return
    const title = count ? label[1].slice(0, count.index) : label[1]
    const path = this.#relative.get(title)
    if (path === null || (path && this.#byPath.has(title))) return
    const file = this.#byPath.get(path ?? title)
    if (!file || file.count < 2 || file.count > 80000 || (count && +count[1] !== file.count)) return
    this.#work -= text.length
    if (this.#work < 0) return
    const header = label[0]
    const body = text.slice(header.length, -1)
    const sep = body.startsWith('1\t') ? '\t' : ': '
    const rows = body.split('\n', 80001)
    if (rows.length !== file.count || !file.raw.split('\n').every((line, i) => rows[i] === (i + 1) + sep + line)) return
    const summary = fileEvidence(rows, entryBytes - Buffer.byteLength(header) - 1, true, classify)
    if (summary && summary.length + 96 < body.length) return header + summary + '\n'
  }

  match(text, key, known, substitutions) {
    for (const [stdout, item] of this.#streams) {
      if (!item || text.length < stdout.length || text.length > stdout.length + 64) continue
      this.#work -= text.length
      if (this.#work < 0) return
      const reduced = streamEcho(text, stdout, item.folded)
      if (reduced) {
        substitutions.set(key, reduced)
        return
      }
    }
    if (this.#byPath.size && !substitutions.has(key)) {
      const proof = this.numberedReceipt(text)
      if (proof) {
        substitutions.set(key, proof)
        return
      }
    }
    if (this.#bodies.has(key)) known.set(key, 'file echo')
    if (!known.has(key) && !substitutions.has(key)) {
      const shorter = this.countedSuffix(text)
      if (shorter) {
        substitutions.set(key, shorter)
        return
      }
    }
    // inspect(totalLines, [lines.length,] plainText) uses literal spaces.
    // Require the entire original body, including all leading/trailing spaces.
    const count = this.#collections.size && text.endsWith('\n') && /^([1-9]\d{0,4}) /.exec(text)
    if (count && !known.has(key) && Number(count[1]) <= 80000) {
      for (const repeat of [1, 2]) {
        const start = count[0].length * repeat
        if (repeat === 2 && !text.startsWith(count[0], count[0].length)) break
        this.#work -= text.length
        if (this.#work < 0) return
        const body = text.slice(start, -1)
        if (this.#collections.has(body) && body.split('\n', 80001).length === Number(count[1])) {
          known.set(key, repeat === 1 ? 'counted file' : 'file with two counts')
          return
        }
      }
    }
    if (this.#bodies.size) {
      const end = text.indexOf('\n')
      if (end > 0 && end <= 320) {
        const label = text.slice(0, end).trim()
        const paths = this.#bodies.get(digest(text.slice(end + 1)))
        if (paths && [...paths].some(path => label === path || label === path + ':' ||
            (/^[A-Z][A-Z0-9_-]{1,63}$/.test(label) && label === path.split(/[\\/]/).at(-1).replace(/\.[^.]+$/, '').toUpperCase()) ||
            label.replace(/^[=#*-]+\s*|\s*[=#*-]+$/g, '') === path)) known.set(key, 'file echo')
      }
    }
    if (!known.has(key) && !substitutions.has(key) && !/^[\[{]/.test(text)) {
      const reduced = this.fragments(text)
      if (reduced !== text) substitutions.set(key, reduced)
    }
    if (!this.#json.size || !/^[\[{]/.test(text) || substitutions.has(key) || text.length > 12 * 1024 * 1024) return
    try {
      const value = JSON.parse(text)
      const canonical = JSON.stringify(value)
      // Reject duplicate keys, added whitespace outside the object, and
      // numeric literals that would not survive a JSON round trip.
      const indent = text.match(/^[\[{]\n([ \t]{1,10})/)?.[1]
      if (text !== (indent ? JSON.stringify(value, null, indent) : canonical) + '\n') return
      const write = this.#json.get(digest(canonical))
      let compact
      if (write === undefined) {
        if (!this.#changes.size) return
        let changed = false
        compact = JSON.stringify(value, (_, field) => {
          if (typeof field?.before !== 'string' || typeof field.after !== 'string') return field
          const reduced = this.#changes.get(digest(JSON.stringify(field)))
          if (!reduced) return field
          changed = true
          return reduced
        }) + '\n'
        if (!changed) return
      } else compact = concise(value, write) + '\n'
      if (compact.length + 64 < text.length) substitutions.set(key, compact)
    } catch { /* Non-JSON or unknown schema: preserve the entire inspection. */ }
  }
}

// The host emits one log per inspection, then concatenates consecutive text
// logs. Never infer those boundaries by parsing file content or user text.
export class ProgramOutput {
  #echoes = new EchoIndex()
  #known = new Map()
  #pages = new Map()
  #previews = new Map()
  #substitutions = new Map()
  #matches = []
  #search
  #reads = []
  #readBytes = 0
  #receipts = []
  #failures = []
  #overflow = 0
  #bytes = 0

  visibleSearch(result) {
    return visibleSearch(result, this.#search)
  }

  markNeighbors(previous, result) {
    return markNeighbors(previous, this.#reads, result)
  }

  previewDepth(content, logs) {
    // Host notices can follow the inspected block. Never rewrite a mixed log.
    if (!this.#previews.size || !Array.isArray(logs) || logs.length !== 1 || content[0]?.type !== 'text' ||
        content[0].text !== logs[0] || content.some(block => block.type !== 'text')) return 0
    return this.#previews.get(digest(logs[0])) ?? 0
  }

  withReceipts(content, result) {
    const logs = result.value?.logs
    const silent = !result.isError && !uncertain(result.value) && Array.isArray(logs) && !logs.length
    if (!this.#failures.length && !(silent && this.#receipts.length)) return content
    const notes = []
    // Only the final visible content can prove that a failure was reported.
    // Consume each match once, including when two commands failed identically.
    const visible = content.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text)
    for (const { note, rendered, value } of this.#failures) {
      const shown = visible.some((text, i) => {
        if (!text.includes(value.status)) return false
        const form = rendered && text.includes(rendered) ? rendered
          : [0, 2].map(space => JSON.stringify(value, null, space)).find(s => text.includes(s))
        if (!form) return false
        visible[i] = text.replace(form, '\0')
        return true
      })
      if (!shown) notes.push(note)
    }
    if (this.#overflow) notes.push('[InFocus: ' + this.#overflow + ' additional tests failed or could not run.]\n')
    if (silent) notes.push(...this.#receipts)
    return notes.length ? [{ type: 'text', text: notes.join('') }, ...content] : content
  }

  remember(exec, result, content, cwd) {
    if (!result.value || result.value.error || content.length !== 1 || content[0].type !== 'text') return
    const text = content[0].text
    if (exec.host || exec.parent?.host) return
    this.#echoes.record(exec.name, result.value, exec.arguments, cwd)
    if (exec.name === 'replace_many' || exec.name === 'rename_identifier') {
      if (result.value.testResult) {
        const note = receipt(result.value, exec.arguments) + '\n'
        const paths = result.value.changes.map(change => change.path).join(', ')
        const affected = paths ? 'Changed: ' + prefix(paths, 280) + '\n' : ''
        if (result.value.status === 'test_failed' || result.value.status === 'test_error') {
          if (this.#failures.length < 8) {
            this.#failures.push({ note: note + affected, rendered: text, value: result.value })
          } else this.#overflow++
        } else if (this.#receipts.length < 8) this.#receipts.push(note + affected)
      }
      const plan = result.value
      if (plan.input?.length > 1024 && this.#substitutions.size < 16) {
        for (const space of [0, 2]) this.#substitutions.set(digest(JSON.stringify(plan, null, space) + '\n'), text + '\n')
      }
      return
    }
    if (uncertain(result.value) || (exec.name === 'read' && clippedRead(result.value))) return
    if (exec.name === 'grep') {
      this.#search = this.#search === undefined && content === result.content
        ? searchEvidence(result.value, exec.arguments, text, cwd) ?? null : null
      const hits = result.value.matches
      if (Array.isArray(hits) && hits.length <= 8192 && hits.every(hit => typeof hit.path === 'string' &&
          Number.isSafeInteger(hit.lineNumber) && typeof hit.line === 'string' &&
          !/[\r\n]/.test(hit.path + hit.line) && Object.keys(hit).length === 3)) {
        const bytes = Buffer.byteLength(JSON.stringify(hits))
        if (bytes >= 512 && this.#bytes + bytes <= 4 * 1024 * 1024) {
          const source = result.content?.length === 1 && result.content[0].type === 'text' && result.content[0].text
          const grouped = source && groupedMatches(result.value, source)
          this.#matches.push({ hits: structuredClone(hits), pattern: exec.arguments?.pattern,
            grouped: grouped && Buffer.byteLength(grouped) + 1 <= entryBytes ? grouped + '\n' : undefined })
          this.#bytes += bytes
        }
      }
    }
    const file = exec.name === 'read'
    if (file && this.#reads && result.content?.length === 1 && result.content[0].type === 'text') {
      const source = result.content[0].text
      if (this.#reads.length >= 128 || (this.#readBytes += Buffer.byteLength(source)) > 4 * 1024 * 1024) {
        this.#reads = null
      } else {
        const bound = exec.arguments?.limit && content === result.content &&
          relativeTitle(cwd, exec.arguments.file_path, result.value.path)
        this.#reads.push({ name: 'read', value: result.value, args: exec.arguments, text: source, cwd: bound && cwd })
      }
    }
    if (file && (exec.arguments?.offset !== undefined || exec.arguments?.limit !== undefined)) return
    const { lines, offset, totalLines, path } = result.value
    if (file && (offset !== 1 || !Array.isArray(lines) || !lines.length || lines.length !== totalLines)) return
    // Only deduplicate non-file outputs we actually rendered. Never shorten
    // diagnostics, incomplete searches or host retrieval instructions again.
    const standardRead = file && text.startsWith(`<path>${path}</path>\n<type>file</type>\n<content>\n`)
    if ((content !== result.content || standardRead) && Buffer.byteLength(text) >= 512) {
      const key = digest(text.endsWith('\n') ? text : text + '\n')
      this.#known.set(key, file ? 'file preview' : 'tool preview')
      if (standardRead && content !== result.content && result.content?.[0]?.type === 'text') {
        // A second budget pass can always sample the original page, never a
        // previous summary whose coverage claims rely on the whole preview.
        const original = result.content[0].text
        this.#pages.set(key, this.#reads ? original : null)
      }
    }
    const bytes = Buffer.byteLength(text)
    if (reusable.has(exec.name) && result.value.incomplete === undefined && this.#previews.size < 32 &&
        bytes >= 256 && bytes <= entryBytes) {
      const adjacent = (standardRead || exec.name === 'grep' || exec.name === 'glob') &&
        content === result.content && bytes >= 768
      const depth = adjacent ? 1 : 8
      this.#previews.set(digest(text), depth)
      if (!text.endsWith('\n')) this.#previews.set(digest(text + '\n'), depth)
    }
  }

  compact(result) {
    const { content, value } = result
    if (result.isError || uncertain(value)) return content
    const logs = value?.logs
    if (!Array.isArray(logs) || !logs.length || content[0]?.type !== 'text' ||
        content.some(block => block.type !== 'text') || logs.join('') !== content[0].text) return content
    this.#echoes.projections(logs, this.#substitutions, this.#reads)
    // Match whole unmodified inspections. Keep row order, line numbers and
    // literal values, dropping repeated field labels and duplicate paths.
    if (this.#matches.length && logs.some(text => /^(?:\[|\d+: )/.test(text) && Buffer.byteLength(text) >= 512)) {
      const wanted = new Set(logs.filter(t => /^(?:\[|\d+: )/.test(t) && Buffer.byteLength(t) >= 512).map(digest))
      const arrays = logs.some(t => t.startsWith('['))
      for (const { hits, pattern, grouped } of this.#matches) {
        let path
        const rows = []
        for (const hit of hits) {
          if (path !== hit.path) rows.push(path = hit.path)
          rows.push(hit.lineNumber + ': ' + hit.line)
        }
        const compact = rows.join('\n') + '\n'
        const forms = arrays ? [printed(hits), JSON.stringify(hits) + '\n', JSON.stringify(hits, null, 2) + '\n'] : []
        // A numbered list is unambiguous only when every hit is from one file.
        if (hits.every(hit => hit.path === path)) {
          const numbered = rows.slice(1).join('\n') + '\n'
          if (Buffer.byteLength(numbered) > entryBytes && wanted.has(digest(numbered))) {
            const summary = matchPreview(hits, pattern, numbered, false) + '\n'
            if (summary.length < numbered.length) this.#substitutions.set(digest(numbered), summary)
          }
        }
        let preview
        for (const form of forms) {
          const key = digest(form)
          if (!wanted.has(key)) continue
          // Prefer a complete set of exact locations to sampling a repeated row.
          preview ??= grouped ?? (Buffer.byteLength(compact) > entryBytes ? matchPreview(hits, pattern, compact) + '\n' : compact)
          if (preview.length < form.length) this.#substitutions.set(key, preview)
        }
      }
    }
    const sections = this.#echoes.titled(logs)
    // A failed titled inspection must not fall back to looser fragment
    // matching, even when it happens to contain two complete file bodies.
    const other = logs.filter(text => !text.startsWith('==='))
    this.#echoes.sequences(other, this.#known, this.#substitutions)
    for (const text of other) {
      if (Buffer.byteLength(text) >= 512) this.#echoes.match(text, digest(text), this.#known, this.#substitutions)
    }
    if (!sections.size && !this.#known.size && !this.#substitutions.size) return content
    const output = logs.map(text => this.#substitutions.size && Buffer.byteLength(text) >= 512 ? this.#substitutions.get(digest(text)) ?? text : text)
    const seen = new Map()
    const files = []
    let remaining = programBytes
    for (const [i, text] of logs.entries()) {
      if (sections.has(i)) {
        for (const part of sections.get(i)) {
          remaining -= Buffer.byteLength(part.header + part.separator)
          files.push({ i, kind: part.kind, bytes: Buffer.byteLength(part.body), part })
        }
        continue
      }
      const bytes = Buffer.byteLength(output[i])
      const key = text.length >= 512 || bytes >= 512 ? digest(text) : null
      const kind = key && this.#known.get(key)
      if (kind && seen.has(key)) {
        const first = seen.get(key)
        first.repeats++
        output[i] = ''
        continue
      } else if (kind) {
        seen.set(key, { i, kind, repeats: 0 })
        if (kind !== 'tool preview') {
          files.push({ i, kind, bytes, key })
          continue
        }
      }
      remaining -= Buffer.byteLength(output[i])
    }
    const notes = new Map()
    for (const { i, kind, repeats } of seen.values()) {
      if (!repeats) continue
      const note = `[InFocus: ${repeats} repeated ${kind} omitted]\n`
      notes.set(i, note)
      remaining -= Buffer.byteLength(note)
    }
    // With very large batches reserve one omission notice instead of using
    // the entire allowance just to enumerate clips. Protected text is exempt.
    const maxFiles = Math.max(1, Math.floor((remaining - 96) / 160))
    if (files.length > maxFiles) {
      const omitted = files.splice(Math.ceil(maxFiles / 2), files.length - maxFiles)
      for (const { i, part } of omitted) {
        if (part) {
          part.body = '[InFocus: file omitted]'
          remaining -= Buffer.byteLength(part.body)
          continue
        }
        output[i] = ''
        notes.delete(i)
      }
      const whole = omitted.filter(file => !file.part)
      if (whole.length) {
        output[whole[0].i] = `[InFocus: ${whole.length} file outputs omitted; inspect selected files or line ranges]\n`
        remaining -= Buffer.byteLength(output[whole[0].i])
      }
    }
    // Small files use only what they need. Share the rest among large files.
    files.sort((a, b) => a.bytes - b.bytes)
    for (const [index, { i, kind, bytes, part, key }] of files.entries()) {
      const share = Math.min(entryBytes, Math.max(128, Math.floor(remaining / (files.length - index))))
      if (bytes > share) {
        if (part) part.body = sectionPreview(part, share)
        else if (kind === 'counted file' || kind === 'counted numbered file' || kind === 'file with two counts') {
          output[i] = countedPreview(output[i], share, kind)
        } else if (kind === 'file preview' && this.#pages.has(key)) {
          const page = this.#pages.get(key)
          output[i] = page ? excerpt(page + '\n', kind, share) :
            prefix(output[i].split('\n', 1)[0], share - 48) + '\n[InFocus: file preview omitted]\n'
        } else output[i] = this.#echoes.logPreview(output[i], kind, share) ?? excerpt(output[i], kind, share)
      }
      remaining -= Buffer.byteLength(part ? part.body : output[i])
    }
    for (const [i, parts] of sections) {
      output[i] = parts.map(p => p.header + p.body + p.separator).join('')
    }
    for (const [i, note] of notes) output[i] += note
    if (output.every((text, i) => text === logs[i])) return content
    return [{ ...content[0], text: output.join('') }, ...content.slice(1)]
  }
}

export function excerpt(text, kind, limit) {
  const bytes = Buffer.from(text)
  let start = Math.floor((limit - 72) / 2)
  let end = bytes.length - start
  while ((bytes[start] & 0xc0) === 0x80) start--
  while ((bytes[end] & 0xc0) === 0x80) end++
  const note = `\n[InFocus: ${end - start} bytes of ${kind} omitted]\n`
  return bytes.toString('utf8', 0, start) + note + bytes.toString('utf8', end)
}
