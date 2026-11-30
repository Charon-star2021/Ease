/**
 * 模型接入的共享层：服务商预设、默认参数、系统提示词与回复解析。
 *
 * 为什么统一走 OpenAI 兼容协议：
 *   DeepSeek / 通义 / Kimi / 智谱 / 硅基流动 / Ollama 都提供 `/chat/completions`，
 *   一套请求代码就能全部打通；换服务商只是换 baseURL、模型名与 key。
 *
 * 回复里的动作协议：模型在正文之后追加一个 ```easyactions 代码块，
 * 内容是 JSON。解析放在这里（纯函数），主进程与渲染进程都能用同一套规则，
 * 解析失败时宁可丢掉动作，也不要把半截 JSON 显示给用户。
 */

import type {
  AiChatMessage,
  AiContentPart,
  AiProviderId,
  AiSettings,
  ChatAttachment,
  ChatAction,
  VoiceSettings
} from './types'
import { TOOLS } from './tools'
import { CHAT_TOOL_SPEC, normalizeChatToolCalls } from './chatTools'
import { ASSISTANT_NAME } from './constants'

/* ------------------------------- 服务商预设 ------------------------------- */

export interface AiPreset {
  id: AiProviderId
  /** 显示名 */
  label: string
  /** 一句话说明，选服务商时给用户看 */
  hint: string
  baseUrl: string
  models: string[]
  /** 申请 key 的地址；Ollama 这类本地服务为空 */
  keyUrl?: string
  /** 是否本地服务（不需要 key） */
  local?: boolean
}

export const AI_PRESETS: AiPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    hint: '性价比高，V4.1 Flash 还能看图',
    baseUrl: 'https://api.deepseek.com/v1',
    // 官方现役只有两个名字：deepseek-flash（V4.1 Flash，多模态）与 deepseek-v4-pro
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    keyUrl: 'https://platform.deepseek.com/api_keys'
  },
  {
    id: 'qwen',
    label: '通义千问',
    hint: '阿里云百炼，兼容模式接口',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen3.8-flash', 'qwen3.8-max', 'qwen3.7-plus', 'qwen-long'],
    keyUrl: 'https://bailian.console.aliyun.com/'
  },
  {
    id: 'kimi',
    label: 'Kimi',
    hint: '月之暗面，长文本见长',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['kimi-k3.1-pro', 'kimi-k3', 'kimi-k3.1-pro-highspeed'],
    keyUrl: 'https://platform.moonshot.cn/console/api-keys'
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    hint: 'GLM-5 系列，有免费额度',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-5.3', 'glm-5.2', 'glm-5.1', 'glm-5'],
    keyUrl: 'https://bigmodel.cn/usercenter/apikeys'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    hint: 'GPT-6 系列，需要海外网络',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
    keyUrl: 'https://platform.openai.com/api-keys'
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    hint: '一个 key 调多种开源模型',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V4.1-Flash', 'Qwen/Qwen3.5-72B-Instruct'],
    keyUrl: 'https://cloud.siliconflow.cn/account/ak'
  },
  {
    id: 'ollama',
    label: 'Ollama 本地',
    hint: '本机跑模型，不联网不花钱',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen3.5:8b', 'llama3.3:8b', 'deepseek-r1:8b'],
    local: true
  },
  {
    id: 'custom',
    label: '自定义',
    hint: '任何 OpenAI 兼容网关',
    baseUrl: '',
    models: []
  }
]

/** DeepSeek 在 2026-07 停用了 deepseek-chat / deepseek-reasoner，老配置自动搬过来 */
const RETIRED_MODELS: Record<string, string> = {
  'deepseek-chat': 'deepseek-flash',
  'deepseek-reasoner': 'deepseek-flash',
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4': 'deepseek-v4-pro'
}

export function migrateModelName(model: string): string {
  return RETIRED_MODELS[model.trim()] ?? model
}

export function findAiPreset(id: AiProviderId): AiPreset {
  return AI_PRESETS.find((preset) => preset.id === id) ?? AI_PRESETS[AI_PRESETS.length - 1]
}

/* -------------------------------- 默认值 -------------------------------- */

export const AI_DEFAULT_SETTINGS: AiSettings = {
  enabled: false,
  providerId: 'deepseek',
  baseUrl: findAiPreset('deepseek').baseUrl,
  apiKey: '',
  model: 'deepseek-flash',
  temperature: 0.4,
  // 默认不限：思考型模型的推理也计入 max_tokens，卡死会写不出正文
  maxTokens: 0,
  timeoutSec: 60,
  streaming: true,
  sendContext: true,
  systemPrompt: '',
  asrModel: 'qwen-audio-3.0-asr-flash',
  asrBaseUrl: '',
  asrApiKey: ''
}

/**
 * 语音的地址与模型都钉死，界面上不再让用户填：
 * 地址填错、模型和音色对不上，是最常见的「语音用不了」。
 * 用户只需要两样东西——百炼的 API Key，和复刻音色后拿到的 voice id。
 */
export const QWEN_VOICE_BASE_URL = 'https://dashscope.aliyuncs.com/api/v1'
/** 非实时语音合成（返回音频流或一个可下载的地址） */
export const QWEN_TTS_PATH = '/services/audio/tts/SpeechSynthesizer'
/** 语音识别走多模态生成接口；DashScope 没有 OpenAI 那套 /audio/transcriptions */
export const QWEN_ASR_PATH = '/services/aigc/multimodal-generation/generation'
/** 朗读模型：与音色 id 的前缀对应，不能随便换 */
export const VOICE_MODEL = 'qwen-audio-3.1-tts-flash'
/** 识别模型 */
export const VOICE_ASR_MODEL = 'qwen3-asr-flash'
/** 百炼控制台：复刻音色、拿 API Key 都在这里 */
export const VOICE_CONSOLE_URL = 'https://bailian.console.aliyun.com/'

export const VOICE_DEFAULT_SETTINGS: VoiceSettings = {
  autoRead: false,
  engine: 'cloud',
  baseUrl: '',
  apiKey: '',
  model: VOICE_MODEL,
  // 音色填复刻出来的那一串 voice_id，形如 qwen-audio-3.1-tts-flash-bailian-xxxxxxxx
  voice: '',
  speed: 1,
  volume: 0.9
}

/** 试听用的句子：短、含中英数字，能听出语速与断句 */
export const VOICE_SAMPLE = '你好，我是小易。这是当前语速与音量的试听效果，数值 3.14 也可以正常朗读。'

/* ------------------------------ 系统提示词 ------------------------------ */

/** 工作台上下文：让模型知道有哪些报告 / 模板 / 工具可点 */
export interface AiContext {
  reports: Array<{ id: string; title: string; course?: string }>
  templates: Array<{ id: string; name: string }>
  datasets: Array<{ id: string; name: string }>
  /** 当前所在页面，帮助模型判断「这个」指什么 */
  view?: string
}

export const DEFAULT_PERSONA = `你是「${ASSISTANT_NAME}」，EaseLab 实验报告工作台里的助手。
EaseLab 面向高校理工科实验课：写实验报告、修约有效数字、查异常数据、做误差分析、画图拟合、跑 MATLAB/Simulink 仿真。
回答要求：
- 用中文，先给结论再给步骤，能短则短；不要复述用户的话。
- 排版只用轻量 Markdown：**加粗**、行内 \`代码\`、行首「· 」作列表，不要用 # 标题与表格。
- 涉及计算时给出过程与有效数字；不确定就说不确定，不要编数据。
- 用户问实验怎么做时，按「目的—原理—步骤—数据处理」的顺序给可执行建议。
- 上下文里带了图片或文件正文时，就基于它们回答；没带就说没看到，不要凭空描述。`

/**
 * 动作协议说明。模型按这个格式输出，渲染层解析成按钮；
 * 用代码块而不是函数调用，是为了兼容所有只支持纯文本的服务商。
 */
const ACTION_SPEC = `当用户想让你操作软件时，在回答正文之后另起一行，输出一个 easyactions 代码块（严格 JSON，不要注释）：
\`\`\`easyactions
{"actions":[{"kind":"open-tool","toolId":"sigfig","name":"有效数字修约"}],"suggestions":["演示一下怎么修约"],"autoRun":true}
\`\`\`
可用的动作（最多 4 个，id 必须来自下面的清单，不要编造）：
- {"kind":"report-agent","templateId":"模板 id","templateName":"模板名"} 用这套模板「写报告」：
  · 用户要做/写某个实验的报告、要一份带数据的报告时用这个，不要用 new-report；
  · 只报了个实验名（如「光电效应实验报告」）也算：给 2~3 个最贴的模板按钮让他挑，别只聊不做事；
  · 它不跳页面，而是接着问「哪个实验、数据在哪」，问清后自动生成整份报告；
- {"kind":"new-report","templateId":"模板 id","templateName":"模板名"} 只建一张空白报告（用户明确说「新建空白报告」时才用）
- {"kind":"open-report","reportId":"报告 id","title":"标题"} 打开已有报告
- {"kind":"open-tool","toolId":"工具 id","name":"工具名"} 打开基础工具（只是「带用户去这个页面」，
  要你直接算出结果、出图、入库时用下面的 tool-call，别拿这个打发用户）
- {"kind":"navigate","view":"reports|tools|templates|settings"} 切页面
- 用户要跑 MATLAB / Simulink 时**没有**单独的动作，一律用下面的 tool-call matlab.run：
  它会真的在本机 MATLAB 里跑完并把图、表、数字带回来；不要再用「新建项目」那种只写文件不运行的做法。
autoRun 为 true 表示这个动作可以直接执行（如打开工具），为 false 或缺省时只显示按钮等用户点。
suggestions 是 2~3 条用户可能接着问的短句（每条不超过 18 字）。
不需要操作软件时，正常回答即可，不要输出这个代码块。`

/**
 * 「工具调用」那一段单独成块：内容长，只在需要动手时才有用，
 * 但模型必须始终知道这些能力存在，否则会退化成「教用户怎么点」。
 */
const TOOL_SPEC = `【直接动手，别让用户自己点】
下面这些事你可以在对话里直接做完，结果（表、图、数字）会贴在回复下面。
千万不要像以前那样把 CSV 贴出来让用户去粘贴，也不要只给一句「打开某工具」就算完。

在 easyactions 的 actions 数组里加一项，kind 写 "tool-call"：
{"kind":"tool-call","toolId":"pool.save","args":{"name":"三水合草酸铁","columns":[{"label":"质量","unit":"g"},{"label":"吸光度"}],"rows":[["0.10","0.152"],["0.20","0.301"]]}}

${CHAT_TOOL_SPEC}`

/** 把清单压成提示词里的一段，控制长度（报告最多列 20 份） */
function describeContext(context: AiContext, compact: boolean): string {
  const lines: string[] = []

  if (context.reports.length > 0) {
    const shown = context.reports.slice(0, compact ? 8 : 20)
    lines.push(
      `已有报告（id｜标题）：${shown.map((item) => `${item.id}｜${item.title}`).join('；')}${
        context.reports.length > shown.length ? `；等共 ${context.reports.length} 份` : ''
      }`
    )
  } else {
    lines.push('已有报告：无（用户还没有建过报告）')
  }

  if (context.templates.length > 0) {
    lines.push(`报告模板：${context.templates.map((item) => `${item.id}｜${item.name}`).join('；')}`)
  }

  if (context.datasets.length > 0) {
    lines.push(`数据记录库：${context.datasets.map((item) => item.name).join('；')}`)
  }

  lines.push(
    `基础工具：${TOOLS.map((tool) => `${tool.id}｜${tool.name}`).join('；')}`
  )

  if (context.view) lines.push(`用户当前页面：${context.view}`)

  return lines.join('\n')
}

export function buildSystemPrompt(settings: AiSettings, context: AiContext | null): string {
  const parts = [DEFAULT_PERSONA]
  if (context) {
    parts.push(`\n【工作台现状】\n${describeContext(
        context,
        settings.maxTokens > 0 && settings.maxTokens < 1500
      )}\n`)
  }
  parts.push(`\n【动作协议】\n${ACTION_SPEC}`)
  parts.push(`\n${TOOL_SPEC}`)
  const extra = settings.systemPrompt.trim()
  if (extra) parts.push(`\n【用户偏好】\n${extra}`)
  return parts.join('\n')
}

/**
 * 历史裁剪：按字符预算从最近往前保留。
 * 聊天记录会无限增长，不裁剪迟早撞上上下文上限；
 * 字符数比 token 好估（中文约 1 字 1 token，英文 4 字符 1 token）。
 */
export function trimHistory(messages: AiChatMessage[], budget = 12000): AiChatMessage[] {
  const kept: AiChatMessage[] = []
  let used = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    // 多模态消息按「图片 1 张 ≈ 1000 字」估，避免整屏截图把预算吃光
    const cost =
      typeof message.content === 'string'
        ? message.content.length + 16
        : message.content.reduce(
            (sum, part) => sum + (part.type === 'text' ? part.text.length : 1000),
            16
          )
    if (kept.length > 0 && used + cost > budget) break
    kept.push(message)
    used += cost
  }
  return kept.reverse()
}

/* ------------------------------- 语音朗读 ------------------------------- */

/**
 * 朗读前的清洗：去掉公式、代码块、表格与 Markdown 符号。
 * 只求「能听懂」，不做公式口语化（\frac{a}{b} 读成 a 除以 b 是下一步的事）。
 */
export function stripForSpeech(raw: string, limit = 1200): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]{1,120}\$/g, ' ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/[*_`>#]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit)
}

/* ------------------------------- 对话附件 ------------------------------- */

/**
 * 把附件整理成模型能读的样子：
 *   - 有图片 → 返回多段内容（文字 + image_url），走多模态；
 *   - 只有文本 / 其它文件 → 返回一段拼好的字符串，正文在前、附件在后。
 * 文本文件超过 budget 字会被截断，避免一次把上下文撑爆。
 */
export function buildUserContent(
  text: string,
  attachments?: ChatAttachment[],
  budget = 20000
): string | AiContentPart[] {
  const list = attachments ?? []
  const images = list.filter((item) => item.kind === 'image' && item.dataUrl)
  const inline = list.filter((item) => item.kind !== 'image')

  let body = text
  if (inline.length > 0) {
    const parts: string[] = []
    for (const item of inline) {
      if (item.kind === 'text' && item.text) {
        const slice = item.text.slice(0, budget)
        const cut = slice.length < item.text.length ? '\n（已截断，只读了前一段）' : ''
        parts.push(`【附件：${item.name}】\n\`\`\`\n${slice}${cut}\n\`\`\``)
      } else {
        parts.push(`【附件：${item.name}${item.size ? ` · ${Math.round(item.size / 1024)} KB` : ''}】（文件内容未读取）`)
      }
    }
    body = `${text}\n\n${parts.join('\n\n')}`
  }

  if (images.length === 0) return body

  return [
    { type: 'text', text: body || '（见附图）' },
    ...images.map((item) => ({ type: 'image_url' as const, image_url: { url: item.dataUrl as string } }))
  ]
}

/** 历史消息只带文字（图片只保留最近一轮，省 token 也省流量） */
export function historyText(message: {
  text: string
  attachments?: ChatAttachment[]
  ocr?: string
}): string {
  const notes = (message.attachments ?? [])
    .filter((item) => item.kind !== 'image')
    .map((item) => `【附件：${item.name}】`)
  const images = (message.attachments ?? []).filter((item) => item.kind === 'image')
  const suffix = [...notes, ...images.map((item) => `【附图：${item.name}】`)].join(' ')
  const head = suffix ? `${message.text}\n${suffix}` : message.text
  /*
   * 本轮图片的转写要跟着历史一起带下去。
   *
   * 图片本身只发一次，下一轮模型就看不到像素了；用户再问「这页怎么没填」，
   * 如果没有这段文字，模型等于失忆——1.0.4 里「表是空的」就是这么答出来的。
   */
  const ocr = message.ocr?.trim()
  if (!ocr) return head
  const capped = ocr.length > 12000 ? `${ocr.slice(0, 12000)}\n（转写过长，已截断）` : ocr
  return `${head}\n【这一轮图片的逐页转写】\n${capped}`
}

/* ------------------------------- 回复解析 ------------------------------- */

export interface ParsedReply {
  /** 去掉动作块之后的正文 */
  text: string
  actions: ChatAction[]
  suggestions: string[]
  autoRun: boolean
}

const TOOL_IDS = new Set(TOOLS.map((tool) => tool.id))
const VIEWS = new Set(['reports', 'tools', 'templates', 'settings'])

/** 只保留形状正确、id 存在的动作：模型编出来的 id 点了会白屏，不如不给按钮 */
function normalizeActions(value: unknown): ChatAction[] {
  if (!Array.isArray(value)) return []
  const actions: ChatAction[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const kind = item.kind
    if (kind === 'open-tool' && typeof item.toolId === 'string' && TOOL_IDS.has(item.toolId)) {
      actions.push({
        kind: 'open-tool',
        toolId: item.toolId,
        name: typeof item.name === 'string' && item.name ? item.name : item.toolId
      })
    } else if (kind === 'open-report' && typeof item.reportId === 'string') {
      actions.push({
        kind: 'open-report',
        reportId: item.reportId,
        title: typeof item.title === 'string' && item.title ? item.title : '打开报告'
      })
    } else if (kind === 'navigate' && typeof item.view === 'string' && VIEWS.has(item.view)) {
      actions.push({ kind: 'navigate', view: item.view as 'reports' | 'tools' | 'templates' | 'settings' })
    } else if (kind === 'new-report') {
      actions.push({
        kind: 'new-report',
        templateId: typeof item.templateId === 'string' ? item.templateId : undefined,
        templateName: typeof item.templateName === 'string' ? item.templateName : undefined
      })
    } else if (kind === 'report-agent') {
      actions.push({
        kind: 'report-agent',
        templateId: typeof item.templateId === 'string' ? item.templateId : undefined,
        templateName: typeof item.templateName === 'string' ? item.templateName : undefined
      })
    } else if (kind === 'tool-call') {
      // 工具调用单独过一遍白名单校验：工具名、参数形状、体积都要合规
      const [call] = normalizeChatToolCalls([item])
      if (call) actions.push({ kind: 'tool-call', ...call })
    } else if (kind === 'create-matlab-project' && typeof item.code === 'string' && item.code.trim()) {
      actions.push({
        kind: 'create-matlab-project',
        name: typeof item.name === 'string' && item.name ? item.name.slice(0, 40) : 'AI 建模项目',
        code: item.code.slice(0, 20000),
        note: typeof item.note === 'string' ? item.note.slice(0, 200) : undefined
      })
    }
    if (actions.length >= 4) break
  }
  return actions
}

/** 容忍模型写成 ```json / 前后多个空格 / 带 BOM 的 JSON */
function parseBlock(source: string): Record<string, unknown> | null {
  const text = source.replace(/^\uFEFF/, '').trim()
  try {
    const parsed = JSON.parse(text) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    // 末尾多逗号是模型最常见的坏格式，清一次再试
    try {
      const repaired = text.replace(/,\s*([}\]])/g, '$1')
      const parsed = JSON.parse(repaired) as unknown
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
}

const FENCE = /```(?:easyactions|json)?\s*\n([\s\S]*?)```/g

/**
 * 从模型回复里拆出正文、动作与追问建议。
 * 只认带 actions 字段的代码块：模型正常写代码时不会被误吞。
 */
export function parseAssistantReply(raw: string): ParsedReply {
  let text = raw
  let actions: ChatAction[] = []
  let suggestions: string[] = []
  let autoRun = false

  const blocks: Array<{ full: string; body: string }> = []
  FENCE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FENCE.exec(raw)) !== null) {
    blocks.push({ full: match[0], body: match[1] })
  }

  for (const block of blocks) {
    const parsed = parseBlock(block.body)
    if (!parsed) continue
    if (!('actions' in parsed) && !('suggestions' in parsed)) continue

    actions = normalizeActions(parsed.actions)
    if (Array.isArray(parsed.suggestions)) {
      suggestions = parsed.suggestions
        .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
        .map((item) => item.trim().slice(0, 24))
        .slice(0, 3)
    }
    autoRun = parsed.autoRun === true
    text = text.replace(block.full, '')
  }

  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), actions, suggestions, autoRun }
}
