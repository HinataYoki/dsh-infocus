import assert from 'node:assert/strict'
import test from 'node:test'
import { apply as registerPreset } from '../src/index.js'
import { apply as teach, guidance } from '../src/guidance.js'

const presetName = '@deepseek-ai/dsh-agent-preset'
const registryName = '@deepseek-ai/dsh-tool-registry-ptc'
const filesName = '@deepseek-ai/dsh-tool-fs'
const presentationUrl = new URL('../src/hooks.js', import.meta.url).href
const upstreamUrl = new URL('../src/upstream.js', import.meta.url).href
const readsUrl = new URL('../src/reads.js', import.meta.url).href
const guidanceUrl = new URL('../src/guidance.js', import.meta.url).href
const sdkUrl = new URL('../src/sdk.js', import.meta.url).href
const codeUrl = new URL('../src/code-tools.js', import.meta.url).href
const fullTools = { compactTools: false }

function preset(plugins, disabled = false) {
  return { options: { name: presetName, config: { id: 'ptc', plugins } }, disabled }
}

function fixture(entries) {
  const definitions = []
  const warnings = []
  const loader = { entries: () => entries.values() }
  const agentPresets = {
    register(definition) {
      definitions.push(definition)
      return () => {
        const index = definitions.indexOf(definition)
        if (index >= 0) definitions.splice(index, 1)
      }
    },
  }
  const owner = {
    logger: { warn: message => warnings.push(message) },
    get(service) {
      if (service === 'loader') return loader
      if (service === 'agentPresets') return agentPresets
      assert.fail(`unexpected service ${service}`)
    },
  }
  const ctx = {
    inject(keys, callback) {
      assert.deepEqual(keys, ['agentPresets', 'loader'])
      return { async await() { return callback(owner) } }
    },
  }
  return { ctx, definitions, warnings }
}

test('focus_ptc clones the registry and shell graph while adding only scoped reads and presentation', async () => {
  const registry = { id: 'registry', name: registryName }
  const files = {
    id: 'files',
    name: filesName,
    config: { read: true, readImage: true, edit: true, applyPatch: true },
  }
  const shell = {
    id: 'shell',
    name: '@deepseek-ai/dsh-tool-bash',
    disabled: { __jsExpr: "process.platform === 'win32'" },
  }
  const delegation = {
    id: 'delegation',
    name: 'cordis:group',
    group: true,
    config: [{ id: 'subagent', name: '@deepseek-ai/dsh-tool-subagent' }],
  }
  const official = [registry, files, shell, delegation]
  const before = structuredClone(official)
  const subject = fixture([preset(official)])

  await registerPreset(subject.ctx, fullTools)

  assert.deepEqual(official, before)
  assert.equal(subject.warnings.length, 0)
  assert.equal(subject.definitions.length, 1)
  const [definition] = subject.definitions
  assert.equal(definition.id, 'focus_ptc')
  assert.equal(definition.name, 'InFocus (PTC)')
  assert.equal(definition.description, '基于官方 PTC 工具，提供共享读取与精简结果，帮助模型专注完成任务。')
  assert.equal(definition.plugins.length, official.length + 3)
  assert.deepEqual(definition.plugins[0], registry)
  assert.notEqual(definition.plugins[0], registry)

  const wrapper = definition.plugins[1]
  assert.equal(wrapper.id, undefined)
  assert.equal(wrapper.name, 'cordis:group')
  assert.equal(wrapper.group, true)
  assert.deepEqual(wrapper.isolate, { infocusUpstream: true })
  assert.deepEqual(wrapper.config[0], { name: upstreamUrl })
  assert.equal(wrapper.config[1].id, undefined)
  assert.equal(wrapper.config[1].name, 'cordis:group')
  assert.equal(wrapper.config[1].group, true)
  assert.deepEqual(wrapper.config[1].isolate, { fs: true })
  assert.deepEqual(wrapper.config[1].config, [
    { name: readsUrl, config: { outputDenoise: true, executionCompat: true } },
    files,
  ])
  assert.notEqual(wrapper.config[1].config[1], files)
  assert.deepEqual(definition.plugins.slice(2, -3), [shell, delegation])
  assert.deepEqual(definition.plugins.at(-3), { name: codeUrl, config: { search: false, patch: true } })
  assert.notEqual(definition.plugins[2], shell)
  assert.notEqual(definition.plugins[2].disabled, shell.disabled)
  assert.deepEqual(definition.plugins.at(-2), { name: guidanceUrl })
  assert.deepEqual(definition.plugins.at(-1), { name: presentationUrl, config: { outputDenoise: true } })
})

test('focus_ptc leaves fs rows unwrapped when absent, disabled, isolated or read-disabled', async () => {
  const registry = { id: 'registry', name: registryName }
  const files = {
    id: 'files',
    name: filesName,
    config: { read: true, readImage: true, edit: true, applyPatch: true },
  }
  const shell = {
    id: 'shell',
    name: '@deepseek-ai/dsh-tool-pwsh',
    disabled: { __jsExpr: "process.platform !== 'win32'" },
  }
  const variants = [
    ['absent', [registry, shell]],
    ['disabled', [registry, { ...files, disabled: true }, shell]],
    ['isolated', [registry, { ...files, isolate: { fs: true } }, shell]],
    ['read-disabled', [registry, { ...files, config: { ...files.config, read: false } }, shell]],
  ]

  for (const [label, official] of variants) {
    const before = structuredClone(official)
    const subject = fixture([preset(official)])
    await registerPreset(subject.ctx)

    assert.deepEqual(official, before, label)
    assert.equal(subject.warnings.length, 0, label)
    const [definition] = subject.definitions
    assert.deepEqual(definition.plugins, [
      ...official,
      { name: sdkUrl },
      { name: guidanceUrl },
      { name: presentationUrl, config: { outputDenoise: true } },
    ], label)
    assert.equal(definition.plugins.some(plugin => plugin.isolate?.infocusUpstream), false, label)
  }
})

test('only known optional rows are disabled and the official registry stays intact', async () => {
  const registry = { id: 'registry', name: registryName, config: { maxParallelSubCalls: 4 } }
  const schedule = { id: 'tool-schedule', name: '@deepseek-ai/dsh-tool-schedule' }
  const manager = { id: 'tool-plugin-manager', name: '@deepseek-ai/dsh-plugin-manager/tools' }
  const others = [{ ...schedule, name: 'third-party' }, { ...manager, id: 'custom' }, { name: '@deepseek-ai/dsh-tool-subagent' }]
  const official = [registry, schedule, manager, ...others]
  const before = structuredClone(official)
  const subject = fixture([preset(official)])
  await registerPreset(subject.ctx)
  await registerPreset(subject.ctx, fullTools)
  assert.deepEqual(subject.definitions[0].plugins, [
    registry, { ...schedule, disabled: true }, { ...manager, disabled: true }, ...others,
    { name: sdkUrl },
    { name: guidanceUrl },
    { name: presentationUrl, config: { outputDenoise: true } },
  ])
  assert.deepEqual(subject.definitions[1].plugins, [
    registry, schedule, manager, ...others,
    { name: guidanceUrl }, { name: presentationUrl, config: { outputDenoise: true } },
  ])
  assert.deepEqual(official, before)
})

test('focus_ptc always publishes one fixed run_code prompt', async () => {
  const subject = fixture([preset([{ name: registryName }])])
  await registerPreset(subject.ctx)
  const sections = []
  teach({ systemPrompt: { getSectionOrder: () => 500, section: section => sections.push(section) } })
  assert.deepEqual(subject.definitions[0].plugins.slice(-2), [
    { name: guidanceUrl },
    { name: presentationUrl, config: { outputDenoise: true } },
  ])
  assert.equal(sections.length, 1)
  const [section] = sections
  assert.equal(section.text({ toolStep: { declarations: [] } }), '')
  assert.equal(section.text({ toolStep: { declarations: [{ name: 'run_code' }] } }), guidance)
  assert.match(guidance, /Silently assess scope.*simple tasks directly.*parallelize independent reads/)
  assert.match(guidance, /byte caps.*actual last line number \+ 1 until totalLines/)
  assert.match(guidance, /stop on gaps, stalled reads or truncated lines/)
  assert.match(guidance, /requested criteria and tests.*Reuse unchanged inputs and passing checks/)
  assert.match(guidance, /Recheck affected parts.*Deliver once verified/)
  assert.doesNotMatch(guidance, /deepseek|glm|\d+\s*(turns?|attempts?|requests?)|read_files|rename_identifier|replace_many|one run_code|load_tools/i)
})

test('code tools stay local to enabled file tools, with a separate opt-out', async () => {
  const rows = [{ name: registryName }, { name: filesName }, { name: '@deepseek-ai/dsh-tool-fs-search' }]
  const subject = fixture([preset(rows)])
  await registerPreset(subject.ctx)
  await registerPreset(subject.ctx, { codeTools: false })
  assert.deepEqual(subject.definitions[0].plugins.find(row => row.name === codeUrl), { name: codeUrl, config: { search: true, patch: true } })
  assert.ok(!subject.definitions[1].plugins.some(row => row.name === codeUrl))
  await assert.rejects(registerPreset(subject.ctx, { codeTools: 1 }), TypeError)
})

test('invalid settings cannot silently alter a preset', async () => {
  const subject = fixture([preset([{ name: registryName }])])
  for (const options of [null, [], 'invalid', { compactTools: true, typo: true }, { compactTools: 'false' }, { compactTools: null }]) {
    await assert.rejects(registerPreset(subject.ctx, options), TypeError)
  }
  assert.deepEqual(subject.definitions, [])
})

test('unknown configuration keys are named in the error', async () => {
  const subject = fixture([preset([{ name: registryName }])])
  await assert.rejects(registerPreset(subject.ctx, { unsupported: false }), /Unknown InFocus option: unsupported/)
})

test('guidance is stable, short and only rendered for steps exposing run_code', () => {
  const sections = []
  teach({ systemPrompt: { getSectionOrder: () => 500, section: section => sections.push(section) } })
  assert.equal(sections.length, 1)
  const [section] = sections
  assert.equal(section.name, 'infocus:guidance')
  assert.equal(section.interpolate, false)
  assert.equal(section.order, 499)
  assert.ok(Buffer.byteLength(guidance) <= 768)
  assert.equal(section.text({}), '')
  assert.equal(section.text({ toolStep: { declarations: [{ name: 'write' }] } }), '')
  for (const step of [1, 2]) {
    assert.equal(section.text({ step, toolStep: { declarations: [{ name: 'run_code' }] } }), guidance)
  }
})

test('focus_ptc publishes nothing when the PTC preset or registry is disabled, missing or malformed', async () => {
  const registry = { id: 'registry', name: registryName }
  const files = { id: 'files', name: filesName }
  const cases = [
    ['disabled preset', [preset([registry], true)]],
    ['missing preset', [{
      options: { name: '@deepseek-ai/dsh-agent-preset', config: { id: 'standard', plugins: [registry] } },
      disabled: false,
    }]],
    ['missing plugins', [{
      options: { name: presetName, config: { id: 'ptc' } },
      disabled: false,
    }]],
    ['disabled registry', [preset([{ ...registry, disabled: true }])]],
    ['missing registry', [preset([files])]],
  ]

  for (const [label, entries] of cases) {
    const before = structuredClone(entries)
    const subject = fixture(entries)
    await registerPreset(subject.ctx)

    assert.deepEqual(entries, before, label)
    assert.deepEqual(subject.definitions, [], label)
    assert.equal(subject.warnings.length, 1, label)
    assert.match(subject.warnings[0], /official PTC/, label)
  }
})

test('execution compatibility, advanced tools and extra output processing are independent', async () => {
  const subject = fixture([preset([{ name: registryName }, { name: filesName }])])
  for (const executionCompat of [false, true]) for (const codeTools of [false, true]) for (const outputDenoise of [false, true]) {
    await registerPreset(subject.ctx, { executionCompat, codeTools, outputDenoise })
    const rows = subject.definitions.at(-1).plugins
    const reads = rows.find(r => r.name === 'cordis:group').config[1].config[0]
    assert.equal(reads.config?.executionCompat ?? true, executionCompat)
    assert.equal(reads.config?.outputDenoise ?? false, outputDenoise)
    assert.equal(rows.some(r => r.name === codeUrl), codeTools)
    assert.equal(rows.at(-1).config?.outputDenoise ?? false, outputDenoise)
    assert.equal(rows.find(r => r.name === sdkUrl).config, undefined)
  }
  for (const key of ['executionCompat', 'outputDenoise']) await assert.rejects(registerPreset(subject.ctx, { [key]: 'false' }), TypeError)
})

test('the preset keeps the native registry and only enables metrics on request', async () => {
  const registry = { name: registryName, config: { maxParallelSubCalls: 3 } }
  const provider = { name: '@deepseek-ai/dsh-ptc-runtime-node' }
  for (const metrics of [false, true]) {
    const subject = fixture([preset([registry, { name: filesName }]), { options: provider }])
    await registerPreset(subject.ctx, { metrics })
    const rows = subject.definitions[0].plugins
    assert.deepEqual(rows[0], registry)
    assert.equal(rows[1].config[1].config[0].config.parallelReads, 3)
    assert.equal(!!rows.at(-1).config.metrics, metrics)
    assert.ok(!rows.some(row => row.name === provider.name))
  }
})

test('experimental SDK hints are opt-in, static and scoped to compact focus tools', async () => {
  const rows = [{ name: registryName }, { name: filesName }]
  const subject = fixture([preset(rows)])
  for (const compactTools of [false, true]) for (const sdkHints of [false, true]) {
    await registerPreset(subject.ctx, { compactTools, sdkHints })
    const plugins = subject.definitions.at(-1).plugins
    const sdk = plugins.find(row => row.name === sdkUrl)
    assert.equal(!!sdk, compactTools)
    assert.deepEqual(sdk?.config, compactTools && sdkHints ? { sdkHints: true } : undefined)
    const helpers = plugins.find(row => row.name === codeUrl)
    assert.equal(helpers.config.sdkHints ?? false, compactTools && sdkHints)
    for (const row of plugins) {
      if (row !== helpers && row !== sdk) assert.equal(row.config?.sdkHints, undefined)
    }
  }
  await assert.rejects(registerPreset(subject.ctx, { sdkHints: 1 }), TypeError)
})

test('batch guidance is opt-in and does not override SDK hints or disabled helpers', async () => {
  const rows = [{ name: registryName }, { name: filesName }]
  const subject = fixture([preset(rows)])
  for (const opts of [{}, { codeTools: false }, { sdkHints: true }, { compactTools: false }]) {
    await registerPreset(subject.ctx, { batchGuidance:true, ...opts })
    const plugins = subject.definitions.at(-1).plugins
    const sdk = plugins.find(row => row.name === sdkUrl)
    assert.equal(!!sdk, opts.compactTools !== false)
    assert.equal(sdk?.config?.batchGuidance === true,
      opts.compactTools !== false && opts.codeTools !== false && !opts.sdkHints)
    assert.equal(!!sdk?.config?.sdkHints, !!opts.sdkHints)
    for (const row of plugins) if (row !== sdk) assert.equal(row.config?.batchGuidance, undefined)
  }
  await assert.rejects(registerPreset(subject.ctx, { batchGuidance: 'true' }), TypeError)
})
