import { inspect } from 'node:util'
import { classify, evidenceText, verifiedRead } from './presentation.js'
import { fileEvidence, logEvidence } from './evidence.js'

export const printed = value => inspect(value, { depth: null, maxArrayLength: null, maxStringLength: null, customInspect: false }) + '\n'
export const withExit = text => text + (text.endsWith('\n') ? '' : '\n') + '[exit code: 0] [stderr empty]'
const suffixes = ['', '\n', ' \n', ' 0\n', '  0\n']
const compactJSON = value => JSON.stringify(value) + '\n'

// Only a complete rendering can prove the object is the original receipt or
// a projection of its three result fields. Never parse inspected JavaScript.
export function commandInspections(logs, streams, replace, local = false) {
  if (!streams.size) return
  const wanted = new Set()
  const formats = new Set()
  let longest = 0, aliases = false
  for (const text of logs) {
    if (text.length < 512 || !text.startsWith('{') || !text.endsWith('}\n')) continue
    if (!text.includes('exitCode') || !text.includes('stdout') || !text.includes('stderr')) {
      if (!local || !text.includes('code') || !text.includes('out') || !text.includes('err')) continue
      aliases = true
    }
    wanted.add(text)
    longest = Math.max(longest, text.length)
    formats.add(text.startsWith('{"') ? compactJSON : printed)
  }
  if (!wanted.size) return
  let remaining = 32 * 1024 * 1024
  for (const [text, item] of streams) {
    if (!item || text.length > longest) continue
    const { value, folded } = item
    const views = [value]
    const project = (stdout, stderr) => views.push({ exitCode: 0, stdout, stderr }, { stdout, stderr, exitCode: 0 })
    project(text, '')
    if (typeof value.stdout === 'object') project(value.stdout, value.stderr)
    // Only the entire three-field projection is interchangeable. Extra
    // fields, a different exit, or even one edited output byte must survive.
    if (aliases && value.kind === 'foreground') {
      views.push({ code: 0, out: text, err: '' }, { out: text, err: '', code: 0 })
    }
    for (const view of views) for (const render of formats) {
      remaining -= text.length
      if (remaining < 0) return
      const before = render(view)
      if (!wanted.delete(before)) continue
      const after = render(Object.hasOwn(view, 'stdout')
        ? { ...view, stdout: typeof view.stdout === 'string' ? folded : { ...view.stdout, text: folded } }
        : { ...view, out: folded })
      if (after.length + 64 < before.length) replace(before, after)
      if (!wanted.size) return
    }
  }
}

// Generate the exact representation at depth one, including indentation.
// Do not parse JS expressions, search by filename or match isolated lines.
function nested(value) {
  const array = printed([value])
  if (array.startsWith('[\n  {') && array.endsWith('}\n]\n')) return array.slice(4, -3)
}

// Every child must match a complete value delivered by this program.
// Leave all keys, labels and unchanged siblings in place.
function inspectedGroup(text, forms) {
  const object = text.startsWith('{\n  ') && text.endsWith('\n}\n')
  if (!object && !(text.startsWith('[\n  ') && text.endsWith('\n]\n'))) return
  const parts = text.slice(4, -3).split(/,\n  (?=\S)/)
  if (!parts.length || parts.length > 128) return
  for (const [i, part] of parts.entries()) {
    const label = object ? /^[a-zA-Z_$][\w$]{0,127}: /.exec(part)?.[0] : ''
    if (label === undefined) return
    const replacement = forms.get(part.slice(label.length))
    if (replacement === undefined) return
    parts[i] = label + replacement
  }
  return text.slice(0, 4) + parts.join(',\n  ') + text.slice(-3)
}

function jsonGroup(text, forms) {
  try {
    const original = JSON.parse(text)
    if (!original || typeof original !== 'object' || text !== JSON.stringify(original) + '\n') return
    const replace = item => forms.get(JSON.stringify(item))
    const direct = replace(original)
    if (direct) return JSON.stringify(direct) + '\n'
    const entries = Object.entries(original)
    if (entries.length > 128) return
    for (const entry of entries) {
      entry[1] = replace(entry[1])
      if (!entry[1]) return
    }
    return JSON.stringify(Array.isArray(original) ? entries.map(e => e[1]) : Object.fromEntries(entries)) + '\n'
  } catch {
    // An arbitrary log can look like JSON.
  }
}

function replaceGroups(wrappers, pairs, replace) {
  const node = wrappers.some(s => s[1] === '\n') && new Map()
  const json = wrappers.some(s => s[1] !== '\n') && new Map()
  for (const [value, shown] of pairs) {
    if (node) {
      const original = nested(value)
      if (original) node.set(original, shown === value ? original : nested(shown))
    }
    if (json) json.set(JSON.stringify(value), shown)
  }
  for (const text of wrappers) {
    const after = text[1] === '\n' ? inspectedGroup(text, node) : jsonGroup(text, json)
    if (after && after.length + 64 < text.length) replace(text, after)
  }
}

// A program may inspect one member of read_files or project just its
// path, totalLines and lines. Compare the entire object in its actual
// rendering. Never substitute a partial array or a caller's extra fields.
export function batchInspections(logs, files, replace) {
  if (!files.length) return
  const wanted = new Set()
  const renderers = new Set()
  for (const text of logs) {
    if (text.length < 512 || !text.endsWith('\n') || !text.includes('totalLines')) continue
    if (text.startsWith('{\n  path: ')) renderers.add(printed)
    else if (text.startsWith('{"path":')) renderers.add(compactJSON)
    else continue
    wanted.add(text)
  }
  if (!wanted.size) return
  for (const { path, count: totalLines, raw } of files) {
    if (!totalLines) continue
    const lines = raw.split('\n').map((text, i) => ({ number: i + 1, text }))
    const full = { path, totalLines, outline: false, lines }
    let shown
    for (const view of [full, { path, totalLines, lines }]) for (const render of renderers) {
      const before = render(view)
      if (!wanted.delete(before)) continue
      if (!shown) {
        const numberedLines = lines.map(l => l.number + ': ' + l.text)
        const proof = fileEvidence(numberedLines, 4095, true, classify)
        shown = proof ? { linesPreview: proof.split('\n') } : { numberedLines }
      }
      const metadata = view === full ? { path, totalLines, outline: false } : { path, totalLines }
      const after = render({ ...metadata, ...shown })
      if (after.length + 64 < before.length) replace(before, after)
      if (!wanted.size) return
    }
  }
}

// A PTC program can inspect several independent results at once. Accept a
// wrapper only when every child matches an entire local result. Do not infer
// the source of a member from a label, a path or a partial stdout string.
export function localGroups(logs, streams, reads, replace) {
  if (!streams.size && !reads?.length) return
  const wrappers = logs.filter(text => text.length >= 512 && text.endsWith('\n') &&
    /^(?:\{\n  [a-zA-Z_$][\w$]{0,127}: \{|\[\n  \{|\{"[^"\n]{1,128}":\{|\[\{)/.test(text) &&
    (text.includes('totalLines') || text.includes('exitCode') && text.includes('stdout') && text.includes('stderr')))
  if (!wrappers.length) return
  const pairs = []
  if (wrappers.some(text => text.includes('exitCode'))) {
    for (const [text, item] of streams) {
      if (!item || item.value.stdout?.text !== text) continue
      const { value, folded } = item
      pairs.push([value, { ...value, stdout: { ...value.stdout, text: folded } }])
    }
  }
  if (reads?.length && wrappers.some(text => text.includes('totalLines')) &&
      !reads.some(i => i.args?.offset !== undefined || i.args?.limit !== undefined)) {
    for (const { args, value, text } of reads) {
      if (value.totalLines > 4096) continue
      const view = verifiedRead(args, value, text, true)
      if (!view) continue
      const { lines, ...metadata } = value
      // Keep source lines verbatim, including whitespace and empty lines.
      // Only a checked log can use the explicitly labelled preview format.
      const rows = view.detail ? { linesPreview: view.detail.split('\n') }
        : { numberedLines: lines.map(line => line.number + ': ' + line.text) }
      pairs.push([value, { ...metadata, ...rows }])
    }
  }
  if (pairs.length) replaceGroups(wrappers, pairs, replace)
}

export function inspectionReplacements(logs, items) {
  const wanted = new Set(logs.filter(text => text.length >= 512))
  if (!wanted.size) return
  const structured = [...wanted].filter(s => s.startsWith('[') || s.startsWith('{'))
  const wrappers = structured.filter(s => s.includes('totalLines'))
  const arrays = structured.some(s => s.startsWith('['))
  const replacements = new Map()
  const files = []
  const pinned = items.some(i => i.name === 'read' && (i.args?.offset !== undefined || i.args?.limit !== undefined))
  const streams = new Map()
  const replace = (text, shorter) => {
    if (shorter && shorter.length + 64 < text.length && wanted.has(text)) replacements.set(text, shorter)
  }
  for (const { name, args, value, text, source } of items) {
    if (name === 'read') {
      if (pinned) continue
      const view = verifiedRead(args, value, text)
      if (!view) continue
      if (view.detail) {
        replace(text + '\n', view.text + '\n')
        const body = value.lines.map(l => l.text)
        const raw = body.join('\n') + '\n'
        if (wanted.has(raw)) {
          const log = logEvidence(body, 4095, false, classify)
          if (log) replace(raw, log + '\n')
        }
        replace(view.body + '\n', view.detail + '\n')
      }
      if (wrappers.length && value.totalLines <= 4096) files.push({ value, detail: view.detail })
      continue
    }
    const summary = evidenceText(name, args, value, text, arrays)
    if (name === 'grep') {
      if (!summary) continue
      replace(text + '\n', summary + '\n')
      if (!arrays) continue
      for (const form of [printed(value.matches), compactJSON(value.matches)]) {
        replace(form, summary + '\n')
      }
    } else {
      // An unsuccessful command with the same stdout makes an unlabeled
      // inspection ambiguous. Never infer an exit from the text alone.
      const stdout = value.stdout?.text
      if (stdout && streams.get(stdout) !== null) streams.set(stdout, summary ? { value: source ?? value, folded: summary } : null)
    }
  }
  for (const [out, item] of streams) for (const suffix of suffixes) {
    if (!item) replacements.delete(out + suffix)
    else replace(out + suffix, suffix.includes('0') ? item.folded + suffix : withExit(item.folded) + '\n')
  }
  commandInspections(structured, streams, replace)
  // Avoid inspecting and serializing ordinary source files a second time
  // unless a wrapper can actually contain a shortened sibling.
  if (files.some(file => file.detail)) {
    const pairs = files.map(({ value, detail }) => {
      const { lines, ...metadata } = value
      return [value, detail ? { ...metadata, linesPreview: detail.split('\n') } : value]
    })
    replaceGroups(wrappers, pairs, replace)
  }
  if (replacements.size) return replacements
}
