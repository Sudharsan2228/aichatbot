import { contextBridge, ipcRenderer } from 'electron'
import type { ChatStreamEvent, Conversation, DesktopPetSettings, DjinApi, ModelStatus, PetAnimationState } from '../shared/types'

const api: DjinApi = {
  getIdentity: () => ipcRenderer.invoke('app:identity'),
  getModelStatus: () => ipcRenderer.invoke('app:model-status'),
  getHardware: () => ipcRenderer.invoke('app:hardware'),
  getDesktopPetSettings: () => ipcRenderer.invoke('pet:settings:get'),
  updateDesktopPetSettings: (patch) => ipcRenderer.invoke('pet:settings:update', patch),
  onDesktopPetSettings: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, settings: DesktopPetSettings): void => callback(settings)
    ipcRenderer.on('pet:settings', listener)
    return () => ipcRenderer.removeListener('pet:settings', listener)
  },
  resetPetPosition: () => ipcRenderer.invoke('pet:position:reset'),
  setPetMousePassthrough: (ignore) => ipcRenderer.send('pet:mouse-passthrough', ignore),
  notifyPetInteraction: () => ipcRenderer.send('pet:interaction'),
  openMiniChat: () => ipcRenderer.send('pet:open-mini-chat'),
  openMainWindow: () => ipcRenderer.send('app:open-main'),
  openSettings: () => ipcRenderer.send('app:open-settings'),
  setPetSleeping: (sleeping) => ipcRenderer.send('pet:sleep', sleeping),
  getPetState: () => ipcRenderer.invoke('pet:state:get'),
  setActiveConversation: (conversationId) => ipcRenderer.invoke('conversation:set-active', conversationId),
  getActiveConversation: () => ipcRenderer.invoke('conversation:get-active'),
  onActiveConversation: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, conversation: Conversation): void => callback(conversation)
    ipcRenderer.on('conversation:active', listener)
    return () => ipcRenderer.removeListener('conversation:active', listener)
  },
  listConversations: () => ipcRenderer.invoke('conversation:list'),
  createConversation: () => ipcRenderer.invoke('conversation:create'),
  getMessages: (conversationId) => ipcRenderer.invoke('conversation:messages', conversationId),
  deleteConversation: (conversationId) => ipcRenderer.invoke('conversation:delete', conversationId),
  sendMessage: (conversationId, content, forceThinking = false) => ipcRenderer.send('chat:send', { conversationId, content, forceThinking }),
  regenerate: (conversationId) => ipcRenderer.send('chat:regenerate', conversationId),
  stopGeneration: () => ipcRenderer.send('chat:stop'),
  onModelStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: ModelStatus): void => callback(status)
    ipcRenderer.on('model:status', listener)
    return () => ipcRenderer.removeListener('model:status', listener)
  },
  onChatEvent: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ChatStreamEvent): void => callback(payload)
    ipcRenderer.on('chat:event', listener)
    return () => ipcRenderer.removeListener('chat:event', listener)
  },
  onPetState: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: PetAnimationState): void => callback(state)
    ipcRenderer.on('pet:state', listener)
    return () => ipcRenderer.removeListener('pet:state', listener)
  },
  onOpenSettings: (callback) => {
    const listener = (): void => callback()
    ipcRenderer.on('app:open-settings', listener)
    return () => ipcRenderer.removeListener('app:open-settings', listener)
  },
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke('window:always-on-top', enabled),
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  closeWindow: () => ipcRenderer.send('window:close')
}

contextBridge.exposeInMainWorld('djin', api)
