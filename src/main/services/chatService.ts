/**
 * 对话会话持久化。
 *
 * 一个会话一个文件：`<数据目录>/chats/<id>.json`。不塞进 app-data.json，
 * 原因是会话会一直增长（尤其接 AI 之后），单文件读写比整库序列化便宜得多，
 * 出问题也只坏一个会话。
 *
 * 消息结构对本地引擎与 AI 完全一致（见 shared/types.ts 的 ChatMessage），
 * 所以接入 AI 时这一层不需要改。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatMessage, ChatSession, ChatSessionSummary } from '@shared/types'
import { getDataDir } from '../store/paths'
import { SEED_CHAT } from '../store/seed'

/** 单会话保留的消息上限：超出后丢最早的（用户看到的是「很久以前的消息折叠」） */
const MAX_MESSAGES = 400
/** 最多保留多少个会话，超出按更新时间淘汰最旧的 */
const MAX_SESSIONS = 80
const DEFAULT_TITLE = '新对话'
const ID_PATTERN = /^chat-[A-Za-z0-9_-]{4,40}$/

function chatsDir(): string {
  const dir = join(getDataDir(), 'chats')
  mkdirSync(dir, { recursive: true })
  return dir
}

function sessionFile(id: string): string {
  if (!ID_PATTERN.test(id)) throw new Error('非法的会话 ID')
  return join(chatsDir(), `${id}.json`)
}

function readSession(id: string): ChatSession | null {
  const file = sessionFile(id)
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as ChatSession
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.messages)) return null
    return parsed
  } catch {
    // 单个会话损坏不应该让整个列表崩掉
    return null
  }
}

/** 侧栏摘要：标题 + 最后一条消息的纯文本前 46 字 */
function summarize(session: ChatSession): ChatSessionSummary {
  const last = [...session.messages].reverse().find((message) => message.text.trim())
  const preview = (last?.text ?? '')
    .replace(/[*#`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 46)

  return {
    id: session.id,
    title: session.title || DEFAULT_TITLE,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
    preview
  }
}

/** 用首条用户消息当标题：比「新对话 3」好认 */
function titleFromMessages(messages: ChatMessage[]): string {
  const first = messages.find((message) => message.role === 'user' && message.text.trim())
  if (!first) return DEFAULT_TITLE
  const text = first.text.replace(/\s+/g, ' ').trim()
  return text.length > 20 ? `${text.slice(0, 20)}…` : text
}

function pruneSessions(keepId: string): void {
  try {
    const entries = readdirSync(chatsDir())
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        const id = name.replace(/\.json$/, '')
        const session = readSession(id)
        return { id, updatedAt: session?.updatedAt ?? '' }
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

    for (const entry of entries.slice(MAX_SESSIONS)) {
      if (entry.id === keepId) continue
      rmSync(sessionFile(entry.id), { force: true })
    }
  } catch {
    // 淘汰失败不影响主流程
  }
}

export function listChats(): ChatSessionSummary[] {
  try {
    return readdirSync(chatsDir())
      .filter((name) => name.endsWith('.json'))
      .map((name) => readSession(name.replace(/\.json$/, '')))
      .filter((session): session is ChatSession => session !== null)
      .map(summarize)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  } catch {
    return []
  }
}

/**
 * 首次启动时放一段示例对话。
 * 只在会话目录还不存在时写入（新装），用户清空对话后不会再冒出来。
 */
export function seedExampleChatIfFresh(): void {
  // 注意：不能用 chatsDir() 判断——它会顺手 mkdir，判断永远为真
  const dir = join(getDataDir(), 'chats')
  if (existsSync(dir)) return
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(sessionFile(SEED_CHAT.id), JSON.stringify(SEED_CHAT, null, 2), 'utf8')
  } catch {
    /* 示例写不进去不影响使用 */
  }
}

export function getChat(id: string): ChatSession | null {
  return readSession(id)
}

export function createChat(input?: { title?: string }): ChatSession {
  const now = new Date().toISOString()
  const id = `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const session: ChatSession = {
    id,
    title: input?.title?.trim() || DEFAULT_TITLE,
    createdAt: now,
    updatedAt: now,
    messages: []
  }
  writeFileSync(sessionFile(id), JSON.stringify(session, null, 2), 'utf8')
  return session
}

/**
 * 整体覆盖保存。
 * 消息是「只追加」的，整体覆盖能避免并发时把两条回复写成半条；
 * 标题仍是默认值时，用首条用户消息自动命名。
 */
export function saveChat(session: ChatSession): ChatSessionSummary {
  if (!session || !ID_PATTERN.test(session.id)) throw new Error('非法的会话 ID')

  const messages = Array.isArray(session.messages) ? session.messages.slice(-MAX_MESSAGES) : []
  const title =
    !session.title || session.title === DEFAULT_TITLE ? titleFromMessages(messages) : session.title

  const next: ChatSession = {
    id: session.id,
    title,
    createdAt: session.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages
  }

  writeFileSync(sessionFile(next.id), JSON.stringify(next, null, 2), 'utf8')
  pruneSessions(next.id)
  return summarize(next)
}

export function renameChat(id: string, title: string): ChatSessionSummary {
  const session = readSession(id)
  if (!session) throw new Error('会话不存在')
  const next = { ...session, title: title.trim().slice(0, 60) || DEFAULT_TITLE }
  writeFileSync(sessionFile(id), JSON.stringify(next, null, 2), 'utf8')
  return summarize(next)
}

export function deleteChat(id: string): boolean {
  const file = sessionFile(id)
  if (!existsSync(file)) return false
  rmSync(file, { force: true })
  return true
}
