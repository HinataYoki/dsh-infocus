import { compactBlocks } from './presentation.js'
import { ProgramOutput } from './output.js'
import { isInternal } from './code-tools.js'

export const name = 'infocus-presentation'
const supported = new Set(['read', 'grep', 'glob', 'pwsh', 'bash', 'batch_read', 'apply_patch', 'edit', 'write',
  'outline', 'search_context', 'change', 'rename', 'plan_rename'])

export function apply(ctx, { outputDenoise = false } = {}) {
  const programs = new WeakMap()
  const previous = new WeakMap()
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const root = exec.name === 'run_code'
    const token = root ? exec.token : exec.parent?.token
    const program = programs.get(token)
    const session = outputDenoise && exec.agent?.session
    const last = root && session ? previous.get(session) : undefined
    if (root) {
      programs.delete(token)
      if (session) previous.delete(session)
    }
    const decision = await next()
    if (!token || isInternal(exec) || (root ? !program : !supported.has(exec.name)) || result.isError || exec.signal?.aborted ||
        decision.kind !== 'accept' || Object.hasOwn(decision, 'content') || Object.hasOwn(decision, 'value')) return decision
    try {
      if (root) {
        const content = program.compact(result)
        const block = content?.[0]
        if (session && !exec.host && block?.type === 'text' && program.repeatable(block.text)) {
          // Only shorten a second consecutive identical preview if the host
          // actually published the first in this turn. Refresh on the third.
          if (last === block.text && published(session, last)) {
            const text = '[InFocus: identical to preceding preview. Use offset/limit or inspect selected values for details.]\n'
            return { ...decision, content: [{ ...block, text }, ...content.slice(1)] }
          }
          previous.set(session, block.text)
        }
        return content === result.content ? decision : { ...decision, content }
      }
      const content = compactBlocks(exec.name, exec.arguments, result.value, result.content, outputDenoise)
      // Test receipts belong to the workflow, independent of output compression.
      if (!outputDenoise && exec.name !== 'change' && exec.name !== 'rename') {
        return content === result.content ? decision : { ...decision, content }
      }
      if (!['pwsh', 'bash'].includes(exec.name) || content !== result.content || result.value?.stdout?.text?.length >= 512) {
        const current = programs.get(token) ?? new ProgramOutput()
        programs.set(token, current)
        current.remember(exec, result, content)
      }
      return content === result.content ? decision : { ...decision, content }
    } catch {
      return decision
    }
  })
}

function published(session, text) {
  const events = session.events
  if (!Array.isArray(events)) return false
  for (let i = events.length - 1; i >= Math.max(0, events.length - 12); i--) {
    const { type, data } = events[i]
    if (type === 'tool/result') {
      const message = data?.message
      return !message?.isError && message?.content?.[0]?.text === text
    }
    if (!['assistant/message', 'tool/call', 'tool/ptc-dispatch'].includes(type)) break
  }
  return false
}
