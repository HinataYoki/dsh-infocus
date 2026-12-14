import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { defaults } from '../src/preset.js'

const root = new URL('../', import.meta.url)
const read = async name => (await readFile(new URL(name, root), 'utf8')).replace(/\r\n/g, '\n')
const manifest = JSON.parse(await read('package.json'))

test('the package contains the runtime, bundle entry, user guide and license', async () => {
  assert.equal(manifest.name, 'dsh-infocus')
  assert.equal(manifest.version, '0.1.1')
  assert.equal(manifest.license, 'MIT')
  assert.match(await read('LICENSE'), /MIT License/)
  assert.deepEqual(manifest.files, ['src/*.js', 'cordis.patch.yml', 'README.md', 'LICENSE'])
  assert.ok(manifest.keywords.includes('dsh-plugin'))
  assert.ok(manifest.keywords.includes('deepseek-harness'))
  assert.equal(manifest.exports['.'], manifest.main)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.match(await read(manifest.dsh.bundle.patch), /name: dsh-infocus\s*$/)
  assert.deepEqual((await readdir(new URL('src/', root))).sort(), [
    'activity.js', 'code-tools.js', 'complete.js', 'guidance.js', 'hooks.js', 'index.js', 'operations.js', 'output.js', 'plain.js', 'presentation.js',
    'preset.js', 'reads.js', 'sdk.js', 'upstream.js', 'workflow.js',
  ])
})

test('installation instructions and relative links work in the distributed package', async () => {
  const guide = await read('README.md')
  const repo = manifest.repository.url.replace(/^git\+/, '').replace(/\.git$/, '')
  const asset = `${repo}/releases/download/v${manifest.version}/${manifest.name}-${manifest.version}.tgz`
  assert.ok(guide.includes(`https://www.npmjs.com/package/${manifest.name}/v/${manifest.version}`))
  assert.ok(guide.includes(`plugin --profile desktop add ${manifest.name}@${manifest.version} --registry=https://registry.npmjs.org`))
  assert.ok(guide.includes(`plugin --profile desktop add ${asset}`))
  assert.ok(guide.includes('plugin --profile desktop add $file --offline'))
  for (const [, link] of guide.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^(?:https?:|#)/.test(link)) continue
    assert.ok(manifest.files.includes(link), `Missing from package: ${link}`)
    await read(link)
  }
})

test('the release documents exactly the supported preset options and their defaults', async () => {
  const guide = await read('README.md')
  const config = guide.split('## 使用与配置\n')[1].split('## 四个辅助工具\n')[0]
  const options = [...config.matchAll(/^\| `(\w+)` \| `(true|false)` \|/gm)]
  assert.equal(options.length, 5)
  assert.deepEqual(Object.fromEntries(options.map(([, key, value]) => [key, value === 'true'])), defaults)
  assert.deepEqual(options.slice(0, 2).map(m => m[1]), ['compactTools', 'codeTools'])
})

test('the public benchmark matches the paired high-effort results', async () => {
  const guide = await read('README.md')
  assert.equal(guide.match(/^## .+$/m)?.[0], '## Benchmark')
  const summary = guide.split('## Benchmark\n')[1].split('<details>')[0]
  const [header, ...lines] = (await read('docs/benchmark-high.csv')).trimEnd().split('\n')
  const keys = header.split(',')
  const cases = new Set()
  const groups = new Map()
  const presets = new Map([
    ['dsh-infocus/focus_ptc', `**InFocus ${manifest.version}**`],
    ['deepseek-harness/standard', '原生 Standard'],
    ['deepseek-harness/ptc', '原生 PTC'],
    ['dsh-ops/ops-ptc', 'OPS 0.5.8'],
    ['dsh-flash-presets/flash-lean-ptc-v3', 'Flash 0.4.2'],
    ['dsh-live-compact/ptc', 'Live Compact 1.1.20'],
  ])
  for (const line of lines) {
    const values = line.split(',')
    assert.equal(values.length, keys.length)
    const row = Object.fromEntries(keys.map((key, i) => [key, values[i]]))
    assert.equal(row.effort, 'high')
    assert.notEqual(row.task, 'O08')
    assert.equal(+row.total, +row.input + +row.output)
    assert.equal(+row.input, +row.uncached + +row.cached + +row.cacheWrite)
    const preset = `${row.package}/${row.preset}`
    assert.ok(presets.has(preset), preset)
    if (row.package === 'deepseek-harness') {
      assert.equal(row.version, '0.3.0-rc.2')
      assert.equal(row.suite, 'public')
    }
    const id = [row.model, preset, row.suite, row.task].join('/')
    assert.ok(!cases.has(id), id)
    cases.add(id)
    if (row.package === manifest.name) assert.equal(row.version, manifest.version)
    if (row.suite !== 'public') continue
    const group = preset + '/' + row.model
    const results = groups.get(group) ?? []
    results.push(row)
    groups.set(group, results)
  }
  const models = ['opencode-go/deepseek-v4.1-flash', 'workbuddy/glm-5.3-flash']
  assert.equal(groups.size, presets.size * models.length)
  const tasks = rows => rows.map(row => row.task).sort()
  const reference = tasks(groups.values().next().value)
  assert.equal(reference.length, 8)
  for (const [preset, label] of presets) {
    const cells = [label]
    for (const model of models) {
      const results = groups.get(preset + '/' + model)
      assert.ok(results, `${preset} missing results for ${model}`)
      assert.deepEqual(tasks(results), reference)
      const sum = key => results.reduce((n, row) => n + Number(row[key]), 0)
      cells.push(`${sum('passed')}/8`, sum('total').toLocaleString('en-US'), sum('requests'))
    }
    const line = `| ${cells.join(' | ')} |`
    assert.ok(summary.includes(line), line)
  }
})

for (const file of ['README.md', 'docs/benchmark-max.md']) test(file + ' tables and details are balanced', async () => {
  const guide = await read(file)
  let columns
  let tables = 0
  let depth = 0
  for (const [index, line] of guide.split(/\r?\n/).entries()) {
    if (line === '<details>') depth++
    if (line === '</details>') {
      assert.ok(depth > 0, `Unmatched details closing tag at line ${index + 1}`)
      depth--
    }
    if (!line.startsWith('|')) {
      columns = undefined
      continue
    }
    const count = line.split('|').length - 2
    if (columns === undefined) {
      columns = count
      tables++
    }
    assert.equal(count, columns, `Table column mismatch at line ${index + 1}`)
  }
  assert.ok(tables > 0)
  assert.equal(depth, 0, 'Unclosed details section')
})

test('the archived benchmark preserves all six detailed sections', async () => {
  const benchmark = await read('docs/benchmark-max.md')
  assert.ok(benchmark)
  let depth = 0
  let visible = 0
  for (const line of benchmark.split(/\r?\n/)) {
    if (line === '<details>') depth++
    if (line === '</details>') depth--
    if (/^#### (公开题|普通规模任务|仓库专项题)$/.test(line)) {
      assert.equal(depth, 0, `${line} should be visible by default`)
      visible++
    }
  }
  assert.equal(visible, 6)
})

test('compact tools configuration points to the Desktop profile user patch', async () => {
  const guide = await read('README.md')
  assert.match(guide, /插件详情页目前没有这些开关/)
  assert.match(guide, /%USERPROFILE%\\\.dsh\\profiles\\desktop\\cordis\.patch\.yml/)
  assert.match(guide, /- id: dsh-infocus\n  config:\n    compactTools: false/)
})
