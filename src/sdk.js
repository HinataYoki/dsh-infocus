import { batchGuidance, guidance } from './guidance.js'
import { notes, renameNote } from './code-tools.js'
import { createHash } from 'node:crypto'

export const name = 'infocus-sdk'

const completion = 'Returns a name immediately. While online you receive a completion notice. It includes the final answer unless the child just messaged you. Use send_message to steer or resume.'
const standardNotes = Object.freeze({
  apply_patch: 'Create, edit, move or delete UTF-8 files. Prefer one patch for multiple files or regions.',
  ask_user_question: 'Ask briefly for missing information, confirmation or choices. Empty selected and no custom means skipped. Continue without it, never re-ask or infer permission.',
  create_goal: 'Persist direct human long-running objectives across automatic continuations even without the word goal. Skip single-turn work.',
  glob: 'Glob files including hidden and ignored. First 100 paths by modification time, with save location on overflow.',
  grep: 'Ripgrep regex. Numbered lines grouped by file, up to 250 matches with save location on overflow.',
  wait_agent: 'Wait for messages, completions or user steering. Pending input returns immediately (timedOut false) and arrives after code execution.',
  read_image: 'Read PNG/JPEG/WebP/GIF, automatically downscaled. No library installs or manual thumbnails for inspection.',
  pwsh: [
    'Fresh pwsh -Command, stdout/stderr. Put description before command. Use workdir instead of cd, Windows paths, $env:NAME and managed $env:DSH_* for harness facts.',
    'Long output keeps the tail and a full-output path when available. Windows force-kill may show exit 1 without a signal. Treat it as interruption.',
    'Before deleting or moving, verify the resolved absolute target is intended. Never use unchecked computed paths. Do not assign automatic variables ($home is $HOME, case-insensitive).',
    'Sandbox file access denied is a policy denial. Do not retry another way. Windows read-only uses ConstrainedLanguage. Use cmdlets, formatting, properties and core types. .NET static calls, Add-Type, COM and reflection may fail. Workspace-write uses FullLanguage unless policy overrides.',
    'Both confined modes block named pipes, including Node spawn/exec with piped stdio. PowerShell pipelines work. For that EPERM do not retry another way. Escalate the exact command once or avoid capture with inherited/ignored stdio.',
  ].join(' '),
  subagent: `Delegate independent work in a separate context. ${completion}`,
  subagent_fork: `Delegate with completed turns only, excluding the current turn. ${completion}`,
  list_agents: 'List the reachable agent tree including yourself. Respect shared capacity. Do not spawn at the limit. Names are root-relative paths. Inactive means idle, outcome unknown. Agents with unreadable descendants can still receive messages. While active, await direct child completion notices without polling.',
  list_subagent_models: 'Omit args for authorized providers. Pass provider for models, provider and model for reasoning efforts.',
  send_message: 'Message an agent at its next step or start a turn if idle. Returns delivery confirmation.',
  todo_write: 'Plan one todo per step before multi-step work. Skip trivial tasks. Keep active steps in_progress, several only for parallel work. Mark each completed promptly.',
  present: 'Present existing final files when a reply alone is insufficient. The user opens live files, possibly only after this turn. Link them in a message for earlier review.',
})

const flow = ' For an authorized exact change, pass apply:true directly to read, patch, verify lines and run optional pwsh test. Default preview only (before: original lines if small, include_patch:true for .input).'
const helperHints = Object.freeze({
  read_files: 'For multiple known files, batch 1–32 paths here. Parallel reads, whole files in order, deduplicated. outline:true selects likely declarations/headings only.',
  grep_context: 'For context around hits, search and read merged windows in one call. Ripgrep regex, one include glob. First 6 hits (1–12), 2 lines per side (0–10).',
  replace_many: 'Batch exact single-line literal replacements across files. 1–32 ordered edits, exact count per edit defaults to 1.' + flow,
})
function renameHint(search) {
  return 'Rename whole identifier text including comments/strings. After applying, counts old names left in candidate files. ' +
    (search ? 'File/dir path with optional include glob or ' : '') + '1–32 paths.' + flow
}

const child = {
  description: '3-5 words in the user’s language.',
  name: 'Unique among your children. Start with a letter, use lowercase letters, digits and hyphens, max 32. Reserved: lead. Default agent-N.',
}
const retry = {
  sandbox_permissions: 'Only after sandbox denial. Narrowest wider mode, one user-approved retry of the exact operation.',
  justification: 'Required with sandbox_permissions. Explain why this exact operation needs wider access in one sentence in the language of the current request.',
}
const cwd = 'Relative to the session workspace (default).'

// Fingerprints include the name, full prose, nested parameter comments and types.
// A missing field keeps the host comment. An empty note removes only redundant prose.
const entries = new Map([
  ['dccab40c17163f88210978cb15bccae57be3efaae66b66f26ba9d4f2a99f0797',
    'One UTF-8 patch for multiline or structural changes across files. Check cancelled and each operation status.', {
      ...retry,
      input: 'Keep *** Begin Patch and *** End Patch. Workspace-relative paths. *** Add File: path (+ lines), *** Delete File: path, or *** Update File: path followed by optional *** Move to: path, @@ or @@ context, then space-prefixed context and +/- lines. *** End of File anchors the final hunk.',
    }],
  ['a122c6402c8ea20aea4431a047a7f14594d2e13c6f05a218bca3383dd1469f2b',
    'Ask briefly for a missing fact, choice or confirmation. Empty selected without custom means skipped. Continue without it, never re-ask or infer permission.', {
      questions: '', id: 'Stable ID echoed in answer.', question: '', header: 'Short heading.',
      options: 'Put any recommended option first with (Recommended) appended.', label: 'Short label.',
      description: 'One sentence on impact.', multi_select: 'Default false.',
    }],
  ['050029ab03b4ff635a41965e9c498f71c6474c6baea5d783e295a58cc1f598b8',
    'Persist a direct human long-running objective across automatic continuations even without the word goal. Skip single-turn work.',
    { objective: 'Concrete objective from the request.', max_goal_rounds: 'Positive safe integer.' }],
  ['a15169761167e14b58bcadf933bff6f3efb36471fc9ab4ef44bca3f5fb167884',
    'One literal edit in existing UTF-8 text. Put file_path first. Use an empty new_string to delete.', {
      ...retry, file_path: '', old_string: '', new_string: '',
      replace_all: 'Default false requires exactly one match.',
    }],
  ['9a92a9148ac9739f5b39851af390766760de627f557d4dd5dee408ca66b0bf8b', 'Get current goal id and revision before update_goal.'],
  ['cf7d665948fdfff124277ba183db7572dba29ea50bee89597f7258d6e5aea644',
    'Discover unknown file paths, including hidden and ignored files. Use known paths directly. First 100 by modification time, save location on overflow.', {
      pattern: 'Without /, matches basenames at any depth. Use a separator to constrain depth.', path: cwd,
    }],
  ['156f05ba115a89d9cb0c79aa99b896029007f46b229ec1eb1bc97abb876c974e',
    'For matching lines with paths and line numbers, use matches directly. Up to 250, save location on overflow. Check incomplete before concluding absence.', {
      pattern: 'Ripgrep regex.', path: 'File or directory. ' + cwd, include: 'One non-negated glob, e.g. "*.{js,tsx}".',
    }],
  ['c0ab6a4ed8cb0786693fba408badae3de0a931fd3b718cb56d641e32485b5b8b', 'Request cancellation of a running job. Check outcome.', {
    job_id: 'From launch.', reason: 'Short, logged and forwarded.',
  }],
  ['ec64774bc86325c070e1999c7f35ebe2b4abda08ea2457fb611ee5260181880c', 'Find IDs and status of your running and finished jobs.'],
  ['95fd9d4cf2df0cdca9e80073ac936c82cb6b457e73a667239301925f4f555ed7',
    'Collect new stream output since last read or a finished job’s final result. Use wait:true to await it.', {
      job_id: 'From launch.', wait: 'Default false. Timeout leaves the job running.', timeout_ms: 'With wait:true. Configured default and cap.',
    }],
  ['84f01e74145cd6d257018afabfb940c6609350a2b02863e4007cd51b54f076c9',
    'Inspect the reachable tree including yourself. Names are root-relative. Respect shared capacity, never spawn at the limit. Inactive means idle, outcome unknown. Unreadable descendants do not prevent messaging their parent. Await direct child notices without polling.'],
  ['1b4a4a55fe209c4c06f2a0b5087b664a3ba5ca3a6741e4d9a5b10bd678906e10',
    'For explicit selection only. No args lists authorized providers, provider lists models, both list reasoning efforts.',
    { provider: 'From listing.', model: 'Exact ID, requires provider.' }],
  ['db8d0d3ea2856a9b38ada23e5ca4772aa7a82d57e79973e88662d5f98721053e',
    'Present existing final files when a reply alone is insufficient. Users open live files, possibly after this turn. Link in a message for earlier review.',
    { files: 'Prefer 1–2, at most 4.', path: 'Regular file. ' + cwd, description: 'Brief user-facing description.' }],
  ['8c55080c9f3dec78096f76c846453bff4120a055ce21ccb1f080615be583941a',
    [
      'Commands and tests in fresh pwsh -Command. Prefer file tools for reading, searching and editing. Put description first. Inspect the result or compute from foreground stdout.text, stderr.text and exitCode in JS.',
      'Use workdir instead of cd, Windows paths, $env:NAME and managed $env:DSH_* for harness facts. Long output keeps the tail and a full-output path when available.',
      'Windows force-kill may show exit 1 without a signal. Treat it as interruption. Before deleting or moving, verify the resolved absolute target is intended. Never use unchecked computed paths. Do not assign automatic variables ($home is $HOME, case-insensitive).',
      'Sandbox file access denied is a policy denial. Do not retry another way. Windows read-only uses ConstrainedLanguage. Use cmdlets, formatting, properties and core types. .NET static calls, Add-Type, COM and reflection may fail. Workspace-write uses FullLanguage unless policy overrides.',
      'Both confined modes block named pipes, including Node spawn/exec with piped stdio. PowerShell pipelines work. For that EPERM do not retry another way. Escalate the exact command once or avoid capture with inherited/ignored stdio.',
    ].join(' '), {
      ...retry, description: '5–10 words, active voice, shown to user.', command: '',
      timeoutMs: 'Configured default and cap. Expiry promotes to a background job.', workdir: cwd,
      run_in_background: 'Immediate jobId, no timeout. Collect with job_output or stop with job_kill.',
    }],
  ['fb74b0086834317b72ad5b6c4786e59574f19b6c950d15cf88af17f89ebb494f',
    'One UTF-8 file or line range. Omit offset and limit for a complete local read within budget. Compute from numbered lines even if display is a preview.', {
      file_path: '', offset: '1-based, default 1.', limit: 'Manual page size in lines, host default 2000.',
    }],
  ['dec7f8206809cabd9324d844ac5d8214026b7b8a243d9e49d890a8798c0a4f93',
    'Inspect PNG/JPEG/WebP/GIF directly, automatically downscaled. Do not install libraries or make thumbnails.', { file_path: '' }],
  ['5e0fd3f8cfcbd8ae1b96f6778b1dbc364259dea5715d26285f4329256b365384',
    'Steer a working agent at its next step or resume an idle one. Returns delivery confirmation.',
    { agent: 'Other agent name from list_agents.', message: '' }],
  ['4da23e9387939460bd76945fb3c0ab1a4a4b044d4e199f8d0a2ddc41991005a8',
    'Load full instructions before acting on a named or clearly matching catalog skill.', { name: 'Exact catalog name.' }],
  ['5f1b645f659f3fb3ef5b22b7195edf323e35b3c99aebc3d4be5338491f1c7947',
    'Delegate independent work in a separate context. ' + completion, {
      ...child, prompt: 'Self-contained task. Include all needed context.',
      provider: 'Only for a required model, with model. Use list_subagent_models.', model: 'Requires provider.',
      reasoning_effort: 'Requires provider and model. Omit for model default.',
    }],
  ['ce97a271f57ed253a65301621cb07689a1b1698ae44cf45bc6c4231daeeb9a4a',
    'Delegate work based on completed turns. Current turn excluded. ' + completion, { ...child, prompt: 'Include new context and task.' }],
  ['6eaf3f9f71e8e146b4cb70d79db6205134e3f22edfc8ebe2e546cb51ed02d8c0',
    'Plan one todo per step before multi-step work. Skip trivial tasks. Keep active steps in_progress, several only for parallel work. Mark each completed promptly.',
    { content: 'Short imperative.', status: '' }],
  ['93b1de1fcef5d2c789602be4b3172c2cff726cd1b309826de1742866b39aa039',
    'Use exact goal_id and positive revision from get_goal.', {
      goal_id: '', revision: '',
      action: 'Edit, pause or resume only on a direct top-level human request. Complete and blocked also allowed on automatic continuation of this goal. Blocked requires minimum rounds.',
      objective: 'Edit only.', max_goal_rounds: 'Edit only.', blocked_reason: 'Required only for blocked. Concrete condition persisting across rounds.',
    }],
  ['73ccbe799bb940246f3522c8aa2eb190fa9bb91606f360f82a8c64e56bb2b311',
    'Wait for messages, completions or user steering. Pending input returns immediately (timedOut false) and arrives after code execution.',
    { timeout_ms: '10000–3600000, default 30000.' }],
  ['632f67d997aa46dc10c48197e170ee7d5d01591342d75d36e61a489ba309c90e', 'Read text from a specific HTTP(S) URL. Check statusCode and truncated.', { url: '' }],
  ['88b8491af92617e9dfd142620b77a1837abf8982792ea77fd34b49fd9b7ea463',
    'Create or fully replace a UTF-8 file. Put file_path before the complete content.', { ...retry, file_path: '', content: '' }],
].map(([hash, note, fields]) => [hash, { note, fields }]))

function describe(block, { note, fields }) {
  const body = block.slice(block.indexOf('\n'))
  const args = fields ? body.replace(/^( +)\/\*\* [^\n]* \*\/\n(?= +(\w+)\??: )/gm, (row, indent, name) => {
    if (!Object.hasOwn(fields, name)) return row
    return fields[name] ? indent + '/** ' + fields[name] + ' */\n' : ''
  }) : body
  return '  /** ' + note + ' */' + args
}

// Only flatten plain generated fields. Skip comments, literals and unknown syntax.
const declaration = /^  (\w+): (\{\n[\w\s?:;{}\[\]()|]+?^  \});(?=\n|$)/gm
// Share only complete generated result members with identical fields.
const resultEntry = /^  (\w+): (\{\n(?:    [^\n]*\n|  \} \| \{\n)+  \}(?:\[\])?);(?=\n|$)/gm
function compactFields(block, name, body) {
  return '  ' + name + ': ' + body.replace(/\n +/g, ' ').replace(/; }/g, ' }') + ';'
}

function presentSdk(assembly, sdkHints, batchEnabled) {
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
    const match = /^  \/\*\* ([^\n]*) \*\/\n  (\w+): (\{|Record<)/.exec(block)
    if (match?.[3] === '{') {
      const [, description, name] = match
      const own = name === 'rename_identifier' ? [renameNote(true), renameNote(false)].includes(description)
        : Object.hasOwn(notes, name) && notes[name] === description
      if (own) {
        helpers.add(name)
        const compact = block.replace(declaration, compactFields)
        if (!sdkHints) return compact
        const hint = name === 'rename_identifier' ? renameHint(description === renameNote(true)) : helperHints[name]
        return compact.replace(description, () => hint)
      }
    }
    const hash = createHash('sha256').update(block).digest('hex')
    const entry = entries.get(hash)
    if (!entry || !match) return block
    if (sdkHints) return describe(block, entry)
    const name = match[2]
    return Object.hasOwn(standardNotes, name) ? describe(block, { note: standardNotes[name] }) : block
  }).join('\n')
  const shared = new Map()
  const output = end[1].replace(resultEntry, (block, name, body) => {
    const helper = helpers.has(name) && /^[\w\s?:;{}\[\]()|]+$/.test(body)
    const generated = helper || !body.endsWith('[]') && body.length >= 96 && /^[\w\s?:;{}\[\]()|"-]+$/.test(body)
    if (!generated) return block
    // Indexed access preserves the exact return shape without repeating it.
    const previous = shared.get(body)
    if (previous) return '  ' + name + ': ToolOutputMap["' + previous + '"];'
    shared.set(body, name)
    return helper ? compactFields(block, name, body) : block
  })
  if (result === end[0] && output === end[1]) return assembly
  const text = parts[0] + start + result + stop + output
  // The stable choice guidance belongs at the end of the prompt, after
  // the SDK. Enable it only with all four local helpers actually present.
  const batch = batchEnabled && !sdkHints && helpers.size === 4
  return { ...assembly, sections: sections.map(section => {
    if (section === sdk) return { ...sdk, text }
    if (batch && section.name === 'infocus:guidance' && !section.retire && !section.complete &&
        section.interpolate === false && section.text === guidance) return { ...section, text: batchGuidance }
    return section
  }) }
}

export function apply(ctx, { sdkHints = false, batchGuidance: batchEnabled = false } = {}) {
  ctx.on('system-prompt/assemble', async (_initial, context, next) => {
    const assembly = await next()
    if (!context.toolStep?.declarations?.some(tool => tool.name === 'run_code')) return assembly
    return presentSdk(assembly, sdkHints, batchEnabled)
  })
}
