import { createHash } from 'node:crypto'

export const name = 'infocus-sdk'

const completion = 'Returns a name immediately. While online you receive a completion notice. It includes the final answer unless the child just messaged you. Use send_message to steer or resume.'

// Match the complete argument entry so host updates and custom instructions pass through.
const entries = new Map([
  ['5f1b645f659f3fb3ef5b22b7195edf323e35b3c99aebc3d4be5338491f1c7947',
    `Delegate independent work in a separate context. ${completion}`],
  ['ce97a271f57ed253a65301621cb07689a1b1698ae44cf45bc6c4231daeeb9a4a',
    `Delegate with completed turns only, excluding the current turn. ${completion}`],
  ['84f01e74145cd6d257018afabfb940c6609350a2b02863e4007cd51b54f076c9',
    'List the reachable agent tree including yourself. Respect shared capacity. Do not spawn at the limit. Names are root-relative paths. Inactive means idle, outcome unknown. Agents with unreadable descendants can still receive messages. While active, await direct child completion notices without polling.'],
  ['1b4a4a55fe209c4c06f2a0b5087b664a3ba5ca3a6741e4d9a5b10bd678906e10',
    'Omit args for authorized providers. Pass provider for models, provider and model for reasoning efforts.'],
  ['5e0fd3f8cfcbd8ae1b96f6778b1dbc364259dea5715d26285f4329256b365384',
    'Message an agent at its next step or start a turn if idle. Returns delivery confirmation.'],
  ['6eaf3f9f71e8e146b4cb70d79db6205134e3f22edfc8ebe2e546cb51ed02d8c0',
    'Plan one todo per step before multi-step work. Skip trivial tasks. Keep active steps in_progress, several only for parallel work. Mark each completed promptly.'],
  ['db8d0d3ea2856a9b38ada23e5ca4772aa7a82d57e79973e88662d5f98721053e',
    'Present existing final files when a reply alone is insufficient. The user opens live files, possibly only after this turn. Link them in a message for earlier review.'],
])

function presentSdk(assembly) {
  const sections = assembly.sections
  const sdk = sections.find(s => s.name === 'tools:sdk')
  if (!sdk || sdk.retire || sdk.complete || sdk.interpolate !== false || typeof sdk.text !== 'string') return assembly
  const start = 'interface ToolArgsMap {\n'
  const stop = '\n}\n\ninterface ToolOutputMap {'
  const parts = sdk.text.split(start)
  if (parts.length !== 2) return assembly
  const end = parts[1].split(stop)
  if (end.length !== 2) return assembly
  const result = end[0].split(/\n(?=  \/\*\* )/).map(block => {
    const note = entries.get(createHash('sha256').update(block).digest('hex'))
    return note ? `  /** ${note} */${block.slice(block.indexOf('\n'))}` : block
  }).join('\n')
  if (result === end[0]) return assembly
  const text = parts[0] + start + result + stop + end[1]
  return { ...assembly, sections: sections.map(s => s === sdk ? { ...sdk, text } : s) }
}

export function apply(ctx) {
  ctx.on('system-prompt/assemble', async (_initial, context, next) => {
    const assembly = await next()
    if (!context.toolStep?.declarations?.some(tool => tool.name === 'run_code')) return assembly
    return presentSdk(assembly)
  })
}
