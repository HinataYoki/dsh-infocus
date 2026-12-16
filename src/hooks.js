import { compactBlocks } from './presentation.js'
import { uncertain } from './evidence.js'
import { ProgramOutput } from './output.js'
import { sameSearch } from './neighbors.js'
import { isInternal, originalLines } from './code-tools.js'
import { observe } from './activity.js'
import { observeRequests } from './requests.js'

export const name = 'infocus-presentation'
const contextTools = new Set(['glob', 'grep', 'read'])
const supported = new Set(['read', 'grep', 'glob', 'pwsh', 'bash', 'apply_patch', 'edit', 'write',
  'read_files', 'grep_context', 'replace_many', 'rename_identifier'])

export function apply(ctx, { outputDenoise = false, metrics = false } = {}) {
  if (metrics) {
    observe(ctx)
    observeRequests(ctx)
  }
  const programs = new WeakMap()
  const searches = new WeakMap()
  const blocked = new WeakSet()
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const root = exec.name === 'run_code'
    const token = root ? exec.token : exec.parent?.token
    const program = programs.get(token)
    const session = outputDenoise && exec.agent?.session
    const previous = root && searches.get(exec.agent)
    if (root) {
      programs.delete(token)
      searches.delete(exec.agent)
    }
    const decision = await next()
    const accepted = !isInternal(exec) && !exec.signal?.aborted && decision.kind === 'accept' &&
      !Object.hasOwn(decision, 'content') && !Object.hasOwn(decision, 'value')
    // The host normally uses a private symbol or object as the program token.
    // Avoid retaining IDs or throwing if a different host supplies a string.
    if (!token || (typeof token !== 'object' && typeof token !== 'function' &&
        (typeof token !== 'symbol' || Symbol.keyFor(token) !== undefined))) return decision
    if (!root && outputDenoise && (!accepted || !session || exec.host || exec.parent?.host ||
        result.isError || !contextTools.has(exec.name) || uncertain(result.value))) blocked.add(token)
    if (!accepted) return decision
    if (root) {
      if (!program) return decision
      let content = result.content
      try {
        if (!result.isError) content = program.compact(result)
        if (session && !exec.host && !result.isError && !uncertain(result.value)) {
          const limit = program.previewDepth(content, result.value?.logs)
          if (limit && await published(session, t => t === content[0].text, limit)) {
            const text = limit === 1 ? adjacentNotice : earlierNotice
            content = [{ ...content[0], text }, ...content.slice(1)]
          } else if (content === result.content && !blocked.has(token)) {
            const search = program.visibleSearch(result)
            if (search) searches.set(exec.agent, search)
            else if (previous) {
              const marked = program.markNeighbors(previous, result)
              if (marked && await published(session, t => sameSearch(previous, t), 1)) content = marked
            }
          }
        }
      } catch {
        // Even if presentation or history lookup failed, keep test failures visible.
        content = result.content
      }
      if (exec.signal?.aborted) return decision
      content = program.withReceipts(content, result)
      return content === result.content ? decision : { ...decision, content }
    }
    if (!supported.has(exec.name) || result.isError) return decision
    try {
      const local = !exec.host && !exec.parent?.host
      const content = originalLines(exec, result)
        ?? compactBlocks(exec.name, exec.arguments, result.value, result.content, outputDenoise, local)
      // Test receipts belong to the workflow, independent of output compression.
      if (!outputDenoise && exec.name !== 'replace_many' && exec.name !== 'rename_identifier') {
        return content === result.content ? decision : { ...decision, content }
      }
      if (!['pwsh', 'bash'].includes(exec.name) || content !== result.content || result.value?.stdout?.text?.length >= 512) {
        const current = programs.get(token) ?? new ProgramOutput()
        programs.set(token, current)
        // Read the existing projection only. Resolving or re-reading a path here
        // would run outside the original tool's authorization and snapshot.
        const cwd = session && (exec.name === 'read' || exec.name === 'read_files' || exec.name === 'grep')
          ? ctx.get?.('workingDirectory')?.get?.(session) : undefined
        current.remember(exec, result, content, cwd)
      }
      return content === result.content ? decision : { ...decision, content }
    } catch {
      return decision
    }
  })
}

const adjacentNotice = '[InFocus: identical to preceding preview. Use offset/limit or inspect selected values for details.]\n'
const earlierNotice = '[InFocus: identical to an earlier preview in this turn.]\n'

// Read once per eligible outer result. A logged result may have been replaced,
// projected, or produced by a sibling call the model has not yet seen.
async function published(session, matches, limit) {
  const end = session.seq
  if (!Number.isSafeInteger(end) || end < 1 || !session.readEvents || !session.deriveEventMessage) return false
  const events = await session.readEvents(Math.max(0, end - 128), end)
  if (session.seq !== end) return false
  let completed = false
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    const { type, surfaceOp } = event
    if (type === 'turn/end' || type === 'turn/start' || type === 'user/message' || type === 'session/end-seed' ||
        surfaceOp?.op === 'replace' || /compact|prun|summar/i.test(type)) break
    if (type === 'step/end') completed = true
    if (type !== 'tool/result' || !completed) continue
    if (surfaceOp !== 'append' || !session.surface.nodes.includes(event.seq, -128)) break
    const message = session.deriveEventMessage(event)
    const block = message?.content?.[0]
    if (!message?.isError && block?.type === 'text') {
      if (matches(block.text)) return true
      // Always allow a retry after an omission.
      if (block.text === adjacentNotice || block.text === earlierNotice) break
    }
    if (--limit === 0) break
  }
  return false
}
