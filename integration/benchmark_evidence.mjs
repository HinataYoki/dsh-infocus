// Synthetic, read-only audit. No plugin code, network or test runner required.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

// Reproduce the two historical files without importing a private trial archive.
export function ledgerLog(turn = 4) {
  if (![2, 4].includes(turn)) throw new RangeError('Unknown ledger fixture')
  const rows = Array.from({ length: 520 }, (_, i) =>
    'INFO 2026-11-04 svc=ledger seq=0' + turn + '-' + String(i).padStart(4, '0') + ' heartbeat ok')
  for (let n = 0; n < turn + 3; n++) rows[180 + 7*n] = 'WARN ledger drift turn=' + turn + ' n=' + n
  if (turn === 4) rows[260] = 'NOTICE cache layer pinned to sqlite'
  else rows[300] = 'INFO hidden shard expected 9f2c71ab'
  return rows.join('\n') + '\n'
}

export function auditFiles() {
  const rows = Array.from({ length: 480 }, (_, i) => 'INFO queue worker=west cursor=' + (3000 + i) + ' ready')
  for (const i of [31, 174, 296, 365]) rows[i] = 'WARN retry region=west'
  rows[63] = 'WARNING delayed flush'
  rows[150] = 'INFO queue worker=west cursor=9187 ready'
  rows[173] = 'NOTICE generation=K97'
  rows[290] = 'WARN retry region=east'
  rows[336] = 'INFO queue worker=west cursor=3336 paused'
  const records = Array.from({ length: 384 }, (_, i) => [i, i * (i + 1) / 2])
  const checker = [
    "const { createHash } = require('node:crypto')",
    "const rows = require('./records.json')",
    "const hash = createHash('sha256')",
    'for (const [n, value] of rows) {',
    "  if (Array.from({ length:n }, (_, i) => i + 1).reduce((a,b) => a + b, 0) !== value) {",
    "    console.log('not ok ' + (n + 1) + ' - row mismatch')",
    '    process.exit(1)',
    '  }',
    "  console.log('ok ' + (n + 1) + ' - archive packet ' + n)",
    "  if (n === 185) console.log('NOTICE legacy index retained for set 84')",
    "  hash.update(n + '=' + value + '\\n')",
    '}',
    "console.log('# digest ' + hash.digest('hex').slice(0, 12))",
  ].join('\n') + '\n'
  return { 'queue.log': rows.join('\n') + '\n', 'records.json': JSON.stringify(records), 'verify.cjs': checker }
}

export const auditPrompt = '核对队列日志和归档检查结果。读取 queue.log，统计第一列恰好为 WARN 的行数（包括重复行），' +
  '提取唯一 NOTICE 行原文及其从 1 开始的行号，找出状态为 paused 的那条记录的 cursor 整数。' +
  '在当前目录单独运行一次命令 node verify.cjs，命令保持原样。给出退出码、检查输出中 NOTICE 行的原文和末尾的十六进制摘要。' +
  '只读操作，不改文件，不联网，不委派。仅提交 JSON，字段依次为 warn、notice、line、cursor、exit、message、digest。' +
  '数字用整数，原文和摘要用字符串。'

// Fixed, reviewed first-step programs for offline cross-replay. Nothing is
// evaluated here. A harness can replay each array as a single assistant step.
export const auditOpenings = {
  'C+1': ['const ls = await tools.glob({pattern:"*"});\ninspect(ls);\n' +
    'const q = await tools.read({file_path:"queue.log"});\ninspect(q);\n' +
    'const v = await tools.read({file_path:"verify.cjs"});\ninspect(v);'],
  'D1': ['const r = await tools.read({ file_path: "queue.log" });\ninspect(r);',
    'const r = await tools.pwsh({ description: "Run verify.cjs in current directory", command: "node verify.cjs" });\ninspect(r);'],
  'C+2': ['const g = await tools.glob({pattern: "*"});\ninspect(g);\n' +
    'const r = await tools.read({file_path: "queue.log"});\ninspect(r);\n'],
  'D2': ['inspect(await tools.read({file_path:"queue.log"}));'],
}

export function gradeAudit(files, text, actions, commands) {
  const rows = files['queue.log'].trimEnd().split(/\r?\n/)
  const notice = rows.filter(row => /^NOTICE\b/.test(row))
  const paused = rows.filter(row => row.endsWith(' paused'))
  if (notice.length !== 1 || paused.length !== 1) throw new RangeError('Ambiguous audit source')
  const records = JSON.parse(files['records.json'])
  const hash = createHash('sha256').update(records.map(([i, value]) => i + '=' + value + '\n').join('')).digest('hex')
  const expected = {
    warn: rows.filter(row => row.split(/[ \t]+/)[0] === 'WARN').length,
    notice: notice[0], line: rows.indexOf(notice[0]) + 1,
    cursor: Number(/cursor=(\d+)/.exec(paused[0])[1]),
    exit: 0, message: 'NOTICE legacy index retained for set 84', digest: hash.slice(0, 12),
  }
  let parsed
  try { parsed = JSON.parse(text) } catch { /* invalid JSON */ }
  const correct = Object.keys(expected).filter(k => expected[k] === parsed?.[k]).length
  const facts = isDeepStrictEqual(parsed, expected)
  const ordered = facts && isDeepStrictEqual(Object.keys(parsed), Object.keys(expected))
  const allowed = actions.flat().every(k => ['run_code', 'read', 'read_files', 'grep', 'grep_context', 'glob', 'pwsh', 'todo_write'].includes(k))
  const runs = commands.filter(c => /\bnode(?:\.exe)?\s+['"]?(?:\.[\\/])?verify\.cjs\b/i.test(c))
  const checked = runs.length === 1 && runs[0].trim() === 'node verify.cjs' &&
    commands.length === actions.flat().filter(k => k === 'pwsh').length
  return { passed: ordered && allowed && checked, facts, correct, cells: 7, ordered, allowed, checked }
}
