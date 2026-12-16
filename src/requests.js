import { createHash } from 'node:crypto'

const roles = ['system', 'developer', 'user', 'assistant', 'tool', 'other']
const digest = json => createHash('sha256').update(json).digest('hex')
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null
let nextStream = 0

// DSH usage counters are disjoint. Missing optional components must remain
// distinguishable from measured zeros. Only the final usage snapshot counts.
function counters(usage) {
  const uncached = count(usage?.inputTokens)
  const output = count(usage?.outputTokens)
  if (uncached === null || output === null) return null
  const cached = count(usage.cacheReadTokens)
  const cacheWrite = count(usage.cacheWriteTokens)
  const input = uncached + (cached ?? 0) + (cacheWrite ?? 0)
  const reasoning = count(usage.reasoningTokens)
  return { input, uncached, cached, cacheWrite, output, reasoning,
    otherOutput: reasoning !== null && reasoning <= output ? output - reasoning : null,
    total: input + output }
}

// deriveMessages() shares immutable objects across requests. Never retain
// bodies, provider metadata, session identifiers, or tool arguments in reports.
function describe(message, meter, memo) {
  const saved = memo.get(message)
  if (saved) return saved
  const json = JSON.stringify(message)
  const item = {
    role: roles.includes(message.role) ? message.role : 'other',
    key: digest(json), bytes: Buffer.byteLength(json),
    estimate: count(meter?.estimateMessage?.(message)),
  }
  if (Object.isFrozen(message)) memo.set(message, item)
  return item
}

function summarize(messages) {
  const out = Object.fromEntries(roles.map(role => [role, { count: 0, bytes: 0, estimate: 0 }]))
  for (const item of messages) {
    const part = out[item.role]
    part.count++
    part.bytes += item.bytes
    part.estimate = item.estimate === null || part.estimate === null ? null : part.estimate + item.estimate
  }
  return out
}

// This compares the logical, pre-adapter request. Cache markers, image
// pricing, routing and any serialization differences are provider-owned.
function snapshot(session, previous, meter, memo) {
  const header = session.requestHeader()
  const tools = JSON.stringify(header?.tools ?? [])
  const config = header?.config ?? {}
  const messages = session.deriveMessages().map(m => describe(m, meter, memo))
  const state = {
    keys: messages.map(m => m.key), tools: digest(tools),
    route: digest(JSON.stringify([config.provider, config.model, config.reasoningEffort])),
    generation: session.surface?.contentGeneration,
  }
  let common = 0
  let commonBytes = 0
  while (common < messages.length && state.keys[common] === previous?.keys[common]) {
    commonBytes += messages[common++].bytes
  }
  const prefix = previous ? {
    commonMessages: common, commonBytes,
    previousMessages: previous.keys.length, historyPreserved: common === previous.keys.length,
    toolsChanged: state.tools !== previous.tools, routeChanged: state.route !== previous.route,
    surfaceChanged: state.generation !== previous.generation,
  } : null
  const profile = {
    messages: messages.length, roles: summarize(messages), suffix: summarize(messages.slice(common)),
    tools: { count: header?.tools?.length ?? 0, bytes: header?.tools?.length ? Buffer.byteLength(tools) : 0,
      estimate: header?.tools?.length ? Math.ceil(tools.length / 4) + 4 : 0 },
    prefix,
  }
  return { state, profile }
}

// A response that requests tools can include reasoning, prose and several
// parallel calls. Count the entire response once. A stop is a protocol event,
// never evidence that the user's task passed. No reply text is inspected.
function turnUsage(state, turn, finish, usage) {
  if (!Number.isSafeInteger(turn)) {
    state.tally = undefined
    return null
  }
  if (state.tally?.turn !== turn) {
    state.tally = { turn, requests: 0, missingUsage: 0, firstUncached: null, laterUncached: 0,
      tools: { requests: 0, output: 0 }, stop: { requests: 0, output: 0 }, other: { requests: 0, output: 0 } }
  }
  const totals = state.tally
  const group = totals[finish === 'tool-calls' ? 'tools' : finish === 'stop' ? 'stop' : 'other']
  totals.requests++
  group.requests++
  if (!usage) totals.missingUsage++
  if (totals.requests === 1) totals.firstUncached = usage?.uncached ?? null
  else totals.laterUncached = usage && totals.laterUncached !== null ? totals.laterUncached + usage.uncached : null
  group.output = usage && group.output !== null ? group.output + usage.output : null
  return { ...totals, tools: { ...totals.tools }, stop: { ...totals.stop }, other: { ...totals.other } }
}

// Agent-scoped, read-only frames pair retries and aborted attempts as well as
// successful ones. No global llm/stream middleware or adapter interception.
export function observeRequests(ctx, accepts) {
  const sessions = new WeakMap()
  const memo = new WeakMap()
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const session = agent.session
    if (!session) return
    let state = sessions.get(session)
    if (frame.type === 'start') {
      if (accepts) {
        try {
          if (!accepts(agent)) return
        } catch {
          return
        }
      }
      if (!state) {
        state = { stream: ++nextStream, request: 0 }
        sessions.set(session, state)
      }
      const started = performance.now()
      let current
      try {
        current = snapshot(session, state.previous, ctx.get?.('tokenMeter'), memo)
      } catch {
        // A missing or incompatible projection must not discard real usage.
      }
      state.pending = { id: frame.attemptId, started, turn: frame.turn, step: frame.step,
        request: ++state.request, current, firstDeltaMs: null, usage: null, finish: null }
      return
    }
    const pending = state?.pending
    if (!pending || frame.attemptId !== pending.id) return
    if (frame.type === 'chunk') {
      const chunk = frame.chunk
      if (chunk.type === 'usage') pending.usage = counters(chunk.usage)
      if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind
        pending.finish = kind === 'tool-calls' || kind === 'stop' ? kind : null
      }
      if (pending.firstDeltaMs === null && ['text-delta', 'reasoning-delta', 'tool-call-delta'].includes(chunk.type)) {
        pending.firstDeltaMs = performance.now() - pending.started
      }
      return
    }
    if (frame.type !== 'end') return
    const { started, turn, step, request, current, firstDeltaMs, usage } = pending
    const prior = state.usage
    const comparable = usage && prior && current?.profile.prefix?.routeChanged === false
    const inputDelta = comparable ? usage.input - prior.input : null
    state.previous = current?.state
    // Subscribers own their copy of the counters.
    state.usage = usage && { input: usage.input, output: usage.output }
    state.pending = undefined
    const outcome = frame.outcome?.kind === 'committed'
      ? frame.outcome.eventType === 'assistant/message' ? 'message' : 'attempt'
      : 'abandoned'
    const finish = outcome === 'message' ? pending.finish : null
    const report = {
      stream: state.stream, request, turn, step, outcome, finish,
      turnUsage: turnUsage(state, turn, finish, usage),
      elapsedMs: performance.now() - started, firstDeltaMs, profile: current?.profile ?? null, usage,
      inputDelta, deltaMinusPreviousOutput: comparable ? inputDelta - prior.output : null,
      previousInputMinusCached: comparable && usage.cached !== null ? prior.input - usage.cached : null,
    }
    try { ctx.emit('infocus/request', report) } catch { /* Diagnostics cannot veto a model call. */ }
  })
}
