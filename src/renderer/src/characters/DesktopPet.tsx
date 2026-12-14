import { useEffect, useRef, useState } from 'react'
import { MessageCircle, Settings2, X } from 'lucide-react'
import type { DesktopPetSettings, PetAnimationState, ProductConfig } from '../../../shared/types'
import { getCharacterFrame, preloadApolloExpressions } from './character-assets'

export default function DesktopPet(): React.JSX.Element {
  const [product, setProduct] = useState<ProductConfig | null>(null)
  const [settings, setSettings] = useState<DesktopPetSettings | null>(null)
  const [activity, setActivity] = useState<PetAnimationState>('idle_default')
  const [showGreeting, setShowGreeting] = useState(false)
  const greetingTimer = useRef<number | null>(null)
  const greetingHideTimer = useRef<number | null>(null)

  useEffect(() => {
    preloadApolloExpressions()
    let alive = true
    void Promise.all([window.djin.getIdentity(), window.djin.getDesktopPetSettings(), window.djin.getPetState()])
      .then(([identity, petSettings, state]) => {
        if (!alive) return
        setProduct(identity)
        setSettings(petSettings)
        setActivity(state)
        if (petSettings.greetings) {
          greetingTimer.current = window.setTimeout(() => {
            setShowGreeting(true)
          }, 650)
          greetingHideTimer.current = window.setTimeout(() => {
            setShowGreeting(false)
          }, 5_500)
        }
      })
      .catch(() => undefined)
    const stopState = window.djin.onPetState(setActivity)
    const stopSettings = window.djin.onDesktopPetSettings(setSettings)
    return () => {
      alive = false
      stopState()
      stopSettings()
      if (greetingTimer.current !== null) window.clearTimeout(greetingTimer.current)
      if (greetingHideTimer.current !== null) window.clearTimeout(greetingHideTimer.current)
    }
  }, [])

  const closePet = (): void => {
    void window.djin.updateDesktopPetSettings({ enabled: false })
  }


  if (!product || !settings) return <div className="pet-boot" aria-label="Loading companion" />

  const characterId = product.id
  const className = [
    'desktop-pet',
    `pet-state-${activity}`,
    `theme-${product.theme}`
  ].filter(Boolean).join(' ')

  return (
    <main
      className={className}
      aria-label={`${product.name} desktop companion. Drag the avatar to move it; use the controls below to chat, open settings, or close it.`}
    >
      {activity === 'thinking_smart' && (
        <div className="pet-thinking" role="status" aria-label={`${product.name} is thinking`}>
          <svg viewBox="0 0 64 42" className="pet-thinking-cloud" aria-hidden="true">
            <path d="M17 37C8 37 3 31 3 23c0-7 5-12 12-13C17 4 23 1 30 1c5 0 9 2 12 6 2-4 6-6 11-6 7 0 11 5 11 12 0 1 0 2-.5 3.3C68 20 62 37 52 37H17Z" />
          </svg>
          <span className="pet-thinking-dots" aria-hidden="true"><i /><i /><i /></span>
        </div>
      )}
      {showGreeting && settings.greetings && activity !== 'sleepy_idle' && (
        <div className="pet-greeting" role="status">
          {product.id === 'apollo' ? 'Yo bro, what’s up?' : 'Hey there, I’m here if you need me.'}
        </div>
      )}
      <div className="pet-character" aria-hidden="true">
        <img key={activity} src={getCharacterFrame(characterId, activity)} alt="" draggable={false} />
      </div>
      <div
        className="pet-hit-target"
        onMouseEnter={() => { window.djin.setPetMousePassthrough(false); window.djin.notifyPetInteraction() }}
        onMouseLeave={() => window.djin.setPetMousePassthrough(true)}
        aria-hidden="true"
      />
      <nav
        className="pet-toolbar"
        aria-label={`${product.name} companion actions`}
        onMouseEnter={() => window.djin.setPetMousePassthrough(false)}
        onMouseLeave={() => window.djin.setPetMousePassthrough(true)}
      >
        <button type="button" aria-label="Open chat" title="Open chat" onClick={() => window.djin.openMiniChat()}>
          <MessageCircle size={14} />
        </button>
        <span className="pet-toolbar-divider" aria-hidden="true" />
        <button type="button" aria-label="Open settings" title="Settings" onClick={() => window.djin.openSettings()}>
          <Settings2 size={14} />
        </button>
        <span className="pet-toolbar-divider" aria-hidden="true" />
        <button type="button" aria-label="Close companion" title="Close companion" onClick={closePet}>
          <X size={14} />
        </button>
      </nav>
    </main>
  )
}
