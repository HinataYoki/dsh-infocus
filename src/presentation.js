import { clean } from './plain.js'

const budget = 4096
const failure = /\b(?:error\w*|fatal|failed|failures?|exception|panic|err|fail)\b|(?:Error|Exception)\b|错误|失败/i
const warning = /\bwarn(?:ings?)?\b|警告/i
const zeroCounts = /\b(?:0|no)\s+(?:errors?|failed|failures?|warnings?)\b|\b(?:errors?|failed|failures?|warnings?)\s*[:=]\s*0\b|(?<!\d)0\s*个?\s*(?:错误|失败|警告)/gi
const statusLine = /\b(?:tests|suites|cases|passed|failed|failures?|skipped|cancelled|todo)\s*[:=]?\s*\d+\b|^(?:#|ℹ)\s*(?:pass|fail)\s+\d+\b|\b\d+\s+(?:tests?|passed|failed|skipped)\b|\bbuild (?:succeeded|completed|finished)\b/i
const interruption = /\b(?:denied|unauthorized|forbidden|eacces|eperm|not permitted|incomplete|truncated|timed out|timeout|cancelled|canceled|aborted|interrupted|killed|skipped)\b|权限|拒绝|不完整|截断|超时|取消|跳过/i
const failureDetail = /^\s*(?:not ok\b|[✖×❌]|(?:expected|received|actual|cause|location)\s*[:=]|traceback\b)|\bpanicked at\b/i

function prefix(text, bytes) {
  const buffer = Buffer.from(text)
  if (buffer.length <= bytes) return text
  let end = bytes - Buffer.byteLength('…')
  while ((buffer[end] & 0xc0) === 0x80) end--
  return `${buffer.toString('utf8', 0, end)}…`
}

function* spread(items) {
  if (!items.length) return
  yield items[0]
  if (items.length > 1) yield items.at(-1)
  const ranges = [[0, items.length - 1]]
  for (const [left, right] of ranges) {
    if (right - left < 2) continue
    const middle = Math.floor((left + right) / 2)
    yield items[middle]
    ranges.push([left, middle], [middle, right])
  }
}

const anchor = /^\s*(?:#{1,6}\s|\[[^\]]+\]\s*$|(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|enum|def|fn|struct)\s|export\s+(?:const|let|var)\s)/

function readPage(args, value, text) {
  const head = `<path>${value.path}</path>\n<type>file</type>\n<content>\n`
  if (!text.startsWith(head) || !value.lines?.length) return text
  const rows = value.lines.map(line => `${line.number}: ${line.text}`)
  const body = rows.join('\n')
  if (!text.startsWith(body, head.length)) return text
  const tail = text.slice(head.length + body.length)
  const available = budget - Buffer.byteLength(head) - Buffer.byteLength(tail)
  if (available < 384) return text
  if (args?.offset !== undefined || args?.limit !== undefined || rows.length === 1) {
    const sample = prefix(body, available - 80)
    const end = sample.lastIndexOf('\n')
    const kept = end > 0 ? sample.slice(0, end) : sample
    const next = end > 0 ? value.lines[kept.split('\n').length]?.number : value.lines[0].number
    if (next === undefined) return text
    const resume = end > 0 ? `offset=${next}` : `offset=${next}, limit=1`
    return `${head}${kept}\n[InFocus: content omitted, resume with ${resume}]${tail}`
  }
  const last = rows.length - 1
  const anchors = [...rows.keys()].filter(index => anchor.test(value.lines[index].text))
  const windows = new Set([0, last, Math.floor(last / 2)])
  for (const index of spread(anchors)) {
    windows.add(index)
    if (windows.size === 9) break
  }
  const gap = (start, end) => `[InFocus: lines ${value.lines[start].number}-${value.lines[end].number} omitted]`
  const gapCost = Buffer.byteLength(gap(last, last)) + 1
  const selected = new Map()
  let remaining = available
  for (const index of windows) {
    if (remaining < 4) break
    const excerpt = prefix(rows[index], Math.min(480, Math.floor(available / 4)))
    const row = excerpt === rows[index] ? excerpt : `${excerpt} [InFocus: rest omitted]`
    const isolated = index > 0 && !selected.has(index - 1) && !selected.has(index + 1)
    const cost = Buffer.byteLength(row) + 1 + (isolated ? gapCost : 0)
    if (cost > remaining) continue
    remaining -= cost
    selected.set(index, row)
    if (index < last) windows.add(index + 1)
    if (index > 0) windows.add(index - 1)
  }
  const result = []
  let next = 0
  for (const index of [...selected.keys()].sort((left, right) => left - right)) {
    if (index > next) result.push(gap(next, index - 1))
    result.push(selected.get(index))
    next = index + 1
  }
  return `${head}${result.join('\n')}${tail}`
}

function grepRows(matches, body) {
  const truncated = ' (line truncated)'
  const sections = body.split('\n\n')
  const groups = Map.groupBy(matches, match => match.path)
  if (sections.length !== groups.size) return
  const rows = []
  for (const [index, [path, group]] of [...groups].entries()) {
    const [label, ...lines] = sections[index].split('\n')
    if (label !== path || lines.length !== group.length) return
    for (const [position, line] of lines.entries()) {
      const match = group[position]
      const raw = `Line ${match.lineNumber}: ${match.line}`
      if (line !== raw && !(line.endsWith(truncated) && raw.startsWith(line.slice(0, -truncated.length)))) return
      const excerpt = prefix(line, 512)
      const suffix = line.endsWith(truncated) ? truncated : ''
      const rendered = excerpt === line ? line : `${excerpt} [InFocus: rest omitted]${suffix}`
      const plain = clean(rendered).trim()
      const signal = diagnosticSignal(plain)
      rows.push({
        path,
        line: rendered,
        first: position === 0,
        evidence: failure.test(signal) || warning.test(signal) || failureDetail.test(plain) ||
          interruption.test(plain) || statusLine.test(plain),
      })
    }
  }
  return rows
}

function searchPage(name, value, text) {
  const grep = name === 'grep'
  const header = grep ? text.match(/^Found (\d+)(?: of \d+)? match(?:es)?\n\n/) : null
  if (grep && (!header || !Array.isArray(value.matches))) return text
  const head = header?.[0] ?? ''
  let end = text.length
  if (value.incomplete !== undefined) {
    end = text.lastIndexOf('\n\n(Incomplete result:')
    if (value.incomplete) end -= value.incomplete.length + 2
    if (end < head.length || (value.incomplete && !text.startsWith(`\n\n${value.incomplete}`, end))) return text
  }
  if (grep && head.includes(' of ')) {
    end = text.lastIndexOf('\n\n(', end - 1)
    if (end < head.length) return text
  } else if (!grep) {
    const footer = text.indexOf('\n\n')
    if (footer >= 0 && footer < end) end = footer
  }
  const tail = text.slice(end)
  const content = text.slice(head.length, end)
  let rows
  if (grep) {
    rows = grepRows(value.matches.slice(0, Number(header[1])), content)
    if (!rows) return text
  } else {
    if (!Array.isArray(value.paths)) return text
    const paths = new Set(value.paths)
    rows = content.split('\n').map(path => ({ path }))
    if (rows.some(row => !paths.has(row.path))) return text
  }
  let remaining = budget - Buffer.byteLength(head) - Buffer.byteLength(tail) - 96
  if (remaining < 128) return text
  const chosen = new Set()
  const groups = new Set()
  const indices = [...rows.keys()]
  const evidence = indices.filter(index => rows[index].evidence)
  const first = indices.filter(index => rows[index].first)
  for (const candidates of [evidence, first, indices]) {
    for (const index of spread(candidates)) {
      if (remaining < 3) break
      if (chosen.has(index)) continue
      const { path, line } = rows[index]
      const cost = (groups.has(path) ? 0 : Buffer.byteLength(path) + 2) + (grep ? Buffer.byteLength(line) + 1 : 0)
      if (cost > remaining) continue
      remaining -= cost
      if (grep) groups.add(path)
      chosen.add(index)
    }
  }
  const sample = []
  let previous
  for (const index of [...chosen].sort((left, right) => left - right)) {
    const { path, line } = rows[index]
    if (!grep || previous !== path) sample.push(grep && previous !== undefined ? `\n${path}` : path)
    if (grep) sample.push(line)
    previous = path
  }
  return `${head}${sample.join('\n')}\n[InFocus: content omitted, showing ${chosen.size} of ${rows.length} rendered ${grep ? 'matches' : 'paths'}]${tail}`
}

function diagnosticSignal(plain) {
  return plain.replace(zeroCounts, count => ' '.repeat(count.length))
}

function diagnosticFragment(line, pattern) {
  const plain = clean(line)
  const match = pattern.exec(diagnosticSignal(plain))
  if (!match) return line
  let position = match.index
  if (plain !== line) {
    const raw = line.indexOf(match[0], position)
    if (raw >= 0 && clean(line.slice(0, raw)).length === position) position = raw
    else line = plain
  }
  return position <= 48 ? line : `…${line.slice(position - 48).replace(/^[\uDC00-\uDFFF]/, '')}`
}

function shellSample(text, available) {
  if (Buffer.byteLength(text) <= available) return text
  const lines = text.split('\n')
  const errors = new Map()
  const warnings = new Map()
  for (const [index, line] of lines.entries()) {
    const signal = diagnosticSignal(clean(line))
    if (failure.test(signal)) errors.set(line, index)
    else if (warning.test(signal)) warnings.set(line, index)
  }
  const diagnostics = [...errors.values(), ...warnings.values()]
  const last = lines.length - 1
  const candidates = [diagnostics[0], warnings.values().next().value, last, last - 1, 0, ...diagnostics]
  for (const index of diagnostics) candidates.push(index - 1, index + 1)
  for (const index of lines.keys()) candidates.push(last - index, index)
  const selected = new Map()
  const seen = new Set()
  const gap = '[InFocus: lines omitted]'
  let remaining = available - gap.length - 1
  for (const index of candidates) {
    const line = lines[index]
    if (!line || seen.has(line)) continue
    seen.add(line)
    const newGaps = 1 - Number(selected.has(index - 1)) - Number(selected.has(index + 1))
    const space = remaining - newGaps * (gap.length + 1) - 1
    if (space < 64 && Buffer.byteLength(line) > space) continue
    let excerpt = line
    if (Buffer.byteLength(line) > space) {
      const fragment = diagnosticFragment(line, errors.has(line) ? failure : warning)
      excerpt = prefix(fragment, Math.min(space, Math.floor(available / 2)))
    }
    selected.set(index, excerpt)
    remaining = space - Buffer.byteLength(excerpt)
  }
  return renderSample(selected, lines.length, gap)
}

function renderSample(selected, length, gap) {
  const result = []
  let next = 0
  for (const index of [...selected.keys()].sort((left, right) => left - right)) {
    if (index > next) result.push(gap)
    result.push(selected.get(index))
    next = index + 1
  }
  if (next < length) result.push(gap)
  return result.join('\n')
}

function shell(value, text) {
  const stdout = value.stdout?.text
  const stderr = value.stderr?.text
  if (typeof stdout !== 'string' || typeof stderr !== 'string' || !text.startsWith(stdout)) return text
  const split = stderr ? text.lastIndexOf(`[stderr]\n${stderr}`) : stdout.length
  if (split < stdout.length) return text
  const start = stderr ? split + '[stderr]\n'.length : split
  const between = text.slice(stdout.length, start)
  let tail = text.slice(start + stderr.length)
  if (value.exitCode === 0 && !value.signal) tail += '\n[exit code: 0]'
  const available = budget - Buffer.byteLength(between) - Buffer.byteLength(tail) - 48
  if (available < 256) return text
  const outBytes = Buffer.byteLength(stdout)
  const errBytes = Buffer.byteLength(stderr)
  const outBudget = Math.max(available - errBytes, Math.min(outBytes, Math.floor(available / 2)))
  const out = shellSample(stdout, outBudget)
  const err = shellSample(stderr, available - outBudget)
  const divider = stdout.endsWith('\n') && !out.endsWith('\n') ? '\n' : ''
  const ending = stderr.endsWith('\n') && !err.endsWith('\n') ? '\n' : ''
  return `[InFocus: output omitted, excerpts follow]\n${out}${divider}${between}${err}${ending}${tail}`
}

export function compactBlocks(name, args, value, blocks) {
  if (!value || value.error || blocks?.length !== 1 || blocks[0]?.type !== 'text') return blocks
  const block = blocks[0]
  if (typeof block.text !== 'string' || Buffer.byteLength(block.text) <= budget) return blocks
  if (name === 'read' && args?.limit > 0 && args.limit <= 32) return blocks
  let text = block.text
  if (name === 'read') text = readPage(args, value, text)
  if (name === 'glob' || name === 'grep') text = searchPage(name, value, text)
  if (name === 'pwsh' || name === 'bash') text = shell(value, text)
  return text === block.text ? blocks : [{ ...block, text }]
}
