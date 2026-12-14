import { createHash } from 'node:crypto'
import { inspect } from 'node:util'
import { classify, matchPreview, receipt } from './presentation.js'
import { truncated } from './complete.js'

export const programBytes = 12 * 1024
const entryBytes = 4096
const printed = rows => inspect(rows, { depth: null, maxArrayLength: null, maxStringLength: null, customInspect: false }) + '\n'
const digest = text => createHash('sha256').update(text, 'utf16le').digest('hex')

// Only fold runs of explicit successful test records or identical progress
// lines. All unrelated rows, diagnostics and summaries remain verbatim.
function foldRuns(text) {
  const lines = text.split('\n', 80001)
  if (lines.length > 80000) return text
  const out = []
  const success = /^\s*(?:ok\s+\d+\s+-|PASS\s+|✓\s+)/
  const pass = line => success.test(line) && !classify(line) && !/\b(?:skip|todo|assert)\b/i.test(line)
  for (let i = 0; i < lines.length;) {
    const start = i++
    const ok = pass(lines[start])
    if (ok || (/^\s*(?:progress|loading|processing)\b/i.test(lines[start]) && !classify(lines[start]))) {
      while (i < lines.length && (ok ? pass(lines[i]) : lines[i] === lines[start])) i++
    }
    if (i-start >= 12) {
      out.push(lines[start], '[InFocus: '+(i-start-2)+' '+(ok ? 'passing tests' : 'repeated lines')+' omitted]', lines[i-1])
    } else out.push(...lines.slice(start,i))
  }
  return out.join('\n')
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
  #streams = new Map()
  #changes = new Map()
  #reports = []
  #work = 64 * 1024 * 1024
  #remaining = 8 * 1024 * 1024

  record(name, value) {
    if (this.#remaining <= 0 || this.#json.size >= 256 || value.incomplete !== undefined ||
        value.cancelled || value.failure || value.status === 'failed') return
    if (name === 'pwsh' || name === 'bash') {
      const out = value.stdout?.text
      if (typeof out !== 'string' || out.length < 512 || value.exitCode !== 0 || value.signal ||
          value.stderr?.text !== '' || [value.stdout, value.stderr].some(s => s.truncated || s.spillPath) ||
          Buffer.byteLength(out) > this.#remaining) return
      this.#remaining -= Buffer.byteLength(out)
      const folded = foldRuns(out)
      if (folded.length + 96 < out.length) {
        for (const suffix of ['', '\n']) this.#streams.set(digest(out + suffix), folded + suffix)
      }
      return
    }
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
      for (const { path, lines, offset, totalLines, outline } of name === 'read' ? [value] : value) {
        if (outline || !Array.isArray(lines) || (offset ?? 1) !== 1 || (totalLines ?? lines.length) !== lines.length ||
            lines.some((l,i) => typeof l !== 'string' && (l?.number !== i+1 || typeof l.text !== 'string' || truncated(l)))) continue
        this.file(path, lines.map(l => l.text ?? l).join('\n'))
      }
    }
  }

  file(path, raw) {
    if (typeof path !== 'string' || !path || /[\r\n]/.test(path) || Buffer.byteLength(raw) < 512) return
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

  projections(logs, substitutions) {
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

  match(text, key, known, substitutions) {
    if (this.#streams.has(key)) {
      substitutions.set(key, this.#streams.get(key))
      return
    }
    if (this.#bodies.has(key)) known.set(key, 'file echo')
    if (this.#bodies.size) {
      const end = text.indexOf('\n')
      if (end > 0 && end <= 320) {
        const label = text.slice(0, end).trim()
        const paths = this.#bodies.get(digest(text.slice(end + 1)))
        if (paths && [...paths].some(path => label === path || label === path + ':' ||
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
  #repeatable = new Set()
  #substitutions = new Map()
  #matches = []
  #receipts = []
  #earlier = new Set()

  repeatable(text) {
    return Buffer.byteLength(text) <= 4096 && this.#repeatable.has(digest(text))
  }
  reuseEarlier(text) {
    if (typeof text === 'string' && text.length >= 256 && this.#earlier.size < 16) this.#earlier.add(text)
  }
  reuse(content, logs) {
    if (!this.#earlier.size || content.length !== 1 || content[0].type !== 'text' ||
        typeof content[0].text !== 'string') return content
    // Never substitute a substring of a diagnostic or a computed value.
    if (!Array.isArray(logs) || logs.join('') !== content[0].text) return content
    const text = logs.map(log => {
      if (!this.#earlier.has(log) && !(log.endsWith('\n') && this.#earlier.has(log.slice(0, -1)))) return log
      return '[InFocus: identical to an earlier preview in this turn.]' + (log.endsWith('\n') ? '\n' : '')
    }).join('')
    return text === content[0].text ? content : [{ ...content[0], text }, ...content.slice(1)]
  }
  #bytes = 0

  remember(exec, result, content) {
    if (!result.value || result.value.error || content.length !== 1 || content[0].type !== 'text') return
    const text = content[0].text
    if (exec.host || exec.parent?.host) return
    if (exec.name !== 'read' || (exec.arguments?.offset === undefined && exec.arguments?.limit === undefined)) {
      this.#echoes.record(exec.name, result.value)
    }
    if (exec.name === 'replace_many' || exec.name === 'rename_identifier') {
      if (result.value.testResult && this.#receipts.length < 8) {
        this.#receipts.push(receipt(result.value, exec.arguments) + '\n')
      }
      const plan = result.value
      if (plan.input?.length > 1024 && this.#substitutions.size < 16) {
        for (const space of [0, 2]) this.#substitutions.set(digest(JSON.stringify(plan, null, space) + '\n'), text + '\n')
      }
      return
    }
    if (exec.name === 'grep' && result.value.incomplete === undefined) {
      const hits = result.value.matches
      if (Array.isArray(hits) && hits.length <= 8192 && hits.every(hit => typeof hit.path === 'string' &&
          Number.isSafeInteger(hit.lineNumber) && typeof hit.line === 'string' &&
          !/[\r\n]/.test(hit.path + hit.line) && Object.keys(hit).length === 3)) {
        const bytes = Buffer.byteLength(JSON.stringify(hits))
        if (bytes >= 512 && this.#bytes + bytes <= 4 * 1024 * 1024) {
          this.#matches.push({ hits: structuredClone(hits), pattern: exec.arguments?.pattern })
          this.#bytes += bytes
        }
      }
    }
    const file = exec.name === 'read'
    if (file && (exec.arguments?.offset !== undefined || exec.arguments?.limit !== undefined)) return
    const { lines, offset, totalLines, path } = result.value
    if (file && (offset !== 1 || !Array.isArray(lines) || !lines.length || lines.length !== totalLines)) return
    // Only deduplicate non-file outputs we actually rendered. Never shorten
    // diagnostics, incomplete searches or host retrieval instructions again.
    const standardRead = file && text.startsWith(`<path>${path}</path>\n<type>file</type>\n<content>\n`)
    if ((content !== result.content || standardRead) && Buffer.byteLength(text) >= 512) {
      this.#known.set(digest(text.endsWith('\n') ? text : text + '\n'), file ? 'file preview' : 'tool preview')
    }
    if ((standardRead || (['grep', 'glob'].includes(exec.name) && result.value.incomplete === undefined)) &&
        content === result.content && Buffer.byteLength(text) >= 768 && Buffer.byteLength(text) < 4096) {
      this.#repeatable.add(digest(text.endsWith('\n') ? text : text + '\n'))
    }
  }

  compact(result) {
    const { content, value } = result
    if (value?.outputTruncated) return content
    const logs = value?.logs
    if (this.#receipts.length && Array.isArray(logs) && logs.length === 0 &&
        content.every(b => b.type === 'text')) {
      return [{ type: 'text', text: this.#receipts.join('') }, ...content]
    }
    if (!Array.isArray(logs) || !logs.length || content[0]?.type !== 'text' ||
        content.some(block => block.type !== 'text') || logs.join('') !== content[0].text) return content
    this.#echoes.projections(logs, this.#substitutions)
    // Match whole unmodified inspections. Keep row order, line numbers and
    // literal values, dropping repeated field labels and duplicate paths.
    if (this.#matches.length && logs.some(text => /^(?:\[|\d+: )/.test(text) && Buffer.byteLength(text) >= 512)) {
      const wanted = new Set(logs.filter(t => /^(?:\[|\d+: )/.test(t) && Buffer.byteLength(t) >= 512).map(digest))
      const arrays = logs.some(t => t.startsWith('['))
      for (const { hits, pattern } of this.#matches) {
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
          preview ??= Buffer.byteLength(compact) > entryBytes ? matchPreview(hits, pattern, compact) + '\n' : compact
          if (preview.length < form.length) this.#substitutions.set(key, preview)
        }
      }
    }
    this.#echoes.sequences(logs, this.#known, this.#substitutions)
    for (const text of logs) {
      if (Buffer.byteLength(text) >= 512) this.#echoes.match(text, digest(text), this.#known, this.#substitutions)
    }
    if (!this.#known.size && !this.#substitutions.size) return content
    const output = logs.map(text => this.#substitutions.size && Buffer.byteLength(text) >= 512 ? this.#substitutions.get(digest(text)) ?? text : text)
    const seen = new Map()
    const files = []
    let remaining = programBytes
    for (const [i, text] of logs.entries()) {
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
          files.push({ i, kind, bytes })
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
      for (const { i } of omitted) {
        output[i] = ''
        notes.delete(i)
      }
      output[omitted[0].i] = `[InFocus: ${omitted.length} file outputs omitted; inspect selected files or line ranges]\n`
      remaining -= Buffer.byteLength(output[omitted[0].i])
    }
    // Small files use only what they need. Share the rest among large files.
    files.sort((a, b) => a.bytes - b.bytes)
    for (const [index, { i, kind, bytes }] of files.entries()) {
      const share = Math.min(entryBytes, Math.max(128, Math.floor(remaining / (files.length - index))))
      if (bytes > share) output[i] = excerpt(output[i], kind, share)
      remaining -= Buffer.byteLength(output[i])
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
