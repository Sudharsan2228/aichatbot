import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import { visibleAnswer } from '../shared/answer-filter'
import { summarizeUserDetails } from './conversation-context'
import type { ChatMessage, Conversation } from '../shared/types'

type MessageRow = {
  id: string
  conversation_id: string
  role: 'user' | 'assistant'
  content: string
  created_at: string
  status: 'complete' | 'cancelled' | 'error'
}

type ConversationRow = { id: string; title: string; updated_at: string }
export type ConversationTurn = { role: 'user' | 'assistant'; content: string }
export type ConversationContext = { turns: ConversationTurn[]; summary: string }

export class LocalDatabase {
  private readonly db: Database.Database

  constructor(filePath: string) {
    mkdirSync(dirname(filePath), { recursive: true })
    this.db = new Database(filePath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'complete' CHECK (status IN ('complete', 'cancelled', 'error')),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_conversation_created
        ON messages(conversation_id, created_at);
      CREATE TABLE IF NOT EXISTS profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        display_name TEXT NOT NULL DEFAULT '',
        education_level TEXT NOT NULL DEFAULT '',
        subjects_json TEXT NOT NULL DEFAULT '[]',
        learning_preference TEXT NOT NULL DEFAULT ''
      );
      INSERT OR IGNORE INTO profile(id) VALUES (1);
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS study_plans (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        deadline TEXT,
        available_minutes INTEGER NOT NULL DEFAULT 0,
        progress_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `)
  }

  createConversation(): Conversation {
    const now = new Date().toISOString()
    const conversation = { id: randomUUID(), title: 'New conversation', updatedAt: now }
    this.db
      .prepare('INSERT INTO conversations(id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(conversation.id, conversation.title, now, now)
    return conversation
  }

  listConversations(): Conversation[] {
    const rows = this.db
      .prepare('SELECT id, title, updated_at FROM conversations ORDER BY updated_at DESC')
      .all() as ConversationRow[]
    return rows.map((row) => ({ id: row.id, title: row.title, updatedAt: row.updated_at }))
  }

  getMessages(conversationId: string): ChatMessage[] {
    const rows = this.db
      .prepare(
        `SELECT id, conversation_id, role, content, status, created_at
         FROM messages WHERE conversation_id = ? ORDER BY created_at ASC`
      )
      .all(conversationId) as MessageRow[]
    return rows.map((row) => this.mapMessage(row))
  }

  getLatestUserContent(conversationId: string): string {
    const row = this.db
      .prepare(`SELECT content FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY created_at DESC LIMIT 1`)
      .get(conversationId) as { content: string } | undefined
    return row?.content ?? ''
  }

  addUserMessage(conversationId: string, content: string): ChatMessage {
    const conversation = this.db
      .prepare('SELECT id, title FROM conversations WHERE id = ?')
      .get(conversationId) as { id: string; title: string } | undefined
    if (!conversation) throw new Error('Conversation not found.')

    const now = new Date().toISOString()
    const id = randomUUID()
    const title = conversation.title === 'New conversation' ? makeTitle(content) : conversation.title
    const transaction = this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO messages(id, conversation_id, role, content, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(id, conversationId, 'user', content, 'complete', now)
      this.db
        .prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?')
        .run(title, now, conversationId)
    })
    transaction()
    return { id, conversationId, role: 'user', content, createdAt: now, status: 'complete' }
  }

  addAssistantMessage(
    conversationId: string,
    content: string,
    status: ChatMessage['status'] = 'complete',
    messageId = randomUUID()
  ): ChatMessage {
    const now = new Date().toISOString()
    this.db
      .prepare(
        'INSERT INTO messages(id, conversation_id, role, content, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(messageId, conversationId, 'assistant', visibleAnswer(content), status, now)
    this.db
      .prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
      .run(now, conversationId)
    return {
      id: messageId,
      conversationId,
      role: 'assistant',
      content: visibleAnswer(content),
      createdAt: now,
      status
    }
  }

  removeLatestAssistant(conversationId: string): void {
    this.db
      .prepare(
        `DELETE FROM messages WHERE id = (
          SELECT id FROM messages WHERE conversation_id = ? AND role = 'assistant'
          ORDER BY created_at DESC LIMIT 1
        )`
      )
      .run(conversationId)
  }

  getRecentContext(conversationId: string, maxCharacters = 8_000): Array<{ role: 'user' | 'assistant'; content: string }> {
    const rows = this.db
      .prepare(
        `SELECT role, content FROM messages WHERE conversation_id = ?
         ORDER BY created_at DESC LIMIT 32`
      )
      .all(conversationId) as Array<{ role: 'user' | 'assistant'; content: string }>
    const cleanRows = rows.map((row) =>
      row.role === 'assistant' ? { ...row, content: visibleAnswer(row.content) } : row
    )
    const selected: typeof cleanRows = []
    let total = 0
    for (const row of cleanRows) {
      const cost = row.content.length
      if (selected.length > 0 && total + cost > maxCharacters) break
      selected.push(row)
      total += cost
    }
    return selected.reverse()
  }

  getConversationContext(conversationId: string, maxCharacters: number): ConversationContext {
    const rows = this.db
      .prepare(
        `SELECT role, content FROM messages WHERE conversation_id = ?
         ORDER BY created_at DESC LIMIT 128`
      )
      .all(conversationId) as Array<{ role: 'user' | 'assistant'; content: string }>
    const history: ConversationTurn[] = rows.reverse().map((row) => ({
      role: row.role,
      content: row.role === 'assistant' ? visibleAnswer(row.content) : row.content
    }))

    const recentCharacterLimit = Math.max(900, Math.floor(maxCharacters * 0.78))
    const recent: ConversationTurn[] = []
    let recentCharacters = 0
    let olderEnd = history.length
    while (olderEnd > 0 && recent.length < 32) {
      const candidate = history[olderEnd - 1]
      const cost = candidate.content.length
      if (recent.length > 0 && recentCharacters + cost > recentCharacterLimit) break
      recent.unshift(candidate)
      recentCharacters += cost
      olderEnd -= 1
    }

    const summaryLimit = Math.min(1_000, Math.max(0, maxCharacters - recentCharacters))
    const summarySource = olderEnd > 0
      ? history.slice(0, olderEnd).concat(history.slice(olderEnd, -1))
      : history.slice(0, -1)
    const hasUserCorrection = summarySource.some((turn) => turn.role === 'user' && /\b(?:i meant|actually|correction)\b/i.test(turn.content))
    const summary = summarizeUserDetails(summarySource, summaryLimit, olderEnd > 0 || hasUserCorrection ? 1 : 4)

    return { turns: recent, summary }
  }

  deleteConversation(conversationId: string): void {
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(conversationId)
  }

  getSetting<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    if (!row) return fallback
    try {
      return JSON.parse(row.value) as T
    } catch {
      return fallback
    }
  }

  setSetting<T>(key: string, value: T): void {
    this.db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value))
  }

  close(): void {
    this.db.close()
  }

  private mapMessage(row: MessageRow): ChatMessage {
    return {
      id: row.id,
      conversationId: row.conversation_id,
      role: row.role,
      content: row.role === 'assistant' ? visibleAnswer(row.content) : row.content,
      createdAt: row.created_at,
      status: row.status
    }
  }
}

function makeTitle(content: string): string {
  const normalized = content.replace(/\s+/g, ' ').trim()
  return normalized.length > 44 ? `${normalized.slice(0, 44).trimEnd()}…` : normalized || 'New conversation'
}
