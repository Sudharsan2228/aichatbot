import type { ApolloExpressionState, DesktopPetSettings } from '../shared/types'

type ConversationalReaction = 'wink_playful' | 'happy_cheerful' | 'surprised_excited'

export class ApolloExpressionController {
  private expression: ApolloExpressionState = 'idle_default'
  private generationActive = false
  private pendingReaction: ConversationalReaction | null = null
  private reactionTimer: NodeJS.Timeout | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private lastReactionAt = 0

  constructor(
    private readonly getSettings: () => DesktopPetSettings,
    private readonly onChange: (expression: ApolloExpressionState) => void
  ) {
    this.setExpression(this.getSettings().sleeping ? 'sleepy_idle' : 'idle_default')
    this.scheduleSleep()
  }

  get current(): ApolloExpressionState {
    return this.expression
  }

  onUserInteraction(): void {
    if (!this.generationActive && !this.getSettings().sleeping && this.expression === 'sleepy_idle') {
      this.setExpression('idle_default')
    }
    this.scheduleSleep()
  }

  beginGeneration(userMessage: string): void {
    this.clearIdleTimer()
    this.clearReactionTimer()
    this.generationActive = true
    this.pendingReaction = this.getSettings().reactions
      ? classifyReaction(userMessage, this.getSettings())
      : null
    this.setExpression('thinking_smart')
  }

  responseStarted(): void {
    if (!this.generationActive) return
    const reaction = this.pendingReaction
    this.pendingReaction = null
    if (!reaction || Date.now() - this.lastReactionAt < 3_500) {
      this.setExpression('idle_default')
      return
    }

    this.lastReactionAt = Date.now()
    this.setExpression(reaction)
    const baseDuration = reaction === 'happy_cheerful' ? 2_800 : reaction === 'wink_playful' ? 1_300 : 1_600
    const intensityMultiplier = this.getSettings().reactionIntensity === 'subtle'
      ? 0.8
      : this.getSettings().reactionIntensity === 'expressive'
        ? 1.2
        : 1
    this.reactionTimer = setTimeout(() => {
      this.reactionTimer = null
      if (!this.getSettings().sleeping) this.setExpression('idle_default')
    }, Math.round(baseDuration * intensityMultiplier))
  }

  responseFinished(): void {
    this.generationActive = false
    this.pendingReaction = null
    if (this.getSettings().sleeping) this.setExpression('sleepy_idle')
    else if (!this.reactionTimer) this.setExpression('idle_default')
    this.scheduleSleep()
  }

  responseStopped(): void {
    this.generationActive = false
    this.pendingReaction = null
    this.clearReactionTimer()
    this.setExpression(this.getSettings().sleeping ? 'sleepy_idle' : 'idle_default')
    this.scheduleSleep()
  }

  responseFailed(): void {
    this.generationActive = false
    this.pendingReaction = null
    this.clearReactionTimer()
    this.setExpression(this.getSettings().sleeping ? 'sleepy_idle' : 'idle_default')
    this.scheduleSleep()
  }

  setManualSleep(sleeping: boolean): void {
    this.clearIdleTimer()
    if (sleeping && !this.generationActive) this.setExpression('sleepy_idle')
    else if (this.generationActive) this.setExpression('thinking_smart')
    else this.setExpression('idle_default')
    this.scheduleSleep()
  }

  settingsChanged(): void {
    if (!this.generationActive && !this.getSettings().sleeping && !this.getSettings().sleepyEnabled && this.expression === 'sleepy_idle') {
      this.setExpression('idle_default')
    }
    this.scheduleSleep()
  }

  dispose(): void {
    this.clearIdleTimer()
    this.clearReactionTimer()
  }

  private setExpression(expression: ApolloExpressionState): void {
    if (this.expression === expression) return
    this.expression = expression
    this.onChange(expression)
  }

  private scheduleSleep(): void {
    this.clearIdleTimer()
    const settings = this.getSettings()
    if (!settings.sleepyEnabled || settings.sleeping || this.generationActive) return
    const timeout = Math.max(1, Math.min(60, Math.round(settings.idleTimeoutMinutes))) * 60_000
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      const latest = this.getSettings()
      if (latest.sleepyEnabled && !latest.sleeping && !this.generationActive) {
        this.setExpression('sleepy_idle')
      }
    }, timeout)
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private clearReactionTimer(): void {
    if (this.reactionTimer) clearTimeout(this.reactionTimer)
    this.reactionTimer = null
  }
}

function classifyReaction(message: string, settings: DesktopPetSettings): ConversationalReaction | null {
  const text = message.toLocaleLowerCase().replace(/[’]/g, "'")
  const happy = /\b(?:good news|i(?:'m| am) proud|we did it|i did it|i (?:finally )?(?:finished|completed|passed|won)|i got (?:an? )?(?:promotion|job|accepted|first place)|just (?:passed|won|got accepted)|completed my project|achievement unlocked|celebrate)\b/.test(text)
    || /\byou(?:'re| are) (?:amazing|the best|awesome)\b/.test(text)
  if (happy) return 'happy_cheerful'

  const surprising = /\b(?:guess what|you won't believe|plot twist|no way|out of nowhere|something wild happened|unexpectedly|what just happened|wildest thing)\b/.test(text)
  if (surprising) return 'surprised_excited'

  if (settings.disablePlayfulExpressions) return null
  const playful = /\b(?:hey|hi|yo|sup|what'?s up|whatsup|tell me a joke|make me laugh|roast me|tease me|lol|lmao)\b/.test(text)
  return playful ? 'wink_playful' : null
}
