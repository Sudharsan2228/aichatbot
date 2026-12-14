import { readFile, writeFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { LocalModelRuntime } from '../src/main/runtime.ts'
import { buildSystemPrompt, selectReasoningMode } from '../src/main/prompts.ts'

const project = process.cwd()
const suite = JSON.parse(await readFile(join(project, 'benchmarks/response-completion-suite.json'), 'utf8'))
const product = JSON.parse(await readFile(join(project, 'products/apollo/product.json'), 'utf8'))
const outputPath = join(project, '.local-inference/response-completion-eval.json')
const runtime = new LocalModelRuntime({
  isPackaged: false,
  resourcesPath: '',
  productName: product.name,
  getThreadCount: () => Math.max(2, Math.min(8, Math.floor(cpus().length / 2))),
  getAcceleration: async () => 'vulkan',
  onStatus: (status) => {
    if (status.state === 'starting' || status.state === 'error') console.log(`Model: ${status.message}`)
  }
})

const results = []
try {
  await runtime.start()
  for (let index = 0; index < suite.length; index += 1) {
    const item = suite[index]
    const question = [...item.turns].reverse().find((turn) => turn.role === 'user')?.content ?? ''
    const mode = selectReasoningMode(question)
    const turns = [{ role: 'system', content: buildSystemPrompt(product, question) }, ...item.turns]
    let answer = ''
    const diagnostics = await runtime.streamChat(
      turns,
      AbortSignal.timeout(300_000),
      (text) => { answer += text },
      mode,
      question
    )
    const checks = structuralChecks(item.id, answer)
    checks.push({ name: 'output budget', passed: diagnostics.requestedOutputTokens === item.expectedBudget })
    const passed = diagnostics.complete && answer.trim().length > 0 && checks.every((check) => check.passed)
    const result = { id: item.id, category: item.category, expected: item.expected, answer, diagnostics, checks, passed }
    results.push(result)
    console.log(`${String(index + 1).padStart(2, '0')}/${suite.length} ${item.id}: ${passed ? 'PASS' : 'REVIEW'}; ${diagnostics.generatedTokens} tokens, ${diagnostics.promptTokens} prompt tokens, ${diagnostics.durationMs}ms, ${diagnostics.continuations} continuations${diagnostics.stopType ? `, stop=${diagnostics.stopType}` : ''}`)
    await writeFile(outputPath, JSON.stringify({ model: 'Qwen3-1.7B Q4_K_M', results }, null, 2))
  }
} finally {
  runtime.stop()
}

const passed = results.filter((result) => result.passed).length
console.log(`Completion evaluation: ${passed}/${results.length} passed structural and completion checks.`)
console.log(`Saved raw answers and diagnostics to ${outputPath}`)

function structuralChecks(id, answer) {
  const checks = []
  const match = (name, pattern) => checks.push({ name, passed: pattern instanceof RegExp ? pattern.test(answer) : pattern })
  match('no reasoning markers', !/<\/?think>/i.test(answer))
  match('no exposed self-review', !/wait, the user asked|let me make sure (?:i|each)|i should check what the user/i.test(answer))
  if (id === 'completion-greeting') match('short greeting', /\b(?:hey|yo|sup|what'?s up|what'?sup|hello|hi)\b/i)
  if (id === 'completion-normal') {
    match('API concept', /\bAPI\b|application programming interface/i)
    match('example', /example|for instance|such as/i)
  }
  if (id === 'completion-five-project-ideas') match('five ideas', countIdeaLabels(answer) >= 5)
  if (id === 'completion-ten-project-ideas') match('ten ideas', countIdeaLabels(answer) >= 10)
  if (id === 'completion-fourteen-mark-answer') {
    match('algorithm', /algorithm/i)
    match('pseudocode', /pseudocode/i)
    match('worked example', /worked example|example/i)
    match('complexity', /complexity|O\s*\(/i)
    match('applications', /application/i)
  }
  if (id === 'completion-long-technical') {
    match('DNS', /DNS/i)
    match('transport security', /TLS|TCP/i)
    match('server routing', /rout|endpoint|handler|server receives|server processing|determines which page|finds the right resource/i)
    match('caching', /cach/i)
    match('response path', /response/i)
  }
  if (id === 'completion-implementation-plan') {
    match('milestones', /milestone|phase/i)
    match('architecture', /architecture|database|storage/i)
    match('risks', /risk/i)
    match('acceptance criteria', /acceptance criteria/i)
  }
  if (id === 'completion-code') {
    match('validation function', /def\s+\w+/i)
    match('stack', /stack/i)
    match('test case', /test|assert/i)
    match('complexity', /O\s*\(n\)/i)
  }
  if (id === 'completion-markdown-table') {
    match('markdown table', /\|.+\|/s)
    match('arrays', /array/i)
    match('linked lists', /linked list/i)
    match('hash tables', /hash table/i)
    match('lookup and insertion', /lookup/i)
    match('insertion', /insertion/i)
  }
  if (id === 'completion-multiturn-context') {
    match('project name', /FocusLeaf/i)
    match('offline requirement', /offline/i)
    match('weekly calendar', /weekly|calendar/i)
    match('study work', /revision|exam|assignment/i)
  }
  return checks
}

function countIdeaLabels(answer) {
  const numbered = [...answer.matchAll(/^\s*(?:#{1,4}\s*)?(?:\*\*)?(?:(?:idea|project|app)\s*)?(?:#\s*)?(\d{1,2})[.):\-]\s+.+/gim)]
  const firstNumber = numbered[0] ? Number(numbered[0][1]) : 0
  const firstItemWasUnnumbered = firstNumber === 2 && (numbered[0]?.index ?? 0) > 0
  return numbered.length + Number(firstItemWasUnnumbered)
}
