import { compactBlocks } from './presentation.js'

export const name = 'infocus-presentation'
const supported = new Set(['read', 'grep', 'glob', 'pwsh', 'bash'])

export function apply(ctx) {
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const present = exec.parent?.token && supported.has(exec.name)
    if (!present || result.isError || exec.signal?.aborted ||
        decision.kind !== 'accept' || Object.hasOwn(decision, 'content') || Object.hasOwn(decision, 'value')) return decision
    try {
      const content = compactBlocks(exec.name, exec.arguments, result.value, result.content)
      return content === result.content ? decision : { ...decision, content }
    } catch {
      return decision
    }
  })
}
