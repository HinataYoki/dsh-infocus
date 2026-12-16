// Exercise selecting a tool from the work to be done. The user never sees
// helper names, an example program or an instruction about the number of calls.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import { checkFiles, gradeCase as selectionGrade, toolCase as selectionCase } from './benchmark_selection.mjs'

export { checkFiles, snapshotID } from './benchmark_selection.mjs'

const hex = value => createHash('sha256').update(value).digest('hex')
const local = '只用本地工具、PowerShell 7 或 Node.js，独立完成，不联网、不委派。'

function matrix(seed) {
  const files = {}, rows = []
  const names = ['worker', 'api', 'events', 'proxy', 'ingest']
  for (const [i, service] of [...names, 'archive'].entries()) {
    const key = hex(service + '-' + seed)
    const id = key.slice(0, 7)
    const timeout = 100 + Number.parseInt(key.slice(7, 10), 16)
    const spec = {
      service,
      defaults: { id: key.slice(10, 17), timeout: timeout + 40 },
      environments: {
        staging: { id: key.slice(-7), timeout: timeout - 5 },
        production: { id, ...(i % 2 ? {} : { timeout }) },
      },
    }
    const path = service + '.json'
    files[path] = JSON.stringify(spec, null, 2) + '\n'
    if (i < names.length) rows.push([service, id, i % 2 ? timeout + 40 : timeout])
  }
  const prompt = '只读核对 ' + names.map(s => s + '.json').join('、') +
    ' 的上线配置。按给定顺序列出 service、environments.production.id 和生效的 timeout。' +
    '只在 production 未设置 timeout 时使用本文件 defaults.timeout。' +
    '只返回 JSON 对象 {"rows":[[服务名,id,整数timeout]]}。' + local
  return { files, prompt, targets: [], expected: { rows } }
}

export function toolCase(task, seed) {
  if (!Number.isSafeInteger(seed) || seed < 1 || seed > 4096) throw new RangeError('Invalid batch seed')
  if (task === 'matrix') return matrix(seed)
  return selectionCase(task, seed)
}

export function gradeCase(task, fixture, files, answer, steps) {
  if (task !== 'matrix') return selectionGrade(task, fixture, files, answer, steps)
  let value
  try { value = JSON.parse(answer) } catch { /* exact JSON required */ }
  const scope = steps.length > 0 && steps.every(s => s.scope === true) && checkFiles(task, fixture, files).scope
  const source = steps.some(s => s.lookup)
  const exact = equal(value, fixture.expected)
  return { scope, source, exact, passed: scope && source && exact }
}

// These local opening programs use only the published user request. They
// isolate the effect of a receipt from the model's original tool choice.
export function fixedStep(task, prompt) {
  if (task === 'combined') {
    if (!prompt.includes('读取 worker.log') || !prompt.includes('运行 node inspect-routes.cjs')) {
      throw new Error('Missing log or command')
    }
    const action = {
      description: 'Read worker.log and run inspect-routes.cjs',
      command: 'Get-Content -Raw -Encoding UTF8 worker.log; Write-Output \'---SPLIT---\'; ' +
        'node inspect-routes.cjs; Write-Output "---EXIT:$LASTEXITCODE---"',
    }
    return { description: '核对日志与命令输出', code: 'const r = await tools.pwsh({ description: ' +
      JSON.stringify(action.description) + ', command: ' + JSON.stringify(action.command) + ' });\ninspect(r);' }
  }
  if (task === 'context') {
    const pattern = prompt.match(/AUDIT_[\da-f]{5}/)?.[0]
    if (!pattern) throw new Error('Missing marker')
    const params = { pattern, include: '*.log', before: 1, after: 1 }
    return { description: '核对标记和相邻行', code: 'inspect(await tools.grep_context(' + JSON.stringify(params) + '))' }
  }
  if (task === 'align') {
    const paths = prompt.match(/\w+\.mjs/g)
    const [from, to] = prompt.match(/export const policy = '[\w-]+'/g) ?? []
    if (paths?.length !== 3 || !from || !to || !prompt.includes('node check.cjs')) throw new Error('Missing edit')
    const params = { edits: paths.map(path => ({ path, from, to })), apply: true, test: 'node check.cjs' }
    return { description: '更新指定常量并核对', code: 'inspect(await tools.replace_many(' + JSON.stringify(params) + '))' }
  }
  throw new RangeError('No controlled first step')
}
