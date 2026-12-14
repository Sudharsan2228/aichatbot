import { randomBytes } from 'node:crypto'
import { createServer as createTcpServer } from 'node:net'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { cpus } from 'node:os'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { buildSystemPrompt, answerTokenLimit, reasoningTokenBudget, selectReasoningMode } from '../src/main/prompts.ts'
import { summarizeUserDetails } from '../src/main/conversation-context.ts'
import { visibleAnswer } from '../src/shared/answer-filter.ts'

const project = process.cwd()
const inference = join(project, '.local-inference')
const model = join(inference, 'qwen3-1.7b-q4_k_m.gguf')
const runtimeDir = join(inference, 'runtime-vulkan')
const serverPath = join(runtimeDir, 'llama-server.exe')
const product = JSON.parse(await readFile(join(project, 'products/apollo/product.json'), 'utf8'))
const suite = JSON.parse(await readFile(join(project, 'benchmarks/eval-suite.json'), 'utf8'))
const beforePath = join(inference, 'eval-before.json')
const outputPath = join(inference, 'eval-results.json')
const afterOnly = process.argv.includes('--after-only')
const idsArgument = process.argv.find((argument) => argument.startsWith('--ids='))
const selectedIds = idsArgument ? new Set(idsArgument.slice('--ids='.length).split(',').filter(Boolean)) : null
const selectedSuite = selectedIds ? suite.filter((item) => selectedIds.has(item.id)) : suite
const apiKey = randomBytes(24).toString('hex')
const port = await getFreePort()
const threadCount = Math.max(2, Math.min(8, Math.floor(cpus().length / 2)))
const args = [
  '--model', model,
  '--host', '127.0.0.1',
  '--port', String(port),
  '--no-webui',
  '--ctx-size', '4096',
  '--threads', String(threadCount),
  '--batch-size', '512',
  '--ubatch-size', '128',
  '--n-gpu-layers', '99',
  '--parallel', '1',
  '--reasoning-format', 'deepseek',
  '--no-reasoning-preserve',
  '--alias', 'djin-eval'
]

const server = spawn(serverPath, args, {
  cwd: runtimeDir,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, LLAMA_API_KEY: apiKey }
})
let serverLog = ''
server.stdout.on('data', (chunk) => { serverLog = `${serverLog}${chunk}`.slice(-8_000) })
server.stderr.on('data', (chunk) => { serverLog = `${serverLog}${chunk}`.slice(-8_000) })

try {
  await waitUntilReady()
  const propsResponse = await fetch(`http://127.0.0.1:${port}/props`, { headers: { Authorization: `Bearer ${apiKey}` } })
  const props = propsResponse.ok ? await propsResponse.json() : null
  const template = typeof props?.chat_template === 'string' ? props.chat_template : ''
  console.log(`Model server ready; GGUF chat template ${/enable_thinking/.test(template) ? 'supports enable_thinking' : 'loaded from model metadata'}.`)

  const previousResults = afterOnly ? JSON.parse(await readFile(outputPath, 'utf8').catch(() => '{"before":[]}')) : null
  const beforeFixtures = afterOnly ? [] : JSON.parse(await readFile(beforePath, 'utf8'))
  const beforeById = new Map(beforeFixtures.map((fixture) => [fixture.id, fixture]))
  const before = afterOnly ? previousResults?.before ?? [] : []
  const after = []

  for (let index = 0; index < selectedSuite.length; index += 1) {
    const item = selectedSuite[index]
    const fixture = beforeById.get(item.id)
    if (fixture) before.push(await evaluate('before', fixture, index + 1, selectedSuite.length))
    const latestQuestion = [...item.turns].reverse().find((turn) => turn.role === 'user')?.content ?? ''
    const mode = selectReasoningMode(latestQuestion)
    const priorTurns = item.turns.slice(0, -1)
    const hasUserCorrection = priorTurns.some((turn) => turn.role === 'user' && /\b(?:i meant|actually|correction)\b/i.test(turn.content))
    const candidate = {
      id: item.id,
      category: item.category,
      expected: item.expected,
      userQuestion: latestQuestion,
      mode,
      maxTokens: answerTokenLimit(latestQuestion),
      messages: [
        { role: 'system', content: buildSystemPrompt(product, latestQuestion, summarizeUserDetails(priorTurns, 1_000, hasUserCorrection ? 1 : 4)) },
        ...item.turns
      ],
      chatTemplateKwargs: { enable_thinking: mode === 'thinking' }
    }
    after.push(await evaluate('after', candidate, index + 1, selectedSuite.length))
  }

  const results = { model: 'Qwen/Qwen3-1.7B Q4_K_M', runtime: 'llama.cpp b13171 / Vulkan', before, after }
  await writeFile(outputPath, JSON.stringify(results, null, 2))
  if (before.length) printSummary('Before', before)
  printSummary('After', after)
  console.log(`Saved raw outputs to ${outputPath}`)
} finally {
  server.kill()
  await Promise.race([new Promise((resolveExit) => server.once('exit', resolveExit)), delay(3_000)])
}

async function evaluate(stage, fixture, index, total) {
  const mode = fixture.mode
  const body = stage === 'before'
    ? {
        model: 'djin-eval', messages: fixture.messages, stream: false, reasoning_format: 'deepseek',
        max_tokens: fixture.maxTokens,
        temperature: mode === 'thinking' ? 0.6 : 0.7,
        top_p: mode === 'thinking' ? 0.95 : 0.8,
        top_k: 20, min_p: 0, presence_penalty: 1.5
      }
    : {
        model: 'djin-eval', messages: fixture.messages, stream: false, reasoning_format: 'deepseek',
        chat_template_kwargs: fixture.chatTemplateKwargs,
        ...(mode === 'thinking' ? { thinking_budget_tokens: reasoningTokenBudget(fixture.userQuestion) } : {}),
        max_tokens: fixture.maxTokens,
        temperature: mode === 'thinking' ? 0.6 : 0.7,
        top_p: mode === 'thinking' ? 0.95 : 0.8,
        top_k: 20, min_p: 0, presence_penalty: 0
      }
  const started = performance.now()
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000)
  })
  if (!response.ok) throw new Error(`${stage} ${fixture.id}: ${await response.text()}`)
  const result = await response.json()
  const answer = visibleAnswer(result.choices?.[0]?.message?.content ?? '').trim()
  const elapsedMs = Math.round(performance.now() - started)
  console.log(`${stage} ${String(index).padStart(2, '0')}/${total} ${fixture.id} (${elapsedMs}ms)`)
  return {
    id: fixture.id,
    category: fixture.category,
    expected: fixture.expected,
    question: fixture.userQuestion,
    answer,
    elapsedMs,
    completionTokens: result.usage?.completion_tokens ?? null
  }
}

function printSummary(label, rows) {
  const latencies = rows.map((row) => row.elapsedMs).sort((a, b) => a - b)
  const average = Math.round(latencies.reduce((sum, value) => sum + value, 0) / Math.max(1, latencies.length))
  const p50 = latencies[Math.floor(latencies.length / 2)] ?? 0
  const p90 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.9))] ?? 0
  const openings = rows.map((row) => row.answer.toLocaleLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).slice(0, 3).join(' ')).filter(Boolean)
  const uniqueOpenings = new Set(openings).size
  const canned = rows.filter((row) => /yo bro,? what'?s up|you'?re the best|i'?m here for you|let'?s keep the fun going/i.test(row.answer)).length
  console.log(`${label}: ${rows.length} cases; latency avg ${average}ms / p50 ${p50}ms / p90 ${p90}ms; unique 3-word openings ${uniqueOpenings}/${openings.length}; known canned phrases ${canned}`)
}

async function waitUntilReady() {
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Local model server exited (${server.exitCode}).\n${serverLog}`)
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1_000) })
      if (response.ok && (await response.json()).status === 'ok') return
    } catch { /* Still loading. */ }
    await delay(300)
  }
  throw new Error(`Timed out waiting for the local model.\n${serverLog}`)
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const listener = createTcpServer()
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address()
      if (!address || typeof address === 'string') return listener.close(() => reject(new Error('Could not get an evaluation port.')))
      const selectedPort = address.port
      listener.close((error) => error ? reject(error) : resolvePort(selectedPort))
    })
  })
}
