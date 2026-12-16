// A full log can sometimes be represented by a counter and its exceptions.
// Infer a candidate from adjacent rows. Only the second pass can prove that
// any particular row is safe to omit. No user-provided regular expressions.
const level = /^(?:(\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d{1,9})?(?:Z|[+-]\d\d:?\d\d)?)[ \t]+)?(?:\[([A-Z]{3,8})\]|([A-Z]{3,8}))(?=[ \t]|$)/
const levels = new Set(['TRACE', 'DEBUG', 'INFO', 'NOTICE', 'WARN', 'WARNING', 'ERROR', 'ERR',
  'FATAL', 'CRITICAL', 'CRIT', 'ALERT', 'EMERG', 'SEVERE'])

// Absence of an error flag cannot establish completeness by itself. Each
// caller must also verify its own page, line range or stream boundaries.
export function uncertain(value) {
  return !value || value.error || value.failure || value.aborted || value.cancelled || value.canceled ||
    value.timedOut || value.truncated || value.outputTruncated || value.incomplete !== undefined ||
    value.sandbox?.denied || value.stopped !== undefined ||
    (value.status !== undefined && !['completed', 'passed', 'succeeded', 'success'].includes(value.status))
}

function series(a, b, index) {
  if (a.length > 512 || b.length > 512) return
  if (a === b) return { example: a, matches: row => row === a, describe: () => JSON.stringify(a) }
  // Integers must be entire digit runs. Do not generalize an arbitrary
  // difference, execute a pattern from the file, or hide a changed literal.
  const left = a.split(/([0-9]+)/), right = b.split(/([0-9]+)/)
  if (left.length !== right.length) return
  const fields = []
  let literal = ''
  for (const [i, part] of left.entries()) {
    if (part === right[i]) {
      literal += part
      continue
    }
    if (i % 2 === 0 || fields.length >= 3 || part.length > 15 || right[i].length > 15 ||
        Number(part) + 1 !== Number(right[i])) return
    const width = part.startsWith('0') ? part.length : 1
    if (String(Number(part) + 1).padStart(width, '0') !== right[i]) return
    fields.push({ literal, width, start: Number(part) - index })
    literal = ''
  }
  const matches = (row, i) => {
    let at = 0
    for (const field of fields) {
      if (field.start + i < 0 || !row.startsWith(field.literal, at)) return false
      at += field.literal.length
      const digits = String(field.start + i).padStart(field.width, '0')
      if (!row.startsWith(digits, at)) return false
      at += digits.length
    }
    return at + literal.length === row.length && row.startsWith(literal, at)
  }
  // This is a description of the same literals and counters used above.
  // JSON quoting keeps field boundaries visible even inside a shell log.
  const describe = (variable, base) => {
    const terms = []
    for (const field of fields) {
      if (field.literal) terms.push(JSON.stringify(field.literal))
      const delta = field.start - base
      const n = variable + (delta ? (delta > 0 ? '+' : '') + delta : '')
      terms.push(field.width > 1 ? 'zeroPad(' + n + ',' + field.width + ')' : delta ? '(' + n + ')' : n)
    }
    if (literal) terms.push(JSON.stringify(literal))
    return terms.join(' + ')
  }
  return { example: a, matches, describe }
}

// Each exception can spoil at most one disjoint pair. If a trailing unpaired
// record leaves a tie, decline the candidate and use the normal preview.
function dominant(lines, positions) {
  let candidate, votes = 0
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const index = positions?.[i] ?? i
    const next = positions?.[i + 1] ?? i + 1
    if (next !== index + 1) continue
    if (!votes) {
      candidate = series(lines[i], lines[i + 1], index)
      if (candidate) votes++
    } else {
      votes += candidate.matches(lines[i], index) && candidate.matches(lines[i + 1], next) ? 1 : -1
    }
  }
  return votes ? candidate : undefined
}

// Count only unambiguous key=value records. The complete cohort must have
// identical keys, each exactly once. Limit cardinality and display cost so
// unique identifiers, unstructured prose and quoted values never add noise.
function fieldTotals(rows, scope = '') {
  const fields = new Map()
  for (const [index, row] of rows.entries()) {
    if (!row || row.length > 512) return ''
    const words = row.split(/[ \t]+/)
    if (words.length > 8) return ''
    const seen = new Set()
    for (const word of words) {
      const pair = /^([A-Za-z_][\w.-]{0,23})=([\w.-]{1,24})$/.exec(word)
      if (!pair || seen.has(pair[1])) return ''
      const [, key, val] = pair
      seen.add(key)
      if (!fields.has(key)) {
        if (index) return ''
        fields.set(key, new Map())
      }
      const values = fields.get(key)
      if (values.size <= 6) values.set(val, (values.get(val) ?? 0) + 1)
    }
    if (seen.size !== fields.size) return ''
  }
  let text = ''
  for (const [name, values] of fields) {
    if (values.size < 2 || values.size > 6) continue
    const item = ' ' + scope + name + ' counts ' + [...values].map(([v, n]) => v + '=' + n).join(' ') + '.'
    if (text.length + item.length <= 144) text += item
  }
  return text
}

// The caller has already verified the original whole file and its rendering.
// Keep every exception, even repeated ones, in source order, or decline.
export function logEvidence(rows, available, numbered, diagnostic, unit = 'lines') {
  if (rows.length < 32 || rows.length > 80000 || available < 160) return
  let lines = rows
  if (numbered) {
    const separator = rows[0].startsWith('1\t') ? '\t' : ': '
    lines = []
    for (const [i, row] of rows.entries()) {
      const label = (i + 1) + separator
      if (!row.startsWith(label)) return
      lines.push(row.slice(label.length))
    }
  }
  const first = level.exec(lines[0])
  if (!first) return
  const rule = dominant(lines)
  if (!rule || diagnostic(rule.example)) return
  const example = level.exec(rule.example)
  const category = example?.[2] ?? example?.[3]
  if (!['TRACE', 'DEBUG', 'INFO'].includes(category)) return
  const counts = new Map()
  const shown = []
  let regular = 0
  let bytes = 0
  for (const [i, line] of lines.entries()) {
    const tag = level.exec(line)
    const key = tag?.[2] ?? tag?.[3]
    if (!levels.has(key) || !!tag[1] !== !!first[1] || !!tag[2] !== !!first[2] ||
        /[\r\n\0\u2028\u2029]/u.test(line)) return
    counts.set(key, (counts.get(key) ?? 0) + 1)
    if (rule.matches(line, i) && !diagnostic(line)) {
      regular++
      if (regular > 1 && i < lines.length - 1) continue
    }
    const visible = numbered ? rows[i] : (i + 1) + ': ' + line
    shown.push(visible)
    bytes += Buffer.byteLength(visible) + 1
    if (bytes > available) return
  }
  if (regular <= lines.length * 0.75) return
  const totals = [...counts].map(([level, count]) => level + '=' + count).join(' ')
  const start = '[InFocus: ' + rows.length + ' ' + unit + ' checked. All level counts ' + totals + '.'
  const end = ' All exceptions shown. ' + (lines.length - shown.length) + ' ' + category +
    ' rows omitted. Exact unlisted line L = ' + rule.describe('L', 1) + ']'
  const room = available - bytes - Buffer.byteLength(start + end)
  if (room < 0) return
  let extra = ''
  if (room >= 16 && counts.get(category) > regular && rule.example.includes('=')) {
    const records = []
    for (const line of lines) {
      const tag = level.exec(line)
      if ((tag[2] ?? tag[3]) === category) records.push(line.slice(tag[0].length).replace(/^[ \t]+/, ''))
    }
    extra = fieldTotals(records, category + ' ')
  }
  const note = start + (extra.length <= room ? extra : '') + end
  return [shown[0], note, ...shown.slice(1)].join('\n')
}

// Only collapse records that have one demonstrably variable slot. IDs are
// not reconstructible. State that explicitly and keep the original neighbors
// of every exception so the model can inspect transitions without another read.
const eventRow = /^[A-Za-z][\w.-]{0,31}(?: [A-Za-z_][\w.-]{0,31}=[\w.-]{1,64}){1,8}$/
const eventId = / (?:id|ID|[A-Za-z][\w.-]{0,27}(?:Id|ID|[_.-]id))=([a-fA-F0-9]{6,64})(?= |$)/

function eventShape(line) {
  const match = eventId.exec(line)
  if (!match || !eventRow.test(line)) return
  const end = match.index + match[0].length
  return line.slice(0, end - match[1].length) + '<' + match[1].length + ' hex digits>' + line.slice(end)
}

export function fileEvidence(rows, available, numbered, diagnostic) {
  const regular = logEvidence(rows, available, numbered, diagnostic)
  if (regular || rows.length < 32 || rows.length > 80000 || available < 160) return regular
  // Reject unrelated text cheaply. Fewer than a quarter of rows may differ.
  const labels = numbered ? rows[0].startsWith('1\t') ? '\t' : ': ' : ''
  const lines = []
  let candidate, votes = 0, unknown = 0
  for (const [i, row] of rows.entries()) {
    const label = numbered ? (i + 1) + labels : ''
    if (row.length > 512 || !row.startsWith(label) || /[\r\n\0\u2028\u2029]/u.test(row)) return
    const line = row.slice(label.length)
    lines.push(line)
    const shape = eventShape(line)
    if (!shape) {
      if (++unknown * 4 >= rows.length) return
      continue
    }
    if (!votes) candidate = shape
    votes += candidate === shape ? 1 : -1
  }
  if (!votes || diagnostic(candidate.replaceAll('_', ' ')) ||
      /(?:^|[\W_])(?:ALERT|CRIT|CRITICAL|EMERG|SEVERE)(?:$|[\W_])/i.test(candidate)) return

  const keep = new Set([0, rows.length - 1])
  let exceptions = 0
  for (const [i, line] of lines.entries()) {
    if (eventShape(line) === candidate) continue
    if (++exceptions * 4 >= rows.length) return
    if (i) keep.add(i - 1)
    keep.add(i)
    if (i + 1 < rows.length) keep.add(i + 1)
    if (keep.size * 4 > available) return
  }
  const note = '[InFocus: ' + rows.length + ' lines checked. ' + (rows.length - exceptions) +
    ' match ' + candidate + '. All other lines and neighbors shown. ' +
    (rows.length - keep.size) + ' matching lines omitted, including their IDs.]'
  const shown = [...keep].sort((a, b) => a - b).map(i => numbered ? rows[i] : (i + 1) + ': ' + lines[i])
  const result = [shown[0], note, ...shown.slice(1)].join('\n')
  if (Buffer.byteLength(result) <= available) return result
}

// A command may itself have selected a subset of a file. Counts and positions
// describe only its stdout. Reject mixed line endings and progress overprints.
export function streamLog(lines, available, diagnostic, unit = 'stdout lines') {
  if (lines.length < 32 || !level.test(lines[0])) return
  const trailing = lines.at(-1) === ''
  const crlf = lines[0].endsWith('\r')
  const rows = trailing ? lines.slice(0, -1) : lines.slice()
  if (crlf) {
    const terminated = trailing ? rows.length : rows.length - 1
    for (let i = 0; i < terminated; i++) {
      if (!rows[i].endsWith('\r')) return
      rows[i] = rows[i].slice(0, -1)
    }
  }
  const summary = logEvidence(rows, available, false, diagnostic, unit)
  if (!summary) return
  const body = summary + (trailing ? '\n' : '')
  const output = crlf ? body.replaceAll('\n', '\r\n') : body
  if (Buffer.byteLength(output) <= available) return output
}

// A single program can print logs, separators and command records together.
// Only replace complete runs of leveled lines. Positions in each proof refer
// to that run, never a file or a different command. Preserve every other row.
export function mixedEvidence(lines, available, diagnostic) {
  const output = []
  let changed = false
  for (let i = 0; i < lines.length;) {
    if (!level.test(lines[i])) {
      output.push(lines[i++])
      continue
    }
    const start = i++
    while (i < lines.length && level.test(lines[i])) i++
    const terminated = i < lines.length
    if (!start && i === lines.length - Number(lines.at(-1) === '')) return
    if (i - start >= 32) {
      const part = lines.slice(start, i)
      if (terminated) part.push('')
      const scope = 'stdout lines (range ' + (start + 1) + '-' + i + ', labels and L relative to this range)'
      const proof = streamLog(part, available, diagnostic, scope)
      if (proof) {
        // The outer join restores the original LF, including after a CR.
        output.push(terminated ? proof.slice(0, -1) : proof)
        changed = true
        continue
      }
    }
    for (let j = start; j < i; j++) output.push(lines[j])
  }
  if (changed) return checkEvidence(output, diagnostic) ?? output.join('\n')
}

// A passing record can contain an important variation with no warning
// keyword. Validate IDs independently of the body. A skip or annotation
// stays visible, and an ok row count never stands in for a process status.
export function checkEvidence(lines, diagnostic) {
  const records = [], positions = [], ids = []
  let kind, ordered = true
  for (const [i, row] of lines.entries()) {
    const match = /^[ \t]*(ok|PASS|✓)[ \t]+/.exec(row)
    if (!match) continue
    kind ??= match[1]
    if (match[1] !== kind || /[\r\0\u2028\u2029]/.test(row.replace(/\r$/, ''))) return
    const id = kind === 'ok' ? Number(/^[ \t]*ok +([1-9]\d{0,14}) +- /.exec(row)?.[1]) : records.length + 1
    if (!Number.isSafeInteger(id)) return
    if (ids.length && id !== ids.at(-1) + 1) ordered = false
    ids.push(id)
    records.push(row.endsWith('\r') ? row.slice(0, -1) : row)
    positions.push(i)
  }
  if (records.length < 12) return
  const rule = dominant(records, ids)
  if (!rule || diagnostic(rule.example)) return
  const eligible = records.map((row, i) => rule.matches(row, ids[i]) && !diagnostic(row))
  const regular = eligible.filter(Boolean).length
  if (regular <= records.length * 0.75) return
  // Consecutive explicit IDs locate each exception without making the
  // reader add up dozens of partial group sizes. Keep both outer anchors.
  if (kind === 'ok' && ordered && regular < records.length &&
      positions.at(-1) - positions[0] === records.length - 1) {
    const cr = lines[positions[0]].endsWith('\r')
    if (positions.every(i => i === lines.length - 1 || lines[i].endsWith('\r') === cr)) {
      const extra = fieldTotals(records.map(row => row.replace(/^[ \t]*ok +\d+ +- /, '')))
      const note = '[InFocus: stdout has ' + records.length + ' ok rows (IDs ' + ids[0] + '-' + ids.at(-1) + ').' +
        extra + ' ' + regular + ' regular rows. All ' + (records.length - regular) +
        ' exceptions shown verbatim. Exact unlisted row for ID N = ' + rule.describe('N', 0) + ']' + (cr ? '\r' : '')
      const kept = lines.slice(0, positions[0] + 1)
      kept.push(note)
      for (let i = 1; i < records.length - 1; i++) if (!eligible[i]) kept.push(lines[positions[i]])
      return kept.concat(lines.slice(positions.at(-1))).join('\n')
    }
  }
  const result = []
  let cursor = 0
  for (let i = 0; i < records.length;) {
    const start = i++
    if (!eligible[start]) continue
    const crlf = lines[positions[start]].endsWith('\r')
    while (eligible[i] && ids[i] === ids[i - 1] + 1 && positions[i] === positions[i - 1] + 1 &&
      (positions[i] === lines.length - 1 || lines[positions[i]].endsWith('\r') === crlf)) i++
    const count = i - start
    if (count < 12) continue
    // Keep both sides of every jump, repeated ID and interleaved message.
    let note = '[InFocus: ' + (count - 2) + ' ' + kind + ' rows omitted (' + count + ' rows in group)'
    if (!cursor) {
      const range = kind === 'ok' ? (ordered ? ' (IDs ' + ids[0] + '-' + ids.at(-1) + ')' : ' (IDs not consecutive)') : ''
      const key = kind === 'ok' ? 'ID N' : kind + ' index N (1-based)'
      note += '. stdout has ' + records.length + ' ' + kind + ' rows' + range +
        '. Omitted row for ' + key + ' = ' + rule.describe('N', 0)
    }
    while (cursor <= positions[start]) result.push(lines[cursor++])
    result.push(note + (crlf ? ']\r' : ']'))
    cursor = positions[i - 1]
  }
  if (!cursor) return
  while (cursor < lines.length) result.push(lines[cursor++])
  return result.join('\n')
}

// The flat Node spec reporter has an independent result count. A check mark
// alone is ambiguous. Require the entire block, including its original footer.
export function nodeTestEvidence(lines) {
  const end = lines.length - Number(lines.at(-1) === '')
  const at = end - 8
  if (at < 12 || !lines[at].startsWith('ℹ tests ')) return
  const footer = lines.slice(at, end).map(line => line.replace(/\r$/, ''))
  const count = Number(/^ℹ tests ([1-9]\d{1,4})$/.exec(footer[0])?.[1])
  if (!count || count < 12 || count > at || footer[1] !== 'ℹ suites 0' || footer[2] !== 'ℹ pass ' + count ||
      !['fail', 'cancelled', 'skipped', 'todo'].every((name, i) => footer[i + 3] === 'ℹ ' + name + ' 0') ||
      !/^ℹ duration_ms \d+(?:\.\d+)?$/.test(footer[7])) return
  const start = at - count
  const header = lines.slice(0, start)
  if (!header.every(line => /^(?:> [^\r\n]*)?\r?$/.test(line))) return
  const kept = []
  for (let i = start; i < at; i++) {
    const row = lines[i]
    if (row.length > 2048 || !/^✔ [^\x00-\x1f\x7f\u2028\u2029]+ \(\d+(?:\.\d+)?ms\)\r?$/.test(row) ||
        /\bnot ok\b|#\s*(?:skip|todo)\b/i.test(row)) return
    // Test names can describe failures. Keep explicit markers and assertions
    // without treating every mention of a failure in a title as a new error.
    if (i === start || i === at - 1 || /\b(?:WARN(?:ING)?|ERROR|FAIL(?:ED)?|FATAL|ERR)\b/.test(row) ||
        /\b(?:skip|todo|notice|assert)\b|\b(?:expected|actual|received|error|warning)\s*[:=]/i.test(row)) kept.push(row)
  }
  const omitted = count - kept.length
  if (omitted < 10) return
  const note = '[InFocus: ' + omitted + ' passing test names omitted. Full Node totals below.]'
  return [...header, kept[0], note, ...kept.slice(1), ...lines.slice(at)].join('\n')
}

// Group only adjacent identical hits in the same file. Keep every position,
// including holes, and reject a capped, clipped or re-rendered host page.
export function groupedMatches({ matches, incomplete }, text, includeOriginal = false, minimum = 4) {
  if (incomplete !== undefined || !Array.isArray(matches) || matches.length < minimum || matches.length > 8192) return
  const header = 'Found ' + matches.length + ' matches\n\n'
  if (!text.startsWith(header)) return
  const sections = []
  const originals = []
  let offset = 0
  for (const [path, group] of Map.groupBy(matches, hit => hit.path)) {
    if (typeof path !== 'string' || !path || /[\r\n\0]/.test(path)) return
    const full = [path], rows = [path]
    let last = 0
    for (let i = 0; i < group.length;) {
      const { line } = group[i]
      if (typeof line !== 'string' || /[\r\n\0]|\(line truncated\)$/.test(line)) return
      const numbers = []
      do {
        const hit = group[i++]
        if (hit !== matches[offset++] || Object.keys(hit).length !== 3) return
        const n = hit.lineNumber
        if (!Number.isSafeInteger(n) || n <= last) return
        full.push('Line ' + n + ': ' + line)
        numbers.push(last = n)
      } while (i < group.length && group[i].line === line)
      if (numbers.length < 3) rows.push(...full.slice(-numbers.length))
      else {
        const positions = last - numbers[0] + 1 === numbers.length ? numbers[0] + '-' + last : numbers.join(',')
        rows.push('Lines ' + positions + ' (' + numbers.length + ' identical matches): ' + line)
      }
    }
    originals.push(full.join('\n'))
    sections.push(rows.join('\n'))
  }
  if (text !== header + originals.join('\n\n')) return
  const result = header + sections.join('\n\n')
  if (result.length + 96 < text.length) return result
  if (includeOriginal) return text
}
