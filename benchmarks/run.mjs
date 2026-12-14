import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, resolve, join } from 'node:path'
import { createServer } from 'node:net'
import { performance } from 'node:perf_hooks'
import { buildSystemPrompt, answerTokenLimit, isStandaloneGreeting, reasoningTokenBudget } from '../src/main/prompts.ts'
import { visibleAnswer } from '../src/shared/answer-filter.ts'

const [side = 'cpu', productId = 'apollo', outputFile = `benchmarks/results/${productId}-${side}.json`, modelFile = '.local-inference/qwen3-1.7b-q4_k_m.gguf', caseFilter = 'all'] = process.argv.slice(2)
if (!['cpu', 'vulkan'].includes(side)) throw new Error('Usage: node --experimental-strip-types benchmarks/run.mjs <cpu|vulkan> [apollo|sylphy] [output.json]')
if (!['apollo', 'sylphy'].includes(productId)) throw new Error('Product must be apollo or sylphy.')

const root = process.cwd()
const runtimeName = side === 'cpu' ? 'runtime-cpu' : 'runtime-vulkan'
const serverPath = join(root, '.local-inference', runtimeName, 'llama-server.exe')
const modelPath = resolve(root, modelFile)
const isQwen = /qwen3/i.test(modelFile)
const outPath = resolve(root, outputFile)
await mkdir(resolve(outPath, '..'), { recursive: true })
const logPrefix = outPath.replace(/\.json$/i, '')
const [suite, product, lfmManifest, qwenManifest, comparisonCategories] = await Promise.all([
  readFile(resolve(root, 'benchmarks/eval-suite.json'), 'utf8').then(JSON.parse),
  readFile(resolve(root, `products/${productId}/product.json`), 'utf8').then(JSON.parse),
  readFile(resolve(root, 'products/lfm2.5-model-manifest.json'), 'utf8').then(JSON.parse),
  readFile(resolve(root, 'products/qwen3-model-manifest.json'), 'utf8').then(JSON.parse),
  readFile(resolve(root, 'benchmarks/comparison-categories.json'), 'utf8').then(JSON.parse)
])
const manifest = isQwen ? qwenManifest : lfmManifest
const requestedIds = caseFilter === 'all' ? null : new Set(caseFilter.split(',').filter(Boolean))
const cases = requestedIds ? suite.filter((item) => requestedIds.has(item.id)) : suite
if (requestedIds && cases.length !== requestedIds.size) throw new Error('One or more requested evaluation IDs are missing from the suite.')
if (cases.length === 0) throw new Error('No evaluation cases were selected.')

const port = await reservePort()
const args = [
  '--model', modelPath,
  '--host', '127.0.0.1',
  '--port', String(port),
  '--no-webui',
  '--ctx-size', '4096',
  '--threads', '4',
  '--batch-size', '512',
  '--ubatch-size', '128',
  '--n-gpu-layers', side === 'cpu' ? '0' : '-1',
  '--parallel', '1',
  '--reasoning-format', 'deepseek',
  '--no-reasoning-preserve',
  '--alias', 'djin-local'
]
const child = spawn(serverPath, args, {
  cwd: join(root, '.local-inference', runtimeName),
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe']
})
let stdout = ''
let stderr = ''
let exitFailure = null
child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
child.once('error', (error) => { exitFailure = error })
const processStarted = performance.now()

try {
  await waitUntilReady(port, child, () => exitFailure)
  const modelLoadMs = performance.now() - processStarted
  const records = []
  let timingCount = countMatches(stderr, /prompt eval time\s*=/g)

  for (let index = 0; index < cases.length; index += 1) {
    const item = cases[index]
    const lastUser = [...item.turns].reverse().find((turn) => turn.role === 'user')
    const comparisonCategory = comparisonCategories[item.id] ?? item.category
    const turns = isStandaloneGreeting(lastUser?.content ?? '')
      ? [lastUser]
      : takeRecentContext(item.turns)
    const thinkingMode = isQwen && shouldUseThinking(comparisonCategory, lastUser?.content ?? '')
    const preparedTurns = isQwen
      ? turns.map((turn, turnIndex) => turn.role === 'user' && turnIndex === turns.length - 1
        ? { ...turn, content: `${turn.content}\n${thinkingMode ? '/think' : '/no_think'}` }
        : turn)
      : turns
    const sampleSettings = isQwen
      ? thinkingMode
        ? { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0, presence_penalty: 1.5 }
        : { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, presence_penalty: 1.5 }
      : { temperature: 0.05, top_k: 50, repeat_penalty: 1.05 }
    const request = {
      model: 'djin-local',
      messages: [{ role: 'system', content: buildSystemPrompt(product, lastUser?.content ?? '') }, ...preparedTurns],
      stream: true,
      stream_options: { include_usage: true },
      reasoning_format: 'deepseek',
      max_tokens: answerTokenLimit(lastUser?.content ?? ''),
      ...sampleSettings,
      ...(!isQwen ? { thinking_budget_tokens: reasoningTokenBudget(lastUser?.content ?? '') } : {})
    }

    const startedAt = performance.now()
    const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request)
    })
    if (!response.ok || !response.body) throw new Error(`${item.id}: HTTP ${response.status}: ${await response.text()}`)

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let rawAnswer = ''
    let usage = null
    let firstVisibleAt = null
    let done = false
    while (!done) {
      const chunk = await reader.read()
      buffer += decoder.decode(chunk.value, { stream: !chunk.done })
      const events = buffer.split(/\r?\n\r?\n/)
      buffer = events.pop() ?? ''
      for (const event of events) {
        for (const line of event.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (!payload || payload === '[DONE]') continue
          const message = JSON.parse(payload)
          if (message.usage) usage = message.usage
          const text = message.choices?.[0]?.delta?.content
          if (text) {
            if (firstVisibleAt === null) firstVisibleAt = performance.now()
            rawAnswer += text
          }
        }
      }
      done = chunk.done
    }

    const totalMs = performance.now() - startedAt
    await waitForTiming(() => stderr, timingCount)
    const timings = parseLatestTimings(stderr)
    const newTimingCount = countMatches(stderr, /prompt eval time\s*=/g)
    timingCount = newTimingCount
    const answer = visibleAnswer(rawAnswer)
    records.push({
      id: item.id,
      category: comparisonCategory,
      expected: item.expected,
      promptTokens: usage?.prompt_tokens ?? timings.promptTokens ?? null,
      completionTokens: usage?.completion_tokens ?? timings.completionTokens ?? null,
      promptTokensPerSecond: timings.promptTokensPerSecond,
      decodeTokensPerSecond: timings.decodeTokensPerSecond,
      timeToFirstVisibleTokenMs: firstVisibleAt === null ? null : firstVisibleAt - startedAt,
      generationMs: totalMs,
      appVisibleLatencyMs: totalMs,
      reasoningMode: isQwen ? (thinkingMode ? 'thinking' : 'non-thinking') : 'LFM2.5 adaptive token budget',
      reasoningBudgetTokens: request.thinking_budget_tokens ?? null,
      maxAnswerTokens: request.max_tokens,
      leakedThoughtMarker: /<\/?think>/i.test(answer),
      answer
    })
    console.log(`${index + 1}/${cases.length} ${item.id} ${records.at(-1).timeToFirstVisibleTokenMs?.toFixed(0) ?? 'no token'}ms TTFT, ${totalMs.toFixed(0)}ms total`)
  }

  const aggregate = summarize(records)
  await writeFile(outPath, JSON.stringify({
    generatedAt: new Date().toISOString(),
    app: product.name,
    model: manifest.modelId,
    modelFile,
    quantization: manifest.quantization,
    side,
    runtimeBuild: manifest.runtimeBuild,
    serverPid: child.pid,
    hardwareNote: 'Record the output of nvidia-smi and Windows memory counters alongside these results; the suite itself does not attribute whole-system utilization to this process.',
    settings: {
      contextTokens: 4096,
      threads: 4,
      batchSize: 512,
      microBatchSize: 128,
      gpuLayers: side === 'cpu' ? 0 : -1,
      sampling: isQwen
        ? {
            nonThinking: { temperature: 0.7, topP: 0.8, topK: 20, minP: 0, presencePenalty: 1.5 },
            thinking: { temperature: 0.6, topP: 0.95, topK: 20, minP: 0, presencePenalty: 1.5 }
          }
        : { temperature: 0.05, topK: 50, repeatPenalty: 1.05 }
    },
    modelLoadMs,
    aggregate,
    cases: records
  }, null, 2), 'utf8')
  console.log(`Saved ${records.length} cases to ${basename(outPath)}`)
} finally {
  child.kill()
  await waitForExit(child)
  await Promise.all([
    writeFile(`${logPrefix}.stdout.log`, stdout, 'utf8'),
    writeFile(`${logPrefix}.stderr.log`, stderr, 'utf8')
  ])
}

async function reservePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('Could not allocate a local port.'))
      server.close((error) => error ? reject(error) : resolvePort(address.port))
    })
  })
}

async function waitUntilReady(portNumber, process, getFailure) {
  const deadline = performance.now() + 90_000
  while (performance.now() < deadline) {
    if (getFailure()) throw getFailure()
    if (process.exitCode !== null) throw new Error(`llama-server exited with ${process.exitCode}`)
    try {
      const response = await fetch(`http://127.0.0.1:${portNumber}/health`, { signal: AbortSignal.timeout(1_000) })
      if (response.ok && (await response.json()).status === 'ok') return
    } catch {}
    await new Promise((resolveWait) => setTimeout(resolveWait, 200))
  }
  throw new Error('Model load exceeded 90 seconds.')
}

function takeRecentContext(turns, maxCharacters = 8_000) {
  const selected = []
  let total = 0
  for (const turn of [...turns].slice(-32).reverse()) {
    if (selected.length > 0 && total + turn.content.length > maxCharacters) break
    selected.push(turn)
    total += turn.content.length
  }
  return selected.reverse()
}

function parseLatestTimings(log) {
  const promptMatches = [...log.matchAll(/prompt eval time\s*=\s*([\d.]+)\s*ms\s*\/\s*(\d+)\s*tokens\s*\(\s*([\d.]+)\s*ms per token,\s*([\d.]+)\s*tokens per second\)/g)]
  const evalMatches = [...log.matchAll(/\beval time\s*=\s*([\d.]+)\s*ms\s*\/\s*(\d+)\s*tokens\s*\(\s*([\d.]+)\s*ms per token,\s*([\d.]+)\s*tokens per second\)/g)]
  const prompt = promptMatches.at(-1)
  const generated = evalMatches.at(-1)
  return {
    promptTokens: prompt ? Number(prompt[2]) : null,
    completionTokens: generated ? Number(generated[2]) : null,
    promptTokensPerSecond: prompt ? Number(prompt[4]) : null,
    decodeTokensPerSecond: generated ? Number(generated[4]) : null
  }
}

function countMatches(value, expression) {
  return [...value.matchAll(expression)].length
}

async function waitForTiming(getLog, previousCount) {
  const deadline = performance.now() + 3_000
  while (performance.now() < deadline) {
    if (countMatches(getLog(), /prompt eval time\s*=/g) > previousCount) return
    await new Promise((resolveWait) => setTimeout(resolveWait, 40))
  }
}

async function waitForExit(process) {
  if (process.exitCode !== null) return
  await Promise.race([
    new Promise((resolveExit) => process.once('exit', resolveExit)),
    new Promise((resolveWait) => setTimeout(resolveWait, 5_000))
  ])
}

function summarize(rows) {
  const numeric = (key) => rows.map((row) => row[key]).filter(Number.isFinite).sort((a, b) => a - b)
  const median = (values) => values.length ? values[Math.floor(values.length / 2)] : null
  const p95 = (values) => values.length ? values[Math.ceil(values.length * 0.95) - 1] : null
  const ttft = numeric('timeToFirstVisibleTokenMs')
  const total = numeric('generationMs')
  const decode = numeric('decodeTokensPerSecond')
  return {
    caseCount: rows.length,
    medianTimeToFirstVisibleTokenMs: median(ttft),
    p95TimeToFirstVisibleTokenMs: p95(ttft),
    medianGenerationMs: median(total),
    p95GenerationMs: p95(total),
    medianDecodeTokensPerSecond: median(decode),
    leakedThoughtCases: rows.filter((row) => row.leakedThoughtMarker).length
  }
}

function shouldUseThinking(category, question) {
  if (category === 'academic' || category === 'programming') return true
  if (category === 'technical') return /algorithm|pseudocode|step by step|complexity|recursion|debug|derive|prove|calculate|write .* (?:code|function|method)/i.test(question)
  return /\b(?:differentiate|integrate|prove|derive)\b/i.test(question)
}
