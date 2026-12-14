import apolloPortrait from '../assets/apollo-genie-avatar.png'
import apolloIdle from '../assets/characters/apollo/idle.png'
import apolloWink from '../assets/characters/apollo/wink.png'
import apolloHappy from '../assets/characters/apollo/happy.png'
import apolloSurprised from '../assets/characters/apollo/surprised.png'
import apolloThinking from '../assets/characters/apollo/thinking.png'
import apolloSleepy from '../assets/characters/apollo/sleepy.png'
import sylphyPortrait from '../assets/sylphy-avatar.png'
import type { PetAnimationState } from '../../../shared/types'

export type CharacterAssets = {
  portrait: string
  petPortrait?: string
  stateFrames: Partial<Record<PetAnimationState, string>>
}

const apolloExpressions: Record<PetAnimationState, string> = {
  idle_default: apolloIdle,
  wink_playful: apolloWink,
  happy_cheerful: apolloHappy,
  surprised_excited: apolloSurprised,
  thinking_smart: apolloThinking,
  sleepy_idle: apolloSleepy
}

const assets: Record<'apollo' | 'sylphy', CharacterAssets> = {
  apollo: {
    portrait: apolloPortrait,
    petPortrait: apolloIdle,
    stateFrames: apolloExpressions
  },
  sylphy: { portrait: sylphyPortrait, stateFrames: {} }
}

let apolloPreloaded = false

/** Central lookup for chat portraits and static desktop companion expressions. */
export function getCharacterAssets(id: 'apollo' | 'sylphy'): CharacterAssets {
  return assets[id]
}

export function getCharacterFrame(id: 'apollo' | 'sylphy', state: PetAnimationState): string {
  const character = assets[id]
  return character.stateFrames[state] ?? character.petPortrait ?? character.portrait
}

export function preloadApolloExpressions(): void {
  if (apolloPreloaded || typeof Image === 'undefined') return
  apolloPreloaded = true
  for (const src of Object.values(apolloExpressions)) {
    const image = new Image()
    image.src = src
  }
}
