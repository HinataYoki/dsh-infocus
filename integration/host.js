import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { verifyHost } from './preset.js'

const [project, profile] = process.argv.slice(2)
assert.ok(project && isAbsolute(project), 'Usage: node integration/host.js <absolute DSH dependency root> [temporary desktop profile]')

async function installedPluginUrl(profilePath) {
  const directory = await realpath(profilePath)
  const location = relative(await realpath(tmpdir()), directory).replaceAll('\\', '/')
  assert.match(location, /^infocus-activation-[a-f0-9]{32}\/home\/profiles\/desktop$/i, 'Refusing a non-test profile')
  const installAnchor = join(project, 'package.json')
  const host = createRequire(installAnchor)
  const { loadProfileDirectory, composeEntries } = await import(pathToFileURL(host.resolve('@deepseek-ai/dsh-app-boot')).href)
  const loaded = loadProfileDirectory('infocus-host-test', directory, installAnchor, { userLayer: false })
  assert.deepEqual(loaded.skippedBundles, [])
  const layer = loaded.layers.find(layer => layer.packageName === 'dsh-infocus')
  assert.ok(layer, 'Missing InFocus bundle in the temporary Desktop profile.')
  assert.equal(layer.patches.length, 1)
  const entries = composeEntries(loaded.layers.map(item => item.patches))
  const active = entries.filter(entry => entry.id === 'dsh-infocus' && !entry.disabled)
  assert.equal(active.length, 1, 'The combined Desktop profile must contain exactly one live InFocus entry.')
  const [entry] = active
  assert.equal(entry.name, 'dsh-infocus')
  assert.equal(entry.config, undefined)
  console.log('Passed bundle activation without a configuration overlay.')
  const requireProfile = createRequire(join(directory, 'package.json'))
  const main = requireProfile.resolve(entry.name)
  assert.equal(await realpath(main), await realpath(join(directory, 'node_modules', entry.name, 'src', 'index.js')))
  return pathToFileURL(main).href
}

const pluginUrl = profile ? await installedPluginUrl(profile) : new URL('../src/index.js', import.meta.url).href
await verifyHost(project, pluginUrl)
