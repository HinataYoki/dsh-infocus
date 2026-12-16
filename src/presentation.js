import { clean } from './plain.js'
import { checkEvidence, fileEvidence, groupedMatches, logEvidence, mixedEvidence, nodeTestEvidence, streamLog, uncertain } from './evidence.js'
import { truncated } from './complete.js'

const budget = 4096
const baseDetail = /^\s*(?:not ok\b|[✖×❌]|(?:expected|received|actual|cause|location)\s*[:=]|traceback\b)|\bpanicked at\b/i
const failure = /\b(?:error\w*|fatal|failed|failures?|exception|panic|err|fail)\b|(?:Error|Exception)\b|错误|失败/i
const warning = /\bwarn(?:ings?)?\b|警告/i
const zeroCounts = /\b(?:0|no)\s+(?:errors?|failed|failures?|warnings?)\b|\b(?:errors?|failed|failures?|warnings?)\s*[:=]\s*0\b|(?<!\d)0\s*个?\s*(?:错误|失败|警告)/gi
const statusLine = /\b(?:tests|suites|cases|passed|failed|failures?|skipped|cancelled|todo)\s*[:=]?\s*\d+\b|^(?:#|ℹ)\s*(?:pass|fail)\s+\d+\b|\b\d+\s+(?:tests?|passed|failed|skipped)\b|\bbuild (?:succeeded|completed|finished)\b/i
const interruption = /\b(?:denied|unauthorized|forbidden|eacces|eperm|not permitted|incomplete|truncated|timed out|timeout|cancelled|canceled|aborted|interrupted|killed|skipped)\b|权限|拒绝|不完整|截断|超时|取消|跳过/i
const failureDetail = /^\s*(?:not ok\b|[✖×❌]|(?:expected|received|actual|cause|location|left|right|assertion)\s*[:=]|traceback\b|E\s{2,}\S|--- FAIL:)|\bpanicked at\b/i

export function prefix(text, bytes) {
  const buffer = Buffer.from(text)
  if (buffer.length <= bytes) return text
  let end = bytes - Buffer.byteLength('…')
  while ((buffer[end] & 0xc0) === 0x80) end--
  return `${buffer.toString('utf8', 0, end)}…`
}

export function* spread(items) {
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

const baseAnchor = /^\s*(?:#{1,6}\s|\[[^\]]+\]\s*$|(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|enum|def|fn|struct)\s|export\s+(?:const|let|var)\s)/
export const anchor = /^\s*(?:#{1,6}\s|\[[^\]]+\]\s*$|(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|enum|def|fn|func|struct)\s|export\s+(?:const|let|var)\s)/

export function renderedRead(value, text) {
  const head = `<path>${value.path}</path>\n<type>file</type>\n<content>\n`
  if (!text.startsWith(head) || !value.lines?.length) return
  const rows = value.lines.map(line => `${line.number}: ${line.text}`)
  const body = rows.join('\n')
  if (!text.startsWith(body, head.length)) return
  const tail = text.slice(head.length + body.length)
  const available = budget - Buffer.byteLength(head) - Buffer.byteLength(tail)
  if (available < 384) return
  return { head, body, tail, rows, available }
}

function whole(value) {
  return !uncertain(value) && value.offset === 1 && value.totalLines === value.lines.length &&
    value.lines.every((line, i) => line.number === i + 1 && typeof line.text === 'string' && !line.truncated && !truncated(line))
}

// The shared layer needs the body as well as the host page to verify PTC
// echoes. Only accept an unchanged whole-file rendering, including its footer.
export function verifiedRead(args, value, text, local = false) {
  if (args?.offset !== undefined || args?.limit !== undefined) return
  return completePage(value, text, local)
}

export function completePage(value, text, local = false) {
  if (!Array.isArray(value.lines) || value.lines.length > 80000 || Object.keys(value).length !== 4 || value.lines.some(l => Object.keys(l).length !== 2) ||
      typeof value.path !== 'string' || !value.path || /[\r\n\0]/.test(value.path) || !whole(value)) return
  const page = renderedRead(value, text)
  if (!page || page.tail !== '\n\n(End of file - total ' + value.totalLines + ' lines)\n</content>') return
  const detail = (local ? fileEvidence : logEvidence)(page.rows, page.available, true, classify)
  if (!detail || detail.length + 96 >= page.body.length) return { body: page.body }
  return { body: page.body, detail, text: page.head + detail + page.tail }
}

function readPage(args, value, text, enhanced, local) {
  const page = renderedRead(value, text)
  if (!page) return text
  const { head, body, tail, rows, available } = page
  if (args?.offset !== undefined || args?.limit !== undefined || rows.length === 1) {
    const sample = prefix(body, available - 80)
    const end = sample.lastIndexOf('\n')
    const kept = end > 0 ? sample.slice(0, end) : sample
    const next = end > 0 ? value.lines[kept.split('\n').length]?.number : value.lines[0].number
    if (next === undefined) return text
    const resume = end > 0 ? `offset=${next}` : `offset=${next}, limit=1`
    return `${head}${kept}\n[InFocus: content omitted, resume with ${resume}]${tail}`
  }
  if (enhanced && whole(value)) {
    const summary = (local ? fileEvidence : logEvidence)(rows, available, true, classify)
    if (summary) return head + summary + tail
  }
  const last = rows.length - 1
  const pattern = enhanced ? anchor : baseAnchor
  const anchors = [...rows.keys()].filter(index => pattern.test(value.lines[index].text))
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

// Locate evidence in the host-approved text before cutting a long line. A
// ripgrep expression isn't necessarily a JS regexp, so only look for it literally.
export function grepExcerpt(text, pattern, diagnostic = classify(text)) {
  if (Buffer.byteLength(text) <= 512) return text
  const hit = typeof pattern === 'string' && pattern ? text.indexOf(pattern) : -1
  if (hit < 0) return prefix(diagnostic ? diagnosticFragment(text, diagnostic) : text, 512)
  if (!diagnostic) return prefix(around(text, hit), 512)
  const position = diagnostic.exec(diagnosticSignal(text))?.index
  if (position === undefined) return prefix(around(text, hit), 512)
  const left = Math.min(hit, position)
  const right = Math.max(hit, position)
  if (Buffer.byteLength(text.slice(left, right)) < 256) return prefix(around(text, left), 512)
  return [left, right].map(index => prefix(around(text, index), 248)).join(' … ')
}

function grepRows(matches, body, pattern, enhanced) {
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
      const suffix = line.endsWith(truncated) ? truncated : ''
      if (!enhanced) {
        const excerpt = prefix(line, 512)
        const rendered = excerpt === line ? line : excerpt + ' [InFocus: rest omitted]' + suffix
        const plain = clean(rendered).trim()
        const signal = diagnosticSignal(plain)
        rows.push({ path, line: rendered, first: position === 0, evidence:
          failure.test(signal) || warning.test(signal) || baseDetail.test(plain) ||
          interruption.test(plain) || statusLine.test(plain) })
        continue
      }
      const label = `Line ${match.lineNumber}: `
      const visible = line.slice(label.length, line.length - suffix.length)
      const diagnostic = classify(visible)
      const excerpt = grepExcerpt(visible, pattern, diagnostic)
      const rendered = excerpt === visible ? line : `${label}${excerpt} [InFocus: rest omitted]${suffix}`
      rows.push({
        path,
        line: rendered,
        first: position === 0,
        evidence: diagnostic,
      })
    }
  }
  return rows
}

function searchPage(name, args, value, text, enhanced) {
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
    rows = grepRows(value.matches.slice(0, Number(header[1])), content, args?.pattern, enhanced)
    if (!rows) return text
  } else {
    if (!Array.isArray(value.paths)) return text
    const paths = new Set(value.paths)
    rows = content.split('\n').map(path => ({ path }))
    if (rows.some(row => !paths.has(row.path))) return text
  }
  return sampleSearch(rows, grep, head, tail, text)
}

// A full inspection of grep.matches bypasses the host's rendered search page.
// Share its display budget without changing the array available to the program.
export function matchPreview(hits, pattern, fallback, includePath = true) {
  // A broad alternative can crowd out every occurrence of a rarer term.
  // Only count plain literals, never execute a search expression as JS.
  const rare = new Map()
  if (typeof pattern === 'string' && /^\^?[\p{L}\p{N}_ -]{1,64}(?:\|\^?[\p{L}\p{N}_ -]{1,64}){1,15}$/u.test(pattern)) {
    for (const term of new Set(pattern.split('|').map(s => s.replace(/^\^/, '')))) {
      const found = []
      for (const [i, hit] of hits.entries()) {
        if (hit.line.includes(term)) found.push(i)
        if (found.length > 8) break
      }
      if (found.length <= 8) for (const i of found) rare.set(i, term)
    }
  }
  let group = 0
  const rows = hits.map(({ path, lineNumber, line }, i) => {
    const first = !i || hits[i-1].path !== path
    if (first) group++
    const diagnostic = classify(line)
    return {
      path: includePath ? path : '', first, group, evidence: diagnostic || rare.has(i),
      line: lineNumber + ': ' + grepExcerpt(line, rare.get(i) ?? pattern, diagnostic),
    }
  })
  return sampleSearch(rows, true, '', '', fallback)
}

function sampleSearch(rows, grep, head, tail, text) {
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
      const { path, line, group = path } = rows[index]
      const cost = (groups.has(group) ? 0 : Buffer.byteLength(path) + 2) + (grep ? Buffer.byteLength(line) + 1 : 0)
      if (cost > remaining) continue
      remaining -= cost
      if (grep) groups.add(group)
      chosen.add(index)
    }
  }
  const sample = []
  let previous
  for (const index of [...chosen].sort((left, right) => left - right)) {
    const { path, line } = rows[index]
    if (!grep || (path && previous !== path)) sample.push(grep && previous !== undefined ? `\n${path}` : path)
    if (grep) sample.push(line)
    previous = path
  }
  return `${head}${sample.join('\n')}\n[InFocus: content omitted, showing ${chosen.size} of ${rows.length} rendered ${grep ? 'matches' : 'paths'}]${tail}`
}

function diagnosticSignal(plain) {
  return plain.replace(zeroCounts, count => ' '.repeat(count.length))
}

const priorities = [failure, interruption, failureDetail, warning, statusLine, /^\s*NOTICE\b/i]

export function classify(line) {
  const signal = diagnosticSignal(clean(line))
  return priorities.find(pattern => pattern.test(signal))
}

function around(line, position) {
  return position <= 48 ? line : `…${line.slice(position - 48).replace(/^[\uDC00-\uDFFF]/, '')}`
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
  return around(line, position)
}

// A successful final PowerShell statement can mask an earlier native
// program launch failure. Match only explicit PowerShell diagnostics.
const launchFailure = /^[ \t]*(?:ResourceUnavailable:[ \t]+Program[ \t]+['"][^\r\n]{1,512}['"][ \t]+failed to run:|(?:\+[ \t]*)?FullyQualifiedErrorId[ \t]*:[ \t]*(?:NativeCommandFailed|CommandNotFoundException)\b)/im
const testMarkers = [
  launchFailure,
  /^\s*(?:not ok\b|[✖×❌]|--- FAIL:|FAILED\s|FAIL\s)/i,
  /^\s*(?:location|file)\s*[:=]|(?:^|\s|\()[^\s()]+:\d+(?::\d+)?\)?\s*$|File ".+", line \d+/i,
  /^\s*(?:expected|left)\s*[:=]/i,
  /^\s*(?:actual|received|right)\s*[:=]/i,
  /^\s*(?:[+]\s+|E\s{2,})\S/,
  /^\s*-\s+\S/,
  /^\s*(?:#|ℹ)?\s*(?:fail|failed|failures?)\s*[:=]?\s*\d+/i,
]

export function shellSample(text, available, enhanced = true, file) {
  if (Buffer.byteLength(text) <= available) return text
  const lines = text.split('\n')
  const { kind, prioritize } = file ?? {}
  const groups = new Map(priorities.map(pattern => [pattern, new Map()]))
  if (prioritize) groups.set(prioritize, new Map())
  const markers = file?.test ? new Map(testMarkers.map(pattern => [pattern, undefined])) : undefined
  const repeated = []
  for (const [index, line] of lines.entries()) {
    const source = kind === 'numbered file' ? line.replace(/^\d+(?:: |\t)/, '') : line
    if (markers) {
      const plain = clean(source)
      for (const [pattern, first] of markers) if (first === undefined && pattern.test(plain)) markers.set(pattern, index)
    }
    const diagnostic = enhanced ? classify(source) : [failure, warning].find(p => p.test(diagnosticSignal(clean(line))))
    if (!diagnostic && !prioritize?.(line)) continue
    const group = groups.get(diagnostic ?? prioritize)
    // A file can contain separate events with identical text. Prioritize
    // distinct evidence first, then its other occurrences before context.
    if (file && group.has(source)) repeated.push(index)
    else group.set(source, index)
  }
  // Reserve space for at least one example per class, including the test
  // summary and assertion details, before spending it on repetitive errors.
  const buckets = [...groups.values()].map(group => enhanced ? [...spread([...group.values()])] : [...group.values()])
  const diagnostics = buckets.flat()
  for (const index of spread(repeated)) diagnostics.push(index)
  const last = lines.length - 1
  const candidates = [...(markers?.values() ?? []), ...buckets.map(group => group[0]), last, last - 1, 0, ...diagnostics]
  for (const index of diagnostics) candidates.push(index - 1, index + 1)
  for (const index of lines.keys()) candidates.push(last - index, index)
  const selected = new Map()
  const seen = new Set()
  const gap = kind ? '[InFocus: lines of ' + kind + ' omitted]' : '[InFocus: lines omitted]'
  let remaining = available - gap.length - 1
  for (const index of candidates) {
    const line = lines[index]
    // Equal source lines (including braces and blank lines) are distinct.
    const key = file ? index : line
    if (line === undefined || (!file && !line) || seen.has(key)) continue
    seen.add(key)
    const newGaps = 1 - Number(selected.has(index - 1)) - Number(selected.has(index + 1))
    const space = remaining - newGaps * (gap.length + 1) - 1
    if (space < 64 && Buffer.byteLength(line) > space) continue
    let excerpt = line
    const limit = markers ? Math.min(space, Math.max(128, Math.floor(available / 7)))
      : enhanced ? Math.min(space, Math.max(512, Math.floor(available / 4))) : space
    if (Buffer.byteLength(line) > limit) {
      if (!enhanced) {
        const fragment = diagnosticFragment(line, groups.get(failure).has(line) ? failure : warning)
        excerpt = prefix(fragment, Math.min(space, Math.floor(available / 2)))
      } else {
        const diagnostic = classify(line)
        excerpt = prefix(diagnostic ? diagnosticFragment(line, diagnostic) : line, limit)
      }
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

// A zero exit does not prove a command completed in the foreground. Preserve
// uncertainty and retrieval information when the host could not return it all.
export function commandIssue(value, { test = false } = {}) {
  if (value.kind === 'background' || value.kind === 'promoted') {
    return 'Still running' + (value.jobId ? ' (job ' + value.jobId + ')' : '') + '.'
  }
  if (value.kind !== undefined && value.kind !== 'foreground') return 'Unknown execution state.'
  if (value.sandbox?.denied) return 'Sandbox denied access.'
  if (value.timedOut) return 'Timed out.'
  if (value.aborted || value.cancelled || value.canceled) return 'Cancelled.'
  if (value.stopped !== undefined) return 'Stopped: ' + value.stopped
  if (value.error || value.failure || value.status === 'failed') return 'Execution failed.'
  if (value.status !== undefined && !['completed', 'passed', 'succeeded', 'success'].includes(value.status)) {
    return 'Unconfirmed command status.'
  }
  const streams = ['stdout', 'stderr'].filter(k => value[k] &&
    (uncertain(value[k]) || value[k].spillPath !== undefined))
  if (streams.length) return streams.map(k => k + ' incomplete' + (value[k].spillPath ? ' (full output: ' + value[k].spillPath + ')' : '')).join('\n')
  if (value.outputTruncated || value.truncated || value.incomplete !== undefined) return 'Incomplete output.'
  if (!Number.isSafeInteger(value.exitCode) && !value.signal) return 'No final exit code.'
  if (test && value.exitCode === 0 && typeof value.stderr?.text === 'string' && value.stderr.text &&
      launchFailure.test(clean(value.stderr.text))) {
    return 'PowerShell reported a program launch failure. Shell exit 0 does not confirm the test ran.'
  }
}

function completeSuccess(value) {
  const { stdout, stderr } = value
  return value.exitCode === 0 && !value.signal && !commandIssue(value) &&
    typeof stdout?.text === 'string' && stdout.text.length >= 512 &&
    stdout.text.length <= 8 * 1024 * 1024 && stderr?.text === ''
}

const keepCommandLine = line => classify(line) || /\b(?:skip|todo|assert|notice|not ok)\b/i.test(line)

// Only fold a successful, complete stream. Passing records are counted by
// contiguous group. Never use these counts to infer the outcome of a command.
export function foldedStream(value, available = budget, local = false) {
  if (!completeSuccess(value)) return
  const { stdout } = value
  const lines = stdout.text.split('\n', 80001)
  if (lines.length > 80000) return
  // No downstream sampler may cut a proof away from the very exceptions,
  // footer or counts it describes. Fall back to the original output instead.
  const fits = text => text && text.length + 96 < stdout.text.length && Buffer.byteLength(text) <= available
  const node = nodeTestEvidence(lines)
  if (fits(node)) return node
  const log = streamLog(lines, available, keepCommandLine)
  if (fits(log)) return log
  if (local && value.kind === 'foreground' && value.signal === null && value.timedOut === false &&
      value.aborted === false && !value.sandbox?.runnerFailed &&
      stdout.truncated === false && value.stderr.truncated === false) {
    const mixed = mixedEvidence(lines, available, keepCommandLine)
    if (fits(mixed)) return mixed
  }
  const checks = checkEvidence(lines, keepCommandLine)
  if (fits(checks)) return checks
  const out = []
  for (let i = 0; i < lines.length;) {
    const start = i++
    if (/^\s*(?:progress|loading|processing)\b/i.test(lines[start]) && !keepCommandLine(lines[start])) {
      while (i < lines.length && lines[i] === lines[start]) i++
    }
    const count = i - start
    if (count >= 12) {
      out.push(lines[start], '[InFocus: ' + (count - 2) + ' repeated lines omitted (' + count + ' rows in group)]', lines[i - 1])
    } else out.push(...lines.slice(start, i))
  }
  const folded = out.join('\n')
  if (fits(folded)) return folded
}

function shell(value, text, enhanced, local) {
  const stdout = value.stdout?.text
  const stderr = value.stderr?.text
  if (typeof stdout !== 'string' || typeof stderr !== 'string' || !text.startsWith(stdout)) return text
  const split = stderr ? text.lastIndexOf(`[stderr]\n${stderr}`) : stdout.length
  if (split < stdout.length) return text
  const start = stderr ? split + '[stderr]\n'.length : split
  const between = text.slice(stdout.length, start)
  let tail = text.slice(start + stderr.length)
  if (value.exitCode === 0 && !value.signal && !commandIssue(value) && !tail.includes('[exit code: 0]')) tail += '\n[exit code: 0]'
  if (enhanced) {
    const folded = foldedStream(value, budget, local)
    if (folded && Buffer.byteLength(folded + between + tail) <= budget) return folded + between + tail
  }
  const available = budget - Buffer.byteLength(between) - Buffer.byteLength(tail) - 48
  if (available < 256) return text
  const outBytes = Buffer.byteLength(stdout)
  const errBytes = Buffer.byteLength(stderr)
  const outBudget = Math.max(available - errBytes, Math.min(outBytes, Math.floor(available / 2)))
  const out = shellSample(stdout, outBudget, enhanced)
  const err = shellSample(stderr, available - outBudget, enhanced)
  const divider = stdout.endsWith('\n') && !out.endsWith('\n') ? '\n' : ''
  const ending = stderr.endsWith('\n') && !err.endsWith('\n') ? '\n' : ''
  return `[InFocus: output omitted, excerpts follow]\n${out}${divider}${between}${err}${ending}${tail}`
}

// Fold exact consecutive stdout lines only. Leave stderr, failed commands,
// spill references and partial lines untouched.
function foldSuccess(value, text) {
  const out = value.stdout?.text
  if (!completeSuccess(value) || !text.startsWith(out) || out.length > 4096) return text
  const lines = out.split('\n')
  const rows = []
  for (let i = 0; i < lines.length;) {
    const line = lines[i++]
    let n = 1
    while (i < lines.length - 1 && lines[i] === line) { i++; n++ }
    if (n >= 4 && line.trim() && !keepCommandLine(line)) rows.push(line, '[InFocus: ' + (n-1) + ' identical lines omitted]')
    else for (let j = 0; j < n; j++) rows.push(line)
  }
  const folded = rows.join('\n')
  return folded.length + 80 < out.length ? folded + text.slice(out.length) : text
}

// A foreground success normally renders only stdout (or the empty placeholder).
// Supply the missing process status only for that exact host rendering. This is
// not a test verdict. Explicit stdout projections and program values stay raw.
function foregroundStatus(value, original, text) {
  const { stdout, stderr } = value
  if (value.kind !== 'foreground' || value.exitCode !== 0 || value.signal !== null ||
      value.timedOut !== false || value.aborted !== false || value.sandbox?.runnerFailed ||
      stdout?.truncated !== false || typeof stdout.text !== 'string' ||
      stderr?.truncated !== false || stderr.text !== '' || commandIssue(value) ||
      original !== (stdout.text || '(no output)')) return text
  const status = (text.endsWith('\n') ? '' : '\n') + '[exit code: 0]'
  return Buffer.byteLength(text + status) <= budget ? text + status : text
}

// A native tool result may be the model's only view of the resource. No
// general sampling, byte cap or new commands on this path.
export function evidenceText(name, args, value, text, includeMatches = false) {
  if (uncertain(value)) return
  if (name === 'read') return verifiedRead(args, value, text)?.text
  if (name === 'grep') return groupedMatches(value, text, includeMatches)
  if ((name === 'pwsh' || name === 'bash' || name === 'command') && value.kind === 'foreground' && text === value.stdout?.text) {
    return foldedStream(value)
  }
}

export function compactBlocks(name, args, value, blocks, enhanced = true, local = true) {
  if (!value || value.error || blocks?.length !== 1 || blocks[0]?.type !== 'text') return blocks
  const block = blocks[0]
  if (typeof block.text !== 'string') return blocks
  if (enhanced && name === 'grep' && block.text.length >= 512) {
    const grouped = evidenceText(name, args, value, block.text)
    if (grouped && Buffer.byteLength(grouped) <= budget) return [{ ...block, text: grouped }]
  }
  if (Buffer.byteLength(block.text) <= budget) {
    if (!enhanced) return blocks
    const folded = name === 'pwsh' || name === 'bash' ? foldSuccess(value, block.text) : block.text
    const text = local && name === 'pwsh' ? foregroundStatus(value, block.text, folded) : folded
    return text === block.text ? blocks : [{ ...block, text }]
  }
  if (name === 'read' && args?.limit > 0 && args.limit <= 32) return blocks
  let text = block.text
  if (name === 'read') text = readPage(args, value, text, enhanced, local)
  if (name === 'glob' || name === 'grep') text = searchPage(name, args, value, text, enhanced)
  if (name === 'pwsh' || name === 'bash') text = shell(value, text, enhanced, local)
  return text === block.text ? blocks : [{ ...block, text }]
}

// Scope the receipt to the exact verified snapshot. Tests can change files.
export function receipt(value, args = {}) {
  const { status, total, checked, changes, testResult, reused, remaining } = value
  const summary = 'Replacements: ' + total + '. Changed files: ' + changes.length + '.' + (reused ? ' Reused plan.' : '')
  if (status === 'preview') {
    const detail = value.input === undefined ? '' : ' Patch available in .input.'
    return 'Preview only. No files changed. No test run.' + detail + '\nPlanned ' + summary
  }
  const residual = remaining === undefined ? '' : ' Old identifiers remaining there: ' + remaining + '.'
  const verified = 'Text verified in ' + checked + ' candidate files before tests.' + residual
  if (!testResult) return verified + ' No test run.\n' + summary
  const command = args.test ? ' pwsh ' + prefix(JSON.stringify(args.test), 200) : ''
  const outcome = status + ' (exit ' + testResult.exit + ').' + command
  const next = status === 'passed' ? ' Covers this command only.' : ''
  return [verified, summary, outcome + next, testResult.output].filter(Boolean).join('\n')
}

export function renderChange(value, args, verifiedRows) {
  const header = receipt(value, args)
  if (verifiedRows && (value.status === 'verified' || value.status === 'passed') &&
      value.changes.length && value.changes.every((c, i) => verifiedRows[i]?.length === c.numbers.length)) {
    const rows = value.changes.map(({ path, numbers }, i) =>
      [path, ...numbers.map((n, j) => n + ': ' + verifiedRows[i][j])].join('\n'))
    const stage = value.status === 'passed' ? ' before test' : ''
    const full = [header, 'Readback' + stage + ': all changed lines below, other text lines unchanged.', ...rows].join('\n')
    if (Buffer.byteLength(full) <= budget) return full
  }
  if (value.status === 'preview' && value.changes.length &&
      value.changes.every(c => c.before?.length === c.numbers.length)) {
    const rows = value.changes.map(({ path, numbers, before }) =>
      [path, ...numbers.map((n, i) => n + ': ' + before[i])].join('\n'))
    const full = [header, 'Original lines:', ...rows].join('\n')
    if (Buffer.byteLength(full) <= budget) return full
  }
  const paths = value.changes.map(({ path, numbers }) => path + ': ' + numbers.join(', '))
  return prefix([header, ...paths].join('\n'), budget)
}
