function localReads(row) {
  if (row.name !== '@deepseek-ai/dsh-tool-fs' || row.disabled || row.isolate?.fs || row.config?.read === false) return row
  return {
    name: 'cordis:group', group: true, isolate: { infocusUpstream: true },
    config: [
      { name: new URL('./upstream.js', import.meta.url).href },
      {
        name: 'cordis:group', group: true, isolate: { fs: true },
        config: [{ name: new URL('./reads.js', import.meta.url).href }, row],
      },
    ],
  }
}

function scopedPlugins(plugins, options) {
  const rows = structuredClone(plugins).map(row => {
    if (options.compactTools && optional.has(row.id) && optional.get(row.id) === row.name) return { ...row, disabled: true }
    return localReads(row)
  })
  if (options.compactTools) rows.push({ name: new URL('./sdk.js', import.meta.url).href })
  rows.push({ name: new URL('./guidance.js', import.meta.url).href })
  rows.push({ name: new URL('./hooks.js', import.meta.url).href })
  return rows
}

export async function registerPreset(ctx, config = {}) {
  const options = settings(config)
  const registration = ctx.inject(['agentPresets', 'loader'], async owner => {
    const entries = owner.get('loader').entries()
    const preset = Array.from(entries).find(({ options, disabled }) =>
      !disabled && options.name === '@deepseek-ai/dsh-agent-preset' && options.config?.id === 'ptc')
    const plugins = preset?.options.config.plugins
    if (!Array.isArray(plugins) || !plugins.some(row => row.name === registry && row.disabled !== true)) {
      owner.logger.warn('InFocus requires the official PTC preset in this profile.')
      return
    }
    return owner.get('agentPresets').register({
      id: 'focus_ptc',
      name: 'InFocus (PTC)',
      description: 'Official PTC tools with shared reads and concise evidence for focused work.',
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

export const defaults = Object.freeze({ compactTools: true })

function settings(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new TypeError('Expected InFocus options')
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(defaults, key)) throw new TypeError(`Unknown InFocus option: ${key}`)
    if (typeof value !== 'boolean') throw new TypeError(`Expected boolean for ${key}`)
  }
  return { compactTools: config.compactTools ?? defaults.compactTools }
}
