import { notes, renameNote } from './code-tools.js'
import { createHash } from 'node:crypto'

export const name = 'infocus-sdk'

const completion = 'Returns a name immediately. While online you receive a completion notice. It includes the final answer unless the child just messaged you. Use send_message to steer or resume.'

// Match the complete argument entry so host updates and custom instructions pass through.
const extraNotes = new Map([
  ['dccab40c17163f88210978cb15bccae57be3efaae66b66f26ba9d4f2a99f0797',
    'Create, edit, move or delete UTF-8 files. Prefer one patch for multiple files or regions.'],
  ['a122c6402c8ea20aea4431a047a7f14594d2e13c6f05a218bca3383dd1469f2b',
    'Ask briefly for missing information, confirmation or choices. Empty selected and no custom means skipped. Continue without it, never re-ask or infer permission.'],
  ['050029ab03b4ff635a41965e9c498f71c6474c6baea5d783e295a58cc1f598b8',
    'Persist direct human long-running objectives across automatic continuations even without the word goal. Skip single-turn work.'],
  ['cf7d665948fdfff124277ba183db7572dba29ea50bee89597f7258d6e5aea644',
    'Glob files including hidden and ignored. First 100 paths by modification time, with save location on overflow.'],
  ['156f05ba115a89d9cb0c79aa99b896029007f46b229ec1eb1bc97abb876c974e',
    'Ripgrep regex. Numbered lines grouped by file, up to 250 matches with save location on overflow.'],
  ['73ccbe799bb940246f3522c8aa2eb190fa9bb91606f360f82a8c64e56bb2b311',
    'Wait for messages, completions or user steering. Pending input returns immediately (timedOut false) and arrives after code execution.'],
  ['dec7f8206809cabd9324d844ac5d8214026b7b8a243d9e49d890a8798c0a4f93',
    'Read PNG/JPEG/WebP/GIF, automatically downscaled. No library installs or manual thumbnails for inspection.'],
  ['8c55080c9f3dec78096f76c846453bff4120a055ce21ccb1f080615be583941a',
    [
      'Fresh pwsh -Command, stdout/stderr. Put description before command. Use workdir instead of cd, Windows paths, $env:NAME and managed $env:DSH_* for harness facts.',
      'Long output keeps the tail and a full-output path when available. Windows force-kill may show exit 1 without a signal. Treat it as interruption.',
      'Before deleting or moving, verify the resolved absolute target is intended. Never use unchecked computed paths. Do not assign automatic variables ($home is $HOME, case-insensitive).',
      'Sandbox file access denied is a policy denial. Do not retry another way. Windows read-only uses ConstrainedLanguage. Use cmdlets, formatting, properties and core types. .NET static calls, Add-Type, COM and reflection may fail. Workspace-write uses FullLanguage unless policy overrides.',
      'Both confined modes block named pipes, including Node spawn/exec with piped stdio. PowerShell pipelines work. For that EPERM do not retry another way. Escalate the exact command once or avoid capture with inherited/ignored stdio.',
    ].join(' ')],
])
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

const hints = new Map([
  ['dccab40c17163f88210978cb15bccae57be3efaae66b66f26ba9d4f2a99f0797', [
    ['rename', 'For authorized identifier text replacements use rename({path,from,to,apply:true}) with optional test command.'],
    ['change', 'For literal edits prefer change({edits,apply:true,test}).'],
  ]],
  ['fb74b0086834317b72ad5b6c4786e59574f19b6c950d15cf88af17f89ebb494f', [
    ['batch_read', 'For multiple local files prefer batch_read({paths}).'],
    ['outline', 'For structure use outline.'],
  ]],
  ['156f05ba115a89d9cb0c79aa99b896029007f46b229ec1eb1bc97abb876c974e', [
    ['search_context', 'For surrounding lines prefer search_context.'],
  ]],
  ['a15169761167e14b58bcadf933bff6f3efb36471fc9ab4ef44bca3f5fb167884', [
    ['rename', 'For multi-file identifier replacement use rename with apply:true when authorized.'],
    ['change', 'Batch literal edits and tests with change.'],
  ]],
])

// Only flatten plain generated fields. Skip comments, literals and unknown syntax.
const declaration = /^  (\w+): (\{\n[\w\s?:;{}\[\]()|]+?^  \});(?=\n|$)/gm
function compactFields(block, name, body) {
  return '  ' + name + ': ' + body.replace(/\n +/g, ' ').replace(/; }/g, ' }') + ';'
}

function presentSdk(assembly, toolHints) {
  const sections = assembly.sections
  const sdk = sections.find(s => s.name === 'tools:sdk')
  if (!sdk || sdk.retire || sdk.complete || sdk.interpolate !== false || typeof sdk.text !== 'string') return assembly
  const start = 'interface ToolArgsMap {\n'
  const stop = '\n}\n\ninterface ToolOutputMap {'
  const parts = sdk.text.split(start)
  if (parts.length !== 2) return assembly
  const end = parts[1].split(stop)
  if (end.length !== 2) return assembly
  const helpers = new Set()
  const result = end[0].split(/\n(?=  \/\*\* )/).map(block => {
    const match = /^  \/\*\* ([^\n]*) \*\/\n  (\w+): \{/.exec(block)
    if (match) {
      const [, description, name] = match
      const own = name === 'rename' ? [renameNote(true), renameNote(false)].includes(description)
        : Object.hasOwn(notes, name) && notes[name] === description
      if (own) {
        helpers.add(name)
        return block.replace(declaration, compactFields)
      }
    }
    const hash = createHash('sha256').update(block).digest('hex')
    let note = entries.get(hash) ?? (toolHints ? extraNotes.get(hash) : undefined)
    for (const [tool, hint] of toolHints && hints.get(hash) || []) {
      if (!end[0].includes('\n  ' + tool + ': {') || !end[1].includes('\n  ' + tool + ': {')) continue
      note = (note ?? block.slice(6, block.indexOf(' */'))) + ' ' + hint
    }
    return note ? `  /** ${note} */${block.slice(block.indexOf('\n'))}` : block
  }).join('\n')
  const shared = new Map()
  const output = helpers.size ? end[1].replace(declaration, (block, name, body) => {
    if (!helpers.has(name)) return block
    // Indexed access preserves the exact return shape without repeating it.
    const previous = shared.get(body)
    if (previous) return '  ' + name + ': ToolOutputMap["' + previous + '"];'
    shared.set(body, name)
    return compactFields(block, name, body)
  }) : end[1]
  if (result === end[0] && output === end[1]) return assembly
  const text = parts[0] + start + result + stop + output
  return { ...assembly, sections: sections.map(s => s === sdk ? { ...sdk, text } : s) }
}

export function apply(ctx, { toolHints = false } = {}) {
  ctx.on('system-prompt/assemble', async (_initial, context, next) => {
    const assembly = await next()
    if (!context.toolStep?.declarations?.some(tool => tool.name === 'run_code')) return assembly
    return presentSdk(assembly, toolHints)
  })
}
