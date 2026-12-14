import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const home = process.env.DSH_HOME
const root = await realpath(dirname(home))
assert.match(relative(await realpath(tmpdir()), root), /^infocus-activation-[a-f0-9]{32}$/)
assert.equal(home, join(root, 'home'))
const host = createRequire(join(process.argv[2], 'package.json'))
const { initProfile } = await import(pathToFileURL(host.resolve('@deepseek-ai/dsh-app-boot')).href)
initProfile(join(home, 'profiles', 'desktop'), ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host'])
