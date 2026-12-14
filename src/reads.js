import { hostCalls, isInternal } from './code-tools.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { activity, ReadPool } from './activity.js'
import { createCompletion, fileBytes, hostPages } from './complete.js'

export const name = 'infocus-reads'
export const inject = ['infocusUpstream', 'tools']

const maxSize = 2 * 1024 * 1024
const snapshotBytes = 4 * 1024 * 1024
const readOnly = new Set(['read', 'grep', 'glob', 'read_files', 'grep_context'])

// Only share immutable text. Authorization, stat, rendering and range selection
// still run per invocation. A fresh generation fences outstanding reads at writes.
function generation() {
  return { texts: new Map(), bytes: 0 }
}

// Only repair a conventional update patch with unambiguous framing.
// Never change additions, deletions, file names or any actual context text.
export function normalizePatch(input) {
  if (typeof input !== 'string' || !input.startsWith('*** Begin Patch\n') ||
      !/\n\*\*\* End(?: of)? Patch\n?$/.test(input)) return input
  const rows = input.split('\n')
  const end = rows.length - (rows.at(-1) === '' ? 2 : 1)
  let inHunk = false
  let update = false
  for (let i = 1; i < end; i++) {
    const row = rows[i]
    if (row.startsWith('*** Update File: ')) { update = true; inHunk = false; continue }
    if (!update) return input
    if (row === '@@' || row.startsWith('@@ ')) { inHunk = true; continue }
    if (row === '*** End of File') { inHunk = false; continue }
    if (!inHunk) return input
    if (row === '}' && /^[+-]/.test(rows[i-1])) rows[i] = ' }'
    else if (!/^[ +\-]/.test(row)) return input
  }
  rows[end] = '*** End Patch'
  return rows.join('\n')
}

export async function compatibleCall(name, args, call) {
  if (name === 'apply_patch') {
    const input = normalizePatch(args?.input)
    if (input !== args?.input) return { value: await call(name, { ...args, input }) }
  }
  if (name !== 'grep' || typeof args?.pattern !== 'string') return
  // Literal prefix and literal negative suffixes only. No arbitrary JS regex.
  const match = /^([A-Za-z0-9_]{1,128})\(\?!([A-Za-z0-9_]{1,64}(?:\|[A-Za-z0-9_]{1,64}){0,15})\)$/.exec(args.pattern)
  if (!match) return
  const [, prefix, suffixes] = match
  const excluded = suffixes.split('|')
  const result = await call(name, { ...args, pattern: prefix })
  const matches = result.matches.filter(({ line }) => {
    for (let at = line.indexOf(prefix); at >= 0; at = line.indexOf(prefix, at + 1)) {
      if (!excluded.some(s => line.startsWith(s, at + prefix.length))) return true
    }
    return false
  })
  return { value: { ...result, matches } }
}

export function createReadLayer(files, tools, { executionCompat = true, outputDenoise = false, parallelReads = 10 } = {}) {
  const active = new AsyncLocalStorage()
  const programs = new Map()
  const scopes = new WeakMap()
  const snapshots = new WeakMap()
  const continuations = new WeakMap()
  const { complete, preview, release } = createCompletion(files, (exec, check) => hostPages(tools, exec, check, continuations), !outputDenoise)

  async function dispatch(exec, next) {
    if (exec.name === 'run_code' && exec.token) {
      if (!exec.host && exec.agent?.session) {
        let state = snapshots.get(exec.agent)
        if (!state) {
          state = { current: generation() }
          snapshots.set(exec.agent, state)
        }
        scopes.set(exec.token, { agent: exec.agent, state, barriers: 0, pool: new ReadPool(parallelReads) })
      }
      try { return await next() } finally {
        scopes.delete(exec.token)
        if (outputDenoise) release(exec.token)
      }
    }
    const scope = scopes.get(exec.parent?.token)
    if (scope && exec.name === 'read' && !exec.host && !continuations.has(exec)) {
      const stats = activity(exec.parent.token)
      return scope.pool.run(exec.signal, async () => {
        if (stats) stats.peakReads = Math.max(stats.peakReads, ++stats.active)
        try { return await invoke(exec, next, scope) } finally { if (stats) stats.active-- }
      })
    }
    if (scope && !readOnly.has(exec.name)) {
      scope.state.current = undefined
      scope.barriers++
      try { return await invoke(exec, next) } finally {
        if (--scope.barriers === 0) scope.state.current = generation()
      }
    }
    return invoke(exec, next, scope)
  }

  async function invoke(exec, next, scope) {
    if (executionCompat && (exec.name === 'apply_patch' || exec.name === 'grep') && exec.parent?.token &&
        exec.agent?.session && !exec.host && !exec.parent.host && !isInternal(exec) &&
        exec.definition && tools?.selectRoot?.(exec.agent)?.binding?.(exec.name, exec.agent, exec.toolStep) === exec.definition) {
      const result = await compatibleCall(exec.name, exec.arguments, hostCalls(tools, exec))
      if (result) return result
    }
    if (exec.name !== 'read' || !exec.parent?.token || !exec.agent?.session || exec.host || exec.parent.host) return next()
    const args = exec.arguments
    const continuation = continuations.get(exec)
    const whole = !continuation && args?.file_path && args.offset === undefined && args.limit === undefined
    const snapshot = scope?.agent === exec.agent ? scope.state.current : undefined
    const call = { agent: exec.agent, token: exec.parent.token, whole, continuation, snapshot, scope }
    if (!whole && !continuation) return active.run(call, next)
    return active.run(call, async () => {
      try {
        const result = await next()
        if (continuation) {
          continuation.observed = call.check
          return result
        }
        return await complete(exec, result, call.check)
      } finally {
        call.check = undefined
      }
    })
  }

  function record(check, target, info, signal) {
    check.size = info?.size
    if (info?.type === 'file' && typeof info.version === 'string' && info.version &&
        Number.isSafeInteger(info.size) && info.size >= 0 && info.size <= maxSize &&
        typeof target.targetKey === 'string' && target.targetKey) {
      check.target = target
      check.version = info.version
      check.signal = signal
    }
  }

  async function stat(target, signal) {
    const call = active.getStore()
    if (!call) return files.stat(target, signal)
    const stats = activity(call.token)
    if (stats) stats.stats++
    const check = {}
    call.check = check
    const info = await files.stat(target, signal)
    record(check, target, info, signal)
    return info
  }

  async function readRegular(path, options) {
    const call = active.getStore()
    const stats = activity(call?.token)
    if (stats) stats.regularLoads++
    const result = await files.readRegular(path, options)
    if ((call?.whole || call?.continuation) && result.target) {
      const check = call.check = {}
      record(check, result.target, result.info, options.signal)
      if (call.whole && result.status === 'file' && check.version && check.size <= fileBytes) check.text = result.content
    }
    return result
  }

  async function readText(target, signal) {
    const call = active.getStore()
    const stats = activity(call?.token)
    const load = signal => {
      if (stats) stats.textLoads++
      return files.readText(target, signal)
    }
    const check = call?.check
    if (!signal || !check || check.target !== target || check.signal !== signal) return load(signal)
    signal.throwIfAborted()
    const key = JSON.stringify([target.targetKey, target.displayPath, check.version, check.size])
    const snapshot = call.snapshot
    if (call.scope && (!snapshot || snapshot !== call.scope.state.current)) {
      const text = await load(signal)
      signal.throwIfAborted()
      if (call.whole && check.size <= fileBytes) check.text = text
      return text
    }
    const cached = snapshot?.texts.get(key)
    if (cached !== undefined) {
      if (stats) stats.cached++
      if (call.whole && check.size <= fileBytes) check.text = cached
      return cached
    }
    // Never join a pending read across a mutation boundary.
    const owner = snapshot ?? call.token
    const pending = programs.get(owner) ?? new Map()
    let entry = pending.get(key)
    if (entry && (entry.agent !== call.agent || entry.controller.signal.aborted)) return load(signal)
    if (entry && stats) stats.joined++
    if (!entry) {
      const controller = new AbortController()
      const promise = Promise.resolve().then(() => load(controller.signal)).finally(() => {
        pending.delete(key)
        if (!pending.size) programs.delete(owner)
      })
      entry = { agent: call.agent, promise, controller, subscribers: 0 }
      pending.set(key, entry)
      programs.set(owner, pending)
    }
    entry.subscribers++
    const canceled = Promise.withResolvers()
    const abort = () => {
      canceled.reject(signal.reason)
      if (--entry.subscribers === 0) entry.controller.abort(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      const text = await Promise.race([entry.promise, canceled.promise])
      signal.throwIfAborted()
      if (snapshot && typeof text === 'string' && !snapshot.texts.has(key) && snapshot.texts.size < 64) {
        const bytes = Math.max(check.size, Buffer.byteLength(text))
        if (snapshot.bytes + bytes <= snapshotBytes) {
          snapshot.bytes += bytes
          snapshot.texts.set(key, text)
        }
      }
      if (call.whole && check.size <= fileBytes) check.text = text
      return text
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }

  const fs = new Proxy(Object.create(null), {
    get(target, key) {
      if (key === 'stat') return stat
      if (key === 'readText') return readText
      if (key === 'readRegular' && typeof files.readRegular === 'function') return readRegular
      if (typeof key !== 'string') return undefined
      const value = files[key]
      return typeof value === 'function' ? value.bind(files) : value
    },
  })
  return { fs, dispatch, preview, dispose: () => active.disable() }
}

export function apply(ctx, config = {}) {
  const layer = createReadLayer(ctx.get('infocusUpstream').files, ctx.tools, config)
  ctx.provide('fs', layer.fs)
  ctx.on('tools/execute', layer.dispatch)
  if (!config.outputDenoise) ctx.on('tools/post-execute', layer.preview)
  ctx.effect(() => layer.dispose, 'infocus.read-scope')
}
