import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowUp, Copy, Maximize2, Square, X } from 'lucide-react'
import type { ChatMessage, Conversation, ModelStatus, PetAnimationState, ProductConfig } from '../../../shared/types'
import { getCharacterAssets, getCharacterFrame, preloadApolloExpressions } from './character-assets'

export default function MiniChat(): React.JSX.Element {
  const [product, setProduct] = useState<ProductConfig | null>(null)
  const [conversation, setConversation] = useState<Conversation | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [status, setStatus] = useState<ModelStatus>({ state: 'starting', message: 'Loading the local model…' })
  const [draft, setDraft] = useState('')
  const [generating, setGenerating] = useState(false)
  const [streamingId, setStreamingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState<string | null>(null)
  const [petExpression, setPetExpression] = useState<PetAnimationState>('idle_default')
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const draftRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    preloadApolloExpressions()
    let alive = true
    void Promise.all([window.djin.getIdentity(), window.djin.getModelStatus(), window.djin.getActiveConversation()])
      .then(async ([identity, modelStatus, active]) => {
        if (!alive) return
        setProduct(identity)
        setStatus(modelStatus)
        const selected = active ?? (await window.djin.listConversations())[0] ?? await window.djin.createConversation()
        if (!active) await window.djin.setActiveConversation(selected.id)
        if (!alive) return
        setConversation(selected)
        setMessages(await window.djin.getMessages(selected.id))
        draftRef.current?.focus()
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Could not open this conversation.'))
    const stopStatus = window.djin.onModelStatus(setStatus)
    const stopActiveConversation = window.djin.onActiveConversation((nextConversation) => {
      if (nextConversation.id === conversation?.id) return
      setConversation(nextConversation)
      setGenerating(false)
      setStreamingId(null)
      setError('')
      void window.djin.getMessages(nextConversation.id).then(setMessages)
    })
    const stopEvents = window.djin.onChatEvent((event) => {
      if (event.conversationId !== conversation?.id) return
      if (event.type === 'started') {
        setGenerating(true)
        setStreamingId(null)
      } else if (event.type === 'chunk') {
        setGenerating(true)
        setStreamingId(event.messageId)
        setMessages((current) => {
          const existing = current.find((message) => message.id === event.messageId)
          return existing
            ? current.map((message) => message.id === event.messageId ? { ...message, content: message.content + event.text } : message)
            : [...current, {
                id: event.messageId,
                conversationId: event.conversationId,
                role: 'assistant',
                content: event.text,
                createdAt: new Date().toISOString(),
                status: 'complete'
              }]
        })
      } else if (event.type === 'complete') {
        setGenerating(false)
        setStreamingId(null)
        setMessages((current) => {
          const index = current.findIndex((message) => message.id === event.message.id)
          return index >= 0
            ? current.map((message) => message.id === event.message.id ? event.message : message)
            : [...current, event.message]
        })
      } else if (event.type === 'stopped') {
        setGenerating(false)
        setStreamingId(null)
      } else if (event.type === 'error') {
        setGenerating(false)
        setStreamingId(null)
        setError(event.message)
      }
    })
    return () => {
      alive = false
      stopStatus()
      stopActiveConversation()
      stopEvents()
    }
  }, [conversation?.id])

  useEffect(() => {
    let alive = true
    void window.djin.getPetState().then((state) => { if (alive) setPetExpression(state) }).catch(() => undefined)
    const stopPetState = window.djin.onPetState(setPetExpression)
    return () => { alive = false; stopPetState() }
  }, [])

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') window.djin.closeWindow()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, generating])

  const send = (): void => {
    const content = draft.trim()
    if (!content || !conversation || status.state !== 'ready' || generating) return
    setError('')
    setGenerating(true)
    setStreamingId(null)
    setMessages((current) => [...current, {
      id: `pending-${Date.now()}`,
      conversationId: conversation.id,
      role: 'user',
      content,
      createdAt: new Date().toISOString(),
      status: 'complete'
    }])
    setDraft('')
    window.djin.notifyPetInteraction()
    window.djin.sendMessage(conversation.id, content)
  }

  const copy = async (message: ChatMessage): Promise<void> => {
    await navigator.clipboard.writeText(message.content)
    setCopied(message.id)
    window.setTimeout(() => setCopied(null), 1_200)
  }

  if (!product) return <main className="mini-boot">Opening your chat…</main>
  const portrait = product.id === 'apollo'
    ? getCharacterFrame(product.id, petExpression)
    : getCharacterAssets(product.id).portrait
  const isReady = status.state === 'ready'

  return (
    <main className={`mini-chat theme-${product.theme}`}>
      <header className="mini-chat-header">
        <img key={product.id === 'apollo' ? petExpression : 'sylphy-portrait'} src={portrait} alt="" />
        <div className="mini-chat-title"><strong>{product.name}</strong><span>{isReady ? 'Here with you · on-device' : status.message}</span></div>
        <button className="mini-window-button" onClick={() => window.djin.openMainWindow()} title="Open full app" aria-label="Open full app"><Maximize2 size={14} /></button>
        <button className="mini-window-button" onClick={() => window.djin.closeWindow()} title="Close mini chat" aria-label="Close mini chat"><X size={15} /></button>
      </header>
      <section className="mini-messages" ref={scrollRef} aria-label="Conversation history">
        {messages.length === 0 && <div className="mini-empty">A little chat, right here by your side.</div>}
        {messages.map((message) => (
          <article key={message.id} className={`mini-message ${message.role === 'user' ? 'mini-from-user' : 'mini-from-companion'}`}>
            <div className="mini-bubble">
              {message.role === 'assistant'
                ? <div className="markdown-content"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>{message.id === streamingId && <span className="stream-caret" />}</div>
                : <p>{message.content}</p>}
            </div>
            {message.role === 'assistant' && !message.id.startsWith('pending-') && (
              <button className="mini-copy" onClick={() => void copy(message)} aria-label="Copy response"><Copy size={12} />{copied === message.id ? 'Copied' : 'Copy'}</button>
            )}
          </article>
        ))}
        {generating && !streamingId && <div className="mini-thinking" role="status"><i /><i /><i /> <span>{product.name} is thinking</span></div>}
      </section>
      {(error || status.state !== 'ready') && <div className={`mini-status ${status.state === 'error' || error ? 'mini-error' : ''}`}>{error || status.message}</div>}
      <form className="mini-composer" onSubmit={(event) => { event.preventDefault(); send() }}>
        <input
          ref={draftRef}
          onFocus={() => window.djin.notifyPetInteraction()}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={`Message ${product.name}…`}
          maxLength={8_000}
          disabled={!isReady || generating}
          aria-label={`Message ${product.name}`}
        />
        {generating
          ? <button type="button" className="mini-send mini-stop" onClick={() => window.djin.stopGeneration()} title="Stop response" aria-label="Stop response"><Square size={12} fill="currentColor" /></button>
          : <button type="submit" className="mini-send" disabled={!isReady || !draft.trim()} title="Send" aria-label="Send"><ArrowUp size={16} /></button>}
      </form>
    </main>
  )
}
