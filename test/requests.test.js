import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../src/hooks.js'

const message = (role, text) => Object.freeze({ role, content: [{ type: 'text', text }] })
const usage = { inputTokens: 80, cacheReadTokens: 20, cacheWriteTokens: 3, outputTokens: 25, reasoningTokens: 10 }

function setup(metrics = true) {
  const reports = []
  const events = new Map()
  let estimates = 0
  const ctx = {
    on: (key, handler) => events.set(key, handler),
    emit: (key, report) => {
      assert.equal(key, 'infocus/request')
      reports.push(report)
    },
    get: () => ({ estimateMessage() { estimates++; return 15 } }),
  }
  apply(ctx, { metrics })
  function agent() {
    const header = { config: { provider: 'private-provider', model: 'private-model' }, tools: [{ name: 'private-tool' }] }
    const messages = [message('system', 'private-system'), message('user', 'private-user')]
    const session = { id: 'private-session', requestHeader: () => header, deriveMessages: () => messages.slice(),
      surface: { contentGeneration: 0 } }
    const frame = f => events.get('agent/assistant-stream')({ agent: { session }, frame: f })
    const start = (attemptId = 'private-attempt', turn = 1, step = 1) => {
      frame({ type: 'start', attemptId, turn, step })
      const chunk = chunk => frame({ type: 'chunk', attemptId, chunk })
      return {
        chunk, bill: usage => chunk({ type: 'usage', usage }),
        end: (eventType = 'assistant/message') => frame({ type: 'end', attemptId,
          outcome: eventType ? { kind: 'committed', eventType } : { kind: 'abandoned' } }),
      }
    }
    return { session, header, messages, start }
  }
  return { ctx, events, reports, agent, estimates: () => estimates }
}

test('request observer is opt-in and counts only the final disjoint usage snapshot', () => {
  assert.ok(!setup(false).events.has('agent/assistant-stream'))
  const { reports, agent, estimates } = setup()
  const a = agent()
  const first = a.start()
  first.bill({ ...usage, inputTokens: 7 })
  first.chunk({ type: 'reasoning-delta', text: 'private-reasoning' })
  first.bill({ ...usage, arbitrary: 'private-extension' })
  first.end()
  first.end()
  assert.equal(reports.length, 1)
  assert.equal(reports[0].profile.prefix, null)
  assert.equal(reports[0].profile.roles.user.estimate, 15)
  assert.equal(reports[0].inputDelta, null)
  assert.ok(reports[0].firstDeltaMs >= 0)
  assert.deepEqual(reports[0].usage, { input: 103, cached: 20, uncached: 80, cacheWrite: 3,
    output: 25, reasoning: 10, otherOutput: 15, total: 128 })
  reports[0].usage.input = 0
  a.messages.push(message('assistant', 'private-code'), message('tool', 'private-path'))
  const second = a.start('b', 1, 2)
  second.bill({ inputTokens: 35, outputTokens: 2, cacheReadTokens: 100 })
  second.end()
  const r = reports[1]
  assert.equal(r.profile.prefix.commonMessages, 2)
  assert.ok(r.profile.prefix.commonBytes > 0)
  assert.equal(r.profile.suffix.system.count, 0)
  assert.equal(r.profile.suffix.tool.count, 1)
  assert.equal(r.profile.suffix.assistant.count, 1)
  assert.equal(estimates(), 4)
  assert.equal(r.inputDelta, 32)
  assert.equal(r.deltaMinusPreviousOutput, 7)
  assert.equal(r.previousInputMinusCached, 3)
  assert.equal(r.usage.cacheWrite, null)
  assert.equal(r.usage.reasoning, null)
  assert.equal(r.usage.otherOutput, null)
  assert.doesNotMatch(JSON.stringify(reports), /private-|[a-f0-9]{64}/)
})

test('history replacement, tools and route changes are distinct from usage and cache hits', () => {
  const { reports, agent } = setup()
  const a = agent()
  const run = () => { const r = a.start(); r.bill(usage); r.end() }
  run()
  a.messages[1] = message('user', 'replacement')
  a.header.tools.push({ name: 'new' })
  a.session.surface.contentGeneration++
  run()
  const p = reports[1].profile.prefix
  assert.equal(p.historyPreserved, false)
  assert.equal(p.commonMessages, 1)
  assert.ok(p.surfaceChanged && p.toolsChanged && !p.routeChanged)
  a.header.config.model = 'new-model'
  run()
  assert.ok(reports[2].profile.prefix.routeChanged)
  assert.equal(reports[2].inputDelta, null)
})

test('interleaved agents, retries and missing usage keep independent request counters', () => {
  const { reports, agent } = setup()
  const a = agent(), b = agent()
  const one = a.start('one'), two = b.start('two')
  one.bill(usage)
  two.end(null)
  one.end('assistant/attempt')
  const retry = a.start('retry')
  one.bill({ inputTokens: 1, outputTokens: 1 })
  one.end()
  retry.end()
  const next = a.start('next', 2)
  next.bill(usage)
  next.end()
  assert.deepEqual(reports.map(r => r.outcome), ['abandoned', 'attempt', 'message', 'message'])
  assert.deepEqual(reports.map(r => r.request), [1, 1, 2, 3])
  assert.notEqual(reports[0].stream, reports[1].stream)
  assert.equal(reports[1].stream, reports[3].stream)
  assert.equal(reports[2].usage, null)
  assert.equal(reports[2].firstDeltaMs, null)
  assert.equal(reports[3].inputDelta, null)
  assert.equal(reports[3].turn, 2)
})

test('turn usage separates tool responses, stops, retries and unknown outcomes without retaining content', () => {
  const { reports, agent } = setup()
  const a = agent()
  function run(turn, kind, outcome, bill = usage) {
    const stream = a.start('attempt-' + reports.length, turn, reports.length + 1)
    for (let index = 0; index < 3; index++) {
      stream.chunk({ type: 'tool-call-delta', index, argumentsDelta: 'private-argument' })
    }
    if (bill) stream.bill(bill)
    stream.chunk({ type: 'finish', reason: { kind, text: 'private-text' } })
    stream.end(outcome)
    return reports.at(-1)
  }
  const first = run(1, 'tool-calls')
  assert.equal(first.finish, 'tool-calls')
  assert.deepEqual(first.turnUsage.tools, { requests: 1, output: 25 })
  first.turnUsage.tools.output = 999
  const again = run(1, 'tool-calls', 'assistant/attempt')
  assert.equal(again.finish, null)
  assert.deepEqual(again.turnUsage.other, { requests: 1, output: 25 })
  run(1, 'tool-calls')
  const last = run(1, 'stop')
  assert.deepEqual(last.turnUsage, {
    turn: 1, requests: 4, missingUsage: 0, firstUncached: 80, laterUncached: 240,
    tools: { requests: 2, output: 50 }, stop: { requests: 1, output: 25 }, other: { requests: 1, output: 25 },
  })
  assert.deepEqual(again.turnUsage.tools, { requests: 1, output: 25 })
  const unknown = run(2, 'private-finish', undefined, null)
  assert.equal(unknown.finish, null)
  assert.equal(unknown.turnUsage.firstUncached, null)
  assert.equal(unknown.turnUsage.other.output, null)
  const lost = run(2, 'tool-calls', null, null)
  assert.equal(lost.turnUsage.laterUncached, null)
  const fresh = run(2, 'tool-calls')
  assert.deepEqual(fresh.turnUsage.tools, { requests: 1, output: 25 })
  assert.equal(fresh.turnUsage.other.output, null)
  assert.equal(fresh.turnUsage.laterUncached, null)
  assert.equal(fresh.turnUsage.missingUsage, 2)
  assert.equal(run(null, 'stop').turnUsage, null)
  assert.doesNotMatch(JSON.stringify(reports), /private-|[a-f0-9]{64}/)
})

test('missing meter, unavailable history and broken subscribers cannot disrupt the stream', () => {
  const { agent, reports, ctx } = setup()
  const a = agent()
  delete ctx.get
  a.start().end()
  assert.equal(reports[0].profile.roles.system.estimate, null)
  a.session.deriveMessages = () => { throw new Error('no projection') }
  const r = a.start()
  r.bill(usage)
  r.end()
  assert.equal(reports[1].profile, null)
  assert.equal(reports[1].usage.total, 128)
  ctx.emit = () => { throw new Error('subscriber') }
  assert.doesNotThrow(() => a.start().end())
})
