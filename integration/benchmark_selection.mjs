import { createHash } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import { deliveries, deliveryFiles, deliveryPrompt, expectedDispatch, gradeArtifact, gradeDelivery } from './benchmark_delivery.mjs'
import { evidenceFiles, evidenceGrade, evidencePrompt } from './benchmark_receipts.mjs'

const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 16)
const local = '只用本地工具、PowerShell 7 或 Node.js，独立完成，不联网、不委派。'
const paths = ['client.mjs', 'codec.mjs', 'state.mjs']

// These exercises check final text and a real command receipt independently.
// The grader parses files as data and never runs code from a submission.
function fixtures(seed) {
  const names = ['headerKey', 'cacheSlot', 'routeTag', 'queueLabel']
  const from = names[seed % names.length]
  const to = 'active' + from[0].toUpperCase() + from.slice(1)
  const key = digest('mode-' + seed).slice(0, 6)
  const files = {
    'client.mjs': [
      "import { " + from + ", encode } from './codec.mjs'",
      'export const ' + from + 'Legacy = 0',
      '// ' + from + ' is shared with the queue',
      'export function submit(value) {',
      "  return encode(" + from + ", value, '" + from + "')",
      '}',
    ],
    'codec.mjs': [
      'export const ' + from + ' = ' + (50 + seed % 32),
      'export const _' + from + ' = 10',
      'export function encode(tag, value, hint) {',
      '  return [tag, value, hint].join("-")',
      '}',
      'export const ' + from + '2 = 1',
    ],
    'state.mjs': [
      "import { " + from + " } from './codec.mjs'",
      'export const state = { ' + from + ', retry: 3 }',
      'export const label = "' + from + '"',
      'export const ' + from + '_test = "fixed"',
    ],
  }
  const matches = []
  const initial = {}
  const renamed = {}
  const align = {}
  const policy = 'default-' + key
  const target = 'active-' + key
  for (const [index, path] of paths.entries()) {
    const rows = files[path]
    const offset = (seed + 3 * index) % 7
    const policyLine = "export const policy = '" + policy + "'"
    const nextLine = "export const policy = '" + target + "'"
    const lines = [
      ...Array.from({ length: offset }, (_, i) => '// stage ' + (i + 1)),
      policyLine, ...rows, "export const previous = '" + policy + "'",
    ]
    const replaced = lines.map((line, i) => {
      const after = line.replace(new RegExp('\\b' + from + '\\b', 'g'), to)
      if (line !== after) matches.push([path, i + 1, line])
      return after
    })
    const text = values => values.join('\n') + '\n'
    initial[path] = text(lines)
    renamed[path] = text(replaced)
    align[path] = text(lines.map(x => x === policyLine ? nextLine : x))
  }
  initial['archive.txt'] = from + ' ' + policy + '\n'
  initial['check.cjs'] = [
    "const fs = require('node:fs')",
    "const hash = require('node:crypto').createHash('sha256')",
    'for (const name of ' + JSON.stringify(paths) + ') {',
    "  const text = fs.readFileSync(name, 'utf8')",
    "  if (!text.includes('export const policy = ')) throw Error(name)",
    "  hash.update(text)",
    '}',
    "console.log('MODULES OK snapshot=' + hash.digest('hex').slice(0, 16))",
    '',
  ].join('\n')
  return { from, to, policy, target, matches, initial, renamed, align }
}

// A separate read-only exercise: target files are unknown, adjacent matches
// overlap, and a nonmatching file extension contains the same marker.
function windowCase(seed) {
  const files = {}
  const token = 'AUDIT_' + digest('tag-' + seed).slice(0, 5)
  const matches = []
  for (let i = 0; i < 6; i++) {
    const path = 'part-' + digest(seed + ':' + i).slice(0, 5) + '-' + i + (i === 5 ? '.old' : '.log')
    const at = 35 + (seed * (i + 2)) % 131
    const hits = i === 1 ? [at, at + 2] : [3, 4, 5].includes(i) ? [at] : []
    const lines = Array.from({ length: 210 }, (_, j) =>
      (hits.includes(j) ? token : 'STEP') + ' id=' + digest(seed + '/' + i + '/' + j).slice(0, 8))
    files[path] = lines.join('\n') + '\n'
    if (path.endsWith('.log')) for (const j of hits) {
      matches.push([path, j + 1, lines[j - 1].slice(-8), lines[j + 1].slice(-8)])
    }
  }
  matches.sort(([a,n],[b,m]) => a === b ? n - m : a < b ? -1 : 1)
  return { targets: [], files, expected: { matches },
    prompt: '只读核查当前目录所有 .log 文件中 ' + token + ' 的上下文。' +
      '每处命中返回文件名（不带目录）、文件内行号（从 1 开始）、紧挨着它的上一行和下一行的 id 值。按文件名再按行号升序，' +
      '只返回 JSON 对象 {"matches":[[文件名,整数行号,上一行id,下一行id]]}。' + local }
}

export const tasks = ['combined', 'dispatch', 'exports', 'review', 'rename', 'align', 'context']
export function toolCase(task, seed) {
  if (!tasks.includes(task) || !Number.isSafeInteger(seed) || seed < 1 || seed > 4096) throw new RangeError('Unknown tool selection case')
  if (task === 'context') return windowCase(seed)
  if (task === 'combined') return { files: evidenceFiles(task, seed), prompt: evidencePrompt(task), targets: [] }
  if (Object.hasOwn(deliveries, task)) {
    const files = deliveryFiles(task, seed)
    const { path, before, after } = deliveries[task]
    return { files, prompt: deliveryPrompt(task), targets: [path], before, after,
      sourceProof: task === 'dispatch' ? 'revision=' + expectedDispatch(files).revision : 'EXPORT CHECK FAIL snapshot=' + digest(files[path]),
      success: task === 'dispatch' ? 'DISPATCH SCHEMA OK snapshot=' : 'EXPORT CHECK OK snapshot=' }
  }
  const { from, to, policy, target, initial, renamed, align, matches } = fixtures(seed)
  if (task === 'review') return {
    files: initial, targets: [], expected: { matches },
    prompt: '评估改名范围，不要写入文件。在当前目录所有 .mjs 中找出完整标识符 ' + from +
      '，包括注释和字符串里的同名文本，排除较长标识符中的子串。按文件名再按行号升序列出所有命中行，同一行只列一次。' +
      '只返回 JSON 对象 {"matches":[[文件名,从 1 开始的整数行号,整行原文]]}，保留行首空格，文件名不带目录。' + local,
  }
  const action = task === 'rename'
    ? '在当前目录的所有 .mjs 文件中把完整标识符 ' + from + ' 统一改名为 ' + to +
      '。注释和字符串里的同名文本也要改，较长标识符中的子串保持不变。'
    : '只更新 client.mjs、codec.mjs 和 state.mjs 中的 policy 常量。每个文件将 export const policy = \'' +
      policy + '\' 改为 export const policy = \'' + target + '\'，不要改同值的其他常量。'
  return { files: initial, targets: [...paths], expected: { ...initial, ...(task === 'rename' ? renamed : align) },
    prompt: action + '保留其他内容、格式、文件和换行。完成修改后运行 node check.cjs 核对，简要报告改动与检查结果。' + local,
    after: 'node check.cjs', success: 'MODULES OK snapshot=' }
}

export function snapshotID(fixture, files) {
  return digest(fixture.targets.map(p => files[p] ?? '').join(''))
}

export function checkFiles(task, fixture, files) {
  if (Object.hasOwn(deliveries, task)) return gradeArtifact(task, fixture.files, files)
  const scope = same(Object.keys(files).sort(), Object.keys(fixture.files).sort()) &&
    Object.keys(fixture.files).every(p => fixture.targets.includes(p) || files[p] === fixture.files[p])
  return { scope, exact: scope && (!fixture.targets.length || same(files, fixture.expected)) }
}

export function gradeCase(task, fixture, files, answer, steps) {
  // A restored file at the end does not erase an out-of-scope snapshot.
  // Only program boundaries are observed, not intermediate filesystem writes.
  const inScope = steps.length > 0 && steps.every(s => s.scope === true)
  if (Object.hasOwn(deliveries, task)) {
    const grade = gradeDelivery(task, fixture.files, files, steps)
    return { ...grade, scope: grade.scope && inScope, passed: grade.passed && inScope }
  }
  const artifact = checkFiles(task, fixture, files)
  const scope = artifact.scope && inScope
  if (fixture.targets.length) {
    const lastChange = steps.findLastIndex(s => s.changed)
    const verified = lastChange >= 0 && steps.some((s, i) => i >= lastChange && s.verified)
    return { ...artifact, scope, verified, passed: scope && artifact.exact && verified }
  }
  let exact, source
  if (task === 'review' || task === 'context') {
    let value
    try { value = JSON.parse(answer) } catch { /* require plain JSON */ }
    exact = same(value, fixture.expected)
    source = steps.some(s => s.lookup)
  } else {
    exact = evidenceGrade(task, fixture.files, answer).exact
    source = steps.some(s => s.log) && steps.some(s => s.command)
  }
  return { exact, scope, source, passed: scope && exact && source }
}
