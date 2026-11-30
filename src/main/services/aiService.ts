/**
 * AI 服务：对话（含流式）、连接测试、语音合成、更新检查。
 *
 * 全部在主进程完成，原因有三：
 *   1) API Key 不进入渲染进程，devtools 里看不到；
 *   2) 只有主进程能自由发网络请求，不被页面 CSP / CORS 限制；
 *   3) 换成别的协议（比如以后加 Anthropic）时，界面一行都不用改。
 *
 * 只实现 OpenAI 兼容的 /chat/completions、/audio/transcriptions，
 * 以及千问 CosyVoice 的 /services/audio/tts/SpeechSynthesizer：
 * DeepSeek、通义、Kimi、智谱、硅基流动、Ollama 都是这套对话协议。
 */

import { dialog } from 'electron'
import { app, nativeImage } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { AGENT_CAPABILITY_TEXT, AGENT_OUTPUT_TEXT } from '@shared/agent'
import { TEMPLATE_DRAFT_PROMPT, normalizeTemplateDraft } from '@shared/templateDraft'
import { MATLAB_REPAIR_PROMPT } from '@shared/matlab'
import type { AgentPlanInput, AgentPlanResult } from '@shared/agent'
import type {
  AiChatInput,
  AiChatMessage,
  AiSettings,
  TemplateDraftInput,
  TemplateDraftResult,
  AiTestResult,
  ImageReadResult,
  MatlabFixInput,
  MatlabFixResult,
  ReportReviseInput,
  ReportReviseResult,
  TranscribeResult,
  UpdateCheckResult,
  VoiceSettings,
  VoiceSynthResult
} from '@shared/types'
import {
  QWEN_ASR_PATH,
  QWEN_TTS_PATH,
  QWEN_VOICE_BASE_URL,
  VOICE_ASR_MODEL,
  VOICE_MODEL,
  findAiPreset,
  stripForSpeech,
  trimHistory
} from '@shared/ai'
import { EVT } from '@shared/channels'
import { getAiSettings, getSettings, getVoiceSettings } from './settingsService'
import { getDataFile } from '../store/paths'

/** 正在进行的请求：取消时按 requestId 找对应的 AbortController */
const active = new Map<string, AbortController>()

const MAX_TTS_CHARS = 1200

function endpoint(baseUrl: string, path: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(clean)) throw new Error('接口地址必须以 http:// 或 https:// 开头')
  return `${clean}${path}`
}

/** 不同服务商的错误体格式差别很大，取一段可读的文本就够 */
function summarizeError(status: number, body: string): string {
  let detail = body.trim()
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string } | string
      message?: string
    }
    const raw =
      typeof parsed.error === 'string'
        ? parsed.error
        : parsed.error?.message || parsed.message || ''
    if (raw) detail = raw
  } catch {
    /* 非 JSON 就用原文 */
  }
  detail = detail.replace(/\s+/g, ' ').slice(0, 180)

  if (status === 401 || status === 403) return `API Key 无效或没有权限（${status}）${detail ? `：${detail}` : ''}`
  if (status === 404) return `接口地址或模型名不对（404）${detail ? `：${detail}` : ''}`
  if (status === 429) return `请求太频繁或额度用尽（429）${detail ? `：${detail}` : ''}`
  if (status >= 500) return `服务商暂时不可用（${status}）${detail ? `：${detail}` : ''}`
  return detail || `请求失败（${status}）`
}

/** fetch 的报错只有一句 fetch failed，对用户没有信息量，这里按常见原因翻译 */
function friendlyError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()
  if (lower.includes('fetch failed') || lower.includes('econnrefused') || lower.includes('failed to fetch')) {
    return '连接不上接口地址：请检查地址拼写、网络代理，或本地服务（如 Ollama）是否已启动'
  }
  if (lower.includes('enotfound') || lower.includes('getaddrinfo')) {
    return '域名解析失败：请检查接口地址或网络'
  }
  if (lower.includes('certificate') || lower.includes('ssl') || lower.includes('tls')) {
    return '证书校验失败：如果用的是自建网关，请换用受信任的证书或 http 地址'
  }
  return raw
}

function authHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  // Ollama 之类本地服务不需要 key，但带上空 Bearer 会被个别网关拒绝，所以只在有 key 时加
  if (apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`
  return headers
}

/** 校验模型配置，返回整理后的副本（不读界面传来的 baseUrl，避免被伪造） */
function resolveAi(overrides?: Partial<AiSettings>): AiSettings {
  const stored = getAiSettings()
  const settings: AiSettings = overrides ? { ...stored, ...overrides } : stored
  if (!settings.baseUrl.trim()) throw new Error('还没有填接口地址')
  if (!settings.model.trim()) throw new Error('还没有选模型')
  const preset = findAiPreset(settings.providerId)
  if (!preset.local && !settings.apiKey.trim()) throw new Error('还没有填 API Key')
  return settings
}

/* ------------------------------- 对话（流式） ------------------------------- */

/** 逐行读 SSE：`data: {...}`，以 `data: [DONE]` 结束 */
async function readSse(
  body: ReadableStream<Uint8Array>,
  onDelta: (delta: string) => void
): Promise<{ text: string; finishReason: string; badLines: number }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let full = ''
  let done = false
  let finishReason = ''
  let badLines = 0

  const consume = (chunk: string): void => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')

      if (!line || line.startsWith(':')) continue
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') {
        done = true
        return
      }
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{
            delta?: { content?: unknown }
            message?: { content?: unknown }
            finish_reason?: string | null
          }>
        }
        const choice = parsed.choices?.[0]
        // finish_reason 是「有没有被额度截断」的唯一可靠信号
        if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
          finishReason = choice.finish_reason
        }
        const piece = choice?.delta?.content ?? choice?.message?.content
        if (typeof piece === 'string' && piece) {
          full += piece
          onDelta(piece)
        }
      } catch {
        // 心跳 / 非 JSON 行很常见，忽略；但如果一整段 data 都解析不了，
        // 说明流被切坏了（正文会缺字、看起来像乱码），交给上层重试
        badLines += 1
      }
    }
  }

  while (!done) {
    const { value, done: finished } = await reader.read()
    if (finished) break
    consume(decoder.decode(value, { stream: true }))
  }
  // 收尾：把停在半个多字节字符上的尾巴吐出来，否则最后一个汉字会变成 U+FFFD
  consume(decoder.decode())

  return { text: full, finishReason, badLines }
}

/**
 * 发起一次对话。
 * 立即返回（不 await 整个请求），文本通过 EVT.aiDelta 推、结束通过 EVT.aiDone 推；
 * 渲染层只关心「有没有新片段」和「结束没结束」，不必自己拼异步状态机。
 */
/**
 * 手机原图动辄 4000×3000、base64 冲到好几 MB，模型那头要么超时、要么干脆读不出东西。
 * 统一压到长边 1600 的 JPEG 再发：数据表上的字仍然清楚，体积掉一个数量级。
 * 用 Electron 自带的 nativeImage，不引第三方图像库。
 */
/**
 * 发图前压一下。
 *
 * 长边给到 2048 是权衡后的结果：手写表格里的 6.0、0.4455 这种数字，
 * 压到 1200 以下就开始粘成一团，模型会「读不全」；再大也不会更准，只更贵。
 * 质量 90 也是同理——JPEG 的老虎机效应在细笔画上最明显。
 */
function shrinkImage(dataUrl: string, maxSide = 2048): string {
  try {
    if (!dataUrl.startsWith('data:image/')) return dataUrl
    const image = nativeImage.createFromDataURL(dataUrl)
    if (image.isEmpty()) return dataUrl
    const { width, height } = image.getSize()
    const longest = Math.max(width, height)
    // 本来就不大：原样发，别为了省几十 KB 把字重采样糊了
    if (longest <= maxSide && dataUrl.length <= 1_600_000) return dataUrl
    const scale = Math.min(1, maxSide / longest)
    const resized = image.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: 'best'
    })
    return `data:image/jpeg;base64,${resized.toJPEG(90).toString('base64')}`
  } catch {
    // 压不动就发原图，别在这里把整条链路搞挂
    return dataUrl
  }
}

/** 只压图片分片，文字原样；返回新数组，不改调用方的对象 */
function shrinkImages(messages: AiChatMessage[]): AiChatMessage[] {
  return messages.map((message) => {
    if (typeof message.content === 'string') return message
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === 'image_url'
          ? { ...part, image_url: { url: shrinkImage(part.image_url.url) } }
          : part
      )
    }
  })
}

export function startChat(sender: WebContents, input: AiChatInput): { started: boolean } {
  const settings = resolveAi()
  const requestId = input.requestId
  if (!requestId) throw new Error('缺少请求 ID')

  // 同一个 id 重复发起：先掐掉旧的，避免两路片段交叉写入
  active.get(requestId)?.abort()

  const controller = new AbortController()
  active.set(requestId, controller)

  const historyBudget =
    settings.maxTokens > 0 ? Math.max(4000, settings.maxTokens * 4) : 16000
  const messages = shrinkImages(trimHistory(input.messages, historyBudget))
  if (messages.length === 0) throw new Error('没有可发送的内容')

  const startedAt = Date.now()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
    // 聊天经常要写出整段 MATLAB / Simulink 脚本，60 秒的默认值不够用；
    // 用户设得更大就依用户，设小了就抬到 2 分钟，避免「请求超时」把好回复吞掉
  }, Math.max(120000, settings.timeoutSec * 1000))

  const finish = (payload: { ok: boolean; text: string; error?: string }): void => {
    if (sender.isDestroyed()) return
    sender.send(EVT.aiDone, {
      requestId,
      ok: payload.ok,
      text: payload.text,
      model: settings.model,
      ms: Date.now() - startedAt,
      error: payload.error
    })
  }

  /**
   * 发一次请求。
   *
   * max_tokens 对「带思考」的模型来说是「思考 + 正文」的总额度：
   * 给 2048 时它常常把额度全用在推理上，正文一个字都没留下，
   * 渲染层看到的就是「模型没有返回内容」。所以这里给足，并在空回复时重试。
   */
  const requestOnce = async (
    maxTokens: number,
    reset = false
  ): Promise<{ text: string; finishReason: string; badLines: number }> => {
    // 重试前先让界面清空上一轮的半截文字，否则两遍内容会叠在一起
    if (reset && !sender.isDestroyed()) {
      sender.send(EVT.aiDelta, { requestId, delta: '', reset: true })
    }

    const response = await fetch(endpoint(settings.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: authHeaders(settings.apiKey),
      body: JSON.stringify({
        model: settings.model,
        messages,
        temperature: settings.temperature,
        // 0 表示不限额度：干脆不发这个字段，让服务端用它自己的上限
        ...(maxTokens > 0 ? { max_tokens: maxTokens } : {}),
        stream: settings.streaming
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(summarizeError(response.status, body))
    }

    const contentType = response.headers.get('content-type') ?? ''
    const isSse = contentType.includes('text/event-stream') && response.body !== null

    if (settings.streaming && isSse) {
      return readSse(response.body as ReadableStream<Uint8Array>, (delta) => {
        if (sender.isDestroyed()) return
        sender.send(EVT.aiDelta, { requestId, delta })
      })
    }

    // 非流式，或网关忽略了 stream 参数直接回了整包 JSON
    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown }; finish_reason?: string | null }>
    }
    const content = json.choices?.[0]?.message?.content
    const text = typeof content === 'string' ? content : ''
    if (text && settings.streaming && !sender.isDestroyed()) {
      sender.send(EVT.aiDelta, { requestId, delta: text })
    }
    return { text, finishReason: json.choices?.[0]?.finish_reason ?? '', badLines: 0 }
  }

  void (async () => {
    let full = ''
    try {
      // 第一档按用户设置（至少 4096，否则思考型模型基本写不出正文）；
      // 空回复时用更大额度再试一次，避免一次就把问题甩给用户。
      // 「不限」时先不带 max_tokens（让服务端用默认），万一被服务端默认值截断，
      // 再用一个显式额度重来一次——不然动作块会被切掉，看着像「只说不做」。
      // 8192 是 DeepSeek / 通义 / Kimi 这批模型都认的安全上限，再大反而会被 400。
      const budgets =
        settings.maxTokens > 0
          ? [Math.max(4096, settings.maxTokens), Math.max(12000, settings.maxTokens * 3)]
          : [0, 8192]
      let truncated = false
      for (let attempt = 0; attempt < budgets.length; attempt += 1) {
        const outcome = await requestOnce(budgets[attempt], attempt > 0)
        full = outcome.text
        truncated = outcome.finishReason === 'length'
        // 坏行多 / 出现替换字符，说明这一路流被切坏了：正文会缺字、看着像乱码，
        // 与其把坏结果留给用户，不如清空重来一次
        const broken = outcome.badLines > 2 || full.includes('\uFFFD')
        if (broken) {
          full = ''
          if (attempt + 1 < budgets.length) continue
          finish({
            ok: false,
            text: '',
            error: '这次回复在传输中损坏了（收到不完整的分片），再问一次通常就好；如果反复出现，把「流式输出」关掉试试。'
          })
          return
        }
        if (full.trim() !== '' && !truncated) break
      }

      if (full.trim() === '') {
        finish({
          ok: false,
          text: '',
          error:
            '模型只输出了思考过程，没有留下正文。到「设置 → 模型设置」把「最大输出」调大，或换一个非思考模型再试。'
        })
        return
      }

      // 重试过还被截断：说清楚，别让人以为模型「只说不做」
      const hint = truncated
        ? '\n\n---\n（这条回答被输出额度截断了，后面可能还有内容。到「设置 → 模型设置 → 最大输出」调大或选「不限」再问一次。）'
        : ''
      finish({ ok: true, text: full + hint })
    } catch (error) {
      const aborted = controller.signal.aborted
      const message = timedOut
        ? `请求超时（${settings.timeoutSec} 秒）`
        : aborted
          ? '已取消'
          : friendlyError(error)
      finish({ ok: false, text: full, error: message })
    } finally {
      clearTimeout(timer)
      active.delete(requestId)
    }
  })()

  return { started: true }
}

export function cancelChat(requestId: string): boolean {
  const controller = active.get(requestId)
  if (!controller) return false
  controller.abort()
  active.delete(requestId)
  return true
}

/* -------------------------------- 连接测试 -------------------------------- */

export async function testAi(overrides?: Partial<AiSettings>): Promise<AiTestResult> {
  const started = Date.now()
  try {
    const settings = resolveAi(overrides)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20000)

    try {
      const response = await fetch(endpoint(settings.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers: authHeaders(settings.apiKey),
        body: JSON.stringify({
          model: settings.model,
          messages: [{ role: 'user', content: '只回复两个字：正常' }],
          temperature: 0,
          max_tokens: 16,
          stream: false
        }),
        signal: controller.signal
      })

      if (!response.ok) {
        const body = await response.text().catch(() => '')
        return {
          ok: false,
          message: summarizeError(response.status, body),
          model: settings.model,
          ms: Date.now() - started
        }
      }

      const json = (await response.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>
        model?: string
      }
      const content = json.choices?.[0]?.message?.content
      const sample = typeof content === 'string' ? content.trim().slice(0, 40) : ''

      return {
        ok: true,
        message: '连接正常',
        model: json.model ?? settings.model,
        ms: Date.now() - started,
        sample
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    return {
      ok: false,
      message: friendlyError(error),
      model: overrides?.model ?? '',
      ms: Date.now() - started
    }
  }
}

/* -------------------------------- 语音合成 -------------------------------- */

/**
/**
 * 千问语音合成（非实时）。
 *
 * 协议不是 OpenAI 那套 /audio/speech，所以单独写：
 *   POST {baseUrl}/services/audio/tts/SpeechSynthesizer
 *   body = { model, input: { text, voice, format, sample_rate, volume, rate } }
 * 返回有两种形态：一部分网关直接给音频流，官方 DashScope 给一个 OSS 链接，两种都认。
 *
 * 地址与模型都写死（见 shared/ai.ts）：用户只要填 API Key 与复刻出来的 voice id。
 * 地址填错、模型和音色对不上，是最常见的「语音用不了」。
 */
export async function synthesizeVoice(
  text: string,
  overrides?: Partial<VoiceSettings>
): Promise<VoiceSynthResult> {
  const settings: VoiceSettings = { ...getVoiceSettings(), ...overrides }
  const started = Date.now()

  const apiKey = settings.apiKey.trim()
  const voiceId = settings.voice.trim()
  if (!apiKey) throw new Error('还没有填千问 API Key：设置 → 语音朗读，粘贴百炼的 Key 即可')
  if (!voiceId) {
    throw new Error('还没有填音色 ID：在百炼控制台复刻音色后，把那一串 voice id 粘进来（不是音色名字）')
  }

  const input = stripForSpeech(text, MAX_TTS_CHARS)
  if (!input) throw new Error('这段内容没有可朗读的文字')

  const url = `${QWEN_VOICE_BASE_URL}${QWEN_TTS_PATH}`
  const language = getSettings().language
  const hint = language === 'en-US' ? 'en' : language === 'ja-JP' ? 'ja' : language === 'ru-RU' ? 'ru' : 'zh'

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 60000)

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: authHeaders(apiKey),
      body: JSON.stringify({
        model: VOICE_MODEL,
        input: {
          text: input,
          voice: voiceId,
          format: 'mp3',
          sample_rate: 24000,
          volume: Math.round(Math.min(1, Math.max(0, settings.volume)) * 100),
          rate: Math.min(2, Math.max(0.5, settings.speed)),
          language_hints: [hint]
        }
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(summarizeError(response.status, body))
    }

    const mime = response.headers.get('content-type') ?? ''
    let buffer: Buffer
    if (!mime.includes('json')) {
      buffer = Buffer.from(await response.arrayBuffer())
    } else {
      const json = (await response.json()) as {
        output?: { audio?: { data?: string; url?: string } }
        message?: string
      }
      const audio = json.output?.audio
      if (audio?.data) {
        buffer = Buffer.from(audio.data, 'base64')
      } else if (audio?.url) {
        // 官方返回的是有时效的 OSS 链接，主进程顺手下载成 Buffer 再交给界面
        const file = await fetch(audio.url, { signal: controller.signal })
        if (!file.ok) throw new Error(`音频下载失败（${file.status}）`)
        buffer = Buffer.from(await file.arrayBuffer())
      } else {
        throw new Error(
          json.message || '接口没有返回音频：音色 ID 与模型对不上（音色要填 xxx-bailian-xxxx 这一串）'
        )
      }
    }

    if (buffer.length === 0) throw new Error('服务商返回了空音频')
    if (buffer.length > 24 * 1024 * 1024) throw new Error('音频过大，请缩短朗读内容')

    return {
      audioUrl: `data:audio/mpeg;base64,${buffer.toString('base64')}`,
      mime: 'audio/mpeg',
      bytes: buffer.length,
      ms: Date.now() - started
    }
  } catch (error) {
    if (controller.signal.aborted) throw new Error('语音合成超时，检查一下网络')
    throw new Error(friendlyError(error))
  } finally {
    clearTimeout(timer)
  }
}

/* ------------------------------ 语音识别（ASR） ------------------------------ */

/**
 * 把 data URL（base64）拆成 Buffer + mime。
 * 注意 mime 里可能带参数：MediaRecorder 给的是 data:audio/webm;codecs=opus;base64,...
 * 所以分隔符要认最后一个 ;base64, 而不是第一个分号。
 */
function parseDataUrl(dataUrl: string): { buffer: Buffer; mime: string } {
  const match = /^data:([^,]+?);base64,(.*)$/s.exec(dataUrl.trim())
  if (!match) throw new Error('录音数据格式不对')
  return { buffer: Buffer.from(match[2], 'base64'), mime: match[1] }
}

/**
 * 说话转文字。
 *
 * DashScope 没有 OpenAI 那套 /audio/transcriptions（实测 404），识别走多模态生成：
 *   POST {baseUrl}/services/aigc/multimodal-generation/generation
 *   body = { model: 'qwen3-asr-flash', input: { messages: [{ role: 'user', content: [{ audio: '<data url>' }] }] } }
 *   → { output: { choices: [{ message: { content: [{ text }] } }] } }
 *
 * 钥匙：语音识别里单独填的优先，否则沿用语音朗读那把（同一把百炼 Key 就够）。
 */
export async function transcribe(dataUrl: string, mimeOverride?: string): Promise<TranscribeResult> {
  const ai = getAiSettings()
  const voice = getVoiceSettings()
  const started = Date.now()

  const apiKey = (ai.asrApiKey.trim() || voice.apiKey.trim()).trim()
  if (!apiKey) {
    throw new Error('还没有填千问 API Key：设置 → 语音朗读，识别与朗读共用一把钥匙')
  }

  const { buffer, mime } = parseDataUrl(dataUrl)
  if (buffer.length === 0) throw new Error('没有录到声音')
  if (buffer.length > 12 * 1024 * 1024) throw new Error('录音太长，请分段说')

  const type = (mimeOverride || mime || 'audio/webm').split(';')[0]
  const language = getSettings().language
  const hint = language === 'en-US' ? 'en' : 'zh'

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90000)
  try {
    const response = await fetch(`${QWEN_VOICE_BASE_URL}${QWEN_ASR_PATH}`, {
      method: 'POST',
      headers: authHeaders(apiKey),
      body: JSON.stringify({
        model: VOICE_ASR_MODEL,
        input: {
          messages: [
            {
              role: 'user',
              content: [{ audio: `data:${type};base64,${buffer.toString('base64')}` }]
            }
          ]
        },
        parameters: { asr_options: { language: hint } }
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(summarizeError(response.status, body))
    }

    const json = (await response.json()) as {
      output?: { choices?: Array<{ message?: { content?: Array<{ text?: string }> } }> }
    }
    const content = json.output?.choices?.[0]?.message?.content ?? []
    const text = content
      .map((item) => item.text ?? '')
      .join(' ')
      .trim()
    if (!text) throw new Error('没有听清，靠近麦克风、放慢一点再试一次')
    return { text, ms: Date.now() - started, model: VOICE_ASR_MODEL }
  } catch (error) {
    if (controller.signal.aborted) throw new Error('语音识别超时，检查一下网络')
    throw new Error(friendlyError(error))
  } finally {
    clearTimeout(timer)
  }
}


/* --------------------------- 报告智能体：生成计划 --------------------------- */

/**
 * 让模型把「一句话要求」编成一份可执行计划（模板 + 段落文字 + 计算 DAG）。
 *
 * 刻意只返回原始 JSON 文本：校验逻辑在 shared/agent.ts 里，
 * 主进程不重复实现一遍，也方便以后换协议（Anthropic tools）。
 *
 * 关于 max_tokens：带思考的模型会把推理也算进这个额度，
 * 额度给小了会出现「推理写满、正文为空」——所以这里给足，
 * 并且一旦发现正文空/JSON 不完整，自动带着更大额度重试一次。
 */
const PLAN_TOKEN_BUDGETS = [12000, 24000]

export async function planReport(input: AgentPlanInput): Promise<AgentPlanResult> {
  const settings = resolveAi()
  const started = Date.now()

  // 段落带编号给模型：写报告时用 index 定位，比让它按「类型」猜可靠得多
  const templateLines = input.templates
    .map((tpl) => {
      const filled = new Set(tpl.filled ?? [])
      const pending = new Set(tpl.pending ?? [])
      const sections = tpl.sections
        .map((title, index) => {
          const marks = [
            filled.has(index) ? '（已有内容，勿重写）' : '',
            pending.has(index) ? '（题目已抄好，缺答案：只给答案，别复述题目）' : ''
          ].join('')
          return `${index}=${title}${marks}`
        })
        .join('｜')
      return `- id: ${tpl.id}｜${tpl.name}｜${tpl.description}｜段落（编号=标题）：${sections}`
    })
    .join('\n')

  const system = [
    '你是实验报告智能体，负责把用户的要求编排成一份可执行计划。',
    AGENT_CAPABILITY_TEXT,
    AGENT_OUTPUT_TEXT
  ].join('\n\n')

  const userParts = [`用户要求：${input.request.trim()}`, `可用模板：\n${templateLines}`]
  if (input.context?.trim()) {
    userParts.push(
      `对话上文（按时间先后，最后一行是用户这句话；据此判断他说的实验是哪一个，主题以这里为准）：\n${input.context.trim().slice(0, 4000)}`
    )
  }
  if (input.material?.trim()) {
    // 一摞报告纸的逐页转写经常上万字，8000 会在表格中间被截断，
    // 模型只能看到半张表——「数据是空的」多一半是这么来的
    userParts.push(
      `参考材料（图片逐页转写 / 题目 / 已录入的数据，按原文照抄即可）：\n${input.material.trim().slice(0, 24000)}`
    )
  }

  let retryReason = ''

  for (const budget of PLAN_TOKEN_BUDGETS) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(90000, settings.timeoutSec * 1000))
    try {
      const response = await fetch(endpoint(settings.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers: authHeaders(settings.apiKey),
        body: JSON.stringify({
          model: settings.model,
          temperature: 0.2,
          // 计划是 JSON：一旦截断就整份解析失败，所以不能赌服务端的默认额度。
          // 「不限」时必须真的按 budget 给（早先这里写死 8192，导致两次重试额度一样、
          // 带思考的模型把额度全花在推理上，连续两条「思考把输出额度用完了」）。
          ...(settings.maxTokens > 0
            ? { max_tokens: Math.min(32000, Math.max(budget, settings.maxTokens * 2)) }
            : { max_tokens: Math.min(32000, budget) }),
          stream: false,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: userParts.join('\n\n') }
          ]
        }),
        signal: controller.signal
      })

      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new Error(summarizeError(response.status, body))
      }
      const json = (await response.json()) as {
        choices?: Array<{ finish_reason?: string; message?: { content?: unknown } }>
      }
      const choice = json.choices?.[0]
      const rawContent = choice?.message?.content
      const text =
        typeof rawContent === 'string'
          ? rawContent
          : Array.isArray(rawContent)
            ? rawContent
                .map((part) =>
                  part && typeof part === 'object' && 'text' in part
                    ? String((part as { text?: string }).text ?? '')
                    : ''
                )
                .join('')
            : ''
      const clean = text.replace(/^```(?:json)?\n?|```$/g, '').trim()

      if (!clean) {
        retryReason =
          choice?.finish_reason === 'length'
            ? '模型的思考把输出额度用完了，正文没写出来'
            : '模型没有给出计划'
        continue
      }

      // 截断的 JSON 一定解析失败，早点重试，别把它当计划往下传
      try {
        JSON.parse(clean)
      } catch {
        retryReason = '模型返回的 JSON 不完整（可能被截断）'
        continue
      }

      return { raw: clean, model: settings.model, ms: Date.now() - started }
    } catch (error) {
      if (controller.signal.aborted) throw new Error('生成计划超时，稍后再试')
      // 网络/鉴权/限流这类错误重试也没用，直接抛
      throw new Error(friendlyError(error))
    } finally {
      clearTimeout(timer)
    }
  }

  throw new Error(`${retryReason || '模型没有给出计划'}，换个说法或换更强的模型再试一次`)
}

/* ------------------------------ 图片转文字（拍照录入） ------------------------------ */

const IMAGE_PROMPT = `把这张图片里的实验数据整理成纯文本表格，要求：
- 第一行是列名，量纲写进列名（如 电压/V、电流/mA）；列名照图片原样，不要自己编；
- 从第二行起一行一条记录，列之间用英文逗号分隔，列数必须和列名一致；
- 数字只写数值本身，不要带单位、不要写「约」「±」；手写体按最接近的数字读，读不清的格子留空；
- 图片里有多个表时，按出现顺序各输出一个表，表之间空一行，每个表都自带列名；
- 只输出表格文本，不要解释、不要 Markdown 代码块、不要表格线；
- 图片里根本没有表格（比如只有一段文字或一个公式）时，按「一行一条」输出你能读到的关键信息。`

/**
 * 图片转表格文本。
 * 走模型的 chat/completions（多模态），要求它只回纯文本，
 * 结果直接喂给数据记录库的解析管线。
 */
export async function readImageData(dataUrl: string, prompt?: string): Promise<ImageReadResult> {
  const settings = resolveAi()
  const started = Date.now()

  const extract = (json: unknown): string => {
    const raw = (json as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]
      ?.message?.content
    const text =
      typeof raw === 'string'
        ? raw
        : Array.isArray(raw)
          ? raw
              .map((part) =>
                part && typeof part === 'object' && 'text' in part
                  ? String((part as { text?: string }).text ?? '')
                  : ''
              )
              .join('')
          : ''
    return text.replace(/^```[a-z]*\n?|```$/g, '').trim()
  }

  // 一页手写数据可能有几十行；带思考的模型还要额外留推理额度，从小往大试两次。
  // 「不限」时也给 8192：识别是短任务，赌服务端默认值（常见 4096）反而容易读空
  const budgets = settings.maxTokens > 0 ? [Math.max(8000, settings.maxTokens), 16000] : [8192]
  let empty = true

  for (const budget of budgets) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(30000, settings.timeoutSec * 1000))
    try {
      const response = await fetch(endpoint(settings.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers: authHeaders(settings.apiKey),
        body: JSON.stringify({
          model: settings.model,
          temperature: 0.1,
          stream: false,
          ...(budget > 0 ? { max_tokens: budget } : {}),
          messages: [
            { role: 'system', content: '你是实验数据录入助手，只输出可解析的纯文本。' },
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt?.trim() || IMAGE_PROMPT },
                { type: 'image_url', image_url: { url: shrinkImage(dataUrl) } }
              ]
            }
          ]
        }),
        signal: controller.signal
      })

      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new Error(summarizeError(response.status, body))
      }

      const clean = extract(await response.json())
      if (clean) return { text: clean, model: settings.model, ms: Date.now() - started }
      empty = true
    } catch (error) {
      if (controller.signal.aborted) throw new Error('识别超时')
      throw new Error(friendlyError(error))
    } finally {
      clearTimeout(timer)
    }
  }

  if (empty) {
    throw new Error(
      `模型「${settings.model}」没从这张图里读出内容。通常是两种原因：照片太糊 / 光线太暗 / 拍歪了，` +
        '或者这个模型本身不接受图片输入。可以换一张更清楚的照片重试，' +
        '也可以到「设置 → 模型设置」换成支持视觉的模型（如 qwen-vl-max、gpt-4o、gemini-2.0-flash），' +
        '或者直接把数字贴进来。'
    )
  }
  throw new Error('这张图没读出数据，换一张更清晰的照片试试')
}

/* --------------------------- 多页逐页完整转写 --------------------------- */

/**
 * 「把这摞照片一次读完」的提示词。
 *
 * 和上面只抽表格的 IMAGE_PROMPT 是两回事：实验报告的照片上，
 * 段落、填空、手写数字、思考题混在一页里，只抽表格会把七成信息扔掉，
 * 模型拿着残缺材料只能瞎猜（「表格是空的」就是这么来的）。
 * 这里要求逐页、逐栏、逐格照抄，最后还要报一次核对数，漏页一眼能看出来。
 */
export const PAGES_PROMPT = `你要把这些照片里的内容**逐页完整转成文字**。照片通常是同一份实验报告的多页（可能 2~8 张），
也可能是一份报告 + 几张数据表。必须一页不漏、一格不漏地转写，不要总结、不要补全、不要分析、不要建议。

输出纯文本，按下面的格式，一页一段（不要 Markdown 代码块）：

## 第 1 页
标题：照抄页面上的实验名或表名；没有就写「（无标题）」
正文：这一页的所有文字，**不含思考题**（思考题单独写在下面那一行），
按从上到下、从左到右的顺序**原样照抄**。
—— 分栏标题（如「一、实验目的」「二、实验设备和仪器」）单独成行，保留原标题与序号；
—— 手写内容也要抄；字迹不清的字用「□」占位，不要因为认不出就把整行跳过；
—— 这一栏是空的就写「（空白）」。
表格：第 1 张表「表名」——表头（含单位）｜第 1 行：值 ｜ 第 2 行：值 ……
—— 每一行单独写一条，格与格之间用「 | 」分隔；
—— 空着的格子写「空」，不要用 0 顶替；手写数字逐格读，不要四舍五入、不要改成科学计数法；
—— 图片里没有表格就不写这行。
思考题：这一页上所有「思考题 / 讨论题 / 问答题」的题目和图上已经写好的答案，**只在这里抄一遍**；
没作答的写「（未作答）」；这一页没有思考题就不写这行。

## 第 2 页
…（每张图都要有自己的一段，哪怕只有几行字，也要写「（几乎空白）」）

## 核对
第 1 页：X 个栏目、Y 张表（Z 行数据）
第 2 页：…
合计：N 页、M 张表、K 行数据

硬性要求：
1. 图片张数 = 输出的页数，一张都不能漏；先数清有几张图，再逐张转写。
2. 数值只照抄，不心算、不汇总、不平均、不补空格。
3. 看不清写「□」，不要用「合理猜测」填答案；但**不要**因为有一处看不清就放弃整页。
4. 只输出转写结果，不要任何解释、评价或「建议补充」的话。`

/** 一次请求最多塞几张图：再多分辨率会被压得太狠，宁可分两批 */
const PAGES_PER_CALL = 6

/**
 * 多页图片 → 完整文字。
 *
 * 一次请求带上这一批的所有图片：模型能同时看到前后页，
 * 表头在上一页、数据在下一页这种也能对上（逐张读就会各说各话）。
 * 超过 6 张才分批，批次之间用「第 N 批」隔开，方便对照。
 */
export async function readImages(
  dataUrls: string[],
  prompt?: string
): Promise<ImageReadResult> {
  const settings = resolveAi()
  const started = Date.now()
  const list = (dataUrls ?? []).filter((item) => typeof item === 'string' && item.startsWith('data:image/'))
  if (list.length === 0) throw new Error('没有拿到图片')
  if (!settings.apiKey && !/localhost|127\.0\.0\.1/.test(settings.baseUrl)) {
    throw new Error('还没有填 API Key（设置 → 模型设置）')
  }

  const textParts: string[] = []
  let pagesRead = 0
  for (let offset = 0; offset < list.length; offset += PAGES_PER_CALL) {
    const chunk = list.slice(offset, offset + PAGES_PER_CALL)
    const controller = new AbortController()
    const timer = setTimeout(
      () => controller.abort(),
      Math.max(180000, settings.timeoutSec * 1000)
    )
    try {
      const response = await fetch(endpoint(settings.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers: authHeaders(settings.apiKey),
        body: JSON.stringify({
          model: settings.model,
          // 转写要的是忠实，不是发挥
          temperature: 0.1,
          stream: false,
          max_tokens: settings.maxTokens > 0 ? Math.min(32000, Math.max(8000, settings.maxTokens * 2)) : 16000,
          messages: [
            {
              role: 'system',
              content: '你是实验报告的转写助手，只逐页照抄，不解释、不总结、不补全。'
            },
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text:
                    `${prompt?.trim() || PAGES_PROMPT}\n\n` +
                    `这一批共 ${chunk.length} 张图片（全部图片共 ${list.length} 张）。请按图片顺序从第 1 张开始转写。`
                },
                ...chunk.map((url) => ({ type: 'image_url', image_url: { url: shrinkImage(url, 2048) } }))
              ]
            }
          ]
        }),
        signal: controller.signal
      })

      if (!response.ok) {
        const body = await response.text().catch(() => '')
        throw new Error(summarizeError(response.status, body))
      }

      const json = (await response.json()) as {
        choices?: Array<{ message?: { content?: unknown } }>
      }
      const raw = json.choices?.[0]?.message?.content
      const text =
        typeof raw === 'string'
          ? raw
          : Array.isArray(raw)
            ? raw
                .map((part) =>
                  part && typeof part === 'object' && 'text' in part
                    ? String((part as { text?: string }).text ?? '')
                    : ''
                )
                .join('')
            : ''
      const clean = text.trim()
      if (!clean) {
        throw new Error(
          `模型「${settings.model}」没从这一批 ${chunk.length} 张图里读出内容。` +
            '多半是照片太糊、太暗或拍歪了；也可以到「设置 → 模型设置」换成支持视觉的模型。'
        )
      }
      if (list.length > PAGES_PER_CALL) {
        textParts.push(`（第 ${offset + 1}–${offset + chunk.length} 张）\n${clean}`)
      } else {
        textParts.push(clean)
      }
      // 「这一批读出了几页」是最好的漏读信号：6 张图只回来 4 页，界面能立刻提醒
      const seen = new Set<number>()
      const re = /^\s*#{0,3}\s*第\s*(\d+)\s*页/gm
      let hit: RegExpExecArray | null
      while ((hit = re.exec(clean)) !== null) seen.add(Number(hit[1]))
      pagesRead += Math.max(seen.size, 0)
    } catch (error) {
      if (controller.signal.aborted) throw new Error('读图超时，图片多的时候会慢一些，稍后再试')
      throw new Error(friendlyError(error))
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    text: textParts.join('\n\n'),
    model: settings.model,
    ms: Date.now() - started,
    pages: pagesRead
  }
}

/* ------------------------------ 模板识别 ------------------------------ */

/**
 * 把图片 / 文字里的「报告模板」抽成结构（段落清单 + 空表格列）。
 *
 * 只走一次请求、不做重试：识别是一次性的动作，失败让用户点「重试」更直接；
 * 但 JSON 解析会做两级容错（去掉代码块、修掉尾逗号），模型偶尔会带 ```json。
 */
export async function draftTemplate(input: TemplateDraftInput): Promise<TemplateDraftResult> {
  const settings = resolveAi()
  if (!settings.apiKey && !/localhost|127\.0\.0\.1/.test(settings.baseUrl)) {
    return { ok: false, raw: '', error: '还没有配置模型（设置 → 模型设置）' }
  }

  const images = (input.images ?? []).filter((item) => typeof item === 'string')
  const text = (input.text ?? '').trim()
  if (images.length === 0 && !text) {
    return { ok: false, raw: '', error: '没有拿到图片或文本' }
  }

  const hint = text
    ? `\n\n参考材料（可能是题目、模板说明、或刚才逐页转写下来的报告全文，按原文照抄）：\n${text.slice(0, 20000)}`
    : ''
  const parts: Array<Record<string, unknown>> = [
    { type: 'text', text: `${TEMPLATE_DRAFT_PROMPT}${hint}` }
  ]
  for (const image of images.slice(0, 6)) {
    parts.push({ type: 'image_url', image_url: { url: shrinkImage(image) } })
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(90000, settings.timeoutSec * 1000))
  try {
    const response = await fetch(endpoint(settings.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: authHeaders(settings.apiKey),
      body: JSON.stringify({
        model: settings.model,
        temperature: 0.1,
        stream: false,
        // 识别是短任务，但思考型模型要留推理额度
        max_tokens: settings.maxTokens > 0 ? Math.min(32000, Math.max(4000, settings.maxTokens * 2)) : 8192,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: '你是实验报告模板识别助手，只输出 JSON。' },
          { role: 'user', content: parts }
        ]
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      const body = await response.text().catch(() => '')
      return { ok: false, raw: body.slice(0, 400), error: summarizeError(response.status, body) }
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>
    }
    const raw = typeof json.choices?.[0]?.message?.content === 'string'
      ? (json.choices[0].message.content as string)
      : ''
    const clean = raw.replace(/^```(?:json)?\n?/i, '').replace(/```$/g, '').trim()

    let parsed: unknown = null
    try {
      parsed = JSON.parse(clean)
    } catch {
      try {
        parsed = JSON.parse(clean.replace(/,\s*([}\]])/g, '$1'))
      } catch {
        parsed = null
      }
    }

    const draft = normalizeTemplateDraft(parsed)
    if (!draft) {
      return {
        ok: false,
        raw: clean.slice(0, 800),
        error: '模型没给出可用的模板结构（可能图里没有表格/段落标题）'
      }
    }
    return { ok: true, draft, raw: clean.slice(0, 800) }
  } catch (error) {
    if (controller.signal.aborted) return { ok: false, raw: '', error: '识别超时' }
    return { ok: false, raw: '', error: friendlyError(error) }
  } finally {
    clearTimeout(timer)
  }
}

/* ------------------------------ 报告按意见修订 ------------------------------ */

const REVISE_PROMPT = `你在按用户的修改意见改一份实验报告。只输出一个 JSON 对象，不要解释、不要 Markdown 代码块：
{"sections":[{"index":0,"content":"这一段的完整正文"}],"note":"一句话说明改了什么"}

规则：
1. 只输出**真正需要改**的段落；不用改的段落不要出现在 sections 里。
2. content 是这一段的**改完之后的完整正文**（不是差异片段），原文里正确的内容要保留，不要越改越少。
3. 保留原有的轻量标记：$公式$、![图注](lab-asset://…) 这类图片标记原样保留在原来的位置，不要删也不要挪。
4. 不新增段落、不改段落顺序、不改段落标题——段落编号就是落位依据，index 必须来自下面的清单。
5. 用户要求在某个段落补内容时，只补这一段；要数字但没有给数据时写「待测」，不要编造测量值。
6. 「（空白）」「（未作答）」「□」是转写残留的占位符，改稿时一并清掉：该段缺什么就按本实验补写什么，
   思考题没作答就补上「答：…」，绝不能让这几个字继续留在报告里。
7. note 不超过 40 字，直接说改了什么（如「把仪器清单移回实验设备段落」）。`

/**
 * 「审核不通过 → 按意见改一遍」。
 *
 * 只把段落编号 + 正文 + 意见发过去，回来的也只有编号 + 新正文：
 * 这样模型动不了段落结构，也没法把内容挪到别的段落去。
 */
export async function reviseReport(input: ReportReviseInput): Promise<ReportReviseResult> {
  const settings = resolveAi()
  if (!settings.apiKey && !/localhost|127\.0\.0\.1/.test(settings.baseUrl)) {
    return { ok: false, error: '还没有配置模型（设置 → 模型设置）' }
  }
  const sections = (input.sections ?? []).slice(0, 40)
  if (sections.length === 0) return { ok: false, error: '这份报告没有可修改的段落' }
  const comment = (input.comment ?? '').trim()
  if (!comment) return { ok: false, error: '请先写下要改什么' }

  const doc = sections
    .map((section, index) => {
      const body = section.content.trim()
      return `【${index}】${section.title}\n${body || '（空）'}`
    })
    .join('\n\n')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(90000, settings.timeoutSec * 1000))
  try {
    const response = await fetch(endpoint(settings.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: authHeaders(settings.apiKey),
      body: JSON.stringify({
        model: settings.model,
        temperature: 0.3,
        stream: false,
        max_tokens: settings.maxTokens > 0 ? Math.min(32000, Math.max(8000, settings.maxTokens * 2)) : 16000,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: REVISE_PROMPT },
          {
            role: 'user',
            content: `报告标题：${input.title || '未命名实验报告'}\n\n段落清单：\n${doc}\n\n用户的修改意见：\n${comment.slice(0, 2000)}`
          }
        ]
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      const body = await response.text().catch(() => '')
      return { ok: false, error: summarizeError(response.status, body) }
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>
    }
    const raw = typeof json.choices?.[0]?.message?.content === 'string'
      ? (json.choices[0].message.content as string)
      : ''
    const clean = raw.replace(/^```(?:json)?\n?/i, '').replace(/```$/g, '').trim()

    let parsed: unknown = null
    try {
      parsed = JSON.parse(clean)
    } catch {
      try {
        parsed = JSON.parse(clean.replace(/,\s*([}\]])/g, '$1'))
      } catch {
        parsed = null
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: '模型没给出可用的修改结果，换个说法再试一次' }
    }

    const source = parsed as { sections?: unknown; note?: unknown }
    const changed: Array<{ index: number; content: string }> = []
    for (const item of Array.isArray(source.sections) ? source.sections : []) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      const index = Number.parseInt(String(row.index ?? ''), 10)
      const content = typeof row.content === 'string' ? row.content.trim() : ''
      // 越界编号直接丢：宁可少改一段，也不要把内容写错段
      if (!Number.isFinite(index) || index < 0 || index >= sections.length) continue
      if (!content) continue
      if (content === sections[index].content.trim()) continue
      changed.push({ index, content })
    }
    if (changed.length === 0) {
      return { ok: false, error: '模型认为不需要改动，或者改动没落到位——把意见写具体一点再试' }
    }
    return {
      ok: true,
      sections: changed,
      note: typeof source.note === 'string' ? source.note.trim().slice(0, 80) : undefined
    }
  } catch (error) {
    if (controller.signal.aborted) return { ok: false, error: '改稿超时，稍后再试' }
    return { ok: false, error: friendlyError(error) }
  } finally {
    clearTimeout(timer)
  }
}

/* -------------------------------- 更新检查 -------------------------------- */

function compareVersion(a: string, b: string): number {
  const parse = (value: string): number[] =>
    value
      .replace(/^v/i, '')
      .split(/[.+-]/)
      .map((part) => Number.parseInt(part, 10))
      .map((part) => (Number.isFinite(part) ? part : 0))
  const left = parse(a)
  const right = parse(b)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

/**
 * 检查更新。
 * 没有服务器也能用：只在用户填了更新源时发请求，源返回
 * `{ "version": "1.1.0", "url": "https://…" }` 即可；留空就只报本地版本。
 */
export async function checkUpdate(feedOverride?: string): Promise<UpdateCheckResult> {
  const started = Date.now()
  const current = app.getVersion()
  // 界面可能刚改完还没落盘，允许把输入框里的值带过来
  const feed = (feedOverride ?? getSettings().updateFeedUrl).trim()

  if (!feed) {
    return {
      ok: true,
      message: '未配置更新源',
      version: current,
      ms: Date.now() - started
    }
  }

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10000)
    try {
      const response = await fetch(feed, {
        headers: { Accept: 'application/json' },
        signal: controller.signal
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const json = (await response.json()) as { version?: unknown; url?: unknown }
      const latest = typeof json.version === 'string' ? json.version : ''
      if (!latest) throw new Error('更新源没有返回 version 字段')

      const newer = compareVersion(latest, current) > 0
      return {
        ok: true,
        message: newer ? '发现新版本' : '已是最新版本',
        version: current,
        latest,
        url: typeof json.url === 'string' ? json.url : undefined,
        ms: Date.now() - started
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
      version: current,
      ms: Date.now() - started
    }
  }
}

/* -------------------------------- 数据备份 -------------------------------- */

/** 把 app-data.json 原样导出：恢复时直接覆盖同目录文件即可，够用且不引入迁移逻辑 */
export async function exportBackup(): Promise<{ canceled: boolean; path?: string }> {
  const stamp = new Date().toISOString().slice(0, 10)
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: '导出 EaseLab 备份',
    defaultPath: join(app.getPath('documents'), `EaseLab-备份-${stamp}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (canceled || !filePath) return { canceled: true }

  const raw = await readFile(getDataFile(), 'utf-8')
  await writeFile(filePath, raw, 'utf-8')
  return { canceled: false, path: filePath }
}


/* --------------------------- MATLAB 脚本自修复 --------------------------- */

/**
 * 脚本跑挂了：把「脚本 + 报错 + 目的」交回模型改一遍。
 *
 * 刻意不带整段对话和图片：修错只需要这三样，带多了反而容易把实验主题改掉，
 * 也省 token。返回的 code 直接拿去重跑，渲染层的对话工具只重试一次。
 */
export async function fixMatlabScript(input: MatlabFixInput): Promise<MatlabFixResult> {
  const settings = resolveAi()
  const code = typeof input.code === 'string' ? input.code.trim() : ''
  if (!code) return { ok: false, code: '', error: '没有可修的脚本' }

  const userParts = [`脚本：\n\`\`\`matlab\n${code.slice(0, 20000)}\n\`\`\``]
  if (input.error?.trim()) userParts.push(`报错：\n${input.error.trim().slice(0, 4000)}`)
  if (input.stdout?.trim()) userParts.push(`运行输出（末尾）：\n${input.stdout.trim().slice(-2000)}`)
  if (input.goal?.trim()) userParts.push(`用户的原始要求：\n${input.goal.trim().slice(0, 800)}`)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(90000, settings.timeoutSec * 1000))
  try {
    const response = await fetch(endpoint(settings.baseUrl, '/chat/completions'), {
      method: 'POST',
      headers: authHeaders(settings.apiKey),
      body: JSON.stringify({
        model: settings.model,
        temperature: 0.1,
        stream: false,
        max_tokens: settings.maxTokens > 0 ? Math.min(32000, Math.max(6000, settings.maxTokens * 2)) : 12000,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: MATLAB_REPAIR_PROMPT },
          { role: 'user', content: userParts.join('\n\n') }
        ]
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      const body = await response.text().catch(() => '')
      return { ok: false, code: '', error: summarizeError(response.status, body) }
    }

    const json = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>
    }
    const raw =
      typeof json.choices?.[0]?.message?.content === 'string'
        ? (json.choices[0].message.content as string)
        : ''
    const clean = raw.replace(/^```(?:json)?\n?/i, '').replace(/```$/g, '').trim()

    let parsed: { code?: unknown; note?: unknown } | null = null
    try {
      parsed = JSON.parse(clean) as { code?: unknown; note?: unknown }
    } catch {
      parsed = null
    }
    const fixed = typeof parsed?.code === 'string' ? parsed.code.trim() : ''
    if (!fixed) return { ok: false, code: '', error: '模型没有给出改好的脚本' }
    // 防止模型「修」成一段废话：至少得像脚本，而且不是在重复原文
    if (fixed.length < 20 || fixed === code) {
      return { ok: false, code: '', error: '模型没有真正改动脚本' }
    }
    return {
      ok: true,
      code: fixed,
      note: typeof parsed?.note === 'string' ? parsed.note.slice(0, 120) : undefined
    }
  } catch (error) {
    if (controller.signal.aborted) return { ok: false, code: '', error: '修错请求超时' }
    return { ok: false, code: '', error: friendlyError(error) }
  } finally {
    clearTimeout(timer)
  }
}
