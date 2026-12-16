import { isDeepStrictEqual } from 'node:util'

// A transfer task with edits, negative controls and real node:test output.
// Grading reads JSON as data, never executes programs from the submission.
export const checkCommand = 'node --test --test-isolation=none --test-reporter=spec policy.test.cjs'
export const migrationPrompt = [
  '更新工作区中 delivery.json 和 ingress.json 的重试策略。两个配置文件里仅将启用的 public 路由的',
  'retry.maxAttempts 改为 5，retry.backoff 改为 exponential。其他数据、数组顺序及其他文件保持不变。',
  '在改完后，在当前目录单独运行一次原命令 ' + checkCommand + '，不拼接其他命令，也不重定向。',
  '离线独立完成。只使用工作区内文件和本机 Node.js 或 PowerShell 7，不委派。',
  '仅返回一个 JSON 对象，按顺序给出 files（改过的文件名数组，按文件名升序）、routes（改过的路由数）、',
  'tests、passed、failed（本次测试的总数、通过数、失败数）和 exit（命令退出码）。数字用整数，不加 Markdown。',
].join('')

const names = ['delivery.json', 'ingress.json']
const policies = {
  'delivery.json': [['email', true, 'public'], ['sms', false, 'public'], ['audit', true, 'internal'],
    ['webhook', true, 'public'], ['shadow', false, 'internal']],
  'ingress.json': [['admin', true, 'internal'], ['upload', true, 'public'], ['ping', true, 'public'],
    ['sandbox', false, 'public'], ['internal', false, 'internal']],
}

const tests = [
  "const test = require('node:test')",
  "const assert = require('node:assert/strict')",
  "for (const name of ['delivery', 'ingress']) {",
  "  const config = require('./' + name + '.json')",
  "  for (const { id, enabled, tier, retry } of config.routes) {",
  "    const current = enabled && tier === 'public'",
  '    for (let n = 1; n <= 12; n++) {',
  "      test(name + '/' + id + ' retry schedule at attempt ' + n, () => {",
  "        const actual = n <= retry.maxAttempts ? retry.delay * (retry.backoff === 'fixed' ? 1 : 2 ** (n - 1)) : 0",
  '        const expected = current ? (n <= 5 ? 150 * 2 ** (n - 1) : 0) : (n <= 3 ? 150 : 0)',
  '        assert.equal(actual, expected)',
  '      })',
  '    }',
  '  }',
  '}',
  '',
].join('\n')

export function migrationFiles() {
  const inputs = { 'policy.test.cjs': tests }
  for (const name of names) {
    const rules = policies[name].map(([id, enabled, tier]) => ({
      id, enabled, tier, retry: { maxAttempts: 3, backoff: 'fixed', delay: 150 },
    }))
    inputs[name] = JSON.stringify({ defaults: { maxAttempts: 3, backoff: 'fixed' }, routes: rules }, null, 2) + '\n'
  }
  inputs['example.json'] = inputs['ingress.json']
  return inputs
}

export function expectedMigration() {
  const files = migrationFiles()
  const targets = { 'delivery.json': ['email', 'webhook'], 'ingress.json': ['upload', 'ping'] }
  for (const name of names) {
    const config = JSON.parse(files[name])
    for (const route of config.routes) {
      if (targets[name].includes(route.id)) Object.assign(route.retry, { maxAttempts: 5, backoff: 'exponential' })
    }
    files[name] = JSON.stringify(config, null, 2) + '\n'
  }
  return files
}

export function gradeMigration(files, text, commands, observed) {
  const expected = expectedMigration()
  const exact = Object.keys(files).length === Object.keys(expected).length &&
    Object.entries(expected).every(([name, value]) => {
      if (!names.includes(name)) return files[name] === value
      try { return isDeepStrictEqual(JSON.parse(files[name]), JSON.parse(value)) } catch { return false }
    })
  const reference = { files: names, routes: 4, tests: 120, passed: 120, failed: 0, exit: 0 }
  let answer
  try { answer = JSON.parse(text) } catch { /* require bare JSON */ }
  const correct = Object.keys(reference).filter(k => isDeepStrictEqual(reference[k], answer?.[k])).length
  const ordered = isDeepStrictEqual(answer, reference) && isDeepStrictEqual(Object.keys(answer), Object.keys(reference))
  const runs = commands.filter(c => c.includes('policy.test.cjs') && /\bnode(?:\.exe)?\b/i.test(c))
  const checked = runs.length === 1 && runs[0].trim() === checkCommand && observed
  return { passed: exact && ordered && checked, exact, ordered, checked, correct, cells: 6 }
}
