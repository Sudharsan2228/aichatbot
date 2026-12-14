export type ProductConfig = {
  id: 'apollo' | 'sylphy'
  appId: string
  name: string
  tagline: string
  pronouns: string
  theme: 'apollo' | 'sylphy'
  initials: string
  systemPrompt: string
}

export type ModelStatus = {
  state: 'starting' | 'ready' | 'error' | 'stopped'
  message: string
}

export type Conversation = {
  id: string
  title: string
  updatedAt: string
}

export type ChatMessage = {
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  status: 'complete' | 'cancelled' | 'error'
}

export type HardwareAssessment = {
  cpuModel: string
  cpuThreads: number
  totalMemoryBytes: number
  availableMemoryBytes: number
  availableStorageBytes: number | null
  gpuModel: string | null
  gpuVramBytes: number | null
  acceleration: 'cpu' | 'vulkan'
}

export type ChatStreamEvent =
  | { type: 'started'; conversationId: string }
  | { type: 'chunk'; conversationId: string; messageId: string; text: string }
  | { type: 'complete'; conversationId: string; message: ChatMessage }
  | { type: 'stopped'; conversationId: string }
  | { type: 'error'; conversationId: string; message: string }

export type ApolloExpressionState =
  | 'idle_default'
  | 'wink_playful'
  | 'happy_cheerful'
  | 'surprised_excited'
  | 'thinking_smart'
  | 'sleepy_idle'

export type PetAnimationState = ApolloExpressionState

export type DesktopPetSettings = {
  enabled: boolean
  alwaysOnTop: boolean
  greetings: boolean
  reactions: boolean
  sleepyEnabled: boolean
  disablePlayfulExpressions: boolean
  reactionIntensity: 'subtle' | 'normal' | 'expressive'
  idleTimeoutMinutes: number
  notifications: boolean
  clickToOpenChat: boolean
  startWithApp: boolean
  sleeping: boolean
  position: { x: number; y: number } | null
}

export type DjinApi = {
  getIdentity(): Promise<ProductConfig>
  getModelStatus(): Promise<ModelStatus>
  getHardware(): Promise<HardwareAssessment>
  getDesktopPetSettings(): Promise<DesktopPetSettings>
  updateDesktopPetSettings(patch: Partial<DesktopPetSettings>): Promise<DesktopPetSettings>
  onDesktopPetSettings(callback: (settings: DesktopPetSettings) => void): () => void
  resetPetPosition(): Promise<void>
  setPetMousePassthrough(ignore: boolean): void
  notifyPetInteraction(): void
  openMiniChat(): void
  openMainWindow(): void
  openSettings(): void
  setPetSleeping(sleeping: boolean): void
  getPetState(): Promise<PetAnimationState>
  setActiveConversation(conversationId: string): Promise<void>
  getActiveConversation(): Promise<Conversation | null>
  listConversations(): Promise<Conversation[]>
  createConversation(): Promise<Conversation>
  getMessages(conversationId: string): Promise<ChatMessage[]>
  deleteConversation(conversationId: string): Promise<void>
  sendMessage(conversationId: string, content: string, forceThinking?: boolean): void
  regenerate(conversationId: string): void
  stopGeneration(): void
  onModelStatus(callback: (status: ModelStatus) => void): () => void
  onChatEvent(callback: (event: ChatStreamEvent) => void): () => void
  onActiveConversation(callback: (conversation: Conversation) => void): () => void
  onPetState(callback: (state: PetAnimationState) => void): () => void
  onOpenSettings(callback: () => void): () => void
  setAlwaysOnTop(enabled: boolean): Promise<boolean>
  minimizeWindow(): void
  closeWindow(): void
}
