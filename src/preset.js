function hasReads(row) {
  return row.name === '@deepseek-ai/dsh-tool-fs' && !row.disabled && !row.isolate?.fs && row.config?.read !== false
}

function localReads(row, options) {
  if (!hasReads(row)) return row
  return {
    name: 'cordis:group', group: true, isolate: { infocusUpstream: true },
    config: [
      { name: new URL('./upstream.js', import.meta.url).href },
      {
        name: 'cordis:group', group: true, isolate: { fs: true },
        config: [{ name: new URL('./reads.js', import.meta.url).href,
          ...(options.outputDenoise || !options.executionCompat || options.parallelReads ? { config: {
            outputDenoise: options.outputDenoise, executionCompat: options.executionCompat,
            ...(options.parallelReads ? { parallelReads: options.parallelReads } : {}),
          } } : {}),
        }, row],
      },
    ],
  }
}

function scopedPlugins(plugins, options) {
  const limit = plugins.find(row => row.name === registry && !row.disabled)?.config?.maxParallelSubCalls
  if (Number.isSafeInteger(limit) && limit > 0) options.parallelReads = limit
  const rows = structuredClone(plugins).map(row => {
    if (options.compactTools && optional.has(row.id) && optional.get(row.id) === row.name) return { ...row, disabled: true }
    return localReads(row, options)
  })
  if (options.codeTools && plugins.some(hasReads)) {
    const search = plugins.some(row => row.name === '@deepseek-ai/dsh-tool-fs-search' && !row.disabled)
    const patch = plugins.some(row => hasReads(row) && (row.config?.applyPatch ?? row.config?.edit) !== false)
    rows.push({ name: new URL('./code-tools.js', import.meta.url).href,
      config: { search, patch, ...(!options.outputDenoise && { outputDenoise: false }),
        ...(options.compactTools && options.sdkHints ? { sdkHints: true } : {}) } })
  }
  if (options.compactTools) {
    const config = options.sdkHints ? { sdkHints: true } :
      options.batchGuidance && options.codeTools ? { batchGuidance: true } : undefined
    rows.push({ name: new URL('./sdk.js', import.meta.url).href, ...(config && { config }) })
  }
  rows.push({ name: new URL('./guidance.js', import.meta.url).href })
  const hooks = { ...(options.outputDenoise && { outputDenoise: true }),
    ...(options.metrics && { metrics: true }) }
  rows.push({ name: new URL('./hooks.js', import.meta.url).href, ...(Object.keys(hooks).length ? { config: hooks } : {}) })
  return rows
}

export async function registerPreset(ctx, config = {}) {
  const options = settings(config)
  const shared = options.sharedOutput && options.outputDenoise
  if (shared) (await import('./shared.js')).listen(ctx, options.metrics)
  const registration = ctx.inject(['agentPresets', 'loader'], async owner => {
    const entries = Array.from(owner.get('loader').entries())
    const preset = entries.find(({ options, disabled }) =>
      !disabled && options.name === '@deepseek-ai/dsh-agent-preset' && options.config?.id === 'ptc')
    const plugins = preset?.options.config.plugins
    if (!Array.isArray(plugins) || !plugins.some(row => row.name === registry && row.disabled !== true)) {
      if (!shared) owner.logger.warn('InFocus requires the official PTC preset in this profile.')
      return
    }
    return owner.get('agentPresets').register({
      id: 'focus_ptc',
      name: 'InFocus (PTC)',
      description: '基于官方 PTC 工具，提供共享读取与精简结果，帮助模型专注完成任务。',
      plugins: scopedPlugins(plugins, options),
    })
  })
  await registration.await()
}
const registry = '@deepseek-ai/dsh-tool-registry-ptc'
const optional = new Map([
  ['tool-schedule', '@deepseek-ai/dsh-tool-schedule'],
  ['tool-plugin-manager', '@deepseek-ai/dsh-plugin-manager/tools'],
])

export const defaults = Object.freeze({ compactTools: true, codeTools: true, outputDenoise: true,
  executionCompat: true, metrics: false, sharedOutput: false, sdkHints: false, batchGuidance: false })

function settings(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new TypeError('Expected InFocus options')
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(defaults, key)) throw new TypeError(`Unknown InFocus option: ${key}`)
    if (typeof value !== 'boolean') throw new TypeError(`Expected boolean for ${key}`)
  }
  return { ...defaults, ...config }
}
