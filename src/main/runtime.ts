import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { createServer as createTcpServer } from 'node:net'
import { join, resolve } from 'node:path'
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import manifest from '../../products/model-manifest.json' with { type: 'json' }
import { answerTokenLimit, reasoningTokenBudget } from './prompts.ts'
import { VisibleAnswerFilter } from '../shared/answer-filter.ts'
import type { ModelStatus } from '../shared/types.ts'
import type { ReasoningMode } from './prompts.ts'

type ChatTurn = { role: 'system' | 'user' | 'assistant'; content: string }
export type StreamDiagnostics = {
  promptTokens: number
  promptTokensByPass: number[]
  requestedOutputTokens: number
  outputTokenBudget: number
  generatedTokens: number
  passResults: Array<{
    promptTokens: number
    maxTokens: number
    generatedTokens: number
    finishReason: string | null
    stopType: string | null
    truncated: boolean
    durationMs: number
  }>
  finishReason: string | null
  stopType: string | null
  truncated: boolean
  timings: unknown[]
  durationMs: number
  passes: number
  continuations: number
  complete: boolean
}

type PassDiagnostics = {
  generatedTokens?: number
  finishReason: string | null
  stopType: string | null
  truncated: boolean
  timings: unknown
  durationMs: number
}

const MODEL_CONTEXT_TOKENS = 4_096
const CONTEXT_SAFETY_TOKENS = 128
const MAX_CONTINUATIONS = 2
const CONTINUATION_GUIDANCE = 'Continue the unfinished answer directly from its last character. Do not repeat the opening or completed sections. Finish any incomplete list, example, algorithm, code fence, or requested component, then end cleanly.'
type RuntimeOptions = {
  isPackaged: boolean
  resourcesPath: string
  productName: string
  getThreadCount: () => number
  getAcceleration: () => Promise<'cpu' | 'vulkan'>
  onStatus: (status: ModelStatus) => void
}

export class LocalModelRuntime {
  private child: ChildProcessByStdio<null, Readable, Readable> | null = null
  private port = 0
  private apiKey = ''
  private outputTail = ''
  private startError: Error | null = null
  private currentStatus: ModelStatus = { state: 'starting', message: 'Preparing local AI…' }
  private readonly options: RuntimeOptions

  constructor(options: RuntimeOptions) {
    this.options = options
  }

  get status(): ModelStatus {
    return this.currentStatus
  }

  async start(): Promise<void> {
    if (this.child && !this.child.killed) return
    this.setStatus({ state: 'starting', message: `Checking ${this.options.productName}'s local model…` })
    const modelPath = this.modelPath()
    await verifyModel(modelPath)
    const preferredAcceleration = await this.options.getAcceleration()
    try {
      await this.startBackend(modelPath, preferredAcceleration)
    } catch (gpuError) {
      if (preferredAcceleration !== 'vulkan') throw gpuError
      this.setStatus({ state: 'starting', message: 'GPU runtime unavailable; switching to CPU inference…' })
      await this.startBackend(modelPath, 'cpu')
    }
  }

  private async startBackend(modelPath: string, backend: 'cpu' | 'vulkan'): Promise<void> {
    const runtimeDir = this.runtimeDirectory(backend)
    const serverPath = join(runtimeDir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server')
    this.port = await findFreeLoopbackPort()
    this.apiKey = randomBytes(32).toString('hex')
    this.startError = null
    this.outputTail = ''
    const args = [
      '--model', modelPath,
      '--host', '127.0.0.1',
      '--port', String(this.port),
      '--no-webui',
      '--ctx-size', '4096',
      '--threads', String(this.options.getThreadCount()),
      '--batch-size', '512',
      '--ubatch-size', '128',
      '--n-gpu-layers', backend === 'vulkan' ? '99' : '0',
      '--parallel', '1',
      '--reasoning-format', 'deepseek',
      '--no-reasoning-preserve',
      '--alias', 'djin-local'
    ]
    this.setStatus({ state: 'starting', message: `Loading ${this.options.productName}'s AI model…` })
    const child = spawn(serverPath, args, {
      cwd: runtimeDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LLAMA_API_KEY: this.apiKey }
    })
    this.child = child
    child.stdout.on('data', (chunk: Buffer) => this.keepLog(chunk))
    child.stderr.on('data', (chunk: Buffer) => this.keepLog(chunk))
    child.once('error', (error) => {
      this.startError = error
      this.setStatus({ state: 'error', message: `The local inference runtime could not start: ${error.message}` })
    })
    child.once('exit', (code) => {
      if (this.child === child) {
        this.child = null
        this.port = 0
      }
      if (this.child === null && this.currentStatus.state !== 'stopped') {
        const detail = this.outputTail.trim().split(/\r?\n/).slice(-2).join(' ')
        this.setStatus({
          state: 'error',
          message: detail ? `The local model stopped (${code ?? 'unknown'}): ${detail}` : `The local model stopped (${code ?? 'unknown'}).`
        })
      }
    })

    try {
      await this.waitUntilReady()
      this.setStatus({ state: 'ready', message: `Local model ready (${backend === 'vulkan' ? 'GPU' : 'CPU'})` })
    } catch (error) {
      this.stop()
      throw error
    }
  }

  async streamChat(
    turns: ChatTurn[],
    signal: AbortSignal,
    onText: (text: string) => void,
    reasoningMode: ReasoningMode,
    question: string
  ): Promise<StreamDiagnostics> {
    if (!this.port || !this.apiKey || this.currentStatus.state !== 'ready') {
      throw new Error('The local model is not ready yet.')
    }

    const startedAt = performance.now()
    const requestedOutputTokens = answerTokenLimit(question)
    const firstPrompt = await this.fitPrompt(turns, requestedOutputTokens, reasoningMode, signal)
    const outputTokenBudget = Math.min(requestedOutputTokens, firstPrompt.availableTokens)
    if (outputTokenBudget < 32) {
      throw new Error('The latest message and Apollo’s instructions leave too little room in the local context. Try shortening the message.')
    }

    // Keep capacity for a continuation when an answer reaches its per-pass limit.
    const firstPassBudget = outputTokenBudget > 256
      ? Math.max(128, Math.floor(outputTokenBudget * 0.72))
      : outputTokenBudget
    const answerParts: string[] = []
    const promptTokensByPass: number[] = []
    const passResults: StreamDiagnostics['passResults'] = []
    const timings: unknown[] = []
    let remainingOutputTokens = outputTokenBudget
    let finishReason: string | null = null
    let stopType: string | null = null
    let truncated = false
    let generatedTokens = 0
    let previousVisibleTokens = 0
    let complete = false
    let passes = 0

    for (let pass = 0; pass <= MAX_CONTINUATIONS && remainingOutputTokens > 0; pass += 1) {
      if (signal.aborted) throw new DOMException('The response was stopped.', 'AbortError')
      const answer = answerParts.join('')
      const passTurns = pass === 0 ? firstPrompt.turns : withContinuationDraft(firstPrompt.turns, answer)
      const fitted = pass === 0
        ? firstPrompt
        : await this.fitPrompt(passTurns, remainingOutputTokens, reasoningMode, signal)
      const maxTokens = Math.min(remainingOutputTokens, pass === 0 ? firstPassBudget : fitted.availableTokens)
      if (maxTokens < 1) break

      promptTokensByPass.push(fitted.promptTokens)
      const result = await this.streamSinglePass(
        fitted.turns,
        maxTokens,
        signal,
        (text) => {
          answerParts.push(text)
          onText(text)
        },
        reasoningMode,
        question,
        pass > 0
      )
      passes += 1
      passResults.push({
        promptTokens: fitted.promptTokens,
        maxTokens,
        generatedTokens: result.generatedTokens ?? 0,
        finishReason: result.finishReason,
        stopType: result.stopType,
        truncated: result.truncated,
        durationMs: result.durationMs
      })
      finishReason = result.finishReason
      stopType = result.stopType
      truncated ||= result.truncated
      if (result.timings !== undefined) timings.push(result.timings)

      const allVisibleAnswer = answerParts.join('')
      const visibleTokens = await this.countTokens(allVisibleAnswer, signal)
      const passGeneratedTokens = result.generatedTokens ?? Math.max(0, visibleTokens - previousVisibleTokens)
      previousVisibleTokens = visibleTokens
      generatedTokens += passGeneratedTokens
      remainingOutputTokens = Math.max(0, outputTokenBudget - generatedTokens)

      const hitLimit = result.truncated || result.stopType === 'limit' || result.finishReason === 'length'
      if (!hitLimit && !isLikelyIncomplete(allVisibleAnswer)) {
        complete = true
        break
      }
      if (!allVisibleAnswer.trim() || pass >= MAX_CONTINUATIONS || remainingOutputTokens < 24) break
    }

    if (!complete && answerParts.join('').trim()) {
      complete = !isLikelyIncomplete(answerParts.join('')) && stopType !== 'limit' && finishReason !== 'length' && !truncated
    }
    return {
      promptTokens: firstPrompt.promptTokens,
      promptTokensByPass,
      requestedOutputTokens,
      outputTokenBudget,
      generatedTokens,
      passResults,
      finishReason,
      stopType,
      truncated,
      timings,
      durationMs: Math.round(performance.now() - startedAt),
      passes,
      continuations: Math.max(0, passes - 1),
      complete
    }
  }

  private async fitPrompt(
    originalTurns: ChatTurn[],
    desiredOutputTokens: number,
    reasoningMode: ReasoningMode,
    signal: AbortSignal
  ): Promise<{ turns: ChatTurn[]; promptTokens: number; availableTokens: number }> {
    const turns = originalTurns.map((turn) => ({ ...turn }))
    const latestUserIndex = turns.reduce((latest, turn, index) => turn.role === 'user' ? index : latest, -1)
    const finalDraftIndex = turns.at(-1)?.role === 'assistant' && turns.length - 1 > latestUserIndex
      ? turns.length - 1
      : -1

    while (true) {
      const promptTokens = await this.countPromptTokens(turns, reasoningMode, signal)
      const availableTokens = Math.max(0, MODEL_CONTEXT_TOKENS - promptTokens - CONTEXT_SAFETY_TOKENS)
      if (availableTokens >= desiredOutputTokens || availableTokens < 1) {
        if (availableTokens < desiredOutputTokens) {
          const removableIndex = turns.findIndex((turn, index) => index > 0 && index !== latestUserIndex && index !== finalDraftIndex)
          if (removableIndex >= 0) {
            turns.splice(removableIndex, 1)
            continue
          }
        }
        return { turns, promptTokens, availableTokens }
      }
      const removableIndex = turns.findIndex((turn, index) => index > 0 && index !== latestUserIndex && index !== finalDraftIndex)
      if (removableIndex < 0) return { turns, promptTokens, availableTokens }
      turns.splice(removableIndex, 1)
    }
  }

  private async countPromptTokens(turns: ChatTurn[], reasoningMode: ReasoningMode, signal: AbortSignal): Promise<number> {
    const template = await this.postLocalJson('/apply-template', {
      messages: turns,
      chat_template_kwargs: { enable_thinking: reasoningMode === 'thinking' }
    }, signal) as { prompt?: unknown }
    if (typeof template.prompt !== 'string') throw new Error('The local model could not format the prompt for token counting.')
    return this.countTokens(template.prompt, signal)
  }

  private async countTokens(content: string, signal: AbortSignal): Promise<number> {
    const tokenized = await this.postLocalJson('/tokenize', {
      content,
      add_special: false,
      parse_special: true
    }, signal) as { tokens?: unknown }
    if (!Array.isArray(tokenized.tokens)) throw new Error('The local model did not return an exact token count.')
    return tokenized.tokens.length
  }

  private async postLocalJson(path: string, body: unknown, signal: AbortSignal): Promise<unknown> {
    const response = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`
      },
      body: JSON.stringify(body),
      signal
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(detail || `The local tokenizer returned HTTP ${response.status}.`)
    }
    return response.json()
  }

  private async streamSinglePass(
    turns: ChatTurn[],
    maxTokens: number,
    signal: AbortSignal,
    onText: (text: string) => void,
    reasoningMode: ReasoningMode,
    question: string,
    continuationPass: boolean
  ): Promise<PassDiagnostics> {
    const startedAt = performance.now()
    const response = await fetch(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`
      },
      body: JSON.stringify({
        model: 'djin-local',
        messages: turns,
        stream: true,
        reasoning_format: 'deepseek',
        chat_template_kwargs: { enable_thinking: reasoningMode === 'thinking' },
        ...(reasoningMode === 'thinking' ? { thinking_budget_tokens: reasoningTokenBudget(question) } : {}),
        max_tokens: maxTokens,
        temperature: reasoningMode === 'thinking' ? 0.6 : 0.7,
        top_p: reasoningMode === 'thinking' ? 0.95 : 0.8,
        top_k: 20,
        min_p: 0,
        presence_penalty: 0
      }),
      signal
    })
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '')
      throw new Error(detail || `The local model returned HTTP ${response.status}.`)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const answerFilter = new VisibleAnswerFilter(reasoningMode === 'thinking' || continuationPass)
    let buffer = ''
    let sawDone = false
    let finishReason: string | null = null
    let stopType: string | null = null
    let truncated = false
    let generatedTokens: number | undefined
    let timings: unknown
    while (true) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const events = buffer.split(/\r?\n\r?\n/)
      buffer = events.pop() ?? ''
      if (done && buffer.trim()) events.push(buffer)
      if (done) buffer = ''
      for (const event of events) {
        for (const line of event.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (!payload) continue
          if (payload === '[DONE]') {
            sawDone = true
            continue
          }
          const parsed = JSON.parse(payload) as {
            choices?: Array<{
              delta?: { content?: string | null; reasoning_content?: string | null }
              finish_reason?: string | null
            }>
            usage?: { completion_tokens?: number }
            stop_type?: string
            truncated?: boolean
            tokens_predicted?: number
            timings?: { predicted_n?: number; [key: string]: unknown }
          }
          finishReason = parsed.choices?.[0]?.finish_reason ?? finishReason
          stopType = parsed.stop_type ?? stopType
          truncated ||= parsed.truncated === true
          timings = parsed.timings ?? timings
          generatedTokens = parsed.usage?.completion_tokens
            ?? parsed.tokens_predicted
            ?? parsed.timings?.predicted_n
            ?? generatedTokens
          // Qwen thinking arrives in reasoning_content; only filter and stream user-facing content.
          const text = parsed.choices?.[0]?.delta?.content
          if (text) {
            const visible = answerFilter.push(text)
            if (visible) onText(visible)
          }
        }
      }
      if (done) break
    }
    if (!sawDone) throw new Error('The local response stream ended before its completion marker.')
    const finalChunk = answerFilter.push('', true)
    if (finalChunk) onText(finalChunk)
    return {
      generatedTokens,
      finishReason,
      stopType,
      truncated,
      timings,
      durationMs: Math.round(performance.now() - startedAt)
    }
  }

  stop(): void {
    if (this.child && !this.child.killed) {
      this.setStatus({ state: 'stopped', message: 'Local model stopped' })
      this.child.kill()
      this.child = null
    }
    this.port = 0
    this.apiKey = ''
  }

  private modelPath(): string {
    return this.options.isPackaged
      ? join(this.options.resourcesPath, 'ai', 'model.gguf')
      : resolve(process.cwd(), '.local-inference', 'qwen3-1.7b-q4_k_m.gguf')
  }

  private runtimeDirectory(backend: 'cpu' | 'vulkan'): string {
    const runtimeName = backend === 'vulkan' ? 'runtime-vulkan' : 'runtime-cpu'
    return this.options.isPackaged
      ? join(this.options.resourcesPath, 'ai', runtimeName)
      : resolve(process.cwd(), '.local-inference', runtimeName)
  }

  private async waitUntilReady(): Promise<void> {
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      if (this.startError) throw this.startError
      if (!this.child || this.child.exitCode !== null) {
        const detail = this.outputTail.trim().split(/\r?\n/).slice(-3).join(' ')
        throw new Error(detail || 'The local inference process exited before loading the model.')
      }
      try {
        const response = await fetch(`http://127.0.0.1:${this.port}/health`, {
          signal: AbortSignal.timeout(1_000)
        })
        if (response.ok) {
          const health = (await response.json()) as { status?: string }
          if (health.status === 'ok') return
        }
      } catch {
        // The server is still loading. Keep checking locally until it is ready or times out.
      }
      await delay(250)
    }
    throw new Error('The local model did not finish loading within 90 seconds.')
  }

  private keepLog(chunk: Buffer): void {
    this.outputTail = `${this.outputTail}${chunk.toString('utf8')}`.slice(-8_000)
  }

  private setStatus(status: ModelStatus): void {
    this.currentStatus = status
    this.options.onStatus(status)
  }
}

function withContinuationDraft(turns: ChatTurn[], answer: string): ChatTurn[] {
  const system = turns[0]
  return [
    { ...system, content: `${system.content}\n\n${CONTINUATION_GUIDANCE}` },
    ...turns.slice(1),
    { role: 'assistant', content: answer }
  ]
}

function isLikelyIncomplete(answer: string): boolean {
  const text = answer.trimEnd()
  if (!text) return true
  const fences = text.match(/```/g)?.length ?? 0
  if (fences % 2 !== 0) return true
  const prose = text.replace(/```[\s\S]*?```/g, ' ')
  if (/[([{]$/.test(prose) || /[,;:]$/.test(prose) || /[—–-]$/.test(prose)) return true
  if (/\b(?:and|or|but|because|so|including|such as|for example|to|of|with|from|between|first|second|finally|the|a|an)\s*$/i.test(prose)) return true
  if (/^\s*(?:[-*]|\d+[.)])\s*$/m.test(prose.split('\n').at(-1) ?? '')) return true

  let openParentheses = 0
  let openBrackets = 0
  for (const character of prose) {
    if (character === '(') openParentheses += 1
    if (character === ')') openParentheses -= 1
    if (character === '[') openBrackets += 1
    if (character === ']') openBrackets -= 1
  }
  return openParentheses > 0 || openBrackets > 0
}

async function verifyModel(path: string): Promise<void> {
  let size: number
  try {
    size = statSync(path).size
  } catch {
    throw new Error(`The bundled model is missing at ${path}. No model download is attempted.`)
  }
  if (size !== manifest.bytes) throw new Error(`The bundled model has the wrong size (${size} bytes).`)

  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  if (hash.digest('hex') !== manifest.sha256) {
    throw new Error('The bundled model failed its SHA-256 integrity check.')
  }
}

function findFreeLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createTcpServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('Could not allocate a local inference port.'))
        return
      }
      const port = address.port
      server.close((error) => (error ? reject(error) : resolvePort(port)))
    })
  })
}
