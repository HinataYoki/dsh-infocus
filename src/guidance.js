export const name = 'infocus-guidance'
export const inject = ['systemPrompt']

const scope = 'Silently assess scope and acceptance criteria. Handle simple tasks directly. If blocked, probe only the missing fact. Combine known steps in run_code, parallelize independent reads, and pause at real decisions or partial effects. Inspect relevant evidence and errors.'
const pages = 'For whole files, read to EOF. With paged tools.read, byte caps can shorten any page. Start at 1 and advance by the actual last line number + 1 until totalLines. Check coverage and stop on gaps, stalled reads or truncated lines.'
const verify = 'Verify against the requested criteria and tests. Self-checks cover only what they exercise. Reuse unchanged inputs and passing checks. Recheck affected parts after edits. Deliver once verified.'

export const guidance = [scope, pages, verify].join('\n')
export const batchGuidance = [
  'Assess scope and acceptance criteria. Combine known steps in run_code. Pause at real decisions or partial effects.',
  'For batches prefer tools.read_files({paths}), tools.grep_context for hits with neighbors, tools.replace_many for single-line literals or tools.rename_identifier for identifier text (paths or path + include). For authorized exact edits pass apply:true with the requested test.',
  'Run requested commands directly via tools.pwsh. Use its exitCode, stdout.text and stderr.text. Filter in run_code. Never simulate a required check.',
  'Check coverage and errors. Reuse verified evidence within scope. Recheck changed parts, gaps, conflicts or explicit requests. Deliver once verified.',
].join('\n')

export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'infocus:guidance',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX') - 1,
    interpolate: false,
    text: ({ toolStep }) => toolStep?.declarations?.some(tool => tool.name === 'run_code') ? guidance : '',
  })
}
