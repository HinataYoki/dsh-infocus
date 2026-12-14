// One budget per run_code. Only leaf reads take a slot. Their continuation
// pages execute serially inside the same slot. Never hold one for a batch.
export class ReadPool {
  #available
  #queue = new Set()

  constructor(limit) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid read concurrency')
    this.#available = limit
  }

  async run(signal, fn) {
    signal?.throwIfAborted()
    if (this.#available) this.#available--
    else {
      const wait = Promise.withResolvers()
      const cancel = () => {
        if (this.#queue.delete(wait)) wait.reject(signal.reason)
      }
      this.#queue.add(wait)
      signal?.addEventListener('abort', cancel, { once: true })
      try { await wait.promise } finally { signal?.removeEventListener('abort', cancel) }
    }
    try {
      signal?.throwIfAborted()
      return await fn()
    } finally {
      const first = this.#queue.values().next().value
      if (first) {
        this.#queue.delete(first)
        first.resolve()
      } else this.#available++
    }
  }
}

const runs = new WeakMap()
const parents = new WeakMap()
export function markChild(child, parent) {
  parents.set(child, parent)
}
export const isInternal = exec => parents.has(exec)
export const activity = token => runs.get(token)

const bytes = blocks => blocks?.reduce((n, b) => n + (b.type === 'text' ? Buffer.byteLength(b.text) : 0), 0) ?? 0

// Record relative times and local ordinals only. No arguments, paths,
// program text, session IDs or output strings leave the tool pipeline.
export function observe(ctx) {
  const slots = new WeakMap()
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'run_code' && !exec.parent && !exec.host) {
      runs.set(exec.token, { start: performance.now(), calls: [], total: 0, peakReads: 0, active: 0,
        internal: 0, reads: 0, cached: 0, joined: 0, failed: 0, stats: 0, textLoads: 0, regularLoads: 0 })
    } else {
      const run = runs.get(exec.parent?.token)
      if (run) {
        const id = ++run.total
        if (exec.name === 'read') run.reads++
        if (id <= 4096) {
          const slot = { id, name: exec.name, pre: performance.now() - run.start }
          slots.set(exec, slot)
          run.calls.push(slot)
        }
      }
    }
    return next()
  })
  ctx.on('tools/execute', async (exec, next) => {
    const slot = slots.get(exec)
    if (!slot) return next()
    const run = runs.get(exec.parent.token)
    slot.start = performance.now() - run.start
    try { return await next() } finally { slot.end = performance.now() - run.start }
  }, { prepend: true })
  ctx.on('tools/result', (exec, result) => {
    const run = runs.get(exec.parent?.token ?? exec.token)
    if (!run) return
    if (exec.parent) {
      const parent = parents.get(exec)
      if (parent) run.internal++
      if (result.isError) run.failed++
      const slot = slots.get(exec)
      if (slot) Object.assign(slot, { parent: slots.get(parent)?.id ?? 0, commit: performance.now() - run.start,
        error: !!result.isError, bytes: bytes(result.content) })
      return
    }
    runs.delete(exec.token)
    const { start, active, ...data } = run
    ctx.emit('infocus/metrics', { ...data, elapsedMs: performance.now() - start,
      logs: result.value?.logs?.reduce((n, t) => n + Buffer.byteLength(t), 0) ?? 0,
      bytes: bytes(result.content), error: !!result.isError, truncated: !!result.value?.outputTruncated })
  })
}
