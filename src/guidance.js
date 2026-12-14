export const name = 'infocus-guidance'
export const inject = ['systemPrompt']

export const guidance = [
  'For authorized, rule-based changes, aim to produce the requested result in one run_code when safe. Probe only missing facts, read independent inputs in parallel, and keep dependent calculations together. Inspect only requested values and exceptions.',
  'For full-file processing, prefer a local script that reads to EOF. With tools.read, byte caps can shorten any page. Start at 1 and advance by the actual last line number + 1 until totalLines. Check coverage and stop on gaps, stalled reads or truncated lines.',
  'Check all requirements together against the result. Reuse unchanged inputs and passing checks. Recheck failed or affected parts after fixes. Stop on ambiguity or partial effects. Once verified, deliver immediately.',
].join('\n')

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'infocus:guidance',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') - 1,
    interpolate: false,
    text: ({ toolStep }) => toolStep?.declarations?.some(tool => tool.name === 'run_code') ? guidance : '',
  })
}
