import { WindowControls } from '../components/WindowControls'
import { tx } from '../lib/text'
import { chatToolLabel } from '@shared/chatTools'
import { CellText, ScriptText } from '../components/RichText'
import { RichContent } from '../components/RichContent'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { ChatAction, ChatAttachment, ChatMessage, ChatSession, PickedFile } from '@shared/types'
import { ASSISTANT_COMMANDS, type AssistantContext } from '@shared/assistant'
import { Icon, type IconName } from '../components/Icon'
import { PlanCard } from '../components/PlanCard'
import { cx, formatRelative } from '../lib/format'
import { useI18n } from '../lib/i18n'
import { blobToDataUrl, canRecord, startRecorder, type Recorder } from '../lib/voice'
import { BrandMark } from '../components/BrandMark'

interface Props {
  session: ChatSession | null
  context: AssistantContext
  sending: boolean
  /** 正在流式生成的内容；null 表示这一轮已经结束 */
  pending: { text: string; model: string } | null
  aiReady: boolean
  model: string
  showStarters: boolean
  speakingId: string | null
  onSend: (text: string, attachments: ChatAttachment[]) => void
  onAction: (action: ChatAction) => void
  onRename: (title: string) => void
  onSpeak: (messageId: string, text: string) => void
  /** 修改/重做：把消息放回输入框，发送时从它开始重来 */
  onEdit: (messageId: string) => void
  onStop: () => void
  onConfigure: () => void
  onNotify: (text: string, tone?: 'info' | 'success' | 'error') => void
  /** 点计划卡片上的模板：立即执行这份报告计划 */
  onRunPlan: (messageId: string, templateId: string) => void
}

const VIEW_LABEL: Record<'reports' | 'tools' | 'templates' | 'settings', string> = {
  reports: '实验报告',
  tools: '基础工具',
  templates: '模板库',
  settings: '设置'
}

const ACTION_ICON: Record<ChatAction['kind'], IconName> = {
  'new-report': 'plus',
  'report-agent': 'spark',
  'open-report': 'doc',
  'open-tool': 'tool',
  navigate: 'grid',
  'create-matlab-project': 'chart',
  'tool-call': 'spark',
  'draft-template': 'template'
}

function actionLabel(action: ChatAction): string {
  if (action.kind === 'report-agent') {
    return action.templateName
      ? tx('用「{v1}」生成报告', { v1: action.templateName })
      : tx('生成报告')
  }
  if (action.kind === 'new-report') {
    return action.templateName ? tx('用「{v1}」新建', { v1: action.templateName }) : '新建空白报告'
  }
  if (action.kind === 'open-report') return tx('打开「{v1}」', { v1: action.title })
  if (action.kind === 'open-tool') return tx('打开 {v1}', { v1: action.name })
  if (action.kind === 'create-matlab-project') return tx('创建项目「{v1}」', { v1: action.name })
  if (action.kind === 'tool-call') return action.title || chatToolLabel(action.toolId)
  if (action.kind === 'draft-template') {
    return action.remember ? tx('记住这个模板') : tx('就用这一次')
  }
  return tx('去{view}', { view: tx(VIEW_LABEL[action.view]) })
}

/** 行内 **加粗** 与 tx('代码')，够聊天用，不引整包 markdown */
/**
 * 聊天正文与报告正文共用同一个渲染器（RichContent）。
 *
 * 以前这里是手写的一行行处理，只认 `**加粗**` 与 `` `代码` ``：
 * 模型用 `\(...\)` / `$...$` 写的公式、``` 代码块、markdown 表格全都原样露出符号，
 * 看起来就是一坨「乱码」。统一到 RichContent 之后，公式变成真公式、表格变成真表格。
 */
function MessageBody({ text, caret }: { text: string; caret?: boolean }) {
  // `· xxx` 是本地引擎的项目符号，换成带圆点的样式
  const normalized = text.replace(/^· /gm, '- ')
  return (
    <div className="chat-text">
      <RichContent content={normalized} />
      {caret ? <span className="chat-caret" /> : null}
    </div>
  )
}

/**
 * 流式过程中把动作代码块藏掉。
 * 模型是一个字符一个字符吐的，`easyactions` 这段协议不该让用户看见；
 * 同时要容忍只吐了前几个反引号的情况，否则会闪一下「```」。
 */
/**
 * 流式输出时把动作协议藏起来。
 *
 * 以前的判断是「看最后一个 ``` 之后像不像协议」，结果协议块**写完**那一刻
 * （```easyactions {json} ```）最后一段是闭合围栏，反而被判成正文，
 * 整段 JSON 直接闪在气泡里——用户看到的就是「回复成代码」。
 * 现在只要出现过协议开头就整体裁掉：协议块永远在末尾，结束时会解析成正文重画。
 */
function visibleStream(text: string): string {
  const protocol = /`{3}\s*easyactions?/i.exec(text)
  if (protocol) return text.slice(0, protocol.index).trimEnd()

  // 围栏还在写（``` 或 ```eas 这种半截），先把它藏掉
  const tail = /`{3}\s*([A-Za-z]{0,10})$/.exec(text)
  if (tail) {
    const word = tail[1] ?? ''
    if (word === '' || 'easyactions'.startsWith(word.toLowerCase())) {
      return text.slice(0, text.length - tail[0].length).trimEnd()
    }
  }
  return text
}

function Typing({ label }: { label: string }) {
  return (
    <div className="chat-typing" aria-label={label}>
      <span />
      <span />
      <span />
    </div>
  )
}

/* ------------------------------ 附件 ------------------------------ */

/**
 * 一轮最多带几个附件。
 *
 * 实验报告常是「一摞照片」：6 页报告纸 + 几张手写数据就是 10 张往上，
 * 6 个根本不够（用户明确要求放到 20）。读图这一步会按 6 张一批自动分批，
 * 所以 20 张不会撞到单次请求的图片上限。
 */
const ATTACH_LIMIT = 20
const IMAGE_LIMIT = 8 * 1024 * 1024
const TEXT_CHARS = 20000

function attachId(): string {
  return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function prettySize(size?: number): string {
  if (!size) return ''
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/** 系统选择框返回的 → 会话里的附件 */
function fromPicked(file: PickedFile): ChatAttachment {
  return {
    id: attachId(),
    name: file.name,
    kind: file.kind,
    mime: file.mime,
    size: file.size,
    dataUrl: file.dataUrl,
    text: file.text,
    path: file.path,
    truncated: file.truncated
  }
}

/** 拖拽 / 粘贴进来的 File → 附件：内容在渲染进程自己读，不必再绕主进程 */
async function fromFile(file: File): Promise<ChatAttachment> {
  const base = { id: attachId(), name: file.name || tx('粘贴的图片'), size: file.size, mime: file.type }
  if (file.type.startsWith('image/')) {
    if (file.size > IMAGE_LIMIT) throw new Error(tx('图片超过 8 MB'))
    const dataUrl = await blobToDataUrl(file)
    return { ...base, kind: 'image', dataUrl }
  }
  const textLike =
    file.type.startsWith('text/') ||
    /\.(txt|md|markdown|csv|tsv|json|log|yml|yaml|tex|m|py|js|ts)$/i.test(file.name)
  if (textLike && file.size <= 2 * 1024 * 1024) {
    const raw = await file.text()
    const text = raw.slice(0, TEXT_CHARS)
    return { ...base, kind: 'text', text, truncated: text.length < raw.length }
  }
  return { ...base, kind: 'file' }
}

/** 用户消息里的链接要能点开（走系统浏览器），其余仍是纯文本 */
function LinkText({ text }: { text: string }) {
  const chunks = text.split(/(https?:\/\/[^\s，。；）)]+)/g)
  return (
    <>
      {chunks.map((chunk, index) =>
        /^https?:\/\//.test(chunk) ? (
          <button
            key={index}
            className="chat-link"
            title={chunk}
            onClick={() => void window.api.app.openExternal(chunk).catch(() => undefined)}
          >
            {chunk}
          </button>
        ) : (
          <span key={index}>{chunk}</span>
        )
      )}
    </>
  )
}

function AttachmentList({ items, compact }: { items: ChatAttachment[]; compact?: boolean }) {
  if (items.length === 0) return null
  return (
    <div className={cx('chat-attachments', compact && 'compact')}>
      {items.map((item) =>
        item.kind === 'image' && item.dataUrl ? (
          <img key={item.id} className="chat-attach-img" src={item.dataUrl} alt={item.name} />
        ) : (
          <span key={item.id} className={cx('chat-attach-chip', item.kind)}>
            <Icon name={item.kind === 'text' ? 'doc' : 'folder'} size={12} />
            <b>{item.name}</b>
            {item.size ? <em>{prettySize(item.size)}</em> : null}
          </span>
        )
      )}
    </div>
  )
}

export function ChatPage({
  session,
  context,
  sending,
  pending,
  aiReady,
  model,
  showStarters,
  speakingId,
  onSend,
  onAction,
  onRename,
  onSpeak,
  onEdit,
  onStop,
  onConfigure,
  onNotify,
  onRunPlan
}: Props) {
  const t = useI18n()
  const [draft, setDraft] = useState('')
  const [slashIndex, setSlashIndex] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const [recorder, setRecorder] = useState<Recorder | null>(null)
  const [busy, setBusy] = useState('')
  const [dragging, setDragging] = useState(false)

  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const scrolledRef = useRef(false)

  /** 引用一条消息：把摘录塞到输入框最前面，模型能直接看到「在说哪一段」 */
  const quoteMessage = (text: string): void => {
    const excerpt = text
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80)
    if (!excerpt) return
    setDraft((previous) => `【引用】${excerpt}\n\n${previous}`)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  /** 修改一条用户消息：原文回填输入框，发送时由 App 从这条开始截断重来 */
  const editMessage = (id: string, text: string): void => {
    setDraft(text)
    onEdit(id)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  /** 右键菜单：位置 + 作用对象 */
  const [menu, setMenu] = useState<{ x: number; y: number; message: ChatMessage } | null>(null)

  const openMenu = (event: ReactMouseEvent, message: ChatMessage): void => {
    event.preventDefault()
    setMenu({ x: event.clientX, y: event.clientY, message })
  }

  const copyText = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      onNotify(t('chat.copied'), 'success')
    } catch {
      onNotify(t('chat.copyFailed'), 'error')
    }
  }

  /** 重做：把这条回复前面那条用户消息放回输入框，用户可以补新提示词再发 */
  const redoFrom = (messageId: string): void => {
    const list = session?.messages ?? []
    const index = list.findIndex((message) => message.id === messageId)
    if (index < 0) return
    for (let cursor = index; cursor >= 0; cursor -= 1) {
      if (list[cursor].role === 'user') {
        editMessage(list[cursor].id, list[cursor].text)
        return
      }
    }
  }

  const messages = session?.messages ?? []
  const hasMessages = messages.length > 0

  const starters: Array<{ icon: IconName; title: string; hint: string; prompt: string }> = [
    {
      icon: 'doc',
      title: t('chat.starter.report'),
      hint: t('chat.starter.reportHint'),
      prompt: tx('新建一份实验报告')
    },
    {
      icon: 'ruler',
      title: t('chat.starter.sigfig'),
      hint: t('chat.starter.sigfigHint'),
      prompt: tx('打开有效数字修约')
    },
    {
      icon: 'alert',
      title: t('chat.starter.validator'),
      hint: t('chat.starter.validatorHint'),
      prompt: tx('打开数据校检')
    },
    {
      icon: 'spark',
      title: t('chat.starter.matlab'),
      hint: t('chat.starter.matlabHint'),
      prompt: tx('打开 MATLAB')
    }
  ]

  const slashMatches = useMemo(() => {
    if (slashDismissed || !draft.startsWith('/') || draft.includes(' ')) return []
    const token = draft.slice(1).toLowerCase()
    return ASSISTANT_COMMANDS.filter((item) => item.command.slice(1).startsWith(token))
  }, [draft, slashDismissed])

  // 新消息 / 生成中：贴到底部。首次进入（含切换会话）直接跳到底，不做动画
  useEffect(() => {
    const first = !scrolledRef.current
    scrolledRef.current = true
    endRef.current?.scrollIntoView({ block: 'end', behavior: first ? 'auto' : 'smooth' })
  }, [messages.length, sending, pending?.text.length, session?.id])

  // 切会话时重置输入框，防止把草稿发到另一个会话里
  useEffect(() => {
    setDraft('')
    setAttachments([])
    setSlashDismissed(false)
    setRenaming(false)
    scrolledRef.current = false
    inputRef.current?.focus()
  }, [session?.id])

  // 离开页面时别让麦克风一直开着
  useEffect(() => {
    return () => {
      recorder?.cancel()
    }
  }, [recorder])

  useEffect(() => {
    if (renaming) return
    inputRef.current?.focus()
  }, [renaming])

  const submit = useCallback(
    (text?: string) => {
      const value = (text ?? draft).trim()
      // 从模板/建议点进来的调用不带附件，只发文字
      const sent = text === undefined ? attachments : []
      if ((!value && sent.length === 0) || sending) return
      onSend(value, sent)
      setDraft('')
      setAttachments([])
      setSlashDismissed(false)
      setSlashIndex(0)
      window.requestAnimationFrame(() => {
        if (inputRef.current) inputRef.current.style.height = 'auto'
      })
    },
    [attachments, draft, onSend, sending]
  )

  /** 把文件塞进待发送列表：统一限个数，超出的提示一下 */
  const acceptFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return
      const converted: ChatAttachment[] = []
      for (const file of files) {
        try {
          converted.push(await fromFile(file))
        } catch (error) {
          onNotify(
            t('chat.attachFailed', {
              error: error instanceof Error ? error.message : String(error)
            }),
            'error'
          )
        }
      }
      if (converted.length === 0) return
      setAttachments((previous) => {
        const next = [...previous, ...converted]
        if (next.length > ATTACH_LIMIT) onNotify(tx('最多带 {v1} 个附件', { v1: ATTACH_LIMIT }), 'error')
        return next.slice(0, ATTACH_LIMIT)
      })
    },
    [onNotify, t]
  )

  const pickAttachments = useCallback(async () => {
    try {
      const picked = await window.api.app.pickFiles('any')
      if (picked.length === 0) return
      setAttachments((previous) => [...previous, ...picked.map(fromPicked)].slice(0, ATTACH_LIMIT))
    } catch (error) {
      onNotify(error instanceof Error ? error.message : tx('选择文件失败'), 'error')
    }
  }, [onNotify])

  /** 麦克风：第一次点开始录，第二次点结束并转文字 */
  const toggleRecord = useCallback(async () => {
    if (!aiReady) {
      onNotify(t('chat.voiceNeedsAi'), 'error')
      return
    }
    if (!canRecord()) {
      onNotify(tx('当前环境不支持录音'), 'error')
      return
    }
    if (recorder) {
      const current = recorder
      setRecorder(null)
      setBusy(t('chat.transcribing'))
      try {
        const blob = await current.stop()
        const dataUrl = await blobToDataUrl(blob)
        const result = await window.api.ai.transcribe(dataUrl, current.mime)
        setDraft((previous) => (previous.trim() ? `${previous.trim()} ${result.text}` : result.text))
      } catch (error) {
        onNotify(error instanceof Error ? error.message : tx('语音识别失败'), 'error')
      } finally {
        setBusy('')
      }
      return
    }
    try {
      setRecorder(await startRecorder())
    } catch (error) {
      onNotify(error instanceof Error ? error.message : tx('打不开麦克风'), 'error')
    }
  }, [aiReady, onNotify, recorder, t])

  const applyCommand = useCallback(
    (command: string) => {
      // /help、/stat 不需要参数，直接发；其余把光标留在后面等输入
      if (command === '/help' || command === '/stat') {
        submit(command)
        return
      }
      setDraft(`${command} `)
      setSlashIndex(0)
      window.requestAnimationFrame(() => inputRef.current?.focus())
    },
    [submit]
  )

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (slashMatches.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setSlashIndex((index) => (index + 1) % slashMatches.length)
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setSlashIndex((index) => (index - 1 + slashMatches.length) % slashMatches.length)
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          applyCommand(slashMatches[Math.min(slashIndex, slashMatches.length - 1)].command)
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          setSlashDismissed(true)
          return
        }
      }

      if (event.key === 'Enter' && !event.shiftKey) {
        // 中文输入法选词时的回车不能当发送
        if (event.nativeEvent.isComposing) return
        event.preventDefault()
        submit()
      }
    },
    [applyCommand, slashIndex, slashMatches, submit]
  )

  const resize = useCallback((element: HTMLTextAreaElement) => {
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, 148)}px`
  }, [])

  const commitRename = useCallback(() => {
    const value = titleDraft.trim()
    if (value) onRename(value)
    setRenaming(false)
  }, [onRename, titleDraft])

  const recentReports = context.reports.slice(0, 3)
  const title = session?.title ?? t('chat.untitled')

  return (
    <div className={cx('chat', !hasMessages && 'chat-blank')}>
      {menu
        ? createPortal(
            <div
              className="ctx-layer"
              onMouseDown={() => setMenu(null)}
              onContextMenu={(event) => {
                event.preventDefault()
                setMenu(null)
              }}
            >
              <div
                className="ctx-menu"
                style={{ left: menu.x, top: menu.y }}
                onMouseDown={(event) => event.stopPropagation()}
              >
                <button
                  onClick={() => {
                    void copyText(menu.message.text)
                    setMenu(null)
                  }}
                >
                  {t('chat.copy')}
                </button>
                <button
                  onClick={() => {
                    quoteMessage(menu.message.text)
                    setMenu(null)
                  }}
                >
                  {t('chat.quote')}
                </button>
                {menu.message.role === 'user' ? (
                  <button
                    onClick={() => {
                      editMessage(menu.message.id, menu.message.text)
                      setMenu(null)
                    }}
                  >
                    {t('chat.edit')}
                  </button>
                ) : (
                  <button
                    onClick={() => {
                      redoFrom(menu.message.id)
                      setMenu(null)
                    }}
                  >
                    {t('chat.redo')}
                  </button>
                )}
              </div>
            </div>,
            document.body
          )
        : null}
      <header className="chat-header drag">
        <div className="chat-heading">
          {renaming ? (
            <input
              className="chat-title-input no-drag"
              value={titleDraft}
              autoFocus
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={commitRename}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitRename()
                if (event.key === 'Escape') setRenaming(false)
              }}
            />
          ) : (
            <div
              className="chat-title"
              title={hasMessages ? t('chat.renameHint') : undefined}
              onDoubleClick={() => {
                if (!session) return
                setTitleDraft(session.title)
                setRenaming(true)
              }}
            >
              {title}
            </div>
          )}
          <div className="chat-sub">
            {hasMessages
              ? t('chat.meta', {
                  n: messages.length,
                  time: formatRelative(session?.updatedAt ?? '')
                })
              : aiReady
                ? t('chat.aiReady')
                : t('chat.localOnly')}
          </div>
        </div>

        <div className="chat-head-actions no-drag">
          {/* 连上之后模型名挪到左下角版本号旁边，顶栏只留「未配置」的行动提示 */}
          {aiReady ? null : (
            <button className="chat-engine warn" onClick={onConfigure} title={t('chat.configure')}>
              <Icon name="spark" size={12} />
              {t('chat.engineLocal')}
              <span className="chat-engine-go">{t('chat.configure')}</span>
            </button>
          )}
        </div>

        <WindowControls />
      </header>

      <div className={cx('chat-body', !hasMessages && 'empty')}>
        {!hasMessages ? (
          <div className="chat-welcome">
            <BrandMark size={46} className="chat-welcome-mark" />
            <h1>{t('chat.welcomeTitle')}</h1>
            <p className="chat-welcome-sub">
              {aiReady
                ? t('chat.welcomeSubAi', { model })
                : t('chat.welcomeSubLocal')}
            </p>

            {showStarters ? (
              <div className="chat-starters">
                {starters.map((item) => (
                  <button
                    key={item.title}
                    className="chat-starter"
                    disabled={sending}
                    onClick={() => submit(item.prompt)}
                  >
                    <span className="chat-starter-icon">
                      <Icon name={item.icon} size={15} />
                    </span>
                    <span className="chat-starter-text">
                      <b>{item.title}</b>
                      <em>{item.hint}</em>
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            {recentReports.length > 0 ? (
              <div className="chat-recent">
                <span>{t('chat.continueLast')}</span>
                {recentReports.map((report) => (
                  <button
                    key={report.id}
                    className="chat-recent-item"
                    title={report.title}
                    onClick={() =>
                      onAction({ kind: 'open-report', reportId: report.id, title: report.title })
                    }
                  >
                    <Icon name="clock" size={12} />
                    {/* 标题单独包一层：flex 容器里的裸文字不会走 text-overflow，会被硬切掉 */}
                    <span className="chat-recent-text">{report.title}</span>
                  </button>
                ))}
              </div>
            ) : null}

            <div className="chat-welcome-tip">{t('chat.welcomeTip')}</div>
          </div>
        ) : (
          <div className="chat-thread">
            {messages.map((message) => (
              <Message
                key={message.id}
                message={message}
                speaking={speakingId === message.id}
                onAction={onAction}
                onSuggest={submit}
                onSpeak={onSpeak}
                onRunPlan={onRunPlan}
                onMenu={openMenu}
              />
            ))}

            {pending ? (
              <div className="chat-row bot streaming">
                <BrandMark size={26} className="chat-avatar" />
                <div className="chat-main">
                  {visibleStream(pending.text) ? (
                    <MessageBody text={visibleStream(pending.text)} caret />
                  ) : (
                    <Typing label={t('chat.thinking')} />
                  )}
                  {pending.text.length >= 2048 ? (
                    <p className="chat-output-hint">
                      {t('chat.outputHint').replace('{n}', String(pending.text.length))}
                    </p>
                  ) : null}
                  <div className="chat-meta">
                    <span>{pending.model || t('chat.engineAi')}</span>
                    <span>{t('chat.generating')}</span>
                  </div>
                </div>
              </div>
            ) : sending ? (
              <div className="chat-row bot">
                <BrandMark size={26} className="chat-avatar" />
                <div className="chat-main">
                  <Typing label={t('chat.thinking')} />
                </div>
              </div>
            ) : null}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <div className="chat-compose">
        <div className="chat-compose-inner">
          {slashMatches.length > 0 ? (
            <div className="chat-slash">
              <div className="chat-slash-head">{t('chat.slashHead')}</div>
              {slashMatches.map((item, index) => (
                <button
                  key={item.command}
                  className={cx('chat-slash-item', index === slashIndex && 'active')}
                  onMouseEnter={() => setSlashIndex(index)}
                  onClick={() => applyCommand(item.command)}
                >
                  <code>{item.command}</code>
                  <span className="chat-slash-label">{item.label}</span>
                  <span className="chat-slash-hint">{item.hint}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div
            className={cx('chat-box', dragging && 'dragging')}
            onDragOver={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              void acceptFiles(Array.from(event.dataTransfer.files))
            }}
          >
            {attachments.length > 0 ? (
              <div className="chat-attach-strip">
                {attachments.map((item) => (
                  <span key={item.id} className={cx('chat-attach-item', item.kind)}>
                    {item.kind === 'image' && item.dataUrl ? (
                      <img src={item.dataUrl} alt={item.name} />
                    ) : (
                      <Icon name={item.kind === 'text' ? 'doc' : 'folder'} size={13} />
                    )}
                    <span className="chat-attach-name" title={item.name}>
                      {item.name}
                    </span>
                    <button
                      className="chat-attach-x"
                      title={t('chat.removeAttachment')}
                      onClick={() =>
                        setAttachments((previous) => previous.filter((one) => one.id !== item.id))
                      }
                    >
                      <Icon name="close" size={10} />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            <textarea
              ref={inputRef}
              value={draft}
              rows={1}
              placeholder={t('chat.placeholder')}
              onChange={(event) => {
                setDraft(event.target.value)
                setSlashDismissed(false)
                setSlashIndex(0)
                resize(event.target)
              }}
              onKeyDown={onKeyDown}
              onPaste={(event) => {
                const files = Array.from(event.clipboardData?.files ?? [])
                if (files.length === 0) return
                event.preventDefault()
                void acceptFiles(files)
              }}
            />
            <div className="chat-box-foot">
              <div className="chat-tools">
                <button
                  className="chat-tool"
                  onClick={() => void pickAttachments()}
                  disabled={sending}
                  title={t('chat.attach')}
                  type="button"
                >
                  <Icon name="plus" size={13} />
                </button>
                <button
                  className={cx('chat-tool', recorder && 'recording', busy && 'busy')}
                  onClick={() => void toggleRecord()}
                  disabled={Boolean(busy)}
                  title={recorder ? t('chat.recording') : t('chat.record')}
                  type="button"
                >
                  <Icon name={recorder ? 'stop' : 'mic'} size={13} />
                </button>
                {recorder ? (
                  <span className="chat-rec">
                    <i /> {t('chat.recording')}
                  </span>
                ) : busy ? (
                  <span className="chat-rec">{busy}</span>
                ) : (
                  <span className="chat-box-hint">{t('chat.hint')}</span>
                )}
              </div>
              {pending ? (
                <button className="chat-send stop" onClick={onStop} title={t('chat.stopGenerating')}>
                  <Icon name="stop" size={12} />
                </button>
              ) : (
                <button
                  className="chat-send"
                  disabled={(!draft.trim() && attachments.length === 0) || sending}
                  onClick={() => submit()}
                  title={t('chat.send')}
                >
                  <Icon name="send" size={14} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function Message({
  message,
  speaking,
  onAction,
  onSuggest,
  onSpeak,
  onRunPlan,
  onMenu
}: {
  message: ChatMessage
  speaking: boolean
  onAction: (action: ChatAction) => void
  onSuggest: (text: string) => void
  onSpeak: (messageId: string, text: string) => void
  onRunPlan: (messageId: string, templateId: string) => void
  onMenu: (event: ReactMouseEvent, message: ChatMessage) => void
}) {
  const t = useI18n()

  if (message.role === 'user') {
    const attachments = message.attachments ?? []
    const images = attachments.filter((item) => item.kind === 'image')
    return (
      <div className="chat-row user" onContextMenu={(event) => onMenu(event, message)}>
        <div className={cx('chat-bubble', attachments.length > 0 && 'with-attachments')}>
          {attachments.length > 0 ? <AttachmentList items={attachments} /> : null}
          {message.text.trim() ? (
            <div className="chat-bubble-text">
              <LinkText text={message.text} />
            </div>
          ) : null}
          {/*
            识别结果摊开给用户看：读了几页、每页读到什么，一眼能核对。
            以前这类信息只活在模型上下文里，少读一页用户完全看不出来。
          */}
          {message.ocr?.trim() ? (
            <details className="chat-ocr">
              <summary>
                <Icon name="eye" size={12} />
                {tx('已识别 {v1} 张图 · {v2} 字（点击核对）', {
                  v1: String(images.length || 1),
                  v2: String(message.ocr.trim().length)
                })}
              </summary>
              <pre>{message.ocr.trim()}</pre>
            </details>
          ) : null}
        </div>
      </div>
    )
  }

  const source = message.engine === 'ai' ? (message.model ?? t('chat.engineAi')) : t('chat.engineLocal')

  return (
    <div
      className={cx('chat-row bot', message.tone === 'error' && 'error')}
      onContextMenu={(event) => onMenu(event, message)}
    >
      <BrandMark size={26} className="chat-avatar" />
      <div className="chat-main">
        <MessageBody text={message.text} />

        {message.plan ? (
          <PlanCard
            card={message.plan}
            onRun={(templateId) => onRunPlan(message.id, templateId)}
            onOpen={(reportId) => onAction({ kind: 'open-report', reportId, title: message.plan?.plan.title ?? '' })}
          />
        ) : null}

        {message.tools && message.tools.length > 0 ? (
          <div className="chat-runs">
            {message.tools.map((tool, index) => (
              <div key={`${tool.toolId}-${index}`} className={cx('chat-run', !tool.ok && 'failed')}>
                <div className="chat-run-head">
                  <Icon name={tool.ok ? 'check' : 'alert'} size={12} />
                  <span>{tool.title}</span>
                </div>
                {tool.lines && tool.lines.length > 0 ? (
                  <div className="chat-run-lines">
                    {tool.lines.map((line, lineIndex) => (
                      <div key={lineIndex} className="chat-run-line">
                        <RichContent content={line} />
                      </div>
                    ))}
                  </div>
                ) : null}
                {tool.table ? (
                  <div className="chat-run-table-wrap">
                    <table className="chat-run-table">
                      <thead>
                        <tr>
                          {tool.table.columns.map((column) => (
                            <th key={column}>
                              <ScriptText text={column} />
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {tool.table.rows.map((row, rowIndex) => (
                          <tr key={rowIndex}>
                            {row.map((cell, cellIndex) => (
                              <td key={cellIndex}>
                                <CellText raw={cell} />
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                {tool.image ? (
                  <img className="chat-run-image" src={tool.image} alt={tool.title} />
                ) : null}
                {tool.note ? <p className="chat-run-note">{tool.note}</p> : null}
              </div>
            ))}
          </div>
        ) : null}

        {message.actions && message.actions.some((item) => item.kind !== 'tool-call') ? (
          <div className="chat-actions">
            {message.actions
              // tool-call 已经自动执行过，不再给按钮，免得点一下又入库一遍
              .filter((item) => item.kind !== 'tool-call')
              .map((action, index) => (
              <button
                key={`${action.kind}-${index}`}
                className="chat-action"
                onClick={() => onAction(action)}
              >
                  <Icon name={ACTION_ICON[action.kind]} size={13} />
                  {actionLabel(action)}
                </button>
              ))}
          </div>
        ) : null}

        {message.suggestions && message.suggestions.length > 0 ? (
          <div className="chat-chips">
            {message.suggestions.map((suggestion) => (
              <button key={suggestion} className="chat-chip" onClick={() => onSuggest(suggestion)}>
                {suggestion}
              </button>
            ))}
          </div>
        ) : null}

        <div className="chat-meta">
          <span>{source}</span>
          <span>{formatRelative(message.at)}</span>
          <button
            className={cx('chat-speak', speaking && 'active')}
            title={speaking ? t('chat.stopSpeaking') : t('chat.speak')}
            onClick={() => onSpeak(message.id, message.text)}
          >
            <Icon name={speaking ? 'stop' : 'mic'} size={12} />
            {speaking ? t('chat.stopSpeaking') : t('chat.speak')}
          </button>
        </div>
      </div>
    </div>
  )
}
