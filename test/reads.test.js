import assert from 'node:assert/strict'
import test from 'node:test'
import { createReadLayer } from '../src/reads.js'

const versioned = { type: 'file', version: 'v1', size: 100 }

function fixture(context) {
  const agent = { session: {} }
  const parent = { token: {} }
  const stats = []
  const reads = []
  const files = {
    stat(target, signal) {
      assert.equal(this, files)
      const gate = Promise.withResolvers()
      stats.push({ target, signal, ...gate })
      return gate.promise
    },
    readText(target, signal) {
      assert.equal(this, files)
      const gate = Promise.withResolvers()
      reads.push({ target, signal, ...gate })
      return gate.promise
    },
    streamText(target, signal) {
      assert.equal(this, files)
      return { target, signal }
    },
    writeText(...args) {
      assert.equal(this, files)
      return args
    },
  }
  const { fs, dispatch, dispose } = createReadLayer(files)
  context.after(dispose)

  function start(options = {}) {
    const controller = new AbortController()
    const target = { targetKey: 'file:one', displayPath: 'one.txt', ...options.target }
    const exec = { name: 'read', agent, parent, ...options.exec }
    const ready = Promise.withResolvers()
    const result = dispatch(exec, async () => {
      if (!options.bypass) await fs.stat(target, controller.signal)
      if (options.recheck) await fs.stat(target, controller.signal)
      const signal = options.otherSignal ?? controller.signal
      const output = fs[options.method ?? 'readText'](target, signal)
      ready.resolve()
      return output
    })
    const stat = options.bypass ? undefined : stats.at(-1)
    if (stat) {
      assert.equal(stat.target, target)
      assert.equal(stat.signal, controller.signal)
    }
    return { controller, target, ready: ready.promise, result, stat }
  }

  async function open(options, info = versioned) {
    const request = start(options)
    request.stat?.resolve(info)
    await request.ready
    return request
  }

  return { start, open, reads, stats, fs, agent, parent }
}

test('each local read finishes its own stat, then shares only the in-flight same-version text', async context => {
  const { start, open, reads } = fixture(context)
  const first = start()
  const second = start()
  assert.notEqual(first.stat, second.stat)
  assert.equal(reads.length, 0)
  second.stat.resolve(versioned)
  await second.ready
  assert.equal(reads.length, 1)
  assert.equal(reads[0].target, second.target)
  first.stat.resolve({ ...versioned })
  await first.ready
  assert.equal(reads.length, 1)
  reads[0].resolve('shared')
  assert.deepEqual(await Promise.all([first.result, second.result]), ['shared', 'shared'])
  const later = await open()
  assert.equal(reads.length, 2)
  reads[1].resolve('fresh')
  assert.equal(await later.result, 'fresh')
})

test('a fresh stat without a version invalidates earlier sharing information', async context => {
  const { start, open, reads, stats } = fixture(context)
  const first = await open()
  const second = start({ recheck: true })
  second.stat.resolve(versioned)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(stats.length, 3)
  stats[2].resolve({ type: 'file', size: 100 })
  await second.ready
  assert.equal(reads.length, 2)
  assert.equal(reads[1].signal, second.controller.signal)
  reads[0].resolve('first')
  reads[1].resolve('second')
  assert.deepEqual(await Promise.all([first.result, second.result]), ['first', 'second'])
})

test('stat and shared read failures propagate and leave the next read free to retry', async context => {
  const { start, open, reads } = fixture(context)
  const failure = new Error('read denied')
  const denied = start()
  denied.stat.reject(failure)
  await assert.rejects(denied.result, error => error === failure)
  assert.equal(reads.length, 0)
  const first = await open()
  const second = await open()
  assert.equal(reads.length, 1)
  reads[0].reject(failure)
  await Promise.all([first, second].map(request => assert.rejects(request.result, error => error === failure)))
  const retry = await open()
  assert.equal(reads.length, 2)
  reads[1].resolve('ok')
  assert.equal(await retry.result, 'ok')
})

test('one cancellation leaves the other subscriber and upstream read alive', async context => {
  const { open, reads } = fixture(context)
  const first = await open()
  const second = await open()
  first.controller.abort(new Error('first stopped'))
  assert.equal(reads.length, 1)
  assert.equal(reads[0].signal.aborted, false)
  await assert.rejects(first.result, error => error === first.controller.signal.reason)
  reads[0].resolve('for second')
  assert.equal(await second.result, 'for second')
})

test('each canceled subscriber receives its own reason when the last cancellation aborts upstream', async context => {
  const { open, reads } = fixture(context)
  const first = await open()
  const second = await open()
  const checks = [first, second].map(request => assert.rejects(request.result, error => error === request.controller.signal.reason))
  first.controller.abort(new Error('first stopped'))
  assert.equal(reads[0].signal.aborted, false)
  second.controller.abort(new Error('second stopped'))
  assert.equal(reads[0].signal.aborted, true)
  reads[0].reject(reads[0].signal.reason)
  await Promise.all(checks)
  const retry = await open()
  assert.equal(reads.length, 2)
  reads[1].resolve('retry')
  assert.equal(await retry.result, 'retry')
})

test('concurrent reads are isolated by version, identity, scope, host and operation', async context => {
  const { open, reads, agent, parent } = fixture(context)
  const baseline = await open()
  const cases = [
    ['different version', {}, { ...versioned, version: 'v2' }],
    ['different target', { target: { targetKey: 'file:two' } }],
    ['different display path', { target: { displayPath: 'two.txt' } }],
    ['different agent', { exec: { agent: { session: agent.session } } }],
    ['different program', { exec: { parent: { token: {} } } }],
    ['standalone', { exec: { parent: undefined } }],
    ['host', { exec: { host: {} } }],
    ['parent host', { exec: { parent: { ...parent, host: {} } } }],
    ['no stat', { bypass: true }],
    ['different signal', { otherSignal: new AbortController().signal }],
    ['write', { exec: { name: 'write' } }],
  ]
  for (const [label, options, info] of cases) {
    const before = reads.length
    const separate = await open(options, info)
    assert.equal(reads.length, before + 1, label)
    const upstream = reads.at(-1)
    assert.equal(upstream.target, separate.target, label)
    upstream.resolve(label)
    assert.equal(await separate.result, label)
  }
  reads[0].resolve('baseline')
  assert.equal(await baseline.result, 'baseline')
})

test('two unversioned, unknown-size or oversized reads each retain their original signal', async context => {
  const { open, reads } = fixture(context)
  for (const info of [
    { type: 'file', size: 10 },
    { ...versioned, version: '' },
    { type: 'file', version: 'v1' },
    { ...versioned, size: 2 * 1024 * 1024 + 1 },
  ]) {
    const before = reads.length
    const first = await open({}, info)
    const second = await open({}, info)
    assert.equal(reads.length, before + 2)
    assert.equal(reads[before].signal, first.controller.signal)
    assert.equal(reads[before + 1].signal, second.controller.signal)
    reads[before].resolve('first')
    reads[before + 1].resolve('second')
    assert.deepEqual(await Promise.all([first.result, second.result]), ['first', 'second'])
  }
})

test('stream and write calls delegate to the original receiver with the original arguments', async context => {
  const { fs, open, reads } = fixture(context)
  const baseline = await open()
  const first = await open({ method: 'streamText' })
  const second = await open({ method: 'streamText' })
  for (const request of [first, second]) {
    const stream = await request.result
    assert.equal(stream.target, request.target)
    assert.equal(stream.signal, request.controller.signal)
  }
  const write = fs.writeText
  const args = [first.target, 'changed', first.controller.signal]
  assert.deepEqual(write(...args), args)
  assert.equal(reads.length, 1)
  reads[0].resolve('original')
  assert.equal(await baseline.result, 'original')
})
