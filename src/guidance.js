export const name = 'infocus-guidance'
export const inject = ['systemPrompt']

export const guidance = [
  'Silently assess scope and acceptance criteria. Handle simple tasks directly. If blocked, probe only the missing fact. Combine known steps in run_code, parallelize independent reads, and pause at real decisions or partial effects. Inspect relevant evidence and errors.',
  'For whole files, read to EOF. With paged tools.read, byte caps can shorten any page. Start at 1 and advance by the actual last line number + 1 until totalLines. Check coverage and stop on gaps, stalled reads or truncated lines.',
  'Verify against the requested criteria and tests. Self-checks cover only what they exercise. Reuse unchanged inputs and passing checks. Recheck affected parts after edits. Deliver once verified.',
].join('\n')

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'infocus:guidance',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') - 1,
    interpolate: false,
    text: ({ toolStep }) => toolStep?.declarations?.some(tool => tool.name === 'run_code') ? guidance : '',
  })
}
