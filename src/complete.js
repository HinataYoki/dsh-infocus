import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { markChild } from './activity.js'

export const fileBytes = 1024 * 1024
const fileLines = 20_000
const programBytes = 4 * fileBytes
const programLines = 4 * fileLines
const clipped = /\.\.\. \(line truncated to (\d+) chars\)$/

const digest = text => createHash('sha256').update(text).digest('hex')

// A program may turn the entire lines array back into a string before inspect().
// Keep fingerprints only. Never substitute a preview for a transformed result.
function rememberEcho(budget, lines) {
  const raw = lines.map(line => line.text).join('\n')
  if (Buffer.byteLength(raw) > 4096) budget.echoes.add(digest(raw))
}

function previewEcho(budget, block) {
  if (block.type !== 'text' || typeof block.text !== 'string') return block
  const text = block.text
  if (Buffer.byteLength(text) <= 4096 || !(budget.echoes.has(digest(text)) ||
      (text.endsWith('\n') && budget.echoes.has(digest(text.slice(0, -1)))))) return block
  const bytes = Buffer.from(text)
  let start = 1950
  let end = bytes.length - 1950
  while ((bytes[start] & 0xc0) === 0x80) start--
  while ((bytes[end] & 0xc0) === 0x80) end++
  return { ...block, text: `${bytes.toString('utf8', 0, start)}\n[InFocus: ${end - start} bytes of file echo omitted]\n${bytes.toString('utf8', end)}` }
}

export function truncated(line) {
  const match = clipped.exec(line.text)
  return match && match.index === Number(match[1]) ? match : undefined
}

function incomplete(reason) {
  throw new Error(`Incomplete read (${reason}). Use explicit offset/limit for a preview or process locally to EOF.`)
}

// Match the host's LF, CRLF and final-newline handling, including empty records.
function fromText(text, value) {
  const rows = text.split('\n', fileLines + 2)
  if (rows.at(-1) === '' && text.endsWith('\n')) rows.pop()
  if (rows.length !== value.totalLines) incomplete('line count changed')
  const lines = []
  for (const [index, raw] of rows.entries()) {
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const prior = value.lines[index]
    if (prior && prior.text !== text) {
      const cut = truncated(prior)?.index
      if (!cut || text.length <= cut || !text.startsWith(prior.text.slice(0, cut))) incomplete('source and returned page differ')
    }
    lines.push({ number: index + 1, text })
  }
  return lines
}

async function fromPages(value, page, signal, size) {
  const lines = [...value.lines]
  if (!page || lines.some(truncated)) incomplete('full text unavailable')
  let bytes = lines.reduce((sum, line) => sum + Buffer.byteLength(line.text), value.totalLines - 1)
  for (let n = 1; lines.length < value.totalLines; n++) {
    if (n > 24) incomplete('page budget exceeded')
    signal.throwIfAborted()
    const offset = lines.length + 1
    const part = await page(offset)
    if (part?.path !== value.path || part.offset !== offset || part.totalLines !== value.totalLines ||
        !part.lines?.length || lines.length + part.lines.length > value.totalLines) incomplete('inconsistent page')
    for (const line of part.lines) {
      bytes += Buffer.byteLength(line.text)
      if (line.number !== lines.length + 1 || truncated(line) || bytes > size) incomplete('gap or clipped page')
      lines.push(line)
    }
  }
  return lines
}

export function createCompletion(files, pageReader, previewEchoes = true) {
  // A host execution token is unique to one run_code, including its concurrent reads.
  const budgets = new WeakMap()
  async function preview(exec, result, next) {
    if (exec.name !== 'run_code') return next()
    const budget = budgets.get(exec.token)
    budgets.delete(exec.token)
    const decision = await next()
    if (!budget?.echoes.size || result.isError || exec.signal?.aborted || decision.kind !== 'accept' ||
        Object.hasOwn(decision, 'value') || Object.hasOwn(decision, 'content')) return decision
    const content = result.content.map(block => previewEcho(budget, block))
    return content.some((block, i) => block !== result.content[i]) ? { ...decision, content } : decision
  }

  async function complete(exec, result, check) {
    const value = result?.value
    if (!check || result.isError || value?.offset !== 1 || !Array.isArray(value.lines) ||
        !Number.isSafeInteger(value.totalLines) || value.totalLines < value.lines.length) return result
    if (value.totalLines === value.lines.length && !value.lines.some(truncated)) return result
    const { target, size, version, text } = check
    const { signal, parent } = exec
    signal.throwIfAborted()
    if (exec.definition?.output?.render && !isDeepStrictEqual(result.content, exec.definition.output.render(exec.arguments, value))) {
      return result
    }
    if (size > fileBytes || value.totalLines > fileLines) incomplete('limit 1 MiB or 20000 lines')
    if (!target || !version) incomplete('cannot verify local file version or size')
    if (files.processPath(target) !== value.path || value.lines.some((line, index) => line.number !== index + 1)) {
      incomplete('inconsistent file or line numbers')
    }
    const budget = budgets.get(parent.token) ?? { bytes: 0, lines: 0, echoes: new Set() }
    const bytes = Math.max(size, text === undefined ? 0 : Buffer.byteLength(text))
    if (bytes > fileBytes || budget.bytes + bytes > programBytes || budget.lines + value.totalLines > programLines) {
      incomplete('program budget exceeded')
    }
    budget.bytes += bytes
    budget.lines += value.totalLines
    budgets.set(parent.token, budget)
    const lines = text === undefined
      ? await fromPages(value, pageReader?.(exec, check), signal, size)
      : fromText(text, value)
    const current = await files.stat(target, signal)
    signal.throwIfAborted()
    if (current?.type !== 'file' || current.version !== version || current.size !== size) incomplete('file changed')
    if (previewEchoes) rememberEcho(budget, lines)
    return { ...result, value: { ...value, lines } }
  }
  return { complete, preview, release: token => budgets.delete(token) }
}

// Only use a live PTC binding with the same definition. Each continuation must pass
// the host's full policy pipeline, including post-execute filters and cancellation.
export function hostPages(tools, exec, check, continuations) {
  const root = tools?.selectRoot?.(exec.agent)
  const pipeline = root?.pipeline
  if (!pipeline?.prepare || !pipeline.dispatch || !pipeline.complete || !exec.definition ||
      root.binding?.('read', exec.agent, exec.toolStep) !== exec.definition) return
  return async offset => {
    const prepared = await pipeline.prepare({
      name: 'read', callId: `${exec.callId}:page:${offset}`, rootCallId: exec.rootCallId,
      agent: exec.agent, toolStep: exec.toolStep, parent: exec.parent, signal: exec.signal,
      schema: exec.schema, arguments: { file_path: exec.arguments.file_path, offset },
    })
    const continuation = {}
    markChild(prepared.exec, exec)
    if (prepared.kind === 'dispatch') continuations.set(prepared.exec, continuation)
    const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
    const result = await pipeline.complete(prepared.exec, outcome)
    for (const context of result.additionalContexts ?? []) exec.deferContext(context)
    if (result.isError) throw new Error(result.error.message)
    if (result.concludesTurn) {
      exec.concludeTurn()
      incomplete('continuation ended the turn')
    }
    const observed = continuation.observed
    if (!observed?.target || observed.target.targetKey !== check.target.targetKey ||
        observed.version !== check.version || observed.size !== check.size) incomplete('file changed between pages')
    return result.value
  }
}
