import { AsyncLocalStorage } from 'node:async_hooks'
import { createCompletion, fileBytes, hostPages } from './complete.js'

export const name = 'infocus-reads'
export const inject = ['infocusUpstream', 'tools']

const maxSize = 2 * 1024 * 1024

export function createReadLayer(files, tools) {
  const active = new AsyncLocalStorage()
  const programs = new Map()
  const continuations = new WeakMap()
  const { complete, preview } = createCompletion(files, (exec, check) => hostPages(tools, exec, check, continuations))

  function dispatch(exec, next) {
    if (exec.name !== 'read' || !exec.parent?.token || !exec.agent?.session || exec.host || exec.parent.host) return next()
    const args = exec.arguments
    const continuation = continuations.get(exec)
    const whole = !continuation && args?.file_path && args.offset === undefined && args.limit === undefined
    const call = { agent: exec.agent, token: exec.parent.token, whole, continuation }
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
    const check = {}
    call.check = check
    const info = await files.stat(target, signal)
    record(check, target, info, signal)
    return info
  }

  async function readRegular(path, options) {
    const call = active.getStore()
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
    const check = call?.check
    if (!signal || !check || check.target !== target || check.signal !== signal) return files.readText(target, signal)
    signal.throwIfAborted()
    const key = JSON.stringify([target.targetKey, target.displayPath, check.version])
    const pending = programs.get(call.token) ?? new Map()
    let entry = pending.get(key)
    if (entry && (entry.agent !== call.agent || entry.controller.signal.aborted)) return files.readText(target, signal)
    if (!entry) {
      const controller = new AbortController()
      const promise = Promise.resolve().then(() => files.readText(target, controller.signal)).finally(() => {
        pending.delete(key)
        if (!pending.size) programs.delete(call.token)
      })
      entry = { agent: call.agent, promise, controller, subscribers: 0 }
      pending.set(key, entry)
      programs.set(call.token, pending)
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

export function apply(ctx) {
  const layer = createReadLayer(ctx.get('infocusUpstream').files, ctx.tools)
  ctx.provide('fs', layer.fs)
  ctx.on('tools/execute', layer.dispatch)
  ctx.on('tools/post-execute', layer.preview)
  ctx.effect(() => layer.dispose, 'infocus.read-scope')
}
