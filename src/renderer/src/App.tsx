import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import appIcon from '../../../assets/djin-ai-icon.png'
import { getCharacterAssets } from './characters/character-assets'
import {
  ArrowDown,
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  CircleHelp,
  Command,
  Copy,
  FileText,
  Heart,
  LoaderCircle,
  MessageSquarePlus,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X
} from 'lucide-react'
import type {
  ChatMessage,
  Conversation,
  DesktopPetSettings,
  HardwareAssessment,
  ModelStatus,
  ProductConfig
} from '../../shared/types'

const starterPrompts = [
  { icon: CircleHelp, label: 'Explain a tricky topic', text: 'Can you explain a tricky topic in simple steps?' },
  { icon: FileText, label: 'Help me study', text: 'Help me make a short study plan for this week.' },
  { icon: Command, label: 'Work through a problem', text: 'Can you help me work through a problem step by step?' }
]

export default function App(): React.JSX.Element {
  const [product, setProduct] = useState<ProductConfig | null>(null)
  const [status, setStatus] = useState<ModelStatus>({ state: 'starting', message: 'Waking up your local companion…' })
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeConversation, setActiveConversation] = useState<Conversation | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [forceThinking, setForceThinking] = useState(false)
  const [isGenerating, setIsGenerating] = useState(false)
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [hardware, setHardware] = useState<HardwareAssessment | null>(null)
  const [petSettings, setPetSettings] = useState<DesktopPetSettings | null>(null)
  const [alwaysOnTop, setAlwaysOnTop] = useState(false)
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null)
  const endOfMessagesRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (product) document.title = product.name
  }, [product])

  const loadConversations = useCallback(async (): Promise<Conversation[]> => {
    const items = await window.djin.listConversations()
    setConversations(items)
    return items
  }, [])

  const openConversation = useCallback(async (conversation: Conversation): Promise<void> => {
    setActiveConversation(conversation)
    await window.djin.setActiveConversation(conversation.id)
    setErrorMessage('')
    setMessages(await window.djin.getMessages(conversation.id))
  }, [])

  useEffect(() => {
    let alive = true
    void Promise.all([window.djin.getIdentity(), window.djin.getModelStatus(), window.djin.listConversations()])
      .then(async ([identity, modelStatus, items]) => {
        if (!alive) return
        setProduct(identity)
        setStatus(modelStatus)
        const active = await window.djin.getActiveConversation()
        const selected = active ?? items[0] ?? await window.djin.createConversation()
        await window.djin.setActiveConversation(selected.id)
        const allConversations = active || items.some((item) => item.id === selected.id)
          ? items
          : [selected, ...items]
        if (alive) {
          setConversations(allConversations)
          setActiveConversation(selected)
          setMessages(await window.djin.getMessages(selected.id))
        }
      })
      .catch((error: unknown) => setErrorMessage(error instanceof Error ? error.message : 'The app could not load local data.'))
    return () => { alive = false }
  }, [loadConversations])

  useEffect(() => window.djin.onOpenSettings(() => setSettingsOpen(true)), [])

  useEffect(() => {
    const stopStatus = window.djin.onModelStatus(setStatus)
    const stopChatEvents = window.djin.onChatEvent((event) => {
      if (event.type === 'started' && event.conversationId === activeConversation?.id) {
        setIsGenerating(true)
        setStreamingMessageId(null)
      } else if (event.type === 'chunk') {
        if (event.conversationId !== activeConversation?.id) return
        setIsGenerating(true)
        setStreamingMessageId(event.messageId)
        setMessages((current) => {
          const existing = current.find((message) => message.id === event.messageId)
          if (existing) {
            return current.map((message) =>
              message.id === event.messageId ? { ...message, content: message.content + event.text } : message
            )
          }
          return [
            ...current,
            {
              id: event.messageId,
              conversationId: event.conversationId,
              role: 'assistant',
              content: event.text,
              createdAt: new Date().toISOString(),
              status: 'complete'
            }
          ]
        })
      } else if (event.conversationId === activeConversation?.id && event.type === 'complete') {
        setIsGenerating(false)
        setStreamingMessageId(null)
        setMessages((current) => {
          const existing = current.findIndex((message) => message.id === event.message.id)
          if (existing >= 0) {
            return current.map((message) => (message.id === event.message.id ? event.message : message))
          }
          if (event.message.content.trim()) return [...current, event.message]
          return current
        })
        void loadConversations()
      } else if (event.conversationId === activeConversation?.id && event.type === 'error') {
        setIsGenerating(false)
        setStreamingMessageId(null)
        setErrorMessage(event.message)
      } else if (event.conversationId === activeConversation?.id && event.type === 'stopped') {
        setIsGenerating(false)
        setStreamingMessageId(null)
      }
    })
    return () => {
      stopStatus()
      stopChatEvents()
    }
  }, [activeConversation?.id, loadConversations])

  useEffect(() => {
    endOfMessagesRef.current?.scrollIntoView({ behavior: isGenerating ? 'smooth' : 'instant', block: 'end' })
  }, [messages, isGenerating])

  useEffect(() => {
    if (settingsOpen && !hardware) void window.djin.getHardware().then(setHardware)
  }, [settingsOpen, hardware])

  useEffect(() => {
    if (!settingsOpen) return
    let alive = true
    void window.djin.getDesktopPetSettings().then((value) => { if (alive) setPetSettings(value) })
    const stopSettings = window.djin.onDesktopPetSettings(setPetSettings)
    return () => { alive = false; stopSettings() }
  }, [settingsOpen])

  const latestAssistantId = useMemo(
    () => [...messages].reverse().find((message) => message.role === 'assistant')?.id,
    [messages]
  )
  const avatarImage = product ? getCharacterAssets(product.id).portrait : getCharacterAssets('apollo').portrait

  const updatePetSettings = async (patch: Partial<DesktopPetSettings>): Promise<void> => {
    setPetSettings(await window.djin.updateDesktopPetSettings(patch))
  }

  const createConversation = async (): Promise<void> => {
    const conversation = await window.djin.createConversation()
    setConversations((current) => [conversation, ...current])
    setActiveConversation(conversation)
    void window.djin.setActiveConversation(conversation.id)
    setMessages([])
    setErrorMessage('')
    setDraft('')
    composerRef.current?.focus()
  }

  const deleteConversation = async (event: React.MouseEvent, conversation: Conversation): Promise<void> => {
    event.stopPropagation()
    await window.djin.deleteConversation(conversation.id)
    const remaining = await loadConversations()
    if (activeConversation?.id === conversation.id) {
      if (remaining[0]) await openConversation(remaining[0])
      else {
        const created = await window.djin.createConversation()
        setActiveConversation(created)
        void window.djin.setActiveConversation(created.id)
        setConversations([created])
        setMessages([])
      }
    }
  }

  const send = (text = draft): void => {
    const content = text.trim()
    if (!content || !activeConversation || status.state !== 'ready' || isGenerating) return
    setErrorMessage('')
    setIsGenerating(true)
    setStreamingMessageId(null)
    setMessages((current) => [
      ...current,
      {
        id: `pending-${Date.now()}`,
        conversationId: activeConversation.id,
        role: 'user',
        content,
        createdAt: new Date().toISOString(),
        status: 'complete'
      }
    ])
    setDraft('')
    window.djin.notifyPetInteraction()
    window.djin.sendMessage(activeConversation.id, content, forceThinking)
  }

  const regenerate = (): void => {
    if (!activeConversation || isGenerating) return
    setErrorMessage('')
    setMessages((current) => {
      const latestAssistant = [...current].reverse().find((message) => message.role === 'assistant')
      return latestAssistant ? current.filter((message) => message.id !== latestAssistant.id) : current
    })
    setIsGenerating(true)
    window.djin.regenerate(activeConversation.id)
  }

  const stop = (): void => window.djin.stopGeneration()

  const copyMessage = async (message: ChatMessage): Promise<void> => {
    await navigator.clipboard.writeText(message.content)
    setCopiedMessageId(message.id)
    window.setTimeout(() => setCopiedMessageId(null), 1_200)
  }

  const toggleAlwaysOnTop = async (): Promise<void> => setAlwaysOnTop(await window.djin.setAlwaysOnTop(!alwaysOnTop))

  if (!product) {
    return <main className="boot-screen"><Sparkles size={21} /><span>Starting your local companion…</span></main>
  }

  const isReady = status.state === 'ready'
  const isFailed = status.state === 'error'

  return (
    <main className={`app-shell theme-${product.theme}`}>
      <aside className="sidebar">
        <div className="brand-row">
          <img className="brand-symbol" src={appIcon} alt="" />
          <div className="brand-copy"><span>djin ai</span><small>companion space</small></div>
          <button className="icon-button sidebar-more" aria-label="More options"><MoreHorizontal size={19} /></button>
        </div>

        <div className="sidebar-section-heading">
          <span>Your space</span>
          <button className="tiny-icon-button" aria-label="Search conversations"><Search size={15} /></button>
        </div>
        <button className="new-chat-button" onClick={() => void createConversation()}>
          <MessageSquarePlus size={17} /><span>New conversation</span><span className="shortcut">⌘ K</span>
        </button>

        <div className="history-label">RECENT</div>
        <nav className="conversation-list" aria-label="Recent conversations">
          {conversations.map((conversation) => (
            <button
              key={conversation.id}
              className={`conversation-item ${conversation.id === activeConversation?.id ? 'selected' : ''}`}
              onClick={() => void openConversation(conversation)}
            >
              <span className="conversation-dot" />
              <span className="conversation-title">{conversation.title}</span>
              <span
                role="button"
                tabIndex={0}
                className="conversation-delete"
                aria-label={`Delete ${conversation.title}`}
                onClick={(event) => void deleteConversation(event, conversation)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') void deleteConversation(event as unknown as React.MouseEvent, conversation)
                }}
              ><Trash2 size={14} /></span>
            </button>
          ))}
          {conversations.length === 0 && <div className="empty-history">Your chats will appear here.</div>}
        </nav>

        <div className="sidebar-spacer" />
        <div className="privacy-note">
          <div className="privacy-icon"><Pin size={14} /></div>
          <div><strong>Private by design</strong><span>Your conversations stay on this device.</span></div>
        </div>
        <button className="profile-card" onClick={() => setSettingsOpen(true)}>
          <div className="profile-avatar"><img src={avatarImage} alt="" /></div>
          <div className="profile-copy"><strong>{product.name}</strong><span>{product.tagline}</span></div>
          <Settings2 size={17} className="profile-settings" />
        </button>
      </aside>

      <section className="workspace">
        <header className="window-bar">
          <div className="drag-region">
            <span className={`presence-indicator ${isReady ? 'online' : isFailed ? 'offline' : ''}`} />
            <span>{product.name}</span>
            <span className="title-separator">/</span>
            <span className="window-subtitle">AI companion</span>
          </div>
          <div className="window-controls">
            <button className={`window-control ${alwaysOnTop ? 'pinned' : ''}`} onClick={() => void toggleAlwaysOnTop()} title={alwaysOnTop ? 'Unpin window' : 'Keep on top'}>
              {alwaysOnTop ? <PinOff size={15} /> : <Pin size={15} />}
            </button>
            <button className="window-control" onClick={() => window.djin.minimizeWindow()} aria-label="Minimize"><span className="minimize-glyph" /></button>
            <button className="window-control close-control" onClick={() => window.djin.closeWindow()} aria-label="Hide to tray" title="Hide to tray"><X size={16} /></button>
          </div>
        </header>

        <div className="chat-header">
          <div className="chat-heading">
            <div className="companion-mark"><img src={avatarImage} alt="" /><i><Heart size={10} fill="currentColor" /></i></div>
            <div>
              <div className="eyebrow">YOUR COMPANION</div>
              <h1>{product.name}<span className="name-period">.</span></h1>
            </div>
            <button className="identity-menu" aria-label="Companion details"><ChevronDown size={15} /></button>
          </div>
          <div className={`model-pill ${isReady ? 'is-ready' : isFailed ? 'is-error' : ''}`}>
            {isReady ? <span className="model-dot" /> : <LoaderCircle size={13} className={!isFailed ? 'spin' : ''} />}
            <span>{isReady ? 'Running on this device' : isFailed ? 'Model unavailable' : 'Loading local AI'}</span>
          </div>
        </div>

        <div className="messages-scroll">
          {messages.length === 0 ? (
            <div className="welcome-state">
              <div className="welcome-orbit orbit-one" /><div className="welcome-orbit orbit-two" />
              <div className="welcome-avatar"><img src={avatarImage} alt="" /><i><Sparkles size={15} /></i></div>
              <div className="welcome-kicker"><Sparkles size={13} /> A LITTLE SPACE TO THINK</div>
              <h2>What’s on your<br /><em>mind today?</em></h2>
              <p>Ask anything, bring a problem, or just start a conversation. I’m here to help you think it through.</p>
              <div className="starter-prompts">
                {starterPrompts.map(({ icon: Icon, label, text }) => (
                  <button key={label} className="starter-card" onClick={() => send(text)} disabled={!isReady || isGenerating}>
                    <span className="starter-icon"><Icon size={16} /></span><span>{label}</span><ArrowDown size={14} className="starter-arrow" />
                  </button>
                ))}
              </div>
              <div className="welcome-footnote"><Pin size={12} /> All conversations stay on your device</div>
            </div>
          ) : (
            <div className="message-thread">
              {messages.map((message, index) => (
                <article key={message.id} className={`message-row ${message.role === 'user' ? 'from-user' : 'from-companion'}`}>
                  {message.role === 'assistant' && <div className="message-avatar"><img src={avatarImage} alt="" /></div>}
                  <div className="message-column">
                    {message.role === 'assistant' && <div className="message-author">{product.name}<span>·</span><time>{formatTime(message.createdAt)}</time></div>}
                    <div className={`message-bubble ${message.role === 'user' ? 'user-bubble' : 'assistant-bubble'}`}>
                      {message.role === 'assistant' ? (
                        <div className="markdown-content"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>{message.id === streamingMessageId && <span className="stream-caret" />}</div>
                      ) : <p>{message.content}</p>}
                    </div>
                    {message.role === 'assistant' && (
                      <div className="message-actions">
                        <button onClick={() => void copyMessage(message)} aria-label="Copy response">{copiedMessageId === message.id ? <Check size={14} /> : <Copy size={14} />}<span>{copiedMessageId === message.id ? 'Copied' : 'Copy'}</span></button>
                        {index === messages.length - 1 && message.id === latestAssistantId && !isGenerating && (
                          <button onClick={regenerate} aria-label="Regenerate response"><ArrowDown size={14} /><span>Try again</span></button>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              ))}
              {isGenerating && !streamingMessageId && (
                <div className="message-row from-companion thinking-row">
                  <div className="message-avatar"><img src={avatarImage} alt="" /></div>
                  <ThinkingIndicator name={product.name} />
                </div>
              )}
              <div ref={endOfMessagesRef} />
            </div>
          )}
        </div>

        <div className="composer-area">
          {(errorMessage || (!isReady && !isFailed)) && (
            <div className={`status-banner ${isFailed ? 'banner-error' : ''}`}>
              {isFailed ? <CircleHelp size={15} /> : <LoaderCircle size={14} className="spin" />}
              <span>{errorMessage || status.message}</span>
              {errorMessage && <button aria-label="Dismiss message" onClick={() => setErrorMessage('')}><X size={14} /></button>}
            </div>
          )}
          <div className={`composer ${!isReady ? 'composer-disabled' : ''}`}>
            <textarea
              ref={composerRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onFocus={() => window.djin.notifyPetInteraction()}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  send()
                }
              }}
              placeholder={isReady ? `Message ${product.name}…` : isFailed ? 'The local model needs attention' : 'Getting your companion ready…'}
              rows={1}
              maxLength={8_000}
              disabled={!isReady || isGenerating}
              aria-label={`Message ${product.name}`}
            />
            <div className="composer-bottom">
              <div className="composer-tools">
                <button className="composer-add" title="More study tools" disabled><Plus size={16} /></button>
                <button
                  className={`reasoning-toggle ${forceThinking ? 'active' : ''}`}
                  onClick={() => setForceThinking((enabled) => !enabled)}
                  disabled={isGenerating}
                  aria-pressed={forceThinking}
                  title={forceThinking ? 'Turn off extra reasoning' : 'Ask for deeper reasoning on your next message'}
                ><Brain size={13} /><span>Think deeper</span></button>
                <span className="composer-hint">Your AI runs locally</span>
              </div>
              {isGenerating ? (
                <button className="send-button stop-button" onClick={stop} aria-label="Stop generating"><Square size={13} fill="currentColor" /></button>
              ) : (
                <button className="send-button" onClick={() => send()} disabled={!isReady || !draft.trim()} aria-label="Send message"><ArrowUp size={17} strokeWidth={2.5} /></button>
              )}
            </div>
          </div>
          <div className="composer-disclaimer"><span>Answers can be imperfect.</span><span>Check important information.</span></div>
        </div>
      </section>

      {settingsOpen && (
        <div className="settings-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSettingsOpen(false) }}>
          <section className="settings-panel" aria-label="Settings">
            <div className="settings-head"><div><span className="eyebrow">YOUR DEVICE</span><h2>Local settings</h2></div><button className="icon-button" onClick={() => setSettingsOpen(false)} aria-label="Close settings"><X size={17} /></button></div>
            <div className="settings-callout"><div className="settings-callout-icon"><Pin size={16} /></div><div><strong>Private, by default</strong><p>Your chats, profile, and saved memories live in {product.name}’s local app data. Nothing is sent to a cloud service.</p></div></div>
            <div className="setting-row"><div><strong>Keep window on top</strong><span>Show {product.name} above other windows</span></div><button className={`toggle ${alwaysOnTop ? 'on' : ''}`} onClick={() => void toggleAlwaysOnTop()} aria-pressed={alwaysOnTop}><i /></button></div>
            <div className="settings-subheading">DESKTOP COMPANION</div>
            {petSettings && <>
              <PetToggleRow title="Enable desktop companion" description="Show your character when the main app is tucked away" checked={petSettings.enabled} onToggle={() => void updatePetSettings({ enabled: !petSettings.enabled })} />
              <PetToggleRow title="Keep companion on top" description="Let the pet float above regular windows" checked={petSettings.alwaysOnTop} onToggle={() => void updatePetSettings({ alwaysOnTop: !petSettings.alwaysOnTop })} />
              <button className="pet-reset-position" onClick={() => void window.djin.resetPetPosition()}>Reset desktop position</button>
              <PetToggleRow title="Greetings" description="Show a small greeting when the pet opens" checked={petSettings.greetings} onToggle={() => void updatePetSettings({ greetings: !petSettings.greetings })} />
              {product?.id === 'apollo' && <>
                <PetToggleRow title="Reactions" description="React to clicks and chat activity" checked={petSettings.reactions} onToggle={() => void updatePetSettings({ reactions: !petSettings.reactions })} />
                <PetToggleRow title="Sleepy expression" description="Show a sleepy pose after being idle" checked={petSettings.sleepyEnabled} onToggle={() => void updatePetSettings({ sleepyEnabled: !petSettings.sleepyEnabled })} />
                <PetToggleRow title="Playful expressions" description="Use wink reactions for greetings and jokes" checked={!petSettings.disablePlayfulExpressions} onToggle={() => void updatePetSettings({ disablePlayfulExpressions: !petSettings.disablePlayfulExpressions })} />
                <div className="pet-select-row">
                  <label htmlFor="pet-idle-timeout">Sleep after</label>
                  <select id="pet-idle-timeout" value={petSettings.idleTimeoutMinutes} onChange={(event) => void updatePetSettings({ idleTimeoutMinutes: Number(event.target.value) })}>
                    {[1, 3, 5, 10, 15, 30, 60].map((minutes) => <option key={minutes} value={minutes}>{minutes} minute{minutes === 1 ? '' : 's'}</option>)}
                  </select>
                </div>
                <div className="pet-select-row">
                  <label htmlFor="pet-reaction-intensity">Reaction intensity</label>
                  <select id="pet-reaction-intensity" value={petSettings.reactionIntensity} onChange={(event) => void updatePetSettings({ reactionIntensity: event.target.value as DesktopPetSettings['reactionIntensity'] })}>
                    <option value="subtle">Subtle</option><option value="normal">Normal</option><option value="expressive">Expressive</option>
                  </select>
                </div>
              </>}
              <PetToggleRow title="Notifications" description="Reserved for optional companion alerts" checked={petSettings.notifications} onToggle={() => void updatePetSettings({ notifications: !petSettings.notifications })} />
              <PetToggleRow title="Click to open mini chat" description="Open a compact chat beside the pet" checked={petSettings.clickToOpenChat} onToggle={() => void updatePetSettings({ clickToOpenChat: !petSettings.clickToOpenChat })} />
              <PetToggleRow title="Start companion with app" description="Show the pet when Apollo or Sylphy launches" checked={petSettings.startWithApp} onToggle={() => void updatePetSettings({ startWithApp: !petSettings.startWithApp })} />
            </>}
            <div className="settings-subheading">LOCAL MODEL</div>
            <div className="hardware-card">
              <div className="hardware-row"><span>Runtime</span><strong>{status.state === 'ready' ? 'Ready on this device' : status.message}</strong></div>
              <div className="hardware-row"><span>Processor</span><strong>{hardware?.cpuModel ?? 'Checking…'}</strong></div>
              <div className="hardware-row"><span>Memory</span><strong>{hardware ? `${Math.round(hardware.totalMemoryBytes / 1024 ** 3)} GB RAM` : 'Checking…'}</strong></div>
              <div className="hardware-row"><span>Graphics</span><strong>{hardware?.acceleration === 'vulkan' ? `${hardware.gpuModel} · Vulkan` : 'CPU inference'}</strong></div>
              <div className="hardware-row"><span>Model</span><strong>Qwen3 · 1.7B · Q4_K_M</strong></div>
            </div>
            <div className="settings-bottom-note"><Heart size={13} fill="currentColor" /> Made to help you learn, at your own pace.</div>
          </section>
        </div>
      )}
    </main>
  )
}

function PetToggleRow({
  title,
  description,
  checked,
  onToggle
}: {
  title: string
  description: string
  checked: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <div className="setting-row pet-setting-row">
      <div><strong>{title}</strong><span>{description}</span></div>
      <button className={`toggle ${checked ? 'on' : ''}`} onClick={onToggle} aria-pressed={checked} aria-label={title}><i /></button>
    </div>
  )
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function ThinkingIndicator({ name }: { name: string }): React.JSX.Element {
  return (
    <div className="thinking-indicator" role="status" aria-label={`${name} is thinking`}>
      <svg className="thinking-cloud" viewBox="0 0 38 28" aria-hidden="true">
        <defs>
          <linearGradient id="thinking-cloud-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" />
            <stop offset="1" stopColor="#eef0ff" />
          </linearGradient>
        </defs>
        <path
          d="M10.2 25.2C5.5 25.2 2 21.8 2 17.5c0-3.8 2.7-6.8 6.5-7.5.6-4.3 4.2-7.4 8.4-7.4 2.5 0 4.7 1 6.2 2.8 1.3-2.3 3.7-3.7 6.4-3.7 4.1 0 7.2 3.2 7.2 7.1 0 .7-.1 1.3-.3 1.9 2.3 1.1 3.8 3.4 3.8 6.1 0 3.8-3 6.8-7 6.8H10.2Z"
          fill="url(#thinking-cloud-fill)"
          stroke="#b8c3ef"
          strokeWidth="1.2"
        />
      </svg>
      <span className="thinking-dots" aria-hidden="true"><i /><i /><i /></span>
    </div>
  )
}
