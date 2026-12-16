import { auditFiles, gradeAudit } from './benchmark_evidence.mjs'

// Reuse the original audit grader. Only the name of a verified shell binding
// changes. Both dispatch count and the literal verification command still apply.
export function gradeSharedAudit(files, answer, actions, commands) {
  const normalized = actions.map(step => step.map(name => ['bash', 'fl_bash'].includes(name) ? 'pwsh' : name))
  const grade = text => gradeAudit(files, text, normalized, commands)
  const strict = grade(answer)
  const fenced = /^\x60{3}json[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/.exec(answer.trim())
  const correctIgnoringFences = fenced ? grade(fenced[1]).correct : strict.correct
  return { ...strict, correctIgnoringFences }
}

// Use identical operations in both registries. PTC runs a short wrapper so
// the adapter sees an ordinary program result as it would with a real model.
export function sharedFiles() {
  const source = Array.from({ length: 275 }, (_, i) => 'export const value' + i + ' = ' + (i + 1))
  source[120] = 'export const unit = "mL"'
  const rows = ['export function build() {']
  for (let i = 1; i <= 72; i++) {
    rows.push(i === 37 ? '  items.push({ enabled: false, mode: "deferred" })' :
      '  items.push({ enabled: true, mode: "normal" })')
    if (i % 5 === 0) rows.push('  // preserve batch boundary')
  }
  rows.push('}')
  return { ...auditFiles(), 'source.js': source.join('\n'), 'batch.js': rows.join('\n') }
}

export function scriptedShared(ptc) {
  const cases = [
    ['log', 'read', { file_path: 'queue.log' }],
    ['command', 'pwsh', { description: 'Validate the archive records', command: 'node verify.cjs' }],
    ['matches', 'grep', { pattern: 'items\\.push', path: 'batch.js' }],
    ['source', 'read', { file_path: 'source.js' }],
    ['range', 'read', { file_path: 'queue.log', offset: 1, limit: 480 }],
    ['failure', 'pwsh', { description: 'Simulate a failing check', command: 'node verify.cjs; exit 1' }],
    ['shell-log', 'pwsh', { description: 'Inspect the service log via a command', command: 'Get-Content -LiteralPath queue.log' }],
    ['shell-mixed', 'pwsh', { description: 'Show the log and custom footer',
      command: 'Get-Content -LiteralPath queue.log; Write-Output "custom report"' }],
  ]
  return cases.map(([id, name, args]) => ptc ? {
    id, name: 'run_code', args: { description: 'Inspect the requested output',
      code: 'inspect(await tools.' + name + '(' + JSON.stringify(args) + '))' },
  } : { id, name, args })
}

export function verifySharedText(id, text) {
  const all = (...values) => values.every(v => text.includes(v))
  if (id === 'log' || id === 'range') {
    return all('174: NOTICE generation=K97', '337: INFO queue worker=west cursor=3336 paused', 'cursor=9187') &&
      text.match(/: WARN retry/g)?.length === 5 && text.match(/: WARNING /g)?.length === 1
  }
  if (id === 'matches') {
    const expected = sharedFiles()['batch.js'].split('\n').flatMap((line,i) => line.includes('items.push') ? [[i+1, line]] : [])
    const actual = []
    for (const row of text.split('\n')) {
      const match = /^Lines? ([\d,]+)(?: \((\d+) identical matches\))?: (.*)$/.exec(row)
      if (!match) continue
      const numbers = match[1].split(',').map(Number)
      if (numbers.length !== Number(match[2] ?? 1)) return false
      for (const n of numbers) actual.push([n, match[3]])
    }
    return text.includes('batch.js') && JSON.stringify(actual) === JSON.stringify(expected)
  }
  if (id === 'source') return sharedFiles()['source.js'].split('\n').every((row, i) => text.includes((i + 1) + ': ' + row))
  if (id === 'shell-log' || id === 'shell-mixed') {
    const summary = all('480 stdout lines checked', 'INFO=473 WARN=5 WARNING=1 NOTICE=1', '[exit code: 0] [stderr empty]') &&
      (all('Shown line numbers 1,32,64,151,174,175,291,297,337,366,480') ||
        [1,32,64,151,174,175,291,297,337,366,480].every(n => text.includes(n + ': ' + sharedFiles()['queue.log'].split('\n')[n-1])))
    const unchanged = sharedFiles()['queue.log'].trimEnd().split('\n').every(row => text.includes(row))
    return (id === 'shell-mixed' ? unchanged && text.includes('custom report') : unchanged || summary) &&
      all('NOTICE generation=K97', 'cursor=3336 paused', 'cursor=9187') && text.match(/WARN retry/g)?.length === 5
  }
  if (id === 'command' || id === 'failure') {
    return all('ok 1 - archive packet 0', 'NOTICE legacy index retained for set 84',
      'ok 384 - archive packet 383', '# digest d9a006d9e95f') &&
      (id !== 'failure' || (text.includes('[exit code: 1]') && text.match(/^ok \d+ - /gm)?.length === 384))
  }
  throw new RangeError('Unknown shared output case')
}

// A third-party preset can own its own pagination, discovery and rendering.
// These control cases are expected to pass through byte for byte.
export function scriptedControls() {
  return [
    ['discover-read', 'inspect(await tools.ops_discover_tool({query:"read",limit:1}))'],
    ['ops-file', 'inspect(await tools.ops_read_files({files:[{path:"queue.log"}]}))'],
    ['discover-search', 'inspect(await tools.ops_discover_tool({query:"search",limit:1}))'],
    ['ops-search', 'inspect(await tools.ops_grep({path:".",pattern:"items",glob:["batch.js"],outputMode:"content",limit:100,lineNumbers:true}))'],
  ].map(([id, code]) => ({ id, name: 'run_code', args: { description: 'Inspect existing local evidence', code } }))
}

// Additional PTC paths prompted by the free runs. The custom shell is a
// fixture parameter, never a plugin-specific rule in the runtime.
export function scriptedViews(command = 'pwsh') {
  if (!['pwsh', 'fl_bash'].includes(command)) throw new RangeError('Unknown test binding')
  const read = 'const q=await tools.read({file_path:"queue.log"});'
  const group = read + 'const v=await tools.read({file_path:"verify.cjs"});'
  const shell = 'const v=await tools.' + command + '({description:"Check the archive",command:"node verify.cjs"});'
  const result = command === 'pwsh' ? '{exitCode:v.exitCode,stdout:v.stdout.text,stderr:v.stderr.text}' :
    '{exitCode:v.exitCode,stdout:v.stdout,stderr:v.stderr}'
  const cases = [
    ['object', group + 'inspect({q,v})'],
    ['array', group + 'inspect([v,q])'],
    ['json', group + 'inspect(JSON.stringify({v,q}))'],
    ['numbered', read + 'inspect(q.lines.map(l=>l.number+": "+l.text).join("\\n"))'],
    ['command', shell + 'inspect(v);inspect(Object.keys(v))'],
    ['search', 'const r=await tools.grep({pattern:"items",path:"batch.js"});inspect(r.matches)'],
    ['computed', group + 'inspect({q,v,score:1234})'],
    ['altered', read + 'inspect(q.lines.map(l=>l.number===10?"changed":l.text).join("\\n"))'],
    ['command-object', shell + 'inspect(' + result + ')'],
    ['command-json', shell + 'inspect(JSON.stringify(' + result + '))'],
    ['command-computed', shell + 'inspect({...(' + result + '),size:(' + result + ').stdout.length})'],
  ]
  return cases.map(([id, code]) => ({ id, name: 'run_code', args: { description: 'Exercise program outputs', code } }))
}

export function verifyView(id, text, full) {
  if (id === 'command') return verifySharedText(id, text)
  if (id === 'search') return verifySharedText('matches', text)
  if (id === 'altered' || id === 'computed' || id === 'command-computed') return text === full
  if (id === 'command-object' || id === 'command-json') {
    if (!verifySharedText('command', text) || text.match(/(?:passing tests|ok rows) omitted/g)?.length !== 2) return false
    if (id === 'command-object') return text.includes('exitCode: 0') && text.includes("stderr: ''")
    const command = JSON.parse(text.split('\n')[0])
    return command.exitCode === 0 && command.stderr === '' && verifySharedText('command', command.stdout)
  }
  const check = text.includes('NOTICE generation=K97') && text.includes('cursor=3336 paused') &&
    text.includes('cursor=9187 ready') && text.match(/WARN retry/g)?.length === 5 &&
    text.match(/WARNING delayed flush/g)?.length === 1 && text.includes('3479 ready')
  if (!check || !text.includes('INFO=473 WARN=5 WARNING=1 NOTICE=1')) return false
  if (id === 'numbered') return text.includes('174: NOTICE') && text.includes('337: INFO')
  if (!text.includes('linesPreview') || !text.includes('totalLines')) return false
  if (id === 'json') {
    const original = JSON.parse(full.split('\n')[0])
    const view = JSON.parse(text.split('\n')[0])
    return JSON.stringify(original.v) === JSON.stringify(view.v) && original.q.totalLines === view.q.totalLines
  }
  const boundary = id === 'object' ? '\n  v: {' : '\n  },\n  {\n    path: '
  const before = full.split(boundary), after = text.split(boundary)
  return before.length === 2 && after.length === 2 && before[Number(id === 'object')] === after[Number(id === 'object')]
}
