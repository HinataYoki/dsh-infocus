import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { defaults } from '../src/preset.js'

const root = new URL('../', import.meta.url)
const read = async name => (await readFile(new URL(name, root), 'utf8')).replace(/\r\n/g, '\n')
const manifest = JSON.parse(await read('package.json'))

test('the package contains the runtime, bundle entry, user guide and license', async () => {
  assert.equal(manifest.name, 'dsh-infocus')
  assert.equal(manifest.version, '0.1.5')
  assert.equal(manifest.license, 'MIT')
  assert.match(await read('LICENSE'), /MIT License/)
  assert.deepEqual(manifest.files, ['src/*.js', 'cordis.patch.yml', 'README.md', 'LICENSE'])
  assert.ok(manifest.keywords.includes('dsh-plugin'))
  assert.ok(manifest.keywords.includes('deepseek-harness'))
  assert.equal(manifest.exports['.'], manifest.main)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.match(await read(manifest.dsh.bundle.patch), /name: dsh-infocus\s*$/)
  assert.deepEqual((await readdir(new URL('src/', root))).sort(), [
    'activity.js', 'code-tools.js', 'complete.js', 'evidence.js', 'guidance.js', 'hooks.js', 'index.js', 'inspections.js', 'neighbors.js', 'operations.js', 'output.js', 'plain.js', 'presentation.js',
    'preset.js', 'reads.js', 'requests.js', 'sdk.js', 'shared.js', 'upstream.js', 'workflow.js',
  ])
})

test('installation instructions and relative links work in the distributed package', async () => {
  const guide = await read('README.md')
  const repo = manifest.repository.url.replace(/^git\+/, '').replace(/\.git$/, '')
  const stable = '0.1.1'
  const install = guide.split('### 从源码打包')[0]
  assert.ok(!install.includes(`/releases/download/v${manifest.version}/`))
  const asset = `${repo}/releases/download/v${stable}/${manifest.name}-${stable}.tgz`
  assert.ok(install.includes(`${repo}/releases/tag/v${stable}`))
  assert.ok(install.includes(`npm view ${manifest.name}@${stable} version --registry=https://registry.npmjs.org`))
  assert.ok(install.includes(`plugin --profile desktop add ${manifest.name}@${stable} --registry=https://registry.npmjs.org`))
  assert.ok(install.includes(`plugin --profile desktop add ${asset}`))
  assert.ok(install.includes('plugin --profile desktop add $file --offline'))
  assert.ok(install.includes(`${repo}/releases/download/v${stable}/SHA256SUMS.txt`))
  assert.ok(guide.includes('Get-FileHash -Algorithm SHA256 -LiteralPath $file'))
  for (const [, link] of guide.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^(?:https?:|#)/.test(link)) continue
    assert.ok(manifest.files.includes(link), `Missing from package: ${link}`)
    await read(link)
  }
})

test('guide navigation resolves in the package and points to existing project documents', async () => {
  const guide = await read('README.md')
  assert.equal(guide.match(/^## .+$/m)?.[0], '## 安装')
  const toDocs = manifest.homepage.replace('#readme', '/blob/main/docs/')
  for (const source of ['README.md', 'docs/benchmark-high.md', 'docs/tool-reference.md',
    'docs/benchmark-go-guidance.md', 'docs/benchmark-go-selection.md', 'docs/benchmark-go-batches.md',
    'docs/benchmark-go-release.md']) {
    const content = await read(source)
    for (const [, href] of content.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https?:/.test(href) && !href.startsWith(toDocs)) continue
      const [path, anchor] = href.split('#')
      const target = !path ? source : path.startsWith(toDocs)
        ? 'docs/' + path.slice(toDocs.length) : new URL(path, new URL(source, root))
      const dest = await read(target)
      if (!anchor) continue
      const ids = [...dest.matchAll(/^#{1,6} (.+)$/gm)].map(m => m[1].toLowerCase().replaceAll(' ', '-'))
      assert.ok(ids.includes(anchor), `${source} has a broken anchor: ${href}`)
    }
  }
})

test('the guide documents exactly the supported preset options and their defaults', async () => {
  const guide = await read('README.md')
  const config = guide.split('## 使用与配置\n')[1].split('\n## 卸载\n')[0]
  const options = [...config.matchAll(/^\| `(\w+)` \| `(true|false)` \|/gm)]
  assert.deepEqual(options.map(m => m[1]), Object.keys(defaults))
  assert.deepEqual(Object.fromEntries(options.map(([, key, value]) => [key, value === 'true'])), defaults)
  assert.deepEqual(options.slice(0, 2).map(m => m[1]), ['compactTools', 'codeTools'])
})

test('the public benchmark matches the paired high-effort results', async () => {
  const guide = await read('README.md')
  const archive = await read('docs/benchmark-high.md')
  assert.ok(guide.includes('/docs/benchmark-high.md'))
  const archiveVersion = '0.1.1'
  assert.ok(archive.startsWith('# InFocus ' + archiveVersion + ' 发布版评测'))
  const summary = archive.split('## Benchmark\n')[1].split('<details>')[0]
  const [header, ...lines] = (await read('docs/benchmark-high.csv')).trimEnd().split('\n')
  assert.equal(lines.length, 400)
  const keys = header.split(',')
  const cases = new Set()
  const groups = new Map()
  const presets = new Map([
    ['dsh-infocus/focus_ptc', `**InFocus ${archiveVersion}**`],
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
    if (row.package === manifest.name) assert.equal(row.version, archiveVersion)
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
  const scores = model => ['dsh-infocus/focus_ptc', 'deepseek-harness/ptc'].map(preset =>
    groups.get(preset + '/' + model).filter(row => row.passed === '1').length + '/8')
  const [ds, ptcDs] = scores(models[0])
  const [glm, ptcGlm] = scores(models[1])
  assert.ok(guide.includes(`DeepSeek 上通过 ${ds}，官方 PTC 为 ${ptcDs}。在 GLM 上分别为 ${glm} 和 ${ptcGlm}`))
})

const guides = ['README.md', 'docs/tool-reference.md', 'docs/benchmark-high.md', 'docs/benchmark-max.md', 'docs/context-cache-audit.md',
  'docs/benchmark-go.md', 'docs/benchmark-go-reverse.md', 'docs/benchmark-go-focus.md', 'docs/benchmark-go-shared.md',
  'docs/benchmark-go-receipts.md', 'docs/benchmark-go-guidance.md', 'docs/benchmark-go-selection.md', 'docs/benchmark-go-batches.md',
  'docs/benchmark-go-release.md']
for (const file of guides) test(file + ' tables and details are balanced', async () => {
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
