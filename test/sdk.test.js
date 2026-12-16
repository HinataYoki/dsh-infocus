import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../src/sdk.js'

const todo = `  /** Record and update a task list to plan multi-step work and show progress; skip it for trivial single-step tasks. Add one todo per concrete step before you start. While work remains, keep the todos being worked on \`in_progress\`, several only when work runs in parallel. Mark each todo \`completed\` as soon as it is done. */
  todo_write: {
    /** The COMPLETE task list, replacing any previous list. */
    todos: ({
      /** What the task is — a short imperative line. */
      content: string;
      /** pending (not started) | in_progress (now) | completed (done). */
      status: "pending" | "in_progress" | "completed";
    })[];
  } & Record<string, JsonValue>;`
const other = '  /** Preserve the extension instructions. */\n  custom: string;'
const text = `interface ToolArgsMap {\n${todo}\n${other}\n}\n\ninterface ToolOutputMap {\n  todo_write: string;\n}`
const sdk = Object.freeze({ name: 'tools:sdk', order: 100, text, interpolate: false })
const section = { name: 'extension', text: 'Preserve this section.' }
const original = { sections: Object.freeze([sdk, section]), contexts: [], variables: {} }

function fixture(config) {
  const handlers = []
  apply({ on(name, fn) { handlers.push([name, fn]) } }, config)
  assert.deepEqual(handlers.map(([name]) => name), ['system-prompt/assemble'])
  return (assembly = original, name = 'run_code') => {
    const toolStep = {
      declarations: [{ name }],
      get agent() { assert.fail('SDK assembly accessed the agent') },
    }
    return handlers[0][1](original, { toolStep }, async () => assembly)
  }
}

test('only reviewed prose changes, once, without consulting an agent', async () => {
  const render = fixture()
  const result = await render()
  const compact = result.sections[0].text
  assert.ok(compact.length < text.length)
  assert.match(compact, /Plan one todo per step/)
  assert.match(compact, /The COMPLETE task list, replacing any previous list/)
  assert.match(compact, /What the task is — a short imperative line\./)
  const renderHints = fixture({ sdkHints: true })
  const hints = await renderHints()
  assert.match(hints.sections[0].text, /Short imperative\./)
  assert.equal(await renderHints(hints), hints)
  const signature = value => value.replace(/^ +\/\*\* .* \*\/\n/gm, '')
  assert.equal(signature(compact), signature(text))
  assert.ok(compact.includes(other))
  assert.deepEqual(result, { ...original, sections: [{ ...sdk, text: compact }, section] })
  assert.equal(result.sections[1], section)
  assert.equal(result.contexts, original.contexts)
  assert.equal(result.variables, original.variables)
  assert.deepEqual(await render(), result)
  assert.equal(await render(result), result)
})

test('use the downstream SDK and leave unrecognized, edited or inactive declarations alone', async () => {
  const render = fixture()
  for (const override of [
    { text: 'unknown' }, { text: text + text }, { text: text.replace('COMPLETE', 'updated') },
    { text: text.replace('imperative line.', 'imperative line. Extra policy.') },
    { text: text.replace('content: string;', 'content: number;') },
    { text: text.replace('todo_write:', 'another_tool:') }, { retire: true }, { complete: true }, { interpolate: true },
  ]) {
    const assembly = { sections: [{ ...sdk, ...override }] }
    assert.equal(await render(assembly), assembly)
    assert.equal(await fixture({ sdkHints: true })(assembly), assembly)
  }
  const empty = { sections: [] }
  assert.equal(await render(empty), empty)
  assert.equal(await render(original, 'read'), original)
})

test('SDK shares only identical helper output types and preserves downstream changes', async () => {
  const { notes } = await import('../src/code-tools.js')
  const render = fixture()
  const names = ['grep_context', 'read_files']
  const args = names.map(k => '  /** ' + notes[k] + ' */\n  ' + k + ': {\n    path: string;\n  };').join('\n')
  const returns = names.map(k => '  ' + k + ': {\n    length: number;\n  };').join('\n')
  const make = body => ({ sections: [{ ...sdk, text: 'interface ToolArgsMap {\n' + args + '\n}\n\ninterface ToolOutputMap {\n' + body + '\n}' }] })
  const first = await render(make(returns))
  assert.ok(first.sections[0].text.includes('read_files: ToolOutputMap["grep_context"];'))
  assert.equal(await render(first), first)
  const distinct = await render(make(returns.replace('length:', 'count:')))
  assert.ok(!distinct.sections[0].text.includes('ToolOutputMap['))
  const files = await render(make(returns.replace(/  };$/, '  }[];')))
  assert.ok(files.sections[0].text.includes('read_files: { length: number }[];'))
  assert.ok(!files.sections[0].text.includes('ToolOutputMap['))
  const custom = make(returns)
  custom.sections[0].text = custom.sections[0].text.replace(notes.grep_context, 'External description')
  assert.ok((await render(custom)).sections[0].text.includes('grep_context: {\n    path: string;'))
})

test('identical large generated returns share a type without changing fields or extension comments', async () => {
  const render = fixture()
  const body = `{
    record: null;
  } | {
    record: {
      id: string;
      revision: number;
      state: "ready" | "waiting";
    };
  }`
  const input = text.replace('  todo_write: string;', `  a: ${body};\n  b: ${body};\n  c: ${body.replace('ready', 'done')};`)
  const make = text => ({ sections: [{ ...sdk, text }] })
  const result = await render(make(input))
  assert.ok(result.sections[0].text.includes(`  a: ${body};\n  b: ToolOutputMap["a"];\n  c: ${body.replace('ready', 'done')};`))
  assert.equal(await render(result), result)
  const commented = input.replaceAll('id: string;', '/** custom */ id: string;')
  assert.ok(!(await render(make(commented))).sections[0].text.includes('ToolOutputMap['))
})

test('the choice guide is a fixed suffix gated on the four local helpers, leaving SDK and user sections alone', async () => {
  const { batchGuidance, guidance } = await import('../src/guidance.js')
  const { notes, renameNote } = await import('../src/code-tools.js')
  const helperNotes = { ...notes, rename_identifier: renameNote(true) }
  const make = (helpers = helperNotes, override = {}) => {
    const args = Object.entries(helpers).map(([name,note]) =>
      '  /** ' + note + ' */\n  ' + name + ': {\n    path: string;\n  };').join('\n')
    const returns = Object.keys(helpers).map(name => '  ' + name + ': {\n    count: number;\n  };').join('\n')
    const text = 'interface ToolArgsMap {\n' + args + '\n}\n\ninterface ToolOutputMap {\n' + returns + '\n}'
    const tail = { name:'infocus:guidance', interpolate:false, text:guidance, ...override }
    return { sections:[{ ...sdk, text }, section, tail] }
  }
  const render = fixture({ batchGuidance: true })
  const assembly = make()
  const original = structuredClone(assembly)
  assert.equal((await fixture()(assembly)).sections.at(-1).text, guidance)
  assert.equal((await fixture({ batchGuidance:true, sdkHints:true })(assembly)).sections.at(-1).text, guidance)
  const guided = await render(assembly)
  assert.deepEqual(assembly,original)
  assert.equal(guided.sections[1],section)
  assert.equal(guided.sections.at(-1).text, batchGuidance)
  assert.deepEqual(await render(guided), guided)
  assert.ok(Buffer.byteLength(batchGuidance) <= 768)
  for (const name of Object.keys(helperNotes)) assert.ok(batchGuidance.includes(name))
  assert.match(batchGuidance, /authorized.*apply:true.*test/)
  assert.doesNotMatch(batchGuidance, /deepseek|glm|\d+\s*(?:turns?|attempts?|requests?)|\.mjs|\.cjs|\.log/i)
  assert.equal((await fixture({ sdkHints:true })(assembly)).sections.at(-1).text, guidance)
  assert.equal(await render(assembly, 'read'),assembly)
  for (const name of Object.keys(helperNotes)) {
    const subset = { ...helperNotes }
    delete subset[name]
    assert.equal((await render(make(subset))).sections.at(-1).text, guidance)
    assert.equal((await render(make({ ...helperNotes, [name]:'External' }))).sections.at(-1).text, guidance)
  }
  for (const override of [{ retire:true }, { complete:true }, { text:'User settings' }, { interpolate:true }]) {
    const assembly = make(helperNotes, override)
    assert.equal((await render(assembly)).sections.at(-1), assembly.sections.at(-1))
  }
})
