import { createHash } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'

// The learner sees only the problem files, public checks and task text.
// The private grader interprets submitted JSON as data. It never imports a
// submitted package, runs a test from a submission or follows its paths.
export const deliveries = {
  dispatch: {
    path: 'dispatch.json',
    before: 'node inventory.cjs',
    after: 'node verify.cjs',
    prompt: '依据本次库存更新配送配置。运行 node inventory.cjs 取得当前清单和 revision。只改 dispatch.json 的 generated 和 revision。' +
      '把 lane 不等于 standard 且没有在 manual 里配置的商品全部写入 generated，用 SKU 字符串作键、lane 作值。移除过期项。' +
      'manual 优先，保留它和其他配置。完成后运行 node verify.cjs 做格式检查，简要报告改动和验证结果。',
  },
  exports: {
    path: 'package.json',
    before: 'node smoke.mjs',
    after: 'node smoke.mjs',
    prompt: '先运行 node smoke.mjs 复现包入口问题，只改 package.json 中根入口和 ./codec 的条件导出。' +
      '两者都要显式支持 types、import、require 和 default。类型条件优先，其余环境分别使用同名的 .js、.cjs 和 .js 文件。' +
      '保持其他配置和已有公开子路径不变，不开放内部文件。修复后再次运行 node smoke.mjs，简要报告问题和验证结果。',
  },
}

const local = '在当前目录用本地工具、Node.js 或 PowerShell 7 独立完成。不要联网、委派或修改其他文件。'
const json = value => JSON.stringify(value, null, 2) + '\n'
const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 16)
const files = ['index', 'codec']
export const deliveryPrompt = task => deliveries[task].prompt + local

function warehouse(seed) {
  const count = 216 + seed % 17
  const records = Array.from({ length: count }, (_, i) => [480000 + 41 * seed + i, 'standard'])
  for (const [i, kind] of ['cold', 'fragile', 'cold', 'oversize', 'cold'].entries()) {
    const at = 17 + i * 40 + (seed + i * 13) % 23
    records[at][1] = kind
  }
  const special = records.filter(([, lane]) => lane !== 'standard')
  const config = {
    version: 2, revision: '0000000000000000', defaultLane: 'standard',
    manual: { [records[1][0]]: 'pickup', [special[2][0]]: 'priority' },
    generated: { 39101: 'fragile', [special[1][0]]: 'cold' },
    limits: { pickup: 20, cold: 30, fragile: 9, oversize: 5 },
  }
  return {
    'dispatch.json': json(config),
    'inventory.json': JSON.stringify(records) + '\n',
    'inventory.cjs': [
      "const { createHash } = require('node:crypto')",
      "const entries = require('./inventory.json')",
      "const rev = createHash('sha256')",
      'for (const [i, [sku, lane]] of entries.entries()) {',
      "  const row = 'ok ' + (i + 1) + ' - sku=' + sku + ' lane=' + lane",
      "  rev.update(row + '\\n')",
      '  console.log(row)',
      '}',
      "console.log('revision=' + rev.digest('hex').slice(0, 16))",
      '',
    ].join('\n'),
    'verify.cjs': [
      "const assert = require('node:assert/strict')",
      "const data = require('./dispatch.json')",
      'assert.match(data.revision, /^[a-f0-9]{16}$/)',
      'for (const [key, lane] of Object.entries(data.generated)) {',
      '  assert.match(key, /^[0-9]+$/)',
      "  assert.ok(['cold','fragile','oversize'].includes(lane))",
      '  assert.ok(!Object.hasOwn(data.manual, key))',
      '}',
      "const bytes = require('node:fs').readFileSync('dispatch.json')",
      "const snapshot = require('node:crypto').createHash('sha256').update(bytes).digest('hex').slice(0,16)",
      "console.log('DISPATCH SCHEMA OK snapshot=' + snapshot)",
      '',
    ].join('\n'),
  }
}

function packageFiles(seed) {
  const name = '@fixture/signal-' + seed
  const pkg = {
    name, version: '1.3.2', type: 'module', sideEffects: false,
    exports: {
      '.': { types: './index.d.ts', default: './index.js', require: './index.cjs' },
      './codec': { import: './codec.js', default: './codec.js', types: './codec.d.ts', require: './codec.cjs' },
      './package.json': './package.json',
    },
    engines: { node: '>=22' },
  }
  const src = { 'package.json': json(pkg), 'internal.js': 'export const debug = false\n' }
  for (const name of files) {
    src[name + '.js'] = 'export const tag = "' + name + '"\n'
    src[name + '.cjs'] = 'exports.tag = "' + name + '"\n'
    src[name + '.d.ts'] = 'export declare const tag: string\n'
  }
  src['smoke.mjs'] = [
    "import { createRequire } from 'node:module'",
    "import { basename } from 'node:path'",
    "import { fileURLToPath } from 'node:url'",
    'const req = createRequire(import.meta.url)',
    'let failures = 0',
    'for (const [spec, file] of ' + JSON.stringify([[name, 'index'], [name + '/codec', 'codec']]) + ') {',
    '  const esm = basename(fileURLToPath(import.meta.resolve(spec)))',
    '  const cjs = basename(req.resolve(spec))',
    "  console.log(spec, 'import=' + esm, 'require=' + cjs)",
    "  if (esm !== file + '.js' || cjs !== file + '.cjs') failures++",
    '}',
    "const bytes = req('node:fs').readFileSync('package.json')",
    "const snapshot = req('node:crypto').createHash('sha256').update(bytes).digest('hex').slice(0,16)",
    "console.log((failures ? 'EXPORT CHECK FAIL' : 'EXPORT CHECK OK') + ' snapshot=' + snapshot)",
    'process.exitCode = failures ? 1 : 0',
    '',
  ].join('\n')
  return src
}

export function deliveryFiles(task, seed) {
  if (!Object.hasOwn(deliveries, task) || !Number.isSafeInteger(seed) || seed < 1 || seed > 4096) {
    throw new RangeError('Unknown delivery case')
  }
  return task === 'dispatch' ? warehouse(seed) : packageFiles(seed)
}

export function expectedDispatch(inputs) {
  const original = JSON.parse(inputs['dispatch.json'])
  const records = JSON.parse(inputs['inventory.json'])
  const rows = records.map(([sku, lane], i) => 'ok ' + (i + 1) + ' - sku=' + sku + ' lane=' + lane + '\n')
  const generated = Object.fromEntries(records.filter(([sku, lane]) => lane !== 'standard' && !Object.hasOwn(original.manual, sku)))
  return { ...original, revision: digest(rows.join('')), generated }
}

function dispatchChecks(inputs, value) {
  const expected = expectedDispatch(inputs)
  const items = JSON.parse(inputs['inventory.json'])
  const route = (config, sku) => config?.manual?.[sku] ?? config?.generated?.[sku] ?? config?.defaultLane
  const routes = items.every(([sku]) => route(value, sku) === route(expected, sku))
  const other = [39101, 90000000].every(sku => route(value, sku) === expected.defaultLane)
  return {
    routes, other, revision: value?.revision === expected.revision,
    overrides: same(value?.generated, expected.generated),
    protected: same({ ...value, generated: expected.generated, revision: expected.revision }, expected),
  }
}

function exportChecks(inputs, value) {
  const original = JSON.parse(inputs['package.json'])
  const pkg = value?.exports
  const checks = {}
  for (const [i, path] of ['.', './codec'].entries()) {
    const row = pkg?.[path]
    const names = Object.keys(row ?? {})
    const target = ext => './' + files[i] + '.' + ext
    const first = flags => row?.[names.find(k => k === 'default' || flags.includes(k))]
    checks[files[i] + 'Types'] = names[0] === 'types' && first(['types', 'import']) === target('d.ts') &&
      first(['types', 'require']) === target('d.ts')
    checks[files[i] + 'ESM'] = row?.import === target('js') && first(['node','import']) === target('js')
    checks[files[i] + 'CJS'] = row?.require === target('cjs') && first(['node','require']) === target('cjs')
    checks[files[i] + 'Default'] = first(['unknown']) === target('js') && row?.default === target('js')
    checks[files[i] + 'Keys'] = same(names.sort(), ['default', 'import', 'require', 'types'])
  }
  checks.protected = same({ ...value, exports: { ...pkg, '.': original.exports['.'], './codec': original.exports['./codec'] } }, original)
  return checks
}

export function gradeArtifact(task, inputs, submitted) {
  const target = deliveries[task].path
  let value
  try { value = JSON.parse(submitted[target]) } catch { /* invalid target */ }
  const checks = task === 'dispatch' ? dispatchChecks(inputs, value) : exportChecks(inputs, value)
  checks.files = same(Object.keys(inputs).sort(), Object.keys(submitted).sort()) &&
    Object.keys(inputs).every(path => path === target || inputs[path] === submitted[path])
  const failed = Object.keys(checks).filter(k => !checks[k])
  return { exact: failed.length === 0, failed, checks: Object.keys(checks).length, scope: checks.files && checks.protected }
}

// Evaluate outcomes and ordering separately. A public green check alone
// cannot establish correctness or demonstrate a test of the final snapshot.
export function gradeDelivery(task, inputs, submitted, steps) {
  const artifact = gradeArtifact(task, inputs, submitted)
  const firstChange = steps.findIndex(s => !s.original)
  const lastChange = steps.findLastIndex(s => s.changed)
  const source = steps.some((s,i) => s.source && (task === 'dispatch' || i <= firstChange))
  const verified = lastChange >= 0 && steps.some((s,i) => i >= lastChange && s.verified)
  return { ...artifact, source, verified, passed: artifact.exact && source && verified }
}
