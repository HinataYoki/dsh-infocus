import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'

const root = new URL('../', import.meta.url)
const read = name => readFile(new URL(name, root), 'utf8')
const manifest = JSON.parse(await read('package.json'))

test('the package contains the runtime, bundle entry, user guide and license', async () => {
  assert.equal(manifest.name, 'dsh-infocus')
  assert.equal(manifest.version, '0.1.1')
  assert.equal(manifest.license, 'MIT')
  assert.match(await read('LICENSE'), /MIT License/)
  assert.deepEqual(manifest.files, ['src/*.js', 'cordis.patch.yml', 'README.md', 'LICENSE'])
  assert.equal(manifest.exports['.'], manifest.main)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.match(await read(manifest.dsh.bundle.patch), /name: dsh-infocus\s*$/)
  assert.deepEqual((await readdir(new URL('src/', root))).sort(), [
    'code-tools.js', 'complete.js', 'guidance.js', 'hooks.js', 'index.js', 'output.js', 'plain.js', 'presentation.js',
    'preset.js', 'reads.js', 'sdk.js', 'upstream.js', 'workflow.js',
  ])
})

test('installation instructions and relative links work in the distributed package', async () => {
  const guide = await read('README.md')
  assert.ok(guide.includes(`${manifest.name}-${manifest.version}.tgz`))
  for (const [, link] of guide.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^(?:https?:|#)/.test(link)) continue
    assert.ok(manifest.files.includes(link), `Missing from package: ${link}`)
    await read(link)
  }
})

test('README tables have matching columns and collapsible sections are balanced', async () => {
  const guide = await read('README.md')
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

test('benchmark result sections stay visible without expanding details', async () => {
  const guide = await read('README.md')
  const benchmark = guide.split('## Benchmark\n')[1]?.split('## 卸载')[0]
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
  assert.match(guide, /插件详情页目前没有这个开关/)
  assert.match(guide, /%USERPROFILE%\\\.dsh\\profiles\\desktop\\cordis\.patch\.yml/)
  assert.match(guide, /- id: dsh-infocus\n  config:\n    compactTools: false/)
})
