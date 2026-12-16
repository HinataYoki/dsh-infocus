import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

// Inputs are synthetic and deterministic. Neither the prompt nor the check
// script contains the expected output strings. Only the fixture is executed.
const digest = text => createHash('sha256').update(text).digest('hex')
const verify = [
  "const { createHash } = require('node:crypto')",
  "const routes = require('./routes.json')",
  "const hash = createHash('sha256')",
  'let n = 0',
  'for (const [record, zone] of routes) {',
  "  const line = 'ok ' + (++n) + ' - record=' + record + ' zone=' + zone",
  "  console.log(line)",
  "  hash.update(line + '\\n')",
  '}',
  "console.log('digest=' + hash.digest('hex').slice(0, 16))",
  '',
].join('\n')

const command = 'node inspect-routes.cjs'
const shell = { description: 'Check routing records', command }
const names = { ledger: 'worker.log', shards: 'transfer.log' }
export const studies = Object.freeze(['ledger', 'shards', 'checks', 'combined'])

export function evidenceFiles(task, seed = 37) {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 4096 || !studies.includes(task)) throw new RangeError('Unknown evidence trial')
  if (task === 'combined') return { ...evidenceFiles('ledger', seed), ...evidenceFiles('checks', seed) }
  const salt = n => digest(seed + '/' + n)
  if (task === 'checks') {
    const zones = ['east', 'north', 'south']
    const records = Array.from({ length: 240 + seed % 11 }, (_, i) => [seed * 91 + i, 'west'])
    for (const [i, offset] of [42, 118, 182].entries()) {
      records[offset + parseInt(salt(i).slice(0, 2), 16) % 33] = [parseInt(salt(i).slice(2, 7), 16), zones[i]]
    }
    return { 'inspect-routes.cjs': verify, 'routes.json': JSON.stringify(records) + '\n' }
  }
  const rows = Array.from({ length: 360 + seed % 41 }, (_, i) =>
    task === 'ledger' ? 'INFO worker=atlas sequence=' + (5000 + seed + i) + ' state=ready' :
      '[DEBUG] part=' + String(i + 1).padStart(4, '0') + ' ticket=' + (1000 + seed + i) + ' sent')
  if (task === 'ledger') {
    for (const n of [25, 56, 70, 127, 245, 320]) rows[n] = 'WARN worker=atlas reconnect'
    rows[190] = 'WARNING worker=atlas reconnect'
    rows[151 + seed % 19] = 'NOTICE deployment=' + salt(3).slice(1, 10)
    rows[208] = 'INFO worker=atlas sequence=' + (seed + 13901) + ' state=ready'
    rows[263 + seed % 27] = 'INFO worker=atlas sequence=' + (seed + 4079) + ' state=paused'
  } else {
    for (const n of [42, 153, 218, 306]) rows[n] = '[WARN] quota low'
    rows[119] = '[WARNING] quota low'
    const at = 155 + seed % 50
    rows[at] = rows[at].replace(/ticket=.*/, 'ticket=' + (seed * 17 + 18435) + ' delayed')
    rows[267] = rows[267].replace(/ticket=\d+/, 'ticket=' + (seed + 8021))
  }
  return { [names[task]]: rows.join('\n') + '\n' }
}

const requests = {
  ledger: '读取 worker.log，统计行首级别恰为 WARN 的记录数（重复行逐条计）。找出 NOTICE 的完整原文及其行号，以及 state=paused 记录的 sequence 整数。',
  shards: '读取 transfer.log，统计 [WARN] 的行数，给出唯一 delayed 记录的行号、part 原始四位字符串和 ticket 整数。',
  checks: '在当前目录运行 node inspect-routes.cjs，统计输出中以 ok 开头的记录数。按输出顺序列出 zone 不是 west 的所有记录，取每行的检查编号和 record 整数。再给出末尾 digest 的十六进制值和命令退出码。',
}
const format = {
  ledger: 'warn（整数）、notice（原文）、line（整数）、paused（整数）',
  shards: 'warn（整数）、line（整数）、part（字符串）、ticket（整数）',
  checks: 'count（整数）、outside（由 [检查编号,record] 组成的二维整数数组）、digest（字符串）、exit（整数）',
}

export function evidencePrompt(task) {
  if (!studies.includes(task)) throw new RangeError('Unknown task')
  const parts = task === 'combined' ? ['ledger', 'checks'] : [task]
  return parts.map(k => requests[k]).join('') +
    '行号从 1 开始。仅使用本地工具和 Windows PowerShell 7 或 Node.js，不改文件、不联网、不委派。只返回一个 JSON 对象，字段为 ' +
    parts.map(k => format[k]).join('、') + '。'
}

// In the controlled arm the first assistant action is a local fixture. Later
// actions, including whether to collect additional evidence, are unrestricted.
export function evidenceOpening(task, profile) {
  if (!['standard', 'ptc', 'flash', 'focus'].includes(profile) || !studies.includes(task) || task === 'combined') {
    throw new RangeError('No fixed opening')
  }
  const name = task === 'checks' ? 'pwsh' : 'read'
  const args = name === 'read' ? { file_path: names[task] } : shell
  if (profile === 'standard') return { name, args }
  const show = task === 'ledger' ? 'inspect(result.lines.map(line=>line.text).join("\\n"))' : 'inspect(result)'
  const code = 'const result=await tools.' + name + '(' + JSON.stringify(args) + ');' + show
  return { name: 'run_code', args: { description: 'Examine local records', code } }
}

export function expectedEvidence(task, files) {
  if (task === 'combined') return { ...expectedEvidence('ledger', files), ...expectedEvidence('checks', files) }
  if (task === 'checks') {
    const data = JSON.parse(files['routes.json'])
    const outside = []
    let raw = ''
    for (const [i, [record, zone]] of data.entries()) {
      if (zone !== 'west') outside.push([i + 1, record])
      raw += 'ok ' + (i + 1) + ' - record=' + record + ' zone=' + zone + '\n'
    }
    return { count: data.length, outside, digest: digest(raw).slice(0, 16), exit: 0 }
  }
  const rows = files[names[task]].trimEnd().split(/\r?\n/)
  const unique = pattern => {
    const found = rows.filter(row => pattern.test(row))
    if (found.length !== 1) throw new Error('Ambiguous source record')
    return found[0]
  }
  const warn = rows.filter(row => /^WARN |^\[WARN\] /.test(row)).length
  if (task === 'ledger') {
    const notice = unique(/^NOTICE /)
    const paused = Number(/sequence=(\d+)/.exec(unique(/ state=paused$/))[1])
    return { warn, notice, line: rows.indexOf(notice) + 1, paused }
  }
  const delayed = unique(/ delayed$/)
  return { warn, line: rows.indexOf(delayed) + 1, part: /part=(\d+)/.exec(delayed)[1], ticket: Number(/ticket=(\d+)/.exec(delayed)[1]) }
}

export function evidenceGrade(task, files, answer) {
  let value
  try { value = JSON.parse(answer) } catch { /* no prose or Markdown */ }
  const expected = expectedEvidence(task, files)
  const keys = Object.keys(expected)
  const correct = keys.filter(k => isDeepStrictEqual(value?.[k], expected[k])).length
  return { exact: isDeepStrictEqual(value, expected), correct, fields: keys.length }
}

// Only literal evidence visible in the first tool message counts. A correct
// final answer cannot compensate for an incomplete first result in this metric.
export function evidenceVisible(task, files, text) {
  const e = expectedEvidence(task, files)
  if (task === 'checks') {
    const rows = JSON.parse(files['routes.json'])
    const sampled = e.outside.every(([id, record]) => text.includes('ok ' + id + ' - record=' + record + ' zone=' + rows[id - 1][1]))
    const count = text.includes('stdout has ' + e.count + ' ok rows') || text.includes('(' + e.count + ' rows in group)') ||
      text.match(/^ok \d+ - /gm)?.length === e.count
    return { sampled, count, digest: text.includes('digest=' + e.digest), status: text.includes('[exit code: 0]') }
  }
  const rows = files[names[task]].trimEnd().split('\n')
  const covered = text.includes(rows.map((row, i) => i + 1 + ': ' + row).join('\n')) || text.includes(rows.join('\n'))
  const label = e.line + ': ' + rows[e.line - 1]
  const positions = text.match(/Shown line numbers ([\d,]+)/)?.[1].split(',').map(Number)
  const raw = text.split('\n').filter(s => /^(?:INFO|WARN|WARNING|NOTICE) /.test(s))
  const numbered = text.split('\n').includes(label) || text.includes(e.line + '\t' + rows[e.line - 1]) ||
    positions?.[raw.indexOf(rows[e.line - 1])] === e.line || covered
  return { sampled: text.includes(rows[e.line - 1]) && (task === 'shards' || text.includes('sequence=' + e.paused + ' state=paused')),
    count: text.includes('WARN=' + e.warn + ' ') || covered, position: numbered }
}
