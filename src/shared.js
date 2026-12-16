import { isInternal } from './activity.js'
import { uncertain } from './evidence.js'
import { evidenceText } from './presentation.js'
import { inspectionReplacements, withExit } from './inspections.js'
import { observeRequests } from './requests.js'

const modules = new Map([
  ['read', 'fs'], ['grep', 'fs-search'], ['bash', 'bash'], ['pwsh', 'pwsh'],
])
const maxBytes = 8 * 1024 * 1024
const flatFields = { exitCode: 'integer', stdout: 'string', stderr: 'string', timedOut: 'boolean', truncated: 'boolean' }

// Some local command bindings use strings for the streams. Require an
// explicit closed contract, never a tool-name suffix or free-form stdout.
function candidate({ name, definition: def, arguments: args }) {
  if (modules.has(name)) return true
  const schema = def?.output?.schema
  return schema?.type === 'object' && schema.additionalProperties === false &&
    typeof args?.command === 'string' && !!args.command.trim() && def.parameters?.properties?.command?.type === 'string' &&
    Array.isArray(def.parameters.required) && def.parameters.required.includes('command') &&
    Array.isArray(schema.required) && Object.entries(flatFields)
      .every(([k, type]) => schema.required.includes(k) && schema.properties?.[k]?.type === type)
}

function receipt(exec, value, text) {
  const { name, arguments: args } = exec
  if (modules.has(name)) return { name, args, value, text }
  if (value.truncated !== false || value.timedOut !== false || value.exitCode !== 0 || value.stderr !== '' ||
      (value.sandbox !== undefined && value.sandbox?.denied !== false) || value.stdout !== text ||
      Object.keys(value).some(k => !Object.hasOwn(flatFields, k) && k !== 'sandbox')) return
  return { name: 'command', args, text, source: value, value: { kind: 'foreground', exitCode: 0,
    stdout: { text: value.stdout }, stderr: { text: '' } } }
}

// Consult the actual mounted revision on each call. A child can inherit an
// older composition and a live agent can switch presets before its first turn.
function compatible(ctx, exec, program) {
  const { agent, name, definition: def, toolStep, parent } = exec
  if (!agent?.session || !agent.ctx || !exec.token || !def || def.name !== name || def.origin ||
      exec.host || parent?.host || isInternal(exec) || exec.signal?.aborted) return false
  const presets = ctx.get('agentPresets')
  const id = presets?.composedPreset(agent.ctx)
  if (!id || id === 'focus_ptc') return false
  const [active] = presets.inspectCompositions(agent.ctx)
  if (active?.id !== id) return false
  const has = module => active.modules.some(m => m.moduleName === '@deepseek-ai/dsh-tool-' + module)
  const tools = ctx.get('tools')
  const root = tools.selectBaseRoot(agent)
  // Desktop Standard inherits its native root. Older preset bundles use
  // DSH's presentation adapter, which mounts the same registries privately.
  const ptc = !!parent || program
  if (!has(ptc ? 'registry-ptc' : 'registry-native') &&
      !active.modules.some(m => m.moduleName === '@deepseek-ai/dsh-agent-tool-presentation') &&
      (root !== tools.selectBaseRoot() || !!root.binding !== ptc)) return false
  if (parent) {
    if (root.binding?.(name, agent, toolStep) !== def) return false
  } else if (!toolStep?.declares(def) || root.get(name, agent) !== def) return false
  const params = def.parameters?.properties ?? def.parameters
  const schema = def.output?.schema
  if (program) return typeof root.binding === 'function' && params?.code?.type === 'string' &&
    schema?.properties?.logs?.items?.type === 'string' && schema.properties.outputTruncated?.type === 'boolean'
  if (tools.registered(name, agent) !== def) return false
  if (!modules.has(name)) return candidate(exec)
  if (!has(modules.get(name))) return false
  if (name === 'read') return params?.file_path?.type === 'string' && schema?.properties?.lines?.type === 'array'
  if (name === 'grep') return params?.pattern?.type === 'string' && schema?.properties?.matches?.type === 'array'
  return params?.command?.type === 'string' && schema?.oneOf?.some(s => s.properties?.kind?.const === 'foreground' &&
    s.properties.stdout?.properties?.text?.type === 'string' && s.properties.stderr?.properties?.text?.type === 'string')
}

function single(result, minimum = 512) {
  const { content, value } = result
  if (!value || result.isError || content?.length !== 1 || content[0].type !== 'text') return
  const text = content[0].text
  if (typeof text === 'string' && text.length >= minimum && Buffer.byteLength(text) <= maxBytes) return text
}

// Only exact, whole inspect() entries from this program are eligible. The
// original child result and logs remain available to the program and the UI.
function inspected({ content, value }, batch) {
  const { logs } = value
  if (batch.skip || uncertain(value) || !Array.isArray(logs) || !logs.length ||
      !content?.length || content.some(b => b.type !== 'text') ||
      typeof content[0].text !== 'string' || content[0].text.length < 512 ||
      Buffer.byteLength(content[0].text) > maxBytes || logs.join('') !== content[0].text) return
  const replacements = inspectionReplacements(logs, batch.items)
  if (replacements) return logs.map(s => replacements.get(s) ?? s).join('')
}

export function listen(ctx, metrics = false) {
  if (metrics) observeRequests(ctx, agent => {
    const id = agent.ctx && ctx.get('agentPresets')?.composedPreset(agent.ctx)
    return id && id !== 'focus_ptc'
  })
  const pending = new WeakMap()
  const programs = new WeakMap()
  // Commit observers see all host filters, including outer post-execute
  // listeners. Never edit a PTC child, even when its rendered view is large.
  ctx.on('tools/result', (exec, result) => {
    if (!exec.parent || !candidate(exec)) return
    const { token } = exec.parent
    try {
      const batch = programs.get(token) ?? { agent: exec.agent, step: exec.toolStep, bytes: 0, items: [] }
      if (batch.skip) return
      const before = pending.get(exec.token)
      // Tiny sibling reads can be part of a large exact object inspection.
      const text = single(result, exec.name === 'read' || exec.name === 'grep' ? 1 : 512)
      if (!before || before.value !== result.value || before.content[0]?.text !== result.content?.[0]?.text ||
          result.isError || exec.signal?.aborted ||
          batch.agent !== exec.agent || batch.step !== exec.toolStep) {
        programs.set(token, { skip: true })
        return
      }
      if (!text) {
        if (result.content?.length !== 1 || result.content[0].type !== 'text' ||
            result.content[0].text?.length >= 512) programs.set(token, { skip: true })
        return
      }
      if (batch.items.length >= 128 || (batch.bytes += Buffer.byteLength(text)) > maxBytes) {
        programs.set(token, { skip: true })
        return
      }
      const item = receipt(exec, result.value, text)
      if (!item) {
        programs.set(token, { skip: true })
        return
      }
      batch.items.push(item)
      programs.set(token, batch)
    } catch {
      // An unknown host shape must not interfere with dispatch.
    } finally {
      pending.delete(exec.token)
    }
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const batch = !exec.parent && programs.get(exec.token)
    if (batch) programs.delete(exec.token)
    if (result.isError || !result.value || decision.kind !== 'accept' ||
        Object.hasOwn(decision, 'content') || Object.hasOwn(decision, 'value')) return decision
    try {
      if (batch ? batch.skip || batch.agent !== exec.agent || batch.step !== exec.toolStep : !candidate(exec)) return decision
      if (!compatible(ctx, exec, !!batch)) return decision
      if (exec.parent) {
        pending.set(exec.token, result)
        return decision
      }
      let text
      if (batch) text = inspected(result, batch)
      else {
        const original = single(result)
        const item = original && receipt(exec, result.value, original)
        if (item) {
          text = evidenceText(item.name, item.args, item.value, original)
          if (text && item.value.stdout) text = withExit(text)
        }
      }
      if (text && !exec.signal?.aborted) {
        return { ...decision, content: [{ ...result.content[0], text }, ...result.content.slice(1)] }
      }
    } catch {
      // Unknown preset implementations keep their own rendering.
    }
    return decision
  })
}
