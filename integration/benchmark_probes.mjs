// Controlled follow-ups to natural runs. Both arms get the same program and
// fixture. Check the actual dispatch separately from correctness of the answer.
import { isDeepStrictEqual } from 'node:util'

export const programs = {
  'short-titles': 'for(const path of Array.from({length:12},(_,i)=>"gates/gate_"+String(i).padStart(2,"0")+".js")){const r=await tools.read({file_path:path});inspect("=== "+path.slice(6)+" ===\\n"+r.lines.map(l=>l.number+": "+l.text).join("\\n"))}',
  'counted-log': 'const r=await tools.read({file_path:"./part4.log"});inspect(r.totalLines,r.lines.map(l=>l.text).join("\\n"))',
}

const instruction = {
  'short-titles': '按 gate_00 到 gate_11 的顺序，提取每个文件 export function run 中第一个 const 的实际整数值，' +
    '以及该文件顶部 Contract 注释中规定的第一个整数。只输出 JSON 对象，current 和 required 分别是这两组整数数组。',
  'counted-log': '提取开头的总行数、NOTICE 行原文、n=5 的 WARN 行原文和最后一行原文。只输出 JSON 对象，' +
    'lines 是整数，notice、warn、last 是三个原文字符串。',
}

export function probePrompt(name) {
  if (!Object.hasOwn(programs, name)) throw new RangeError('Unknown probe')
  return '这是只读测试。只调用一次 run_code，将下方一行原样作为 code 参数。不要添加代码、调用其他工具、补读或修改文件。' +
    '根据返回结果作答。' + instruction[name] + '不要输出 Markdown 或解释。\n' + programs[name]
}

function expected(name, files) {
  if (name === 'short-titles') {
    const rows = Array.from({ length: 12 }, (_, i) => files['gates/gate_' + String(i).padStart(2, '0') + '.js'])
    return {
      current: rows.map(text => Number(/export function run\([^)]*\) \{\s*const \w+ = (\d+)/.exec(text)[1])),
      required: rows.map(text => Number(/^\/\/ Contract: .*?(\d+)/m.exec(text)[1])),
    }
  }
  if (name !== 'counted-log') throw new RangeError('Unknown probe')
  const lines = files['part4.log'].replace(/\r?\n$/, '').split(/\r?\n/)
  const unique = pattern => {
    const matches = lines.filter(line => pattern.test(line))
    if (matches.length !== 1) throw new RangeError('Ambiguous log reference')
    return matches[0]
  }
  return { lines: lines.length, notice: unique(/^NOTICE\b/), warn: unique(/^WARN\b.*\bn=5$/), last: lines.at(-1) }
}

export function gradeProbe(name, files, text, codes, actions) {
  const reference = expected(name, files)
  let parsed
  try { parsed = JSON.parse(text) } catch { /* malformed answers fail */ }
  const facts = isDeepStrictEqual(reference, parsed)
  const sameCode = isDeepStrictEqual(codes, [programs[name]])
  const reads = name === 'short-titles' ? 12 : 1
  const sameActions = isDeepStrictEqual(actions, [['run_code', ...Array(reads).fill('read')], []])
  return { passed: facts && sameCode && sameActions, facts, sameCode, sameActions }
}
