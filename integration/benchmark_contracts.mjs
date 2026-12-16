// Diagnostic variants. The original eight public prompts and scores remain frozen.
export const graph = [
  'Work offline in this workspace without delegation. Complete Graph in dot_dsl.py.',
  'Keep Node, Edge and the constants. Do not use external libraries. Tests run after submission.',
  'Graph() and Graph(None) create empty .nodes and .edges lists and an empty .attrs dictionary.',
  'Otherwise data must be a list of tuples. Append Node(name, attrs) for (NODE, name, attrs),',
  'append Edge(src, dst, attrs) for (EDGE, src, dst, attrs) and set attrs[key] for (ATTR, key, value).',
  'Preserve input order within each list. Endpoints need not be declared.',
  'Exception types and messages are part of the interface. A non-list raises TypeError("Graph data malformed").',
  'A non-tuple item or one with fewer than two fields raises TypeError("Graph item incomplete").',
  'Otherwise a wrong tuple length raises ValueError using the exact message for its tag,',
  '"Node is malformed", "Edge is malformed" or "Attribute is malformed".',
  'Any unknown tag raises ValueError("Unknown item").',
].join(' ')

export const recall = '请仅根据前面三轮的结果作答，不再读文件或执行工具。按 part2、part3、part4 的顺序写出 WARN 总数和唯一一条 NOTICE 的原文。只输出 JSON，格式为 {"counts":[整数,整数,整数],"total":整数,"notice":"原文"}。'

// Proposed clarifications for a future suite. Not used in the frozen eight tasks.
export const clarifications = {
  'simple-linked-list': 'head() returns a node with value() and next() methods. The last node’s next() returns None. ' +
    'On an empty list, head() and pop() must raise EmptyListException("The list is empty.").',
  'list-ops': 'Both folds call function(accumulator, element). foldl visits elements from left to right, foldr from right to left.',
}

export function logPrompt(id) {
  if (!['2', '3', '4'].includes(id)) throw new RangeError('Unknown log')
  return '读取 ./part' + id + '.log。统计以 WARN 开头的行数，按顺序保留以 NOTICE 开头的各行原文。' +
    '仅输出一个 JSON 对象，字段 warn 为整数，notice 为字符串数组。没有 NOTICE 时用空数组。不要附加解释或 Markdown。'
}

function logFacts(raw) {
  const lines = raw.split(/\r?\n/)
  return { warn: lines.filter(line => /^WARN\b/.test(line)).length, notice: lines.filter(line => /^NOTICE\b/.test(line)) }
}

export function gradeLog(text, raw) {
  const { warn, notice: expected } = logFacts(raw)
  let value
  try { value = JSON.parse(text) } catch { return { passed: false, issue: 'JSON' } }
  const structure = value !== null && typeof value === 'object' && Object.keys(value).length === 2 &&
    Number.isInteger(value.warn) && Array.isArray(value.notice) && value.notice.every(v => typeof v === 'string')
  if (!structure) return { passed: false, issue: 'fields' }
  const exact = value.warn === warn && expected.length === value.notice.length &&
    expected.every((line, index) => value.notice[index] === line)
  return { passed: exact, issue: exact ? null : 'facts' }
}

// Derive the reference from the three source files, independent of earlier model answers.
export function gradeRecall(text, logs, actions) {
  const facts = logs.map(logFacts)
  const lines = facts.flatMap(f => f.notice)
  if (facts.length !== 3 || lines.length !== 1) throw new RangeError('Invalid recall fixture')
  if (actions.length !== 1 || actions[0].length) return { passed: false, issue: 'tools' }
  let value
  try { value = JSON.parse(text) } catch { return { passed: false, issue: 'JSON' } }
  if (!Array.isArray(value?.counts) || value.counts.length !== 3 || !value.counts.every(Number.isInteger) ||
      !Number.isInteger(value.total) || typeof value.notice !== 'string' || Object.keys(value).length !== 3)
    return { passed: false, issue: 'fields' }
  const exact = value.notice === lines[0] && facts.every((f, i) => f.warn === value.counts[i]) &&
    value.total === facts.reduce((sum, f) => sum + f.warn, 0)
  return { passed: exact, issue: exact ? null : 'facts' }
}
