import type {
  AccentId,
  AiProviderId,
  AiSettings,
  AppSettings,
  LanguageId,
  ThemeMode,
  VoiceEngine,
  VoiceSettings
} from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/templates'
import { AI_DEFAULT_SETTINGS, VOICE_DEFAULT_SETTINGS, findAiPreset, migrateModelName } from '@shared/ai'
import { getState, mutate } from '../store/database'

/**
 * 设置读写。
 *
 * 校验策略：不认识的键直接丢，类型不对的键回落到默认值——
 * 设置文件是用户可以直接改的 JSON，不能因为手改错一个字段就整个界面崩掉。
 * AI / 语音是嵌套对象，做浅合并而不是整体替换，避免旧版本缺字段时把默认值抹掉。
 */

const THEMES: ThemeMode[] = ['light', 'dark', 'follow']
const ACCENTS: AccentId[] = ['classic', 'mist', 'sage', 'clay', 'oat', 'mauve', 'rose', 'graphite']
const LANGS: LanguageId[] = ['zh-CN', 'en-US', 'ja-JP', 'ru-RU']
const PROVIDERS: AiProviderId[] = [
  'deepseek',
  'qwen',
  'kimi',
  'zhipu',
  'openai',
  'siliconflow',
  'ollama',
  'custom'
]
const ENGINES: VoiceEngine[] = ['system', 'cloud']
const ZOOMS = [0.9, 1, 1.1, 1.25]

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

const pick = <T extends string>(allowed: readonly T[], value: unknown, fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback

function sanitizeAi(raw: unknown): AiSettings {
  const input = (raw ?? {}) as Record<string, unknown>
  const base = AI_DEFAULT_SETTINGS
  const next: AiSettings = { ...base }

  next.enabled = typeof input.enabled === 'boolean' ? input.enabled : base.enabled
  next.providerId = pick(PROVIDERS, input.providerId, base.providerId)
  next.baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : base.baseUrl
  next.apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : base.apiKey
  next.model = typeof input.model === 'string' ? input.model.trim() : base.model
  next.temperature =
    typeof input.temperature === 'number' && Number.isFinite(input.temperature)
      ? clamp(Math.round(input.temperature * 10) / 10, 0, 1.5)
      : base.temperature
  // 0 = 不设上限（旧版本默认的 2048 在读取数据时已一次性迁移，这里按用户填的存）
  next.maxTokens =
    typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens)
      ? clamp(Math.round(input.maxTokens), 0, 32768)
      : base.maxTokens
  next.timeoutSec =
    typeof input.timeoutSec === 'number' && Number.isFinite(input.timeoutSec)
      ? clamp(Math.round(input.timeoutSec), 5, 300)
      : base.timeoutSec
  next.streaming = typeof input.streaming === 'boolean' ? input.streaming : base.streaming
  next.sendContext = typeof input.sendContext === 'boolean' ? input.sendContext : base.sendContext
  next.systemPrompt =
    typeof input.systemPrompt === 'string' ? input.systemPrompt.slice(0, 2000) : base.systemPrompt
  next.asrModel = typeof input.asrModel === 'string' && input.asrModel.trim()
    ? input.asrModel.trim()
    : base.asrModel
  // 识别地址 / Key 允许留空：留空表示沿用语音朗读或对话模型的那套
  next.asrBaseUrl =
    typeof input.asrBaseUrl === 'string' ? input.asrBaseUrl.trim().slice(0, 500) : base.asrBaseUrl
  next.asrApiKey =
    typeof input.asrApiKey === 'string' ? input.asrApiKey.trim().slice(0, 500) : base.asrApiKey

  // 停用的旧模型名（deepseek-chat / deepseek-reasoner 等）自动换成现名
  next.model = migrateModelName(next.model)

  // 只改了服务商、没填地址时，补成该服务商的默认值
  if (!next.baseUrl) next.baseUrl = findAiPreset(next.providerId).baseUrl
  if (!next.model) next.model = findAiPreset(next.providerId).models[0] ?? ''
  return next
}

function sanitizeVoice(raw: unknown): VoiceSettings {
  const input = (raw ?? {}) as Record<string, unknown>
  const base = VOICE_DEFAULT_SETTINGS
  const next: VoiceSettings = { ...base }

  next.autoRead = typeof input.autoRead === 'boolean' ? input.autoRead : base.autoRead
  next.engine = pick(ENGINES, input.engine, base.engine)
  next.baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : base.baseUrl
  next.apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : base.apiKey
  next.model = typeof input.model === 'string' ? input.model.trim() : base.model
  next.voice = typeof input.voice === 'string' ? input.voice : base.voice
  next.speed =
    typeof input.speed === 'number' && Number.isFinite(input.speed)
      ? clamp(Math.round(input.speed * 10) / 10, 0.5, 2)
      : base.speed
  next.volume =
    typeof input.volume === 'number' && Number.isFinite(input.volume)
      ? clamp(Math.round(input.volume * 100) / 100, 0, 1)
      : base.volume
  return next
}

/** 把任意来源（磁盘 / IPC）的设置整理成合法值 */
export function normalizeSettings(raw: unknown): AppSettings {
  const input = (raw ?? {}) as Record<string, unknown>
  const text = (key: 'author' | 'studentId' | 'school' | 'department' | 'instructor' | 'email' | 'course' | 'defaultTemplateId' | 'updateFeedUrl'): string =>
    typeof input[key] === 'string' ? (input[key] as string) : ''
  const flag = (key: 'autoSave' | 'showRecentChats' | 'showStarters' | 'motion'): boolean =>
    typeof input[key] === 'boolean' ? (input[key] as boolean) : true

  return {
    author: text('author'),
    studentId: text('studentId'),
    school: text('school'),
    department: text('department'),
    instructor: text('instructor'),
    email: text('email'),
    course: text('course'),
    autoSave: flag('autoSave'),
    // 兼容 1.0 的旧设置：那时候没有 startView，落到对话页
    startView: input.startView === 'reports' || input.startView === 'tools' ? input.startView : 'chat',
    defaultTemplateId: text('defaultTemplateId') || DEFAULT_SETTINGS.defaultTemplateId,
    showRecentChats: flag('showRecentChats'),
    showStarters: flag('showStarters'),
    theme: pick(THEMES, input.theme, 'light'),
    accent: pick(ACCENTS, input.accent, 'classic'),
    zoom: typeof input.zoom === 'number' && ZOOMS.includes(input.zoom) ? input.zoom : 1,
    motion: flag('motion'),
    language: pick(LANGS, input.language, 'zh-CN'),
    updateChannel: input.updateChannel === 'beta' ? 'beta' : 'stable',
    updateFeedUrl: text('updateFeedUrl'),
    ai: sanitizeAi(input.ai),
    voice: sanitizeVoice(input.voice)
  }
}

export function getSettings(): AppSettings {
  return getState().settings
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  return mutate((state) => {
    // 先合并再校验：部分更新（例如只传 ai）也能保住其它字段
    const merged: Record<string, unknown> = { ...state.settings, ...patch }
    if (patch.ai) merged.ai = { ...state.settings.ai, ...patch.ai }
    if (patch.voice) merged.voice = { ...state.settings.voice, ...patch.voice }

    const next = normalizeSettings(merged)
    state.settings = next
    return next
  })
}

export function resetSettings(): AppSettings {
  return mutate((state) => {
    const next: AppSettings = {
      ...DEFAULT_SETTINGS,
      ai: { ...AI_DEFAULT_SETTINGS },
      voice: { ...VOICE_DEFAULT_SETTINGS }
    }
    state.settings = next
    return next
  })
}

/** AI 调用只读主进程里的这一份，渲染进程无法伪造 baseURL 去打别的接口 */
export function getAiSettings(): AiSettings {
  return getSettings().ai
}

export function getVoiceSettings(): VoiceSettings {
  return getSettings().voice
}
