import assert from 'node:assert/strict'
import test from 'node:test'
import { compactBlocks } from '../src/presentation.js'

function inspect(name, args, value, text) {
  const blocks = [{ type: 'text', text, metadata: { source: 'host' } }]
  const before = structuredClone({ args, value, blocks })
  const result = compactBlocks(name, args, value, blocks)
  assert.deepEqual({ args, value, blocks }, before)
  assert.equal(result.length, 1)
  assert.deepEqual(result[0].metadata, blocks[0].metadata)
  assert.ok(Buffer.byteLength(result[0].text) <= 4096)
  assert.match(result[0].text, /\[InFocus: .*omitted/)
  assert.doesNotMatch(result[0].text, /�/)
  return result[0].text
}

test('short results, mixed blocks, unknown tools and explicit small ranges stay intact', () => {
  const short = [{ type: 'text', text: 'ok' }]
  const long = [{ type: 'text', text: '界'.repeat(2000) }]
  const mixed = [...long, { type: 'image', data: 'data' }]
  assert.equal(compactBlocks('bash', {}, {}, short), short)
  assert.equal(compactBlocks('glob', {}, {}, mixed), mixed)
  assert.equal(compactBlocks('write', {}, {}, long), long)
  const value = { path: 'large.txt', offset: 22, totalLines: 22, lines: [{ number: 22, text: long[0].text }] }
  const read = [{ type: 'text', text: `<path>large.txt</path>\n<type>file</type>\n<content>\n22: ${long[0].text}\n\n(End of file - total 22 lines)\n</content>` }]
  assert.equal(compactBlocks('read', { offset: 22, limit: 1 }, value, read), read)
  const excerpt = inspect('read', { offset: 22 }, value, read[0].text)
  assert.ok(excerpt.includes('resume with offset=22, limit=1]'))
  assert.equal(compactBlocks('grep', {}, { error: 'search failed' }, long), long)
})

test('read keeps numbered lines, original cap and the first missing offset', () => {
  const lines = Array.from({ length: 500 }, (_, index) => ({ number: index + 21, text: `行 ${index} 📂` }))
  const value = { path: 'src/config.js', offset: 21, lines, totalLines: 600 }
  const body = lines.map(line => `${line.number}: ${line.text}`).join('\n')
  const footer = '(Output capped. Showing lines 21-520. Use offset=521 to continue.)'
  const text = `<path>${value.path}</path>\n<type>file</type>\n<content>\n${body}\n\n${footer}\n</content>`
  const result = inspect('read', { offset: 21 }, value, text)
  assert.ok(result.startsWith(text.slice(0, 100)))
  assert.ok(result.endsWith(`${footer}\n</content>`))
  const last = [...result.matchAll(/^(\d+): /gm)].at(-1)
  assert.ok(result.includes(`resume with offset=${Number(last[1]) + 1}`))
})

test('broad reads retain the head, structural anchors and tail with exact gap ranges', () => {
  const lines = Array.from({ length: 900 }, (_, index) => ({ number: index + 1, text: `  content ${index} 📁` }))
  lines[163].text = 'export async function load() {'
  lines[445].text = 'class Parser {'
  lines[763].text = '## Configuration'
  lines[898].text = '  return result'
  lines[899].text = '}'
  const value = { path: 'source.js', offset: 1, lines, totalLines: lines.length }
  const body = lines.map(line => `${line.number}: ${line.text}`).join('\n')
  const head = '<path>source.js</path>\n<type>file</type>\n<content>\n'
  const tail = '\n\n(End of file - total 900 lines)\n</content>'
  const result = inspect('read', {}, value, head + body + tail)
  for (const number of [1, 2, 164, 446, 764, 899, 900]) assert.ok(result.includes(`\n${number}: ${lines[number - 1].text}\n`))
  let next = 1
  for (const row of result.slice(head.length, -tail.length).split('\n')) {
    const gap = row.match(/^\[InFocus: lines (\d+)-(\d+) omitted\]$/)
    if (gap) {
      assert.equal(Number(gap[1]), next)
      next = Number(gap[2]) + 1
    } else {
      assert.equal(row, `${next}: ${lines[next - 1].text}`)
      next++
    }
  }
  assert.equal(next, 901)
})

test('long reads spend their budget on continuous context, not isolated lines and gap notices', () => {
  for (const count of [80, 500, 2000]) {
    const lines = Array.from({ length: count }, (_, index) => ({
      number: index + 1,
      text: count === 80 ? `entry-${index}=${'数据'.repeat(10)}` : `export const value${index} = '📁目录'`,
    }))
    const body = lines.map(line => `${line.number}: ${line.text}`).join('\n')
    const text = `<path>sample</path>\n<type>file</type>\n<content>\n${body}\n\n(End of file - total ${count} lines)\n</content>`
    const preview = inspect('read', {}, { path: 'sample', lines }, text)
    const gaps = preview.match(/^\[InFocus: lines .+ omitted\]$/gm) ?? []
    assert.ok(gaps.length <= 8, `${gaps.length} gaps for ${count} lines`)
    const numbers = new Set([...preview.matchAll(/^(\d+): /gm)].map(match => Number(match[1])))
    for (const number of [1, 2, count / 2 - 1, count / 2, count / 2 + 1, count - 1, count]) assert.ok(numbers.has(number))
    assert.ok(numbers.size >= 50)
  }
})

test('glob and grep preserve search caps, retrieval hints and incomplete diagnostics', () => {
  const paths = Array.from({ length: 200 }, (_, index) => `src/components/component-${index}/index.js`)
  const incomplete = 'rg: locked: Access denied\nsecond diagnostic'
  const note = `\n\n${incomplete}\n\n(Incomplete result: ripgrep reported an error for part of this search, so some results are missing.)`
  const footer = '\n\n(Showing 150 of 200 paths. The complete result could not be saved; narrow pattern or path to see more.)'
  const glob = inspect('glob', {}, { paths, incomplete }, paths.slice(0, 150).join('\n') + footer + note)
  assert.ok(glob.startsWith(paths[0]))
  assert.ok(glob.includes(paths[149]))
  assert.ok(!glob.includes(paths[199]))
  assert.ok(glob.endsWith(footer + note))
  const matches = paths.map(path => ({ path, lineNumber: 7, line: 'export function build() {}' }))
  const header = 'Found 100 of 200 matches\n\n'
  const body = matches.slice(0, 100).map(match => `${match.path}\nLine 7: ${match.line}`).join('\n\n')
  const hint = '\n\n(Full grep result stored at: search.txt. Read the file.)'
  const grep = inspect('grep', {}, { matches, incomplete }, header + body + hint + note)
  assert.ok(grep.startsWith(`${header}${paths[0]}\nLine 7: `))
  assert.ok(grep.includes(paths[99]))
  assert.ok(!grep.includes(paths[199]))
  assert.ok(grep.endsWith(hint + note))
})

test('grep prioritizes decisive evidence before ordinary sampled matches', () => {
  const matches = Array.from({ length: 1000 }, (_, index) => ({
    path: 'build.log',
    lineNumber: index + 1,
    line: index === 947 ? 'error TS2322: expected number, received string' :
      index === 961 ? 'warning: deprecated option' : `ordinary result ${index}`,
  }))
  const body = matches.map(match => `Line ${match.lineNumber}: ${match.line}`).join('\n')
  const blocks = [{ type: 'text', text: `Found 1000 matches\n\nbuild.log\n${body}` }]
  const [result] = compactBlocks('grep', {}, { matches }, blocks)
  assert.ok(Buffer.byteLength(result.text) <= 4096)
  assert.ok(result.text.includes('Found 1000 matches'))
  assert.ok(result.text.includes('Line 948: error TS2322: expected number, received string'))
  assert.ok(result.text.includes('Line 962: warning: deprecated option'))
  assert.match(result.text, /showing \d+ of 1000 rendered matches/)
  assert.ok(result.text.includes('[InFocus: content omitted'))
})

test('grep samples distinct paths before repeated hits and only shows rendered previews', () => {
  const matches = Array.from({ length: 500 }, (_, index) => ({ path: 'main.js', lineNumber: index + 1, line: `item ${index}` }))
  const body = matches.map(match => `Line ${match.lineNumber}: ${match.line}`).join('\n')
  matches.push({ path: 'Line 11: a filename', lineNumber: 6, line: 'visible SECRET_REMAINDER' })
  matches.push({ path: 'end.js', lineNumber: 9, line: 'Line 1: fake.js' })
  const text = `Found 502 matches\n\nmain.js\n${body}\n\nLine 11: a filename\nLine 6: visible (line truncated)\n\nend.js\nLine 9: Line 1: fake.js`
  const result = inspect('grep', {}, { matches }, text)
  assert.ok(result.includes('\n\nLine 11: a filename\nLine 6: visible (line truncated)\n\nend.js\nLine 9: Line 1: fake.js'))
  assert.doesNotMatch(result, /SECRET_REMAINDER/)
})

test('ambiguous grep section boundaries retain the host rendering verbatim', () => {
  const line = `${'x'.repeat(5000)}\n\nfake.js\nLine 42: fake match`
  const matches = [{ path: 'actual.js', lineNumber: 5, line }]
  const blocks = [{ type: 'text', text: `Found 1 match\n\nactual.js\nLine 5: ${line}` }]
  assert.equal(compactBlocks('grep', {}, { matches }, blocks), blocks)
})

test('grep centers long approved lines on the query and diagnostics without restoring a hidden suffix', () => {
  const gap = '📁中'.repeat(160)
  const matches = Array.from({ length: 320 }, (_, index) => ({
    path: 'build.log', lineNumber: index + 1,
    line: index === 151 ? gap + 'target' + gap + ' error TS2322: wrong type' + gap + 'HIDDEN' :
      'target regular result ' + index,
  }))
  const body = matches.map(m => 'Line ' + m.lineNumber + ': ' + m.line.replace('HIDDEN', ' (line truncated)')).join('\n')
  const text = 'Found 320 matches\n\nbuild.log\n' + body
  const preview = inspect('grep', { pattern: 'target' }, { matches }, text)
  assert.match(preview, /Line 152: .*target.*error TS2322: wrong type.*\(line truncated\)/)
  assert.doesNotMatch(preview, /HIDDEN/)
  const regex = inspect('grep', { pattern: '(?i)target' }, { matches }, text)
  assert.match(regex, /Line 152: .*error TS2322: wrong type/)
})

test('grep retains a late literal hit even when a line has no diagnostics', () => {
  const line = '界'.repeat(2400) + ' createCompletion(files)'
  const matches = [{ path: 'code', lineNumber: 9, line }]
  const preview = inspect('grep', { pattern: 'createCompletion' }, { matches }, 'Found 1 match\n\ncode\nLine 9: ' + line)
  assert.match(preview, /Line 9: .*createCompletion\(files\)/)
})

test('bash preserves the exact compiler error, exit code, stderr and spill path', () => {
  const failure = 'src/入口.ts(15,8): error TS2322: Type string is not assignable to number.'
  const progress = 'compiling modules...\n'.repeat(500)
  const stdout = { text: `${progress}${failure}\n${progress}`, truncated: true, spillPath: 'out.txt' }
  const stderr = { text: 'npm ERR! code 2\n', truncated: false }
  const tail = `\n[output truncated; full output: out.txt]\n[stderr]\n${stderr.text}[exit code: 2]`
  const result = inspect('bash', {}, { kind: 'foreground', stdout, stderr, exitCode: 2, signal: null }, stdout.text + tail)
  assert.ok(result.includes(`\n${failure}\n`))
  assert.ok(result.endsWith(tail))
})

test('pwsh keeps mid-stream warnings on success and handles long Unicode lines', () => {
  const warning = 'WARNING: deprecated option --force'
  const stdout = { text: '📁'.repeat(5000), truncated: false }
  const stderr = { text: `${'step\n'.repeat(900)}${warning}\n${'step\n'.repeat(900)}`, truncated: false }
  const result = inspect('pwsh', {}, { kind: 'foreground', stdout, stderr, exitCode: 0, signal: null }, `${stdout.text}\n[stderr]\n${stderr.text}`)
  assert.ok(result.includes('[stderr]\n'))
  assert.ok(result.includes(warning))
  assert.ok(result.endsWith('[exit code: 0]'))
})

test('a long single line keeps its diagnostic and host interruption markers', () => {
  const stdout = { text: `${'📁'.repeat(3000)} fatal: missing input\n`, truncated: false }
  const stderr = { text: '', truncated: false }
  const markers = '[timed out after 5000ms]\n[killed by signal: SIGTERM]'
  const result = inspect('bash', {}, { stdout, stderr, exitCode: null, signal: 'SIGTERM' }, stdout.text + markers)
  assert.ok(result.includes('fatal: missing input'))
  assert.ok(result.endsWith(markers))
})

test('zero counts do not crowd real shell failures out of the sample', () => {
  const progress = Array.from({ length: 500 }, (_, index) => `errors: 0 warnings=0 0 个错误 item ${index}`).join('\n')
  const failures = ['fatal: DB_OFFLINE', '10 个错误', 'errors: 10', '10 failed', 'warnings=10']
  const stdout = { text: `${progress}\n${failures.join('\n')}\n${'step\n'.repeat(80)}` }
  const value = { stdout, stderr: { text: '' }, exitCode: 1, signal: null }
  const result = inspect('bash', {}, value, stdout.text + '[exit code: 1]')
  for (const line of failures) assert.ok(result.includes(`\n${line}\n`), line)
})

test('shell prioritizes midstream test outcomes, assertions and interruptions even without the word error', () => {
  const noise = Array.from({ length: 600 }, (_, i) => 'ordinary step ' + i)
  const evidence = ['not ok 5 - sum with empty input', 'Expected: 41', 'Received: 42', 'Access denied',
    'request timed out', '✖ matrix - case 42', 'Tests: 11 passed', 'E   assert 1 == 2', '--- FAIL: TestCase']
  const stdout = { text: [...noise, ...evidence.flatMap((row, i) => [row, 'block ' + i, 'more ' + i]), ...noise].join('\n') }
  const preview = inspect('pwsh', {}, { stdout, stderr: { text: '' }, exitCode: 1 }, stdout.text + '\n[exit code: 1]')
  for (const row of evidence) assert.ok(preview.includes(row), row)
  assert.ok(preview.endsWith('[exit code: 1]'))
})

test('test status, assertion context and a real timeout survive large repeated compiler failures', () => {
  const noise = Array.from({ length: 600 }, (_, i) => 'src/' + i + '.ts error TS2307')
  const stderr = { text: [...noise, 'Expected: 17', 'request timed out', 'Tests: 20 passed', ...noise].join('\n') }
  const preview = inspect('bash', {}, { stdout: { text: '' }, stderr, exitCode: 1 }, '[stderr]\n' + stderr.text + '\n[exit code: 1]')
  for (const row of ['Expected: 17', 'request timed out', 'Tests: 20 passed', 'TS2307']) assert.ok(preview.includes(row), row)
})

test('long shell excerpts locate diagnostics after zero counts and ANSI escapes', () => {
  for (const diagnostic of ['fatal: DB_OFFLINE', '\x1b[31mfatal\x1b[0m: DB_OFFLINE', '\x1b[33mwarning\x1b[0m: deprecated']) {
    const stdout = { text: `0 errors 0 warnings ${'📁'.repeat(1600)}${diagnostic}\n` }
    const value = { stdout, stderr: { text: '' }, exitCode: 1, signal: null }
    const result = inspect('pwsh', {}, value, stdout.text + '[exit code: 1]')
    assert.ok(result.includes(diagnostic))
    assert.ok(result.isWellFormed())
  }
})

test('short pwsh receipts disclose process exit only for complete unmodified foreground output', () => {
  const stream = text => ({ text, truncated: false })
  const value = { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false,
    stdout: stream('ok\r\n'), stderr: stream('') }
  const block = text => [{ type: 'text', text, metadata: 'keep' }]
  const original = block(value.stdout.text)
  const show = (change, blocks = original) => compactBlocks('pwsh', {}, { ...value, ...change }, blocks)
  assert.deepEqual(show({}), block('ok\r\n[exit code: 0]'))
  assert.deepEqual(original, block(value.stdout.text))
  assert.deepEqual(show({ stdout: stream('') }, block('(no output)')), block('(no output)\n[exit code: 0]'))
  assert.deepEqual(show({ stdout: stream('done') }, block('done')), block('done\n[exit code: 0]'))
  for (const change of [
    { kind: 'background' }, { kind: 'promoted' }, { exitCode: 3 }, { exitCode: null },
    { signal: 'TERM' }, { timedOut: true }, { aborted: true }, { cancelled: true },
    { sandbox: { denied: true } }, { sandbox: { runnerFailed: true } }, { stopped: 'user' },
    { stdout: { ...value.stdout, truncated: true } }, { stdout: { ...value.stdout, spillPath: 'out' } },
    { stdout: { text: value.stdout.text } }, { stderr: stream('warning') },
    { stderr: { ...value.stderr, truncated: true } }, { truncated: true }, { incomplete: '' },
  ]) assert.equal(show(change), original)
  for (const text of ['other', 'ok\r\n[exit code: 0]', 'ok\r\n[policy notice]']) {
    const blocks = block(text)
    assert.equal(show({}, blocks), blocks)
  }
  const full = block('a'.repeat(4094))
  assert.equal(show({ stdout: stream(full[0].text) }, full), full)
  assert.equal(compactBlocks('pwsh', {}, value, original, false), original)
  assert.equal(compactBlocks('bash', {}, value, original), original)
})
