import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, session, Tray } from 'electron'
import { join, resolve } from 'node:path'
import { cpus } from 'node:os'
import { randomUUID } from 'node:crypto'
import { LocalDatabase } from './database'
import { assessHardware } from './hardware'
import { LocalModelRuntime } from './runtime'
import { ApolloExpressionController } from './ApolloExpressionController'
import { answerTokenLimit, buildSystemPrompt, conversationCharacterBudget, selectReasoningMode } from './prompts'
import type { ReasoningMode } from './prompts'
import type {
  ChatMessage,
  ChatStreamEvent,
  DesktopPetSettings,
  ModelStatus,
  PetAnimationState,
  ProductConfig
} from '../shared/types'

const productId = __DJIN_PRODUCT_ID__
const product = __DJIN_PRODUCT_CONFIG__ as ProductConfig
const petWindowWidth = 370
const petWindowHeight = 184
const userDataPath = join(app.getPath('appData'), 'Djin AI', productId)
app.setPath('userData', userDataPath)
app.setName(product.name)

let mainWindow: BrowserWindow | null = null
let miniChatWindow: BrowserWindow | null = null
let petWindow: BrowserWindow | null = null
let database: LocalDatabase | null = null
let runtime: LocalModelRuntime | null = null
let tray: Tray | null = null
let activeGeneration: AbortController | null = null
let alwaysOnTop = false
let isQuitting = false
let petSettings: DesktopPetSettings = {
  enabled: true,
  alwaysOnTop: true,
  greetings: true,
  reactions: true,
  sleepyEnabled: true,
  disablePlayfulExpressions: false,
  reactionIntensity: 'subtle',
  idleTimeoutMinutes: 5,
  notifications: false,
  clickToOpenChat: true,
  startWithApp: true,
  sleeping: false,
  position: null
}
let petActivity: PetAnimationState = 'idle_default'
let expressionController: ApolloExpressionController | null = null
let positionSaveTimer: NodeJS.Timeout | null = null
const chatWindows = new Set<BrowserWindow>()

function sendModelStatus(status: ModelStatus): void {
  for (const window of chatWindows) {
    if (!window.isDestroyed()) window.webContents.send('model:status', status)
  }
}

function sendChatEvent(event: ChatStreamEvent): void {
  for (const window of chatWindows) {
    if (!window.isDestroyed()) window.webContents.send('chat:event', event)
  }
}

function setPetActivity(state: PetAnimationState): void {
  petActivity = state
  if (petWindow && !petWindow.isDestroyed()) petWindow.webContents.send('pet:state', state)
  if (miniChatWindow && !miniChatWindow.isDestroyed()) miniChatWindow.webContents.send('pet:state', state)
}

function trustedSender(url: string): boolean {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    try {
      return new URL(url).origin === new URL(devUrl).origin
    } catch {
      return false
    }
  }
  return url.startsWith('file://')
}

function assertTrustedSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url ?? ''
  if (!trustedSender(url)) throw new Error('Blocked an IPC request from an untrusted page.')
}

function loadWindowView(window: BrowserWindow, view?: 'pet' | 'mini-chat'): void {
  if (process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL)
    if (view) url.searchParams.set('window', view)
    void window.loadURL(url.toString())
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), {
      query: view ? { window: view } : undefined
    })
  }
}

function applySecureWindowDefaults(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (!trustedSender(url)) event.preventDefault()
  })
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    show: false,
    frame: false,
    backgroundColor: '#0f1014',
    autoHideMenuBar: true,
    title: product.name,
    icon: app.isPackaged
      ? join(process.resourcesPath, 'assets', 'djin-ai-icon.png')
      : resolve(process.cwd(), 'assets', 'djin-ai-icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })

  window.once('ready-to-show', () => window.show())
  window.on('focus', handlePetInteraction)
  applySecureWindowDefaults(window)
  chatWindows.add(window)
  window.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      window.hide()
    }
  })
  window.on('closed', () => {
    chatWindows.delete(window)
    if (mainWindow === window) mainWindow = null
  })
  const syncPetAfterWindowChange = (): void => { setImmediate(syncPetVisibility) }
  window.on('show', syncPetAfterWindowChange)
  window.on('hide', syncPetAfterWindowChange)
  window.on('minimize', syncPetAfterWindowChange)
  window.on('restore', syncPetAfterWindowChange)
  loadWindowView(window)
  return window
}

function syncPetVisibility(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  if (!petSettings.enabled) {
    petWindow.hide()
    return
  }
  petWindow.setAlwaysOnTop(petSettings.alwaysOnTop, 'floating')
  if (!petWindow.isVisible()) petWindow.showInactive()
}

function petWindowSize(): { width: number; height: number } {
  return { width: petWindowWidth, height: petWindowHeight }
}

function clampPetPosition(x: number, y: number): { x: number; y: number } {
  const { width, height } = petWindowSize()
  const displays = screen.getAllDisplays()
  const centerX = x + width / 2
  const centerY = y + height / 2
  const distance = (area: Electron.Rectangle): number => {
    const dx = Math.max(area.x - centerX, 0, centerX - (area.x + area.width))
    const dy = Math.max(area.y - centerY, 0, centerY - (area.y + area.height))
    return dx * dx + dy * dy
  }
  const display = [...displays].sort((a, b) => distance(a.workArea) - distance(b.workArea))[0] ?? screen.getPrimaryDisplay()
  const area = display.workArea
  return {
    x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height)))
  }
}

function defaultPetPosition(): { x: number; y: number } {
  const area = screen.getPrimaryDisplay().workArea
  const { width, height } = petWindowSize()
  return clampPetPosition(area.x + area.width - width - 28, area.y + area.height - height - 24)
}

function savePetPositionSoon(): void {
  if (!petWindow || petWindow.isDestroyed() || !database) return
  if (positionSaveTimer) clearTimeout(positionSaveTimer)
  positionSaveTimer = setTimeout(() => {
    if (!petWindow || petWindow.isDestroyed() || !database) return
    const [x, y] = petWindow.getPosition()
    petSettings = { ...petSettings, position: { x, y } }
    database.setSetting('desktop-pet', petSettings)
    broadcastPetSettings()
  }, 240)
}

function broadcastPetSettings(): void {
  if (petWindow && !petWindow.isDestroyed()) petWindow.webContents.send('pet:settings', petSettings)
}

function showPet(): void {
  petSettings = { ...petSettings, enabled: true }
  database?.setSetting('desktop-pet', petSettings)
  if (!petWindow || petWindow.isDestroyed()) petWindow = createPetWindow()
  const position = petSettings.position ?? defaultPetPosition()
  const clamped = clampPetPosition(position.x, position.y)
  petWindow.setPosition(clamped.x, clamped.y)
  syncPetVisibility()
  broadcastPetSettings()
  setPetActivity(petSettings.sleeping ? 'sleepy_idle' : petActivity)
}

function hidePet(): void {
  petSettings = { ...petSettings, enabled: false }
  database?.setSetting('desktop-pet', petSettings)
  petWindow?.hide()
  broadcastPetSettings()
}

function createPetWindow(): BrowserWindow {
  const { width, height } = petWindowSize()
  const position = clampPetPosition(
    petSettings.position?.x ?? defaultPetPosition().x,
    petSettings.position?.y ?? defaultPetPosition().y
  )
  const window = new BrowserWindow({
    x: position.x,
    y: position.y,
    width,
    height,
    minWidth: width,
    maxWidth: width,
    minHeight: height,
    maxHeight: height,
    title: `${product.name} Companion`,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    focusable: true,
    show: false,
    alwaysOnTop: petSettings.alwaysOnTop,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })
  if (process.platform === 'win32') {
    window.setShape([
      { x: (width - 108) / 2, y: 0, width: 108, height: 104 },
      { x: (width - 108) / 2, y: 106, width: 108, height: 28 }
    ])
  } else {
    window.setIgnoreMouseEvents(true, { forward: true })
  }
  window.once('ready-to-show', () => {
    broadcastPetSettings()
    window.webContents.send('pet:state', petSettings.sleeping ? 'sleepy_idle' : petActivity)
    syncPetVisibility()
  })
  window.on('move', () => {
    savePetPositionSoon()
    handlePetInteraction()
  })
  window.on('closed', () => {
    if (petWindow === window) petWindow = null
  })
  window.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      hidePet()
    }
  })
  applySecureWindowDefaults(window)
  window.webContents.on('context-menu', () => showPetContextMenu())
  loadWindowView(window, 'pet')
  return window
}

function createMiniChatWindow(): BrowserWindow {
  const petBounds = petWindow && !petWindow.isDestroyed()
    ? petWindow.getBounds()
    : { ...defaultPetPosition(), ...petWindowSize() }
  const display = screen.getDisplayMatching(petBounds)
  const area = display.workArea
  const width = 370
  const height = 510
  const gap = 14
  const leftLimit = area.x + 10
  const rightLimit = area.x + area.width - width - 10
  const rightX = petBounds.x + petBounds.width + gap
  const leftX = petBounds.x - width - gap
  const x = rightX <= rightLimit
    ? rightX
    : leftX >= leftLimit
      ? leftX
      : petBounds.x < area.x + area.width / 2
        ? rightLimit
        : leftLimit
  const y = Math.max(area.y + 10, Math.min(petBounds.y + petBounds.height - height, area.y + area.height - height - 10))
  const window = new BrowserWindow({
    x: Math.max(area.x + 10, x),
    y,
    width,
    height,
    minWidth: width,
    maxWidth: width,
    minHeight: height,
    maxHeight: height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    resizable: false,
    skipTaskbar: true,
    show: false,
    alwaysOnTop: petSettings.alwaysOnTop,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  })
  miniChatWindow = window
  chatWindows.add(window)
  window.once('ready-to-show', () => window.show())
  window.on('closed', () => {
    chatWindows.delete(window)
    if (miniChatWindow === window) miniChatWindow = null
  })
  window.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault()
      window.hide()
    }
  })
  applySecureWindowDefaults(window)
  loadWindowView(window, 'mini-chat')
  return window
}

function openMainWindow(): void {
  handlePetInteraction()
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function openMiniChat(): void {
  handlePetInteraction()
  if (!miniChatWindow || miniChatWindow.isDestroyed()) miniChatWindow = createMiniChatWindow()
  if (miniChatWindow.isMinimized()) miniChatWindow.restore()
  miniChatWindow.show()
  miniChatWindow.focus()
}

function openSettings(): void {
  openMainWindow()
  mainWindow?.webContents.send('app:open-settings')
}

function setPetSleeping(sleeping: boolean): void {
  petSettings = { ...petSettings, sleeping }
  database?.setSetting('desktop-pet', petSettings)
  expressionController?.setManualSleep(sleeping)
  if (!expressionController) setPetActivity(sleeping ? 'sleepy_idle' : activeGeneration ? 'thinking_smart' : 'idle_default')
  broadcastPetSettings()
}

function handlePetInteraction(): void {
  if (petSettings.sleeping) setPetSleeping(false)
  expressionController?.onUserInteraction()
}

function normalizePetSettings(value: unknown): DesktopPetSettings {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const bool = (key: keyof DesktopPetSettings, fallback: boolean): boolean =>
    typeof input[key] === 'boolean' ? input[key] as boolean : fallback
  const idleTimeoutMinutes = typeof input.idleTimeoutMinutes === 'number' && Number.isFinite(input.idleTimeoutMinutes)
    ? Math.min(60, Math.max(1, Math.round(input.idleTimeoutMinutes)))
    : 5
  const reactionIntensity = input.reactionIntensity === 'normal' || input.reactionIntensity === 'expressive'
    ? input.reactionIntensity
    : 'subtle'
  const position = input.position && typeof input.position === 'object'
    ? input.position as Record<string, unknown>
    : null
  const validPosition = position && Number.isFinite(position.x) && Number.isFinite(position.y)
    ? { x: Math.round(position.x as number), y: Math.round(position.y as number) }
    : null
  return {
    enabled: bool('enabled', true),
    alwaysOnTop: bool('alwaysOnTop', true),
    greetings: bool('greetings', true),
    reactions: bool('reactions', true),
    sleepyEnabled: bool('sleepyEnabled', true),
    disablePlayfulExpressions: bool('disablePlayfulExpressions', false),
    reactionIntensity,
    idleTimeoutMinutes,
    notifications: bool('notifications', false),
    clickToOpenChat: bool('clickToOpenChat', true),
    startWithApp: bool('startWithApp', true),
    sleeping: bool('sleeping', false),
    position: validPosition
  }
}

function updatePetSettings(patch: unknown): DesktopPetSettings {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid desktop companion settings.')
  const input = patch as Record<string, unknown>
  const next = { ...petSettings }
  const booleans: Array<keyof Pick<DesktopPetSettings,
    'enabled' | 'alwaysOnTop' | 'greetings' | 'reactions' | 'sleepyEnabled' | 'disablePlayfulExpressions' |
    'notifications' | 'clickToOpenChat' | 'startWithApp' | 'sleeping'
  >> = [
    'enabled', 'alwaysOnTop', 'greetings', 'notifications',
    'reactions', 'sleepyEnabled', 'disablePlayfulExpressions', 'clickToOpenChat', 'startWithApp', 'sleeping'
  ]
  for (const key of booleans) {
    if (key in input) {
      if (typeof input[key] !== 'boolean') throw new Error(`Invalid value for ${key}.`)
      next[key] = input[key] as boolean
    }
  }
  if ('idleTimeoutMinutes' in input) {
    if (typeof input.idleTimeoutMinutes !== 'number' || !Number.isFinite(input.idleTimeoutMinutes)) {
      throw new Error('Invalid value for idleTimeoutMinutes.')
    }
    next.idleTimeoutMinutes = Math.min(60, Math.max(1, Math.round(input.idleTimeoutMinutes)))
  }
  if ('reactionIntensity' in input) {
    if (input.reactionIntensity !== 'subtle' && input.reactionIntensity !== 'normal' && input.reactionIntensity !== 'expressive') {
      throw new Error('Invalid value for reactionIntensity.')
    }
    next.reactionIntensity = input.reactionIntensity
  }
  const previous = petSettings
  petSettings = normalizePetSettings(next)
  database?.setSetting('desktop-pet', petSettings)

  if (petSettings.enabled && (!previous.enabled || !petWindow || petWindow.isDestroyed())) {
    if (!petWindow || petWindow.isDestroyed()) petWindow = createPetWindow()
    const position = petSettings.position ?? defaultPetPosition()
    const clamped = clampPetPosition(position.x, position.y)
    petWindow.setPosition(clamped.x, clamped.y)
    syncPetVisibility()
  } else if (!petSettings.enabled) {
    petWindow?.hide()
  }

  syncPetVisibility()
  if (previous.sleeping !== petSettings.sleeping) {
    expressionController?.setManualSleep(petSettings.sleeping)
  }
  expressionController?.settingsChanged()
  broadcastPetSettings()
  return petSettings
}

function resetPetPosition(): void {
  if (!petWindow || petWindow.isDestroyed()) return
  const position = defaultPetPosition()
  const clamped = clampPetPosition(position.x, position.y)
  petWindow.setPosition(clamped.x, clamped.y)
}

function showPetContextMenu(): void {
  const menu = Menu.buildFromTemplate([
    { label: 'Chat', click: openMiniChat },
    { label: 'Open full app', click: openMainWindow },
    { label: 'Change position', click: resetPetPosition },
    { type: 'separator' },
    { label: petSettings.sleeping ? 'Wake up' : 'Sleep', click: () => setPetSleeping(!petSettings.sleeping) },
    { label: 'Settings', click: openSettings },
    { label: 'Hide companion', click: hidePet },
    { type: 'separator' },
    { label: 'Exit application', click: () => { isQuitting = true; app.quit() } }
  ])
  menu.popup({ window: petWindow ?? undefined })
}

function createTray(): void {
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'assets', 'djin-ai-icon.png')
    : resolve(process.cwd(), 'assets', 'djin-ai-icon.png')
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }))
  tray.setToolTip(`${product.name} desktop companion`)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${product.name}`, click: openMainWindow },
    { label: 'Show companion', click: showPet },
    { label: 'Hide companion', click: hidePet },
    { type: 'separator' },
    { label: 'Exit application', click: () => { isQuitting = true; app.quit() } }
  ]))
  tray.on('double-click', openMainWindow)
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:identity', (event) => {
    assertTrustedSender(event)
    return product
  })
  ipcMain.handle('app:model-status', (event) => {
    assertTrustedSender(event)
    return runtime?.status ?? { state: 'starting', message: 'Starting local model…' }
  })
  ipcMain.handle('app:hardware', async (event) => {
    assertTrustedSender(event)
    return assessHardware(userDataPath)
  })
  ipcMain.handle('pet:settings:get', (event) => {
    assertTrustedSender(event)
    return petSettings
  })
  ipcMain.handle('pet:settings:update', (event, patch: unknown) => {
    assertTrustedSender(event)
    return updatePetSettings(patch)
  })
  ipcMain.handle('pet:position:reset', (event) => {
    assertTrustedSender(event)
    resetPetPosition()
  })
  ipcMain.handle('pet:state:get', (event) => {
    assertTrustedSender(event)
    return petSettings.sleeping ? 'sleepy_idle' : petActivity
  })
  ipcMain.handle('conversation:get-active', (event) => {
    assertTrustedSender(event)
    if (!database) return null
    const conversations = database.listConversations()
    const activeId = database.getSetting<string | null>('active-conversation-id', null)
    const active = conversations.find((conversation) => conversation.id === activeId) ?? conversations[0]
    if (active) {
      database.setSetting('active-conversation-id', active.id)
      return active
    }
    const created = database.createConversation()
    database.setSetting('active-conversation-id', created.id)
    return created
  })
  ipcMain.handle('conversation:set-active', (event, conversationId: unknown) => {
    assertTrustedSender(event)
    if (typeof conversationId !== 'string' || !isUuid(conversationId)) throw new Error('Invalid conversation ID.')
    if (!database?.listConversations().some((conversation) => conversation.id === conversationId)) {
      throw new Error('Conversation not found.')
    }
    database.setSetting('active-conversation-id', conversationId)
    const conversation = database.listConversations().find((item) => item.id === conversationId)
    if (conversation) {
      for (const window of chatWindows) {
        if (!window.isDestroyed()) window.webContents.send('conversation:active', conversation)
      }
    }
  })
  ipcMain.handle('window:always-on-top', (event, enabled: unknown) => {
    assertTrustedSender(event)
    alwaysOnTop = enabled === true
    mainWindow?.setAlwaysOnTop(alwaysOnTop)
    return alwaysOnTop
  })
  ipcMain.on('window:minimize', (event) => {
    assertTrustedSender(event)
    mainWindow?.minimize()
  })
  ipcMain.on('window:close', (event) => {
    assertTrustedSender(event)
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window && !window.isDestroyed()) window.hide()
  })
  ipcMain.on('pet:mouse-passthrough', (event, ignore: unknown) => {
    assertTrustedSender(event)
    const window = petWindow
    if (
      typeof ignore !== 'boolean' ||
      !window ||
      window.isDestroyed() ||
      BrowserWindow.fromWebContents(event.sender) !== window
    ) return
    if (process.platform !== 'win32') window.setIgnoreMouseEvents(ignore, { forward: true })
  })
  ipcMain.on('pet:open-mini-chat', (event) => {
    assertTrustedSender(event)
    if (petSettings.clickToOpenChat) openMiniChat()
  })
  ipcMain.on('app:open-main', (event) => {
    assertTrustedSender(event)
    openMainWindow()
  })
  ipcMain.on('app:open-settings', (event) => {
    assertTrustedSender(event)
    openSettings()
  })
  ipcMain.on('pet:sleep', (event, sleeping: unknown) => {
    assertTrustedSender(event)
    if (typeof sleeping === 'boolean') setPetSleeping(sleeping)
  })
  ipcMain.on('pet:interaction', (event) => {
    assertTrustedSender(event)
    handlePetInteraction()
  })

  ipcMain.handle('conversation:list', (event) => {
    assertTrustedSender(event)
    return database?.listConversations() ?? []
  })
  ipcMain.handle('conversation:create', (event) => {
    assertTrustedSender(event)
    if (!database) throw new Error('Local storage is not ready.')
    return database.createConversation()
  })
  ipcMain.handle('conversation:messages', (event, conversationId: unknown) => {
    assertTrustedSender(event)
    if (!database || typeof conversationId !== 'string') return []
    return database.getMessages(conversationId)
  })
  ipcMain.handle('conversation:delete', (event, conversationId: unknown) => {
    assertTrustedSender(event)
    if (typeof conversationId !== 'string' || !isUuid(conversationId)) {
      throw new Error('Invalid conversation ID.')
    }
    database?.deleteConversation(conversationId)
    if (database?.getSetting<string | null>('active-conversation-id', null) === conversationId) {
      database.setSetting('active-conversation-id', database.listConversations()[0]?.id ?? null)
    }
  })

  ipcMain.on('chat:send', (event, input: { conversationId?: unknown; content?: unknown; forceThinking?: unknown }) => {
    assertTrustedSender(event)
    if (typeof input?.conversationId !== 'string' || !isUuid(input.conversationId)) return
    if (typeof input.content !== 'string' || !input.content.trim() || input.content.length > 8_000) {
      sendChatEvent({
        type: 'error',
        conversationId: input.conversationId,
        message: 'Please enter a message under 8,000 characters.'
      })
      return
    }
    void generateReply(input.conversationId, input.content.trim(), false, input.forceThinking === true)
  })
  ipcMain.on('chat:regenerate', (event, conversationId: unknown) => {
    assertTrustedSender(event)
    if (typeof conversationId === 'string' && isUuid(conversationId)) {
      void generateReply(conversationId, '', true, false)
    }
  })
  ipcMain.on('chat:stop', (event) => {
    assertTrustedSender(event)
    activeGeneration?.abort()
  })
}

async function generateReply(conversationId: string, content: string, regenerate: boolean, forceThinking: boolean): Promise<void> {
  if (!database || !runtime || runtime.status.state !== 'ready') {
    expressionController?.responseFailed()
    sendChatEvent({
      type: 'error',
      conversationId,
      message: runtime?.status.message ?? 'The local model is still starting.'
    })
    return
  }
  if (activeGeneration) {
    sendChatEvent({ type: 'error', conversationId, message: 'Please wait for the current response to finish.' })
    return
  }

  if (regenerate) database.removeLatestAssistant(conversationId)
  else database.addUserMessage(conversationId, content)
  const latestQuestion = database.getLatestUserContent(conversationId)
  const answerLimit = answerTokenLimit(latestQuestion)
  const baseSystemPrompt = buildSystemPrompt(product, latestQuestion)
  const conversation = database.getConversationContext(
    conversationId,
    conversationCharacterBudget(answerLimit, baseSystemPrompt.length)
  )
  const systemPrompt = conversation.summary
    ? buildSystemPrompt(product, latestQuestion, conversation.summary)
    : baseSystemPrompt
  const context = conversation.turns
  if (context.length === 0) {
    sendChatEvent({ type: 'error', conversationId, message: 'There is no student message to answer.' })
    return
  }

  const abortController = new AbortController()
  activeGeneration = abortController
  if (petSettings.sleeping) setPetSleeping(false)
  if (expressionController) expressionController.beginGeneration(latestQuestion)
  else setPetActivity('thinking_smart')
  sendChatEvent({ type: 'started', conversationId })
  const messageId = randomUUID()
  let answer = ''
  try {
    const reasoningMode: ReasoningMode = selectReasoningMode(latestQuestion, forceThinking)
    let hasStreamed = false
    const diagnostics = await runtime.streamChat(
      [{ role: 'system', content: systemPrompt }, ...context],
      abortController.signal,
      (text) => {
        if (!hasStreamed) {
          hasStreamed = true
          expressionController?.responseStarted()
          if (!expressionController) setPetActivity('idle_default')
        }
        answer += text
        sendChatEvent({ type: 'chunk', conversationId, messageId, text })
      },
      reasoningMode,
      latestQuestion
    )
    if (!answer.trim()) {
      expressionController?.responseFailed()
      if (!expressionController) setPetActivity('idle_default')
      sendChatEvent({
        type: 'error',
        conversationId,
        message: 'The model did not produce a visible answer. Try asking in a shorter way.'
      })
      return
    }
    if (!app.isPackaged) console.info('[Apollo response diagnostics]', diagnostics)
    if (!diagnostics.complete) {
      const message = database.addAssistantMessage(conversationId, answer, 'error', messageId)
      sendChatEvent({ type: 'complete', conversationId, message })
      sendChatEvent({
        type: 'error',
        conversationId,
        message: 'Apollo hit the local response limit before finishing. The partial answer is saved; ask it to continue from here.'
      })
      expressionController?.responseFailed()
      if (!expressionController) setPetActivity('idle_default')
      return
    }
    const message = database.addAssistantMessage(conversationId, answer, 'complete', messageId)
    sendChatEvent({ type: 'complete', conversationId, message })
    expressionController?.responseFinished()
    if (!expressionController) setPetActivity('idle_default')
  } catch (error) {
    if (answer.trim()) {
      const status: ChatMessage['status'] = abortController.signal.aborted ? 'cancelled' : 'error'
      const message = database.addAssistantMessage(conversationId, answer, status, messageId)
      sendChatEvent({ type: 'complete', conversationId, message })
    } else if (abortController.signal.aborted) {
      sendChatEvent({ type: 'stopped', conversationId })
    }
    if (!abortController.signal.aborted) {
      expressionController?.responseFailed()
      if (!expressionController) setPetActivity('idle_default')
      sendChatEvent({
        type: 'error',
        conversationId,
        message: error instanceof Error ? error.message : 'The local model could not finish this reply.'
      })
    } else {
      expressionController?.responseStopped()
      if (!expressionController) setPetActivity(petSettings.sleeping ? 'sleepy_idle' : 'idle_default')
    }
  } finally {
    activeGeneration = null
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

app.whenReady().then(async () => {
  app.setAppUserModelId(product.appId)
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  database = new LocalDatabase(join(userDataPath, 'companion.sqlite'))
  petSettings = normalizePetSettings(database.getSetting<unknown>('desktop-pet', petSettings))
  petActivity = petSettings.sleeping ? 'sleepy_idle' : 'idle_default'
  if (product.id === 'apollo') {
    expressionController = new ApolloExpressionController(() => petSettings, setPetActivity)
  }
  mainWindow = createWindow()
  registerIpcHandlers()
  createTray()
  if (petSettings.enabled && petSettings.startWithApp) showPet()
  screen.on('display-metrics-changed', () => {
    if (!petWindow || petWindow.isDestroyed()) return
    const [x, y] = petWindow.getPosition()
    const position = clampPetPosition(x, y)
    petWindow.setPosition(position.x, position.y)
  })
  runtime = new LocalModelRuntime({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    productName: product.name,
    getThreadCount: () => Math.max(2, Math.min(8, Math.floor(cpus().length / 2))),
    getAcceleration: async () => (await assessHardware(userDataPath)).acceleration,
    onStatus: sendModelStatus
  })
  void runtime.start().catch((error: unknown) => {
    sendModelStatus({
      state: 'error',
      message: error instanceof Error ? error.message : 'The local model could not be started.'
    })
  })
  app.on('activate', () => {
    openMainWindow()
    if (petSettings.enabled && !petSettings.sleeping) showPet()
  })
})

app.on('before-quit', () => {
  isQuitting = true
  expressionController?.dispose()
  if (positionSaveTimer) clearTimeout(positionSaveTimer)
  activeGeneration?.abort()
  runtime?.stop()
  database?.close()
  tray?.destroy()
  tray = null
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
