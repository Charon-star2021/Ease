import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AiStreamDone,
  AppInfo,
  AppSettings,
  ChatAction,
  ChatAttachment,
  ChatEngine,
  ChatMessage,
  ChatSession,
  ChatSessionSummary,
  PoolDataset,
  ChatToolId,
  ChatToolResult,
  TemplateDraft,
  ReportSummary,
  Template
} from '@shared/types'
import { interpretCommand, type AssistantContext } from '@shared/assistant'
import { looksLikeReportRequest, normalizePlan } from '@shared/agent'
import type { AgentPlanCard } from '@shared/agent'
import { toCsv } from '@shared/dataPool'
import {
  buildSystemPrompt,
  buildUserContent,
  findAiPreset,
  historyText,
  parseAssistantReply,
  trimHistory,
  type AiContext
} from '@shared/ai'
import { APP_NAME } from '@shared/constants'
import { translate } from '@shared/i18n'
import { Sidebar, type NavKey } from './components/Sidebar'
import { ToastLayer, type ToastItem, type ToastTone } from './components/Toast'
import { Modal } from './components/Modal'
import { Icon } from './components/Icon'
import { cx } from './lib/format'
import { I18nContext, type TFn } from './lib/i18n'
import { setTextLanguage, tx } from './lib/text'
import { runReportPlan } from './lib/agentRun'
import { runChatTool } from './lib/chatToolRun'
import { latestMatlabDigest } from './lib/matlabDigest'
import { draftToTemplateParts, presetsFromDraft } from '@shared/templateDraft'
import type { DraftPresets } from '@shared/templateDraft'
import { speak, stopSpeech } from './lib/speech'
import { ChatPage } from './pages/ChatPage'
import { ReportsPage } from './pages/ReportsPage'
import { ToolsPage } from './pages/ToolsPage'
import { EditorPage } from './pages/EditorPage'
import { TemplatesPage } from './pages/TemplatesPage'
import { SettingsPage } from './pages/SettingsPage'

type View =
  | { name: 'chat' }
  | { name: 'reports' }
  | { name: 'editor'; id: string }
  | { name: 'tools'; nonce?: number; toolId?: string }
  | { name: 'templates' }
  | { name: 'settings'; section?: SettingsSection }

type SettingsSection =
  | 'general'
  | 'appearance'
  | 'model'
  | 'voice'
  | 'profile'
  | 'language'
  | 'guide'
  | 'data'
  | 'update'
  | 'shortcut'

/** 生成消息 ID：时间戳 + 随机串，落盘后不做二次解析，够用 */
function messageId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms))

/**
 * 这一轮是不是在「要一份报告」。比 shared 里的 looksLikeReportRequest 宽一点：
 * 用户只说「光电效应实验报告」这种名词短语时也算——他要的就是报告，只是没说动词。
 */
function wantsReport(text: string): boolean {
  const raw = text.trim()
  if (!raw || raw.startsWith('/')) return false
  if (looksLikeReportRequest(raw)) return true
  if (/(打开|查看|删除|搜索|找一下|多少份|有几份|统计|导出)/.test(raw)) return false
  return raw.length <= 30 && /报告$/.test(raw)
}

/**
 * 只有动词、没有实验名的那种请求：「生成实验报告」「帮我做一份报告」。
 * 这类请求如果既没有上文也没有数据，直接交给模型就是让它编——1.0.0 里
 * 「明明在聊转动惯量，却生成了一份普朗克常量报告」就是这么来的。
 */
function isBareReportRequest(text: string): boolean {
  const stripped = text.replace(/[\s，。！？、,.!?~～]/g, '')
  return /^(帮我|请|麻烦|再|给我)?(生成|写|做|出|整理|来)(一份|一个|个)?(实验)?报告$/.test(stripped)
}

/**
 * 最近几轮对话压成纯文本，交给报告智能体判断「用户现在说的是哪个实验」。
 * 只带文字：图片与数据表另有 material 通道，重复带会让提示词变长。
 * 单条截 300 字、总量截 3000 字，够认出实验主题，又不至于挤掉模板说明。
 */
function chatContextOf(session: ChatSession, request: string): string {
  const bits = session.messages
    .filter((message) => message.text.trim() !== '' && !message.plan)
    .filter((message) => message.text.trim() !== request.trim())
    .slice(-10)
    .map(
      (message) =>
        `${message.role === 'user' ? '用户' : '助手'}：${message.text.trim().slice(0, 300)}`
    )
  return bits.join('\n').slice(-3000)
}

/** 工具执行完之后那句「已做完」的话，按工具换一种说法 */
function toolDoneText(id: ChatToolId): string {
  switch (id) {
    case 'pool.save':
      return tx('已写进数据记录库。')
    case 'plot.line':
      return tx('图已经画好了。')
    case 'stats.summary':
      return tx('统计算好了。')
    case 'fit.line':
      return tx('拟合算好了。')
    case 'sigfig.round':
      return tx('修约好了。')
    case 'calc.eval':
      return tx('算出来了。')
    case 'outlier.check':
      return tx('异常值查完了。')
    case 'constant.lookup':
      return tx('查到了。')
    case 'matlab.run':
      return tx('仿真跑完了，图和数据都在下面。')
    case 'matlab.result':
      return tx('仿真结果读出来了。')
    default:
      return tx('已经直接做好了。')
  }
}

/**
 * 兜底选模板：模型偶尔只回一段文字、不给动作，这时按模板名和这句话的字面重合度挑，
 * 至少让用户有按钮可点（点下去就走「问数据 → 自动出报告」）。
 * 重合不到 2 个字就认为没匹配上，直接给前三个让人自己挑。
 */
function pickReportActions(text: string, templates: Template[]): ChatAction[] {
  const scored = templates.map((template) => {
    const chars = [...new Set(template.name.replace(/[\s/／·]|实验|报告|模板/g, ''))]
    return { template, score: chars.filter((ch) => text.includes(ch)).length }
  })
  const matched = scored.filter((item) => item.score >= 2).sort((a, b) => b.score - a.score)
  const chosen = (matched.length > 0 ? matched : scored).slice(0, 3)
  return chosen.map(({ template }) => ({
    kind: 'report-agent' as const,
    templateId: template.id,
    templateName: template.name
  }))
}

/** 界面语言 → 文件里的页面名，给模型判断「这个」指什么 */
const VIEW_LABEL: Record<View['name'], string> = {
  chat: '对话',
  reports: '实验报告列表',
  editor: '报告编辑器',
  tools: '基础工具',
  templates: '模板库',
  settings: '设置'
}

export default function App() {
  const [view, setView] = useState<View>({ name: 'chat' })
  const [reports, setReports] = useState<ReportSummary[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [datasets, setDatasets] = useState<PoolDataset[]>([])
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [bootError, setBootError] = useState('')

  const [chats, setChats] = useState<ChatSessionSummary[]>([])
  const [activeChat, setActiveChat] = useState<ChatSession | null>(null)
  const [chatSending, setChatSending] = useState(false)
  const [pending, setPending] = useState<{ text: string; model: string } | null>(null)
  const [speakingId, setSpeakingId] = useState<string | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [pickedTemplate, setPickedTemplate] = useState('')
  /** 工具区放大到整窗：隐藏侧栏与工具列表，工具本身铺满 */
  const [toolMax, setToolMax] = useState(false)
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches
  )

  /* 给事件回调用的最新值：AI 回调在 effect 里注册一次，不能闭包住旧 state */
  const settingsRef = useRef<AppSettings | null>(null)
  settingsRef.current = settings
  const speakingIdRef = useRef<string | null>(null)
  speakingIdRef.current = speakingId
  const aiJobRef = useRef<{ requestId: string; session: ChatSession } | null>(null)
  /** 用户点了「修改」：发送时从这条消息开始截断，再走一遍完整流程 */
  const editTargetRef = useRef<{ id: string } | null>(null)
  /** 数据已齐的计划卡：出完卡自动开工，用户不用再点一次 */
  const autoRunRef = useRef<{ id: string; templateId: string } | null>(null)
  /**
   * 最新的会话：工具结果是在异步执行完之后追加的，
   * 那时闭包里的 activeChat 可能还是旧的，用 ref 取当前值。
   */
  const activeChatRef = useRef<ChatSession | null>(null)
  activeChatRef.current = activeChat
  /** 「只用这一次」的临时模板：报告生成完就从模板库里撤掉 */
  const temporaryTemplatesRef = useRef<string[]>([])
  /**
   * 模板 id → 从报告纸上抄下来的已有正文。
   *
   * 「记住这个模板」之后用户常常再补一句「用这个模板生成报告」，
   * 那条路径也要能把图上已有的字带过去，所以按模板 id 存一份。
   */
  const draftPresetsRef = useRef<Record<string, DraftPresets>>({})
  /**
   * 消息 id → 这一轮图片的转写任务。
   *
   * 普通问答时转写在后台跑；同一轮里如果模型又给了「生成报告」的动作，
   * 排计划时可以直接等这份结果，不用把图再读一遍（省一次 20 秒的读图）。
   */
  const ocrJobsRef = useRef<Map<string, Promise<{ text: string; pages: number }>>>(new Map())
  /** draft-template 的处理要先用到 offerPlan（定义在后面），用 ref 打破顺序 */
  const useDraftTemplateRef = useRef<(draft: TemplateDraft, remember: boolean) => void>(
    () => undefined
  )
  const finishRef = useRef<(payload: AiStreamDone) => void>(() => undefined)
  /** runToolCalls 里要接着排报告，而 offerPlan 定义在后面，同样用 ref 打破顺序 */
  const offerPlanRef = useRef<
    ((session: ChatSession, request: string, attachments: ChatAttachment[], model: string) => Promise<void>) | null
  >(null)
  /** 「做仿真 + 出报告」一句话说完时：仿真跑完自动接着排报告 */
  const autoPlanAfterToolsRef = useRef<{ request: string; attachments: ChatAttachment[] } | null>(null)

  const language = settings?.language ?? 'zh-CN'
  // 短语表（工具与页面里的短文案）按模块读取当前语言，渲染前同步一次即可
  setTextLanguage(language)
  const t: TFn = useCallback(
    (key, vars) => translate(language, key, vars),
    [language]
  )

  const notify = useCallback((text: string, tone: ToastTone = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((previous) => [...previous, { id, text, tone }])
    window.setTimeout(() => {
      setToasts((previous) => previous.filter((item) => item.id !== id))
    }, 2800)
  }, [])

  const refreshReports = useCallback(async () => {
    setReports(await window.api.report.list())
  }, [])

  const refreshTemplates = useCallback(async () => {
    setTemplates(await window.api.template.list())
  }, [])

  const refreshChats = useCallback(async () => {
    try {
      setChats(await window.api.chat.list())
    } catch {
      // 会话列表读失败不影响其它功能
    }
  }, [])

  // 启动：并行拉取设置、模板、报告、数据表、会话与应用信息
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [loadedSettings, loadedTemplates, loadedReports, loadedPool, loadedChats, loadedInfo] =
          await Promise.all([
            window.api.settings.get(),
            window.api.template.list(),
            window.api.report.list(),
            window.api.pool.list(),
            window.api.chat.list(),
            window.api.app.info()
          ])
        if (!alive) return
        setSettings(loadedSettings)
        setTemplates(loadedTemplates)
        setReports(loadedReports)
        setDatasets(loadedPool)
        setChats(loadedChats)
        setInfo(loadedInfo)
        setPickedTemplate(
          loadedTemplates.some((item) => item.id === loadedSettings.defaultTemplateId)
            ? loadedSettings.defaultTemplateId
            : (loadedTemplates[0]?.id ?? '')
        )
        // 启动页：只在这一刻生效，之后用户去哪就是哪
        if (loadedSettings.startView === 'reports') setView({ name: 'reports' })
        else if (loadedSettings.startView === 'tools') setView({ name: 'tools' })
      } catch (error) {
        if (alive) setBootError(error instanceof Error ? error.message : tx('初始化失败'))
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  // 系统深浅色：只在「跟随系统」时用得上，但监听常驻，切换即时生效
  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (event: MediaQueryListEvent): void => setSystemDark(event.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  const resolvedTheme =
    settings?.theme === 'follow' ? (systemDark ? 'dark' : 'light') : (settings?.theme ?? 'light')

  // 外观设置落到根节点：主题、色系、动效、语言、缩放
  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = resolvedTheme
    if (settings) {
      root.dataset.accent = settings.accent
      root.dataset.motion = settings.motion ? 'on' : 'off'
      root.lang = settings.language
    }
  }, [resolvedTheme, settings?.accent, settings?.motion, settings?.language, settings])

  useEffect(() => {
    if (!settings) return
    void window.api.app.setZoom(settings.zoom).catch(() => undefined)
  }, [settings?.zoom, settings])

  /* ------------------------------ 报告 ------------------------------ */

  const openCreateDialog = useCallback(() => {
    if (settings) {
      setPickedTemplate((current) => current || settings.defaultTemplateId)
    }
    setCreateOpen(true)
  }, [settings])

  const createReport = useCallback(
    async (templateId?: string) => {
      setCreating(true)
      try {
        const report = await window.api.report.create({ templateId })
        await refreshReports()
        setCreateOpen(false)
        setView({ name: 'editor', id: report.id })
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('创建报告失败'), 'error')
      } finally {
        setCreating(false)
      }
    },
    [notify, refreshReports]
  )

  const removeReport = useCallback(
    async (id: string) => {
      try {
        await window.api.report.remove(id)
        await refreshReports()
        notify(tx('报告已删除'), 'success')
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('删除失败'), 'error')
      }
    },
    [notify, refreshReports]
  )

  const duplicateReport = useCallback(
    async (id: string) => {
      try {
        await window.api.report.duplicate(id)
        await refreshReports()
        notify(tx('已创建副本'), 'success')
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('复制失败'), 'error')
      }
    },
    [notify, refreshReports]
  )

  const saveSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const saved = await window.api.settings.update(patch)
    setSettings(saved)
  }, [])

  const resetSettings = useCallback(async () => {
    const saved = await window.api.settings.reset()
    setSettings(saved)
  }, [])

  /** 清空内容：报告 / 对话 / 数据集，设置与个人信息不动 */
  const clearContent = useCallback(async () => {
    try {
      const result = await window.api.app.clearData({
        reports: true,
        chats: true,
        datasets: true
      })
      setReports([])
      setChats([])
      setDatasets([])
      setActiveChat(null)
      notify(
        tx('已清空 {v1} 份报告、{v2} 段对话、{v3} 个数据集', {
          v1: result.reports,
          v2: result.chats,
          v3: result.datasets
        }),
        'success'
      )
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('清空失败'), 'error')
    }
  }, [notify])

  const openDataDir = useCallback(() => {
    void window.api.app.openDataDir().catch((error: Error) => notify(error.message, 'error'))
  }, [notify])

  /* ------------------------------ 对话 ------------------------------ */

  const openChat = useCallback(
    async (id: string) => {
      try {
        const session = await window.api.chat.get(id)
        if (!session) {
          notify(tx('这段对话已经不在了'), 'error')
          await refreshChats()
          setActiveChat(null)
          return
        }
        setActiveChat(session)
        setView({ name: 'chat' })
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('打开对话失败'), 'error')
      }
    },
    [notify, refreshChats]
  )

  const newChat = useCallback(() => {
    aiJobRef.current = null
    setActiveChat(null)
    setPending(null)
    setChatSending(false)
    setView({ name: 'chat' })
  }, [])

  const deleteChat = useCallback(
    async (id: string) => {
      try {
        await window.api.chat.remove(id)
        await refreshChats()
        if (activeChat?.id === id) setActiveChat(null)
        notify(tx('对话已删除'), 'success')
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('删除对话失败'), 'error')
      }
    },
    [activeChat?.id, notify, refreshChats]
  )

  /** 导航：把 NavKey 收窄成 View 的可辨识联合，避免 as 强转 */
  const navigate = useCallback((key: NavKey) => {
    if (key !== 'tools') setToolMax(false)
    if (key === 'chat') setView({ name: 'chat' })
    else if (key === 'reports') setView({ name: 'reports' })
    else if (key === 'tools') setView({ name: 'tools' })
    else if (key === 'templates') setView({ name: 'templates' })
    else setView({ name: 'settings' })
  }, [])

  /** 执行回复里的动作按钮 */
  const saveSession = useCallback(async (session: ChatSession) => {
    const summary = await window.api.chat.save(session)
    setActiveChat((current) =>
      current && current.id === session.id
        ? { ...current, title: summary.title, updatedAt: summary.updatedAt }
        : current
    )
    setChats((previous) => [summary, ...previous.filter((item) => item.id !== summary.id)])
  }, [])

  const speakMessage = useCallback(
    async (id: string, text: string) => {
      const current = settingsRef.current
      if (!current) return
      if (speakingIdRef.current === id) {
        stopSpeech()
        setSpeakingId(null)
        return
      }
      stopSpeech()
      setSpeakingId(id)
      try {
        await speak(text, current.voice)
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('朗读失败'), 'error')
      } finally {
        if (speakingIdRef.current === id) setSpeakingId(null)
      }
    },
    [notify]
  )

  /**
   * 「用这套模板写报告」：不建空白报告、不跳页，
   * 先在对话里问清实验与数据，用户补齐后再交给报告智能体。
   */
  const beginAgentSession = useCallback(
    async (templateId: string | undefined, templateName: string | undefined) => {
      try {
        const base = activeChat ?? (await window.api.chat.create())
        const chosen = templates.find((template) => template.id === templateId) ?? templates[0]
        const name = templateName || chosen?.name || tx('通用实验报告')
        const lastUser = [...base.messages].reverse().find((message) => message.role === 'user')
        const ask: ChatMessage = {
          id: messageId('m'),
          role: 'assistant',
          text: tx(
            '好，用「{v1}」来写。开工前我只缺两样：\n\n**1. 实验是什么**（名称、要测哪个量）\n**2. 数据在哪**（直接贴在这条消息里、发照片，或告诉我用数据记录库里的哪张表）\n\n两样齐了我就直接出整份报告，段落、数据表、拟合结果和图都会填好，你不用再点别的。',
            { v1: tx(name) }
          ),
          at: new Date().toISOString(),
          engine: 'local',
          suggestions: [tx('实验是……，数据如下'), tx('用数据记录库里的表'), tx('先看看模板长什么样')]
        }
        const next: ChatSession = {
          ...base,
          messages: [...base.messages, ask],
          pending: {
            templateId: chosen?.id ?? '',
            templateName: name,
            request: lastUser?.text ?? ''
          }
        }
        setActiveChat(next)
        await saveSession(next)
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('打开报告流程失败'), 'error')
      }
    },
    [activeChat, notify, saveSession, templates]
  )


  /**
   * 「就地执行」工具调用，然后把结果作为本地消息追加到会话里。
   *
   * 走这条路的是入库 / 作图 / 统计这类「用户要你直接做完」的事：
   * 不跳页、不弹确认，算完把表和图贴在对话里。
   * 一轮里可能连着调两三个，所以整批串行处理，结果按顺序追加。
   */
  const runToolCalls = useCallback(
    async (calls: Array<Extract<ChatAction, { kind: 'tool-call' }>>) => {
      if (calls.length === 0) return
      const theme = settingsRef.current?.theme ?? 'light'
      const dark =
        theme === 'dark' ||
        (theme === 'follow' && window.matchMedia('(prefers-color-scheme: dark)').matches)

      let session: ChatSession
      try {
        session = activeChatRef.current ?? (await window.api.chat.create())
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('保存对话失败'), 'error')
        return
      }

      let simulated = false
      for (const action of calls) {
        let result: ChatToolResult
        try {
          if (action.toolId === 'matlab.run') {
            notify(tx('正在让 MATLAB 跑脚本，冷启动要二三十秒…'), 'info')
          }
          result = await runChatTool(
            { toolId: action.toolId, args: action.args, title: action.title },
            { dark }
          )
        } catch (error) {
          result = {
            toolId: action.toolId,
            ok: false,
            title: action.title ?? action.toolId,
            note: error instanceof Error ? error.message : tx('执行失败')
          }
        }

        const message: ChatMessage = {
          id: messageId('m'),
          role: 'assistant',
          text: result.ok
            ? toolDoneText(action.toolId)
            : tx('这一步没做成：{v1}', { v1: result.note ?? '' }),
          at: new Date().toISOString(),
          engine: 'local',
          tone: result.ok ? undefined : 'error',
          tools: [result]
        }

        if (action.toolId === 'matlab.run' && result.ok) simulated = true

        session = { ...session, messages: [...session.messages, message] }
        setActiveChat(session)
        try {
          await saveSession(session)
        } catch (error) {
          notify(error instanceof Error ? error.message : tx('保存对话失败'), 'error')
        }
      }

      // 用户一句话要了「仿真 + 报告」：仿真真跑完了就顺势把报告计划排出来，不用他再催一遍
      const pendingPlan = autoPlanAfterToolsRef.current
      if (pendingPlan && simulated && offerPlanRef.current) {
        autoPlanAfterToolsRef.current = null
        const latest = activeChatRef.current ?? session
        await offerPlanRef.current(
          latest,
          pendingPlan.request,
          pendingPlan.attachments,
          settingsRef.current?.ai.model ?? ''
        )
      } else if (pendingPlan) {
        autoPlanAfterToolsRef.current = null
      }
    },
    [notify, saveSession]
  )

  /** AI 这一轮结束（成功/失败/取消）后的收尾：解析动作、落盘、朗读 */
  const runAction = useCallback(
    (action: ChatAction) => {
      if (action.kind === 'navigate') {
        navigate(action.view)
        return
      }
      if (action.kind === 'open-report') {
        setView({ name: 'editor', id: action.reportId })
        return
      }
      if (action.kind === 'open-tool') {
        setView({ name: 'tools', toolId: action.toolId, nonce: Date.now() })
        return
      }
      if (action.kind === 'report-agent') {
        void beginAgentSession(action.templateId, action.templateName)
        return
      }
      if (action.kind === 'tool-call') {
        void runToolCalls([action])
        return
      }
      if (action.kind === 'draft-template') {
        useDraftTemplateRef.current(action.draft, action.remember)
        return
      }
      if (action.kind === 'create-matlab-project') {
        void (async () => {
          try {
            const meta = await window.api.matlab.createProject({
              name: action.name,
              code: action.code,
              note: action.note
            })
            // 让 MATLAB 工具打开时直接选中刚建的项目
            try {
              localStorage.setItem('easelab:matlab:last', meta.id)
            } catch {
              /* 隐私模式下写不进去也不影响 */
            }
            setView({ name: 'tools', toolId: 'matlab', nonce: Date.now() })
            notify(tx('已创建 MATLAB 项目「{v1}」，脚本已写入 main.m', { v1: meta.name }), 'success')
          } catch (error) {
            notify(error instanceof Error ? error.message : tx('创建 MATLAB 项目失败'), 'error')
          }
        })()
        return
      }
      // 模型有时仍按老协议给 new-report：只要这一轮是在「要报告」而不是「新建空白」，
      // 就改走报告智能体，别把人扔进空白编辑器
      const lastUserText =
        [...(activeChat?.messages ?? [])].reverse().find((item) => item.role === 'user')?.text ?? ''
      const wantsBlank = /新建|创建|空白|新开/.test(lastUserText)
      if (!wantsBlank && wantsReport(lastUserText)) {
        void beginAgentSession(action.templateId, action.templateName)
        return
      }
      void createReport(action.templateId)
    },
    [activeChat, beginAgentSession, createReport, navigate, notify, runToolCalls]
  )

  const finishAi = useCallback(
    async (payload: AiStreamDone) => {
      const job = aiJobRef.current
      if (!job || job.requestId !== payload.requestId) return
      aiJobRef.current = null
      setPending(null)
      setChatSending(false)

      const session = job.session
      const current = settingsRef.current
      const lastUser =
        [...session.messages].reverse().find((message) => message.role === 'user')?.text ?? ''

      let text = ''
      let actions: ChatAction[] | undefined
      let suggestions: string[] | undefined
      let autoRun = false
      let engine: ChatEngine = 'ai'
      let model = payload.model
      let tone: 'normal' | 'error' | undefined

      if (payload.ok) {
        const parsed = parseAssistantReply(payload.text ?? '')
        text = parsed.text
        actions = parsed.actions
        suggestions = parsed.suggestions
        autoRun = parsed.autoRun
      }

      if (payload.error === '已取消') {
        text = tx('（已停止生成）')
        tone = 'normal'
      } else if (!payload.ok || !text.trim()) {
        // 模型没答上来：退回本地引擎，功能不至于断掉，同时把原因说清楚
        const local = interpretCommand(lastUser, contextRef.current)
        const reason = payload.error || tx('模型没有返回内容')
        text = tx('**AI 请求失败**：{v1}\n\n先用本地指令处理：\n\n{v2}', {
          v1: reason,
          v2: local.text
        })
        actions = local.actions
        suggestions = local.suggestions
        autoRun = false
        engine = 'local'
        model = ''
        tone = 'error'
      }

      // 兜底：用户明明在要报告，模型却没给动作（只写了一堆文字）——
      // 补一组模板按钮，别让这一轮白聊。已经在报告流程里（pending）时不重复打扰。
      if (
        engine === 'ai' &&
        (!actions || actions.length === 0) &&
        !session.pending &&
        templates.length > 0 &&
        wantsReport(lastUser)
      ) {
        actions = pickReportActions(lastUser, templates)
      }

      const assistant: ChatMessage = {
        id: messageId('m'),
        role: 'assistant',
        text: text.trim(),
        at: new Date().toISOString(),
        actions: actions && actions.length > 0 ? actions : undefined,
        suggestions: suggestions && suggestions.length > 0 ? suggestions : undefined,
        engine,
        model: engine === 'ai' ? model || current?.ai.model : undefined,
        tone
      }

      const finished: ChatSession = { ...session, messages: [...session.messages, assistant] }
      setActiveChat(finished)
      try {
        await saveSession(finished)
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('保存对话失败'), 'error')
      }

      // 工具调用（入库/作图/统计…）一律立刻执行：用户要的就是「你直接做」
      const toolCalls = (actions ?? []).filter(
        (item): item is Extract<ChatAction, { kind: 'tool-call' }> => item.kind === 'tool-call'
      )
      if (toolCalls.length > 0) {
        window.setTimeout(() => void runToolCalls(toolCalls), 400)
      } else {
        // 强意图（打开工具/页面）直接执行；建项目这类会写文件的动作必须用户点
        const single = actions?.length === 1 ? actions[0] : null
        if (autoRun && single && single.kind !== 'create-matlab-project') {
          // 给用户留一点读回复的时间，别一答完就把页面切走
          window.setTimeout(() => runAction(single), 1000)
        }
      }

      if (current?.voice.autoRead && engine === 'ai' && !tone) {
        void speakMessage(assistant.id, assistant.text)
      }
    },
    [notify, runAction, runToolCalls, saveSession, speakMessage, templates]
  )

  useEffect(() => {
    finishRef.current = (payload) => void finishAi(payload)
  }, [finishAi])

  // 流式片段按 requestId 归并：只认当前这一轮，避免切换会话时串台
  useEffect(() => {
    const offDelta = window.api.ai.onDelta((payload) => {
      if (aiJobRef.current?.requestId !== payload.requestId) return
      setPending((previous) =>
        previous
          ? { ...previous, text: payload.reset ? payload.delta : previous.text + payload.delta }
          : previous
      )
    })
    const offDone = window.api.ai.onDone((payload) => finishRef.current(payload))
    return () => {
      offDelta()
      offDone()
    }
  }, [])

  const aiReady = Boolean(
    settings?.ai.enabled &&
      settings.ai.baseUrl.trim() &&
      settings.ai.model.trim() &&
      (settings.ai.apiKey.trim() || findAiPreset(settings.ai.providerId).local)
  )

  /* --------------------- 报告智能体：一次点击生成报告 --------------------- */

  /**
   * 把附件与数据记录库整理成「参考材料」：模型据此判断有哪些现成数据可用。
   *
   * 图片一律走「多页逐页转写」这条路：用户拍的往往是一整份报告（段落 + 表格 + 手写 +
   * 思考题混在一起），只抽表格会把大半信息丢掉。转写结果优先用消息上已经存好的那份，
   * 没有才现读——一次读全，聊天、模板识别、计划编排共用同一份。
   */
  const collectMaterial = useCallback(
    async (
      attachments: ChatAttachment[],
      options: { skipImages?: boolean; ocr?: string } = {}
    ): Promise<string> => {
      const parts: string[] = []
      for (const item of attachments) {
        if (item.kind === 'text' && item.text?.trim()) parts.push(item.text.trim())
      }
      // 数据记录库里已有的表直接给模型看，它能原样写进计划的 csv 里
      for (const dataset of datasets.slice(0, 3)) {
        const csv = toCsv(dataset).split('\n').slice(0, 41).join('\n')
        parts.push(
          tx('数据记录库里的表「{v1}」（可以直接当作原始数据）：\n{v2}', {
            v1: dataset.name,
            v2: csv
          })
        )
      }

      const images = attachments.filter((item) => item.kind === 'image' && item.dataUrl)
      const cached = options.ocr?.trim() ?? ''
      if (cached) {
        parts.push(
          tx('图片逐页转写（共 {v1} 张，已完整识别，段落/表格/手写都在里面）：\n{v2}', {
            v1: String(images.length),
            v2: cached
          })
        )
      } else if (!options.skipImages && images.length > 0) {
        try {
          const read = await window.api.ai.readImages(
            images.map((item) => item.dataUrl as string)
          )
          if (read.text.trim()) {
            parts.push(
              tx('图片逐页转写（共 {v1} 张，已完整识别）：\n{v2}', {
                v1: String(images.length),
                v2: read.text.trim()
              })
            )
          }
        } catch {
          /* 读不出来不影响编排，模型会按「还没有数据」的情况写 */
        }
      }
      return parts.join('\n\n')
    },
    [datasets]
  )

  /**
   * 第一步：让模型读懂要求，出一张可选模板的计划卡。
   * 用户点哪个模板就等于同意开工——这里不再追问任何细节。
   */
  const context = useMemo<AssistantContext>(
    () => ({
      reports: reports.map((report) => ({ id: report.id, title: report.title })),
      templates: templates.map((template) => ({ id: template.id, name: template.name })),
      datasets: datasets.map((dataset) => ({ id: dataset.id, name: dataset.name }))
    }),
    [datasets, reports, templates]
  )
  const contextRef = useRef<AssistantContext>(context)
  contextRef.current = context

  const aiContext = useMemo<AiContext>(
    () => ({
      reports: context.reports,
      templates: context.templates,
      datasets: context.datasets ?? [],
      view: VIEW_LABEL[view.name]
    }),
    [context, view.name]
  )

  const offerPlan = useCallback(
    async (
      session: ChatSession,
      request: string,
      attachments: ChatAttachment[],
      modelName: string,
      forced?: {
        templateId?: string
        template?: Template
        /** 从图片草稿抄下来的已有正文/数据：卡片里存着，执行时先预填 */
        presets?: DraftPresets
      }
    ) => {
      const placeholder: ChatMessage = {
        id: messageId('m'),
        role: 'assistant',
        text: tx('正在读题、挑模板、排计算步骤…'),
        at: new Date().toISOString(),
        engine: 'ai',
        model: modelName
      }
      const withPlaceholder: ChatSession = {
        ...session,
        messages: [...session.messages, placeholder]
      }
      setActiveChat(withPlaceholder)

      const replace = (message: ChatMessage): ChatSession => ({
        ...withPlaceholder,
        messages: withPlaceholder.messages.map((item) =>
          item.id === placeholder.id ? message : item
        )
      })

      try {
        // 附件之外，再带上 MATLAB / Simulink 最近一次真实运行的结果：
        // 用户常常是「跑完仿真 → 说一句根据内容生成报告」，计划链路自己看不到那些数，
        // 上一版就是这样给出 0 个计算步骤的空计划。
        /*
         * 这一轮的图可能正在后台转写（普通问答那条路）。
         * 有任务就等它，别把同一摞图再读一遍——读一次 6 页要 20 秒。
         */
        const lastUserMessage = [...session.messages].reverse().find((message) => message.role === 'user')
        const pendingOcr = lastUserMessage ? ocrJobsRef.current.get(lastUserMessage.id) : undefined
        const settledOcr = pendingOcr ? await pendingOcr : null
        const ocrText = settledOcr?.text || lastUserMessage?.ocr

        const [attached, simulation] = await Promise.all([
          // 已经按「报告纸」识别过模板的图，别再当数据表读一遍；
          // 消息上已经存好的逐页转写直接用，不重复读图
          collectMaterial(attachments, {
            skipImages: Boolean(forced?.presets),
            ocr: ocrText
          }),
          latestMatlabDigest({ text: `${session.messages.map((m) => m.text).join(' ')}\n${request}` })
        ])
        const material = [attached, simulation].filter(Boolean).join('\n\n')
        // 刚建好、还没进 templates 状态的模板也要参与选型（否则「就用这一次」会退回旧模板）
        const pool = forced?.template
          ? [forced.template, ...templates.filter((item) => item.id !== forced.template?.id)]
          : templates
        const filledBy = new Map<string, number[]>()
        /** 只抄了题目、没人作答的段落：要让模型补答案 */
        const pendingBy = new Map<string, number[]>()
        const presetTemplate =
          forced?.template ?? pool.find((item) => item.id === forced?.templateId)
        if (presetTemplate && forced?.presets) {
          const indexOf = (title: string): number =>
            presetTemplate.sections.findIndex((section) => section.title.trim() === title.trim())
          const indices = forced.presets.sections
            .map((preset) => indexOf(preset.title))
            .filter((index) => index >= 0)
          if (indices.length > 0) filledBy.set(presetTemplate.id, indices)
          const pending = forced.presets.sections
            .filter((preset) => preset.needsAnswer)
            .map((preset) => indexOf(preset.title))
            .filter((index) => index >= 0)
          if (pending.length > 0) pendingBy.set(presetTemplate.id, pending)
        }
        const result = await window.api.ai.planReport({
          request,
          templates: pool.map((template) => ({
            id: template.id,
            name: tx(template.name),
            description: tx(template.description),
            sections: template.sections.map((section) => tx(section.title)),
            ...(filledBy.has(template.id) ? { filled: filledBy.get(template.id) } : {}),
            ...(pendingBy.has(template.id) ? { pending: pendingBy.get(template.id) } : {})
          })),
          material: material || undefined,
          context: chatContextOf(session, request) || undefined
        })

        let parsed: unknown = null
        try {
          parsed = JSON.parse(result.raw)
        } catch {
          parsed = null
        }

        // 模型自己也判断「线索不够」时会给一个空壳计划：这时候别硬跑，改成追问
        if (parsed && typeof parsed === 'object') {
          const draft = parsed as { title?: unknown; steps?: unknown; texts?: unknown }
          const empty =
            (!draft.title || String(draft.title).trim() === '') &&
            (!Array.isArray(draft.steps) || draft.steps.length === 0) &&
            (!Array.isArray(draft.texts) || draft.texts.length === 0)
          if (empty) {
            const asked = replace({
              ...placeholder,
              text: tx(
                '做哪个实验的报告？给我一个实验名就行（比如「转动惯量」），或者把题目、数据发我。'
              ),
              at: new Date().toISOString(),
              engine: 'local',
              model: '',
              suggestions: [tx('用数据记录库里的表'), tx('我把数据贴上来')]
            })
            setActiveChat(asked)
            await saveSession(asked)
            return
          }
        }
        const plan = normalizePlan(parsed, {
          title: request.slice(0, 40),
          templateIds: templates.map((template) => template.id)
        })
        if (!plan) throw new Error(tx('模型给的计划不完整，换个说法再试一次'))
        // 用户点过模板就按他点的来，模型的偏好让位。
        // 注意：刚「记住/就用这一次」建好的模板还没进 templates 状态，所以除了 id 还要能把对象带进来，
        // 否则卡片会退回模型选的模板（1.0.1 里「就用这一次」不生效就是这个原因）。
        if (forced?.templateId) plan.templateId = forced.templateId
        const chosen = forced?.template ?? pool.find((template) => template.id === plan.templateId) ?? pool[0]
        const rest = pool.filter((template) => template.id !== chosen.id).slice(0, 3)
        const card: AgentPlanCard = {
          request,
          plan,
          options: [chosen, ...rest].map((template) => ({
            id: template.id,
            name: template.name,
            description: template.description
          })),
          ...(forced?.presets ? { presets: forced.presets } : {}),
          status: 'idle',
          done: 0,
          total: plan.steps.length + plan.texts.length
        }

        const finished = replace({
          ...placeholder,
          text: tx('计划排好了：{v1} 个计算步骤。选个模板就开工，之后全自动。', {
            v1: plan.steps.length
          }),
          at: new Date().toISOString(),
          plan: card
        })
        setActiveChat(finished)
        await saveSession(finished)
        // 用户已经点过模板、也给了数据：出完卡直接跑，不用再点「生成报告」
        if (forced) autoRunRef.current = { id: placeholder.id, templateId: plan.templateId }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        const failed = replace({
          ...placeholder,
          text: tx(
            '编排计划失败：{v1}\n\n先看看「设置 → 模型设置」里的接口和 Key，或者把要求写得更具体一点。',
            { v1: reason }
          ),
          at: new Date().toISOString(),
          engine: 'local',
          model: '',
          tone: 'error'
        })
        setActiveChat(failed)
        await saveSession(failed)
      }
    },
    [collectMaterial, saveSession, templates]
  )

  /** 第二步：跑 DAG、填模板、存盘，然后直接把用户送进报告 */
  offerPlanRef.current = offerPlan

  const runPlan = useCallback(
    async (targetId: string, templateId: string) => {
      const session = activeChat
      if (!session) return
      const target = session.messages.find((message) => message.id === targetId)
      if (!target?.plan || target.plan.status === 'running') return

      let current: ChatSession = session
      let card: AgentPlanCard = {
        ...target.plan,
        status: 'running',
        done: 0,
        total: Math.max(1, target.plan.plan.steps.length),
        log: [],
        error: undefined,
        reportId: undefined
      }
      // 计划跑起来之后用户可能还在发消息，所以每次都基于**最新**会话重画，
      // 不能用在 runPlan 开头抓到的快照——那样期间新增的消息会被整段覆盖掉
      //（1.0.2 里「对话里之前的消息莫名不见了」就是这么来的）。
      const paint = (): void => {
        const latest = activeChatRef.current
        const source = latest && latest.id === session.id ? latest : current
        const messages = source.messages.map((message) =>
          message.id === targetId ? { ...message, plan: { ...card, log: [...(card.log ?? [])] } } : message
        )
        // 这张计划卡已经不在了（被删掉或换了会话），就别再往回写
        if (!messages.some((message) => message.id === targetId && message.plan?.status === card.status)) {
          current = source
          return
        }
        current = { ...source, messages }
        setActiveChat(current)
      }
      paint()

      try {
        const outcome = await runReportPlan(
          { ...target.plan.plan, templateId },
          {
            onStep: (index) => {
              card = { ...card, done: index }
              paint()
            },
            onLog: (line) => {
              card = { ...card, log: [...(card.log ?? []), line] }
              paint()
            }
          },
          // 图上已有的正文/数据先抄进去，模型只补空缺段落
          target.plan.presets
        )
        card = { ...card, status: 'done', done: card.total, reportId: outcome.reportId }
        paint()
        await saveSession(current)
        await refreshReports()
        // 「只用这一次」的模板：报告已经落成独立副本，这里把它从模板库里撤掉
        if (temporaryTemplatesRef.current.includes(templateId)) {
          try {
            await window.api.template.remove(templateId)
            temporaryTemplatesRef.current = temporaryTemplatesRef.current.filter(
              (id) => id !== templateId
            )
            await refreshTemplates()
          } catch {
            /* 删不掉也不影响报告本身 */
          }
        }
        notify(tx('报告已生成，等待人工审核'), 'success')
        setView({ name: 'editor', id: outcome.reportId })
      } catch (error) {
        card = {
          ...card,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error)
        }
        paint()
        await saveSession(current)
      }
    },
    [activeChat, notify, refreshReports, refreshTemplates, saveSession]
  )

  // 计划卡刚出好就自动开工：等 activeChat 里真的出现这张卡再跑，避免拿到旧状态
  useEffect(() => {
    const job = autoRunRef.current
    if (!job) return
    const ready = activeChat?.messages.some((message) => message.id === job.id && message.plan)
    if (!ready) return
    autoRunRef.current = null
    const timer = window.setTimeout(() => void runPlan(job.id, job.templateId), 260)
    return () => window.clearTimeout(timer)
  }, [activeChat, runPlan])

  /**
   * 用户点了「记住这个模板 / 就用这一次」：
   * 先把草稿落成真模板（报告创建要用它的 id），再带着它去排计划。
   * 选「只用这一次」的，等报告生成完就从模板库里撤掉。
   */
  useDraftTemplateRef.current = (draft: TemplateDraft, remember: boolean) => {
    void (async () => {
      try {
        const parts = draftToTemplateParts(draft)
        const created = await window.api.template.create({
          name: draft.name,
          description: draft.description,
          sections: parts.sections,
          tables: parts.tables
        })
        await refreshTemplates()

        if (remember) {
          notify(tx('模板已记住，下次在模板库里直接选它'), 'success')
        } else {
          temporaryTemplatesRef.current.push(created.id)
          notify(tx('这套模板只在本次使用，不会留在模板库'), 'info')
        }

        /*
         * 图里已经写好的正文与表格数据：跟着计划卡走，生成时先抄进报告。
         * 正文不再用模型在草稿里重打的那份——JSON 二次转写会把 ν、−、上标吃掉，
         * 直接从这一轮消息保存的逐页转写里按标题切，保证一字不改。
         */
        const source = activeChatRef.current
        const lastUserMessage = source
          ? [...source.messages].reverse().find((message) => message.role === 'user')
          : undefined
        const presets = presetsFromDraft(draft, lastUserMessage?.ocr)
        const hasPresets = presets.sections.length > 0 || presets.tables.length > 0
        if (hasPresets) {
          draftPresetsRef.current[created.id] = presets
          notify(
            tx('已从图上抄下 {v1} 段正文、{v2} 张表', {
              v1: String(presets.sections.length),
              v2: String(presets.tables.length)
            }),
            'info'
          )
        }

        const base = activeChatRef.current
        if (!base) return
        const lastUser = [...base.messages].reverse().find((message) => message.role === 'user')
        await offerPlan(
          base,
          lastUser?.text || draft.name,
          lastUser?.attachments ?? [],
          settingsRef.current?.ai.model ?? '',
          {
            templateId: created.id,
            template: created,
            ...(hasPresets ? { presets } : {})
          }
        )
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('模板创建失败'), 'error')
      }
    })()
  }

  /**
   * 发送一条消息。
   * 斜杠指令与「AI 未配置」直接走本地引擎（快、确定、不花钱）；
   * 其余交给模型，失败自动回落到本地引擎。
   */
  const sendChat = useCallback(
    async (raw: string, attachments: ChatAttachment[] = [], baseOverride?: ChatSession) => {
      if (chatSending) return
      const text = raw.trim()
      if (!text && attachments.length === 0) return

      const current = settingsRef.current
      const useAi =
        aiReady &&
        current !== null &&
        current.ai.enabled &&
        (attachments.length > 0 || !text.startsWith('/'))

      stopSpeech()
      setSpeakingId(null)
      setChatSending(true)

      let session: ChatSession | null = null
      try {
        let base = baseOverride ?? activeChat ?? (await window.api.chat.create())
        // 「修改」了某条用户消息：从它开始重来，后面的回复一并丢掉
        const editTarget = editTargetRef.current
        if (editTarget) {
          editTargetRef.current = null
          const cut = base.messages.findIndex((message) => message.id === editTarget.id)
          if (cut >= 0) base = { ...base, messages: base.messages.slice(0, cut), pending: undefined }
        }
        const userMessage: ChatMessage = {
          id: messageId('m'),
          role: 'user',
          text,
          at: new Date().toISOString(),
          attachments: attachments.length > 0 ? attachments : undefined
        }
        const withUser: ChatSession = { ...base, messages: [...base.messages, userMessage] }
        session = withUser
        setActiveChat(withUser)

        /*
         * 图片：起一个「逐页转写」的活儿。
         *
         * 一次读全部图、逐页照抄，转写挂在这条消息上：
         *   · 要出报告时必须等它——材料少一页，报告就少一栏；
         *   · 只是问图里是什么，就让它和对话并行跑，回来再补到消息上，
         *     既不拖慢回答，后面几轮也还「看得见」这些图。
         */
        const imageAtts = attachments.filter((item) => item.kind === 'image' && item.dataUrl)
        // 20 张图会分 4 批读，可能要等两三分钟；先给句话，别让界面看起来像卡住了
        if (useAi && imageAtts.length > 0) {
          notify(
            tx('正在逐页读这 {v1} 张图，张数多时要等一会儿…', { v1: String(imageAtts.length) }),
            'info'
          )
        }
        const applyOcr = (target: ChatSession, ocr: string): ChatSession => ({
          ...target,
          messages: target.messages.map((message) =>
            message.id === userMessage.id ? { ...message, ocr } : message
          )
        })
        const ocrJob: Promise<{ text: string; pages: number }> =
          useAi && imageAtts.length > 0
            ? window.api.ai
                .readImages(imageAtts.map((item) => item.dataUrl as string))
                .then((read) => ({ text: read.text.trim(), pages: read.pages ?? 0 }))
                .catch((error: unknown) => {
                  notify(
                    tx('读图没成功：{v1}（这一轮仍让模型直接看图）', {
                      v1: error instanceof Error ? error.message : String(error)
                    }),
                    'error'
                  )
                  return { text: '', pages: 0 }
                })
            : Promise.resolve({ text: '', pages: 0 })
        if (imageAtts.length > 0) ocrJobsRef.current.set(userMessage.id, ocrJob)

        /** 读完全部页才算过关；少读一页就明说，别让用户以为都读到了 */
        const sayOcr = (result: { text: string; pages: number }, suffix = ''): void => {
          const want = imageAtts.length
          if (result.pages > 0 && result.pages < want) {
            notify(
              tx('只读到 {v1}/{v2} 页：有 {v3} 页没读出内容，建议补拍一张更清楚的', {
                v1: String(result.pages),
                v2: String(want),
                v3: String(want - result.pages)
              }),
              'error'
            )
            return
          }
          notify(
            tx('已逐页读完 {v1} 张图（{v2} 字）{v3}', {
              v1: String(want),
              v2: String(result.text.length),
              v3: suffix
            }),
            'success'
          )
        }

        const needsFullRead = useAi && imageAtts.length > 0 && (wantsReport(text) || Boolean(base.pending))
        if (needsFullRead) {
          const read = await ocrJob
          if (read.text) {
            session = applyOcr(session, read.text)
            setActiveChat(session)
            await saveSession(session)
            sayOcr(read)
          }
        } else if (useAi && imageAtts.length > 0) {
          // 后台补齐：不挡当前回答，但要保证结果落到最新会话上
          void ocrJob.then(async (read) => {
            if (!read.text) return
            const latest = activeChatRef.current
            if (!latest || !latest.messages.some((message) => message.id === userMessage.id)) return
            const updated = applyOcr(latest, read.text)
            setActiveChat(updated)
            await saveSession(updated)
            sayOcr(read, tx('，后面追问时我还记得'))
          })
        }

        // 上一轮点了「用 X 生成报告」：这条消息就是补实验与数据，补齐后直接出报告
        const pending = base.pending
        if (pending && useAi) {
          const merged = [pending.request, text].filter(Boolean).join('\n\n')
          const attachmentsReady = attachments.length > 0
          const hasNumbers = /\d/.test(merged) || attachmentsReady
          const withoutPending: ChatSession = { ...session, pending: undefined }
          setActiveChat(withoutPending)
          if (!hasNumbers) {
            // 还只有口头描述：再问一次，别拿空气去生成报告
            const again: ChatMessage = {
              id: messageId('m'),
              role: 'assistant',
              text: tx(
                '实验我知道了，但还没看到数据。把测量值贴上来（一行一条也行）、发张照片，或者告诉我用数据记录库里哪张表。',
                {}
              ),
              at: new Date().toISOString(),
              engine: 'local',
              suggestions: [tx('用数据记录库里的表'), tx('数据我拍照发你')]
            }
            const stalled: ChatSession = {
              ...session,
              messages: [...session.messages, again],
              pending
            }
            setActiveChat(stalled)
            await saveSession(stalled)
            setChatSending(false)
            return
          }
          await saveSession(withoutPending)
          await offerPlan(withoutPending, merged, attachments, current.ai.model, {
            templateId: pending.templateId,
            ...(draftPresetsRef.current[pending.templateId]
              ? { presets: draftPresetsRef.current[pending.templateId] }
              : {})
          })
          setChatSending(false)
          return
        }

        if (!useAi) {
          const reply = interpretCommand(text, contextRef.current)
          // 带附件但没接模型：说清楚为什么读不了，别假装看过了
          const notice =
            attachments.length > 0
              ? tx('图片和文件需要接入模型后才能读，先到「设置 → 模型设置」填一下接口和 Key。\n\n')
              : ''
          // 留一点节奏，避免回复瞬间蹦出来像假的
          await wait(280)
          const assistant: ChatMessage = {
            id: messageId('m'),
            role: 'assistant',
            text: `${notice}${reply.text}`.trim(),
            at: new Date().toISOString(),
            actions: reply.actions,
            suggestions: reply.suggestions,
            engine: 'local',
            tone: reply.tone
          }
          const finished: ChatSession = {
            ...session,
            messages: [...session.messages, assistant]
          }
          setActiveChat(finished)
          await saveSession(finished)
          setChatSending(false)
          if (reply.autoRun && reply.actions?.length === 1) {
            const action = reply.actions[0]
            window.setTimeout(() => runAction(action), 1000)
          }
          return
        }

        // 图里可能是一整份报告：先认出段落与表格结构，再问「记不记住」
        const images = attachments
          .filter((item) => item.kind === 'image' && item.dataUrl)
          .map((item) => item.dataUrl as string)
        // 刚才已经逐页转写过：直接把转写交给结构识别，省掉一次读图，
        // 也绕开「一次最多看 6 张」的限制
        const turnOcr = session.messages.find((message) => message.id === userMessage.id)?.ocr
        if (wantsReport(text) && (images.length > 0 || turnOcr)) {
          try {
            const drafted = await window.api.ai.draftTemplate({
              text: [text, turnOcr ?? ''].filter(Boolean).join('\n\n'),
              images: turnOcr ? [] : images
            })
            if (drafted.ok && drafted.draft) {
              const draft = drafted.draft
              const filled = draft.sections.filter((section) => (section.content ?? '').trim() !== '')
              const preview = draft.sections
                .slice(0, 9)
                .map(
                  (section, index) =>
                    `${index + 1}. ${section.title}${(section.content ?? '').trim() ? tx('（已有内容）') : ''}`
                )
                .join('\n')
              const tableLine = draft.tables.length
                ? '\n\n' + tx('表格：{v1}', {
                    v1: draft.tables.map((table) => table.name).join('、')
                  })
                : ''
              const carriedLine = filled.length
                ? tx('图上已经有 {v1} 段写好了，生成时会照抄进报告，只补剩下的。', {
                    v1: String(filled.length)
                  })
                : ''
              const message: ChatMessage = {
                id: messageId('m'),
                role: 'assistant',
                text: tx(
                  '我把图里的报告纸认成了模板：**{v1} 个段落**{v2}。{v5}\n\n{v3}{v4}\n\n要我记住它吗？记住之后在模板库里随时能选；只用这一次的话不会留在模板库。',
                  {
                    v1: String(draft.sections.length),
                    v2: draft.tables.length ? tx('、{v1} 张表', { v1: String(draft.tables.length) }) : '',
                    v3: preview,
                    v4: tableLine,
                    v5: carriedLine
                  }
                ),
                at: new Date().toISOString(),
                engine: 'local',
                actions: [
                  { kind: 'draft-template', draft, remember: true },
                  { kind: 'draft-template', draft, remember: false }
                ]
              }
              const withDraft: ChatSession = {
                ...session,
                messages: [...session.messages, message]
              }
              setActiveChat(withDraft)
              await saveSession(withDraft)
              setChatSending(false)
              return
            }
          } catch {
            // 认不出来就照常走下面的流程，别把发消息卡在这里
          }
        }

        // 要报告就交给报告智能体：先出模板卡，点一下就全自动跑完
        if (looksLikeReportRequest(text) && templates.length > 0) {
          // 光一句「生成实验报告」、上文又没有实验名、库里也没数据：先问一句，
          // 否则模型只能拿示例里那个实验顶上（这就是内容跑偏的来源之一）
          const contextText = chatContextOf(session, text)
          const noClue =
            contextText.trim() === '' && aiContext.datasets.length === 0 && attachments.length === 0
          if (isBareReportRequest(text) && noClue) {
            const ask: ChatMessage = {
              id: messageId('m'),
              role: 'assistant',
              text: tx(
                '做哪个实验的报告？给我一个实验名就行（比如「转动惯量」）；也可以先把数据贴上来，或者用数据记录库里已有的表。'
              ),
              at: new Date().toISOString(),
              engine: 'local',
              suggestions: [tx('用数据记录库里的表'), tx('我把数据贴上来')]
            }
            const next: ChatSession = { ...session, messages: [...session.messages, ask] }
            setActiveChat(next)
            await saveSession(next)
            setChatSending(false)
            return
          }
          // 「用 Simulink 做某某仿真并出报告」这种一句话要求：先让模型把仿真真跑一遍
          //（它会调 matlab.run），跑完自动接着排报告；已经有仿真结果时直接排。
          if (/simulink|matlab|仿真/i.test(text)) {
            const fresh = await latestMatlabDigest({ text })
            if (!fresh) {
              autoPlanAfterToolsRef.current = { request: text, attachments }
            } else {
              await offerPlan(session, text, attachments, current.ai.model)
              setChatSending(false)
              return
            }
          } else {
            await offerPlan(session, text, attachments, current.ai.model)
            setChatSending(false)
            return
          }
        }

        const systemPrompt = buildSystemPrompt(
          current.ai,
          current.ai.sendContext ? aiContext : null
        )
        const budget =
          current.ai.maxTokens > 0 ? Math.max(4000, current.ai.maxTokens * 4) : 16000
        // 历史只带文字，图片只在本轮发出去，免得每轮都重复上传截图
        const prior = session.messages
          .slice(0, -1)
          .filter((message) => message.text.trim() !== '' || (message.attachments?.length ?? 0) > 0)
          .map((message) => ({
            role: message.role,
            content: historyText({
              text: message.text,
              attachments: message.attachments,
              ocr: message.ocr
            })
          }))
        const messages = [
          { role: 'system' as const, content: systemPrompt },
          ...trimHistory(prior, budget),
          {
            role: 'user' as const,
            content: buildUserContent(text, attachments, budget)
          }
        ]

        const requestId = `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
        aiJobRef.current = { requestId, session }
        setPending({ text: '', model: current.ai.model })

        await window.api.ai.chat({ requestId, messages })
      } catch (error) {
        const job = aiJobRef.current
        if (job) {
          // 发起阶段就失败（地址不合法、未配置等）：仍然走统一收尾，让用户看到原因
          await finishAi({
            requestId: job.requestId,
            ok: false,
            text: '',
            model: '',
            ms: 0,
            error: error instanceof Error ? error.message : String(error)
          })
        } else {
          setChatSending(false)
          notify(error instanceof Error ? error.message : tx('发送失败'), 'error')
        }
      }
    },
    [
      activeChat,
      aiContext,
      aiReady,
      chatSending,
      finishAi,
      notify,
      offerPlan,
      runAction,
      saveSession,
      templates.length
    ]
  )

  const stopGenerating = useCallback(() => {
    const job = aiJobRef.current
    if (job) void window.api.ai.cancel(job.requestId).catch(() => undefined)
  }, [])

  const renameChat = useCallback(
    async (title: string) => {
      if (!activeChat) return
      try {
        const summary = await window.api.chat.rename(activeChat.id, title)
        setActiveChat({ ...activeChat, title: summary.title })
        setChats((previous) => previous.map((item) => (item.id === summary.id ? summary : item)))
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('重命名失败'), 'error')
      }
    },
    [activeChat, notify]
  )

  /* ------------------------------ 菜单 ------------------------------ */

  useEffect(() => {
    const off = window.api.app.onMenuAction((action) => {
      if (action === 'new-report') openCreateDialog()
      if (action === 'new-chat') newChat()
      if (action === 'settings') setView({ name: 'settings' })
      if (action === 'save') window.dispatchEvent(new Event('lab:save'))
      if (action === 'export-pdf') {
        window.dispatchEvent(new CustomEvent('lab:export', { detail: 'pdf' }))
      }
      if (action === 'about') {
        notify(`${APP_NAME} v${info?.version ?? '0.1.0'}`, 'info')
      }
    })
    return off
  }, [info?.version, newChat, notify, openCreateDialog])

  const navActive: NavKey = view.name === 'editor' ? 'reports' : view.name

  if (bootError) {
    return (
      <div className="app">
        <div className="empty" style={{ flex: 1 }}>
          <div className="empty-icon">
            <Icon name="info" size={24} />
          </div>
          <h3>{tx('应用初始化失败')}</h3>
          <p>{bootError}</p>
        </div>
      </div>
    )
  }

  return (
    <I18nContext.Provider value={t}>
      <div className={cx('app', toolMax && view.name === 'tools' && 'tool-max')}>
        <Sidebar
          active={navActive}
          reportCount={reports.length}
          templateCount={templates.length}
          version={info?.version ?? '0.1.0'}
          chats={chats}
          activeChatId={activeChat?.id ?? null}
          showRecent={settings?.showRecentChats ?? true}
          aiReady={aiReady}
          aiModel={settings?.ai.model ?? ''}
          onNavigate={navigate}
          onNewChat={newChat}
          onSelectChat={(id) => void openChat(id)}
          onDeleteChat={(id) => void deleteChat(id)}
        />

        <main className="main">
          {view.name === 'chat' ? (
            <ChatPage
              session={activeChat}
              context={context}
              sending={chatSending}
              pending={pending}
              aiReady={aiReady}
              model={settings?.ai.model ?? ''}
              showStarters={settings?.showStarters ?? true}
              speakingId={speakingId}
              onSend={(text, attachments) => void sendChat(text, attachments)}
              onAction={runAction}
              onRename={(title) => void renameChat(title)}
              onSpeak={(id, text) => void speakMessage(id, text)}
              onEdit={(id) => {
                editTargetRef.current = { id }
                // 修改 = 从这条重来，后面的回复会被丢掉；先让人知道要丢几条
                const list = activeChat?.messages ?? []
                const index = list.findIndex((message) => message.id === id)
                const dropped = index >= 0 ? list.length - index - 1 : 0
                if (dropped > 0) {
                  notify(
                    tx('原文已放回输入框；发送后会从这条重来，后面 {v1} 条消息会被丢掉。', {
                      v1: String(dropped)
                    }),
                    'info'
                  )
                }
              }}
              onStop={stopGenerating}
              onConfigure={() => setView({ name: 'settings', section: 'model' })}
              onNotify={notify}
              onRunPlan={(id, templateId) => void runPlan(id, templateId)}
            />
          ) : null}

          {view.name === 'reports' ? (
            <ReportsPage
              reports={reports}
              onRequestCreate={openCreateDialog}
              onOpen={(id) => setView({ name: 'editor', id })}
              onDuplicate={(id) => void duplicateReport(id)}
              onDelete={removeReport}
            />
          ) : null}

          {view.name === 'editor' ? (
            <EditorPage
              key={view.id}
              reportId={view.id}
              autoSave={settings?.autoSave ?? true}
              notify={notify}
              onBack={() => setView({ name: 'reports' })}
              onChanged={() => void refreshReports()}
            />
          ) : null}

          {view.name === 'tools' ? (
            <ToolsPage
              notify={notify}
              openTool={view.toolId ? { id: view.toolId, nonce: view.nonce ?? 0 } : null}
              maximized={toolMax}
              onToggleMax={setToolMax}
            />
          ) : null}

          {view.name === 'templates' ? (
            <TemplatesPage
              templates={templates}
              notify={notify}
              onUseTemplate={(templateId) => void createReport(templateId)}
              onRefresh={refreshTemplates}
            />
          ) : null}

          {view.name === 'settings' && settings ? (
            <SettingsPage
              settings={settings}
              info={info}
              templates={templates}
              initialSection={view.section}
              notify={notify}
              onSave={saveSettings}
              onReset={resetSettings}
              onClearData={clearContent}
              onOpenDataDir={openDataDir}
              onOpenExternal={(url) => void window.api.app.openExternal(url).catch(() => undefined)}
            />
          ) : null}
        </main>

        {createOpen ? (
          <Modal
            title={tx('新建实验报告')}
            description={tx('选择一套模板作为报告结构，创建后仍可增删段落与数据表。')}
            wide
            onClose={() => setCreateOpen(false)}
            footer={
              <>
                <button className="btn" onClick={() => setCreateOpen(false)}>
                  取消
                </button>
                <button
                  className="btn primary"
                  onClick={() => void createReport(pickedTemplate)}
                  disabled={creating || !pickedTemplate}
                >
                  {creating ? tx('创建中…') : tx('创建并开始填写')}
                </button>
              </>
            }
          >
            <div className="tpl-pick">
              {templates.map((template) => (
                <button
                  key={template.id}
                  className={pickedTemplate === template.id ? 'tpl-pick-item active' : 'tpl-pick-item'}
                  onClick={() => setPickedTemplate(template.id)}
                >
                  <Icon
                    name={pickedTemplate === template.id ? 'check' : 'template'}
                    size={15}
                    style={{
                      color: pickedTemplate === template.id ? 'var(--accent)' : 'var(--text-3)'
                    }}
                  />
                  <div>
                    <div className="name">{tx(template.name)}</div>
                    <div className="desc">{tx(template.description)}</div>
                  </div>
                </button>
              ))}
            </div>
          </Modal>
        ) : null}

        <ToastLayer items={toasts} />
      </div>
    </I18nContext.Provider>
  )
}
