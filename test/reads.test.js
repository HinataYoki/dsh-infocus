import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadPool } from '../src/activity.js'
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

test('compatibility handles only clear update syntax and preserves denials', async () => {
  const { compatibleCall, normalizePatch } = await import('../src/reads.js')
  const input = '*** Begin Patch\n*** Update File: a\n@@\n-x\n+y\n}\n*** End of Patch'
  const expected = input.replace('\n}', '\n }').replace('End of Patch','End Patch')
  assert.equal(normalizePatch(input),expected)
  assert.equal(normalizePatch(expected),expected)
  for (const malformed of [input.replace('Update','Add'),input.replace('}', 'unknown'),input+'\nextra']) assert.equal(normalizePatch(malformed),malformed)
  let calls=0
  await assert.rejects(compatibleCall('apply_patch',{input}, async (name,args)=>{
    assert.equal(args.input,expected)
    calls++
    throw new Error('denied')
  }),/denied/)
  assert.equal(calls,1)
})

test('simple suffix exclusion keeps scope, incomplete flag and lines with any valid hit', async () => {
  const { compatibleCall } = await import('../src/reads.js')
  const result = await compatibleCall('grep',{pattern:'foo(?!Legacy|Async)',path:'a',include:'*.js'},async (_,args)=>{
    assert.deepEqual(args,{pattern:'foo',path:'a',include:'*.js'})
    return {matches:['fooAsync','fooLegacy foo','foo'].map(line=>({line})),incomplete:'missing file'}
  })
  assert.deepEqual(result.value,{matches:[{line:'fooLegacy foo'},{line:'foo'}],incomplete:'missing file'})
  assert.equal(await compatibleCall('grep',{pattern:'foo(?!.*bar)'},()=>assert.fail()),undefined)
})

test('disabled execution compatibility forwards malformed and valid calls without inspecting the binding', async t => {
  const layer = createReadLayer({}, { selectRoot: () => assert.fail('unexpected compatibility dispatch') }, { executionCompat: false })
  t.after(layer.dispose)
  for (const [name, args] of [
    ['apply_patch', { input: '*** Begin Patch\n*** Update File: a\n@@\n-x\n+y\n}\n*** End of Patch' }],
    ['grep', { pattern: 'foo(?!Legacy)' }],
    ['grep', { pattern: 'foo' }],
  ]) {
    const exec = { name, arguments: Object.freeze(args), definition: {}, parent: { token: {} }, agent: { session: {} } }
    const expected = { value: {} }
    let calls = 0
    assert.equal(await layer.dispatch(exec, () => { calls++; return expected }), expected)
    assert.equal(calls, 1)
  }
})

test('sequential snapshots recheck metadata and never survive writes, errors, scope changes or cancellation', async t => {
  const agent = { session: {} }
  const root = { name: 'run_code', token: {}, agent }
  const target = { targetKey: 'file:one', displayPath: 'a' }
  let reads = 0, stats = 0, info = versioned
  const layer = createReadLayer({
    stat() { stats++; return info },
    readText() { return 'text' + ++reads },
  })
  t.after(layer.dispose)
  const read = (owner = agent, signal = new AbortController().signal) =>
    layer.dispatch({ name: 'read', parent: root, agent: owner, signal }, async () => {
      await layer.fs.stat(target, signal)
      return layer.fs.readText(target, signal)
    })
  await layer.dispatch(root, async () => {
    assert.equal(await read(), 'text1')
    assert.equal(await read(), 'text1')
    assert.equal(stats, 2)
    assert.equal(await read({ session: agent.session }), 'text2')
    await assert.rejects(read(agent, AbortSignal.abort()), /aborted/i)
    info = { ...versioned, size: 101 }
    assert.equal(await read(), 'text3')
    info = { ...info, version: 'v2' }
    assert.equal(await read(), 'text4')
    await layer.dispatch({ name: 'write', parent: root }, async () => {
      assert.equal(await read(), 'text5')
    })
    assert.equal(await read(), 'text6')
    await assert.rejects(layer.dispatch({ name: 'pwsh', parent: root }, () => { throw Error('failed') }), /failed/)
    assert.equal(await read(), 'text7')
    assert.equal(await read(), 'text7')
  })
  assert.equal(await read(), 'text8')
})

test('verified text survives consecutive programs until a mutation or metadata change', async t => {
  const agent = { session: {} }
  const target = { targetKey: 'file:one', displayPath: 'a' }
  let reads = 0, stats = 0, info = versioned
  const layer = createReadLayer({
    stat() { stats++; return info },
    readText() { return 'text' + ++reads },
  })
  t.after(layer.dispose)
  const program = async (body, owner = { name: 'run_code', token: {}, agent }) =>
    layer.dispatch(owner, async () => {
      const { signal } = new AbortController()
      const read = () => layer.dispatch({ name: 'read', parent: owner, agent: owner.agent }, async () => {
        await layer.fs.stat(target, signal)
        return layer.fs.readText(target, signal)
      })
      return body(read, owner)
    })
  assert.equal(await program(read => read()), 'text1')
  assert.equal(await program(read => read()), 'text1')
  assert.deepEqual([stats, reads], [2, 1])
  assert.equal(await program(async (read, owner) => {
    await layer.dispatch({ name: 'write', parent: owner }, () => {})
    return read()
  }), 'text2')
  assert.equal(await program(read => read()), 'text2')
  assert.deepEqual([stats, reads], [4, 2])
  info = { ...versioned, version: 'v2' }
  assert.equal(await program(read => read()), 'text3')
  assert.equal(await program(read => read(), { name: 'run_code', token: {}, agent: { session: {} } }), 'text4')
  assert.deepEqual([stats, reads], [6, 4])
})

test('a pending pre-write read cannot populate or join the post-write generation', async t => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  let reads = 0
  const layer = createReadLayer({
    stat: () => versioned,
    readText() { started.resolve(); return ++reads === 1 ? gate.promise : 'after' },
  })
  t.after(layer.dispose)
  const agent = { session: {} }, parent = { name: 'run_code', token: {}, agent }
  const target = { targetKey: 'one', displayPath: 'a' }
  const signal = new AbortController().signal
  const read = () => layer.dispatch({ name: 'read', parent, agent }, async () => {
    await layer.fs.stat(target, signal)
    return layer.fs.readText(target, signal)
  })
  await layer.dispatch(parent, async () => {
    const first = read()
    await started.promise
    await layer.dispatch({ name: 'apply_patch', parent }, () => {})
    const second = read()
    gate.resolve('before')
    assert.equal(await first, 'before')
    assert.equal(await second, 'after')
    assert.equal(await read(), 'after')
    assert.equal(reads, 2)
  })
})

test('a single FIFO read budget handles fan-out, failures and queued cancellation without leaked permits', async () => {
  const pool = new ReadPool(2)
  let peak=0, active=0
  const release=Promise.withResolvers()
  const seen=[]
  const controllers = Array.from({length:12},()=>new AbortController())
  const tasks=controllers.map(({signal},i)=>pool.run(signal, async()=>{
    peak=Math.max(peak,++active)
    seen.push(i)
    await release.promise
    active--
    if (i===1) throw Error('read failed')
  }))
  const settled = Promise.allSettled(tasks)
  assert.deepEqual(seen,[0,1])
  controllers[3].abort()
  release.resolve()
  assert.equal((await settled).filter(r=>r.status==='rejected').length,2)
  assert.deepEqual(seen,[0,1,2,4,5,6,7,8,9,10,11])
  assert.equal(peak,2)
  await pool.run(controllers[0].signal,()=>{})
})
