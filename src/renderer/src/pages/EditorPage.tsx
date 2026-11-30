import { tx } from '../lib/text'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClipboardEvent, DragEvent } from 'react'
import type { DataTable, ExportFormat, Report, ReportSection, SectionType } from '@shared/types'
import { SECTION_LABEL, SECTION_PLACEHOLDER } from '@shared/templates'
import { STATUS_LABEL, SYNTAX_HINT } from '@shared/constants'
import { hasRichContent } from '@shared/content'
import { PageHeader } from '../components/PageHeader'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { DataTableEditor } from '../components/DataTableEditor'
import { RichContent } from '../components/RichContent'
import type { ToastTone } from '../components/Toast'
import { cx, formatDateTime } from '../lib/format'
import { uid } from '../lib/uid'

interface Props {
  reportId: string
  autoSave: boolean
  notify: (text: string, tone?: ToastTone) => void
  onBack: () => void
  onChanged: () => void
}

type SaveState = 'saved' | 'dirty' | 'saving'

const EXPORT_OPTIONS: Array<{ format: ExportFormat; title: string; desc: string }> = [
  { format: 'pdf', title: 'PDF 文档', desc: 'A4 排版，可直接提交或打印' },
  { format: 'html', title: '网页 (HTML)', desc: '单文件、内联样式，浏览器可打开' },
  { format: 'markdown', title: 'Markdown', desc: '便于粘贴到笔记或其他编辑器中' }
]

/** 文件 → 纯 base64（去掉 data URL 前缀），主进程按 mimeType 决定扩展名 */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      resolve(result.replace(/^data:[^;]+;base64,/, ''))
    }
    reader.onerror = () => reject(new Error(tx('读取图片失败')))
    reader.readAsDataURL(file)
  })
}

/** 标签输入：内部保留原始文本，避免「输入逗号瞬间被吞」 */
function TagEditor({ tags, onChange }: { tags: string[]; onChange: (next: string[]) => void }) {
  const [raw, setRaw] = useState(tags.join('，'))
  return (
    <input
      className="input"
      value={raw}
      placeholder={tx('用逗号分隔')}
      onChange={(event) => {
        setRaw(event.target.value)
        onChange(
          event.target.value
            .split(/[,，]/)
            .map((item) => item.trim())
            .filter(Boolean)
        )
      }}
    />
  )
}

export function EditorPage({ reportId, autoSave, notify, onBack, onChanged }: Props) {
  const [report, setReport] = useState<Report | null>(null)
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [exportOpen, setExportOpen] = useState(false)
  /* 自定义添加段落：标题自己起，类型从八种里挑 */
  const [sectionOpen, setSectionOpen] = useState(false)
  const [sectionTitle, setSectionTitle] = useState('')
  const [sectionType, setSectionType] = useState<SectionType>('custom')

  /* 审核：退回时要写一句意见，交给模型改一遍 */
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejectComment, setRejectComment] = useState('')
  const [revising, setRevising] = useState(false)

  const reportRef = useRef<Report | null>(null)
  /** 段落 id -> textarea 元素，用于图片插入定位 */
  const textareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
  const [uploadingSection, setUploadingSection] = useState<string | null>(null)
  /**
   * 撤回 / 重做。
   *
   * 编辑器的所有改动都走 mutateReport，所以只要在那里存一份改之前的快照就够了。
   * 连续打字按 900ms 合并成一步——不做合并的话，敲一句话要按几十次撤回。
   */
  const undoStack = useRef<Report[]>([])
  const redoStack = useRef<Report[]>([])
  const lastMerge = useRef<{ key: string; at: number } | null>(null)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  /**
   * 正在用源码编辑的段落 id。
   *
   * 默认按成稿显示：生成出来的报告里会有 `![](lab-asset://…)`、`$J_{c}$` 这类标记，
   * 直接摊在 textarea 里，用户会以为「报告里怎么出现了这种东西」。
   * 只有点开「编辑」才把它交出来改；空段落本来就是空白的，直接给编辑框。
   */
  const [editingSection, setEditingSection] = useState<string>('')
  const editingRef = useRef('')

  useEffect(() => {
    reportRef.current = report
  }, [report])

  useEffect(() => {
    editingRef.current = editingSection
  }, [editingSection])

  useEffect(() => {
    let alive = true
    setLoading(true)
    window.api.report
      .get(reportId)
      .then((data) => {
        if (!alive) return
        setReport(data)
        setDirty(false)
        setSaveState('saved')
      })
      .catch((error: Error) => notify(error.message, 'error'))
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [reportId, notify])

  const syncHistory = useCallback(() => {
    setCanUndo(undoStack.current.length > 0)
    setCanRedo(redoStack.current.length > 0)
  }, [])

  /**
   * 所有改动的唯一入口：先留快照，再改。
   * mergeKey 相同且间隔小于 900ms 的连续改动算一步（打字不该一键一步）。
   */
  const mutateReport = useCallback(
    (updater: (previous: Report) => Report, mergeKey?: string) => {
      const current = reportRef.current
      if (!current) return
      const now = Date.now()
      const merged =
        Boolean(mergeKey) &&
        lastMerge.current?.key === mergeKey &&
        now - (lastMerge.current?.at ?? 0) < 900
      if (!merged) {
        undoStack.current.push(current)
        if (undoStack.current.length > 80) undoStack.current.shift()
        redoStack.current = []
      }
      lastMerge.current = mergeKey ? { key: mergeKey, at: now } : null
      const next = updater(current)
      // 立刻同步 ref：紧接着的 save() 或第二次编辑要看到最新值
      reportRef.current = next
      setReport(next)
      setDirty(true)
      setSaveState('dirty')
      syncHistory()
    },
    [syncHistory]
  )

  /** 撤回 / 重做共用一个开关：从一个栈弹出去，压进另一个栈 */
  const stepHistory = useCallback(
    (from: { current: Report[] }, to: { current: Report[] }) => {
      const current = reportRef.current
      const snapshot = from.current.pop()
      if (!snapshot || !current) return
      to.current.push(current)
      reportRef.current = snapshot
      setReport(snapshot)
      setDirty(true)
      setSaveState('dirty')
      lastMerge.current = null
      syncHistory()
      // 被撤回掉的那一段如果正开着编辑框，就关掉，免得改到已经不存在的段落
      if (editingRef.current && !snapshot.sections.some((item) => item.id === editingRef.current)) {
        setEditingSection('')
      }
    },
    [syncHistory]
  )

  const undo = useCallback(() => stepHistory(undoStack, redoStack), [stepHistory])
  const redo = useCallback(() => stepHistory(redoStack, undoStack), [stepHistory])

  // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y：弹窗里的输入框交给浏览器自己的撤销
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      const target = event.target as HTMLElement | null
      if (target?.closest?.('.modal')) return
      event.preventDefault()
      if (key === 'y' || event.shiftKey) redo()
      else undo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [redo, undo])

  const save = useCallback(async () => {
    const current = reportRef.current
    if (!current) return
    setSaveState('saving')
    try {
      const saved = await window.api.report.save(current)
      setReport((previous) =>
        previous && previous.id === saved.id ? { ...previous, updatedAt: saved.updatedAt } : previous
      )
      setDirty(false)
      setSaveState('saved')
      onChanged()
    } catch (error) {
      setSaveState('dirty')
      notify(error instanceof Error ? error.message : tx('保存失败'), 'error')
    }
  }, [notify, onChanged])

  // 自动保存：停止输入 900ms 后落盘
  useEffect(() => {
    if (!autoSave || !dirty) return
    const timer = window.setTimeout(() => {
      void save()
    }, 900)
    return () => window.clearTimeout(timer)
  }, [autoSave, dirty, report, save])

  /** 还没通过人工审核的报告不许导出：先审，再输出 */
  const reviewBlocked = Boolean(report?.review && report.review.state !== 'approved')

  const doExport = useCallback(
    async (format: ExportFormat) => {
      setExportOpen(false)
      const gate = reportRef.current?.review
      if (gate && gate.state !== 'approved') {
        notify(tx('这份报告还在等待人工审核，通过审核后才能导出'), 'error')
        return
      }
      try {
        if (dirty) await save()
        const outcome = await window.api.report.export({ id: reportId, format })
        if (!outcome.canceled && outcome.path) {
          notify(tx('已导出：{v1}', { v1: outcome.path }), 'success')
        }
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('导出失败'), 'error')
      }
    },
    [dirty, notify, reportId, save]
  )

  // 原生菜单快捷键 -> 页面动作
  useEffect(() => {
    const handleSave = () => void save()
    const handleExport = (event: Event) => {
      const detail = (event as CustomEvent<ExportFormat>).detail
      void doExport(detail)
    }
    window.addEventListener('lab:save', handleSave)
    window.addEventListener('lab:export', handleExport as EventListener)
    return () => {
      window.removeEventListener('lab:save', handleSave)
      window.removeEventListener('lab:export', handleExport as EventListener)
    }
  }, [doExport, save])

  const patchSection = (id: string, patch: Partial<ReportSection>, mergeKey?: string) => {
    mutateReport(
      (previous) => ({
        ...previous,
        sections: previous.sections.map((section) =>
          section.id === id ? { ...section, ...patch } : section
        )
      }),
      mergeKey ? `${mergeKey}:${id}` : undefined
    )
  }

  /** 在段落 textarea 的光标处插入文本（用于粘贴图片后写入标记） */
  const insertAtCursor = (sectionId: string, text: string) => {
    const section = reportRef.current?.sections.find((item) => item.id === sectionId)
    if (!section) return

    const element = textareaRefs.current[sectionId]
    const start = element?.selectionStart ?? section.content.length
    const end = element?.selectionEnd ?? start
    const next = section.content.slice(0, start) + text + section.content.slice(end)

    patchSection(sectionId, { content: next })
    window.requestAnimationFrame(() => {
      if (!element) return
      const caret = start + text.length
      element.focus()
      element.setSelectionRange(caret, caret)
    })
  }

  /** 图片入库：写附件目录 -> 在正文插入 ![](lab-asset://...) */
  const uploadImage = useCallback(
    async (file: File, sectionId: string) => {
      if (!file.type.startsWith('image/')) {
        notify(tx('只能插入图片文件'), 'error')
        return
      }
      setUploadingSection(sectionId)
      try {
        const base64 = await fileToBase64(file)
        const result = await window.api.attachment.save({
          reportId,
          base64,
          mimeType: file.type,
          name: file.name
        })
        const alt = file.name.replace(/\.[^.]+$/, '').replace(/[[\]]/g, '')
        insertAtCursor(sectionId, `\n![${alt}](${result.url})\n`)
        notify(tx('图片已插入，可继续编辑'), 'success')
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('插入图片失败'), 'error')
      } finally {
        setUploadingSection(null)
      }
    },
    [notify, reportId]
  )

  /** 粘贴：拦截剪贴板中的图片；普通文本仍走默认行为 */
  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>, sectionId: string) => {
    const items = event.clipboardData?.items
    if (!items) return
    const imageItem = Array.from(items).find((item) => item.type.startsWith('image/'))
    if (!imageItem) return
    const file = imageItem.getAsFile()
    if (!file) return
    event.preventDefault()
    void uploadImage(file, sectionId)
  }

  const handleDragOver = (event: DragEvent<HTMLTextAreaElement>) => {
    if (Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault()
  }

  const handleDrop = (event: DragEvent<HTMLTextAreaElement>, sectionId: string) => {
    const files = Array.from(event.dataTransfer?.files ?? []).filter((file) =>
      file.type.startsWith('image/')
    )
    if (files.length === 0) return
    event.preventDefault()
    files.forEach((file) => void uploadImage(file, sectionId))
  }

  /** 审核通过：定稿、落盘，之后才允许导出 */
  const approveReview = () => {
    const current = reportRef.current
    if (!current) return
    mutateReport((previous) => ({
      ...previous,
      status: 'completed',
      review: {
        state: 'approved',
        at: new Date().toISOString(),
        ...(previous.review?.rounds ? { rounds: previous.review.rounds } : {})
      }
    }))
    // 审核结论必须马上存下：这是「定稿」这个动作本身
    void save()
    notify(tx('已通过审核，报告可以导出了'), 'success')
  }

  /** 不通过：把意见交回模型，只改需要改的段落 */
  const submitReject = async () => {
    const current = reportRef.current
    const comment = rejectComment.trim()
    if (!current) return
    if (!comment) {
      notify(tx('写下要改什么，模型才知道往哪个方向改'), 'error')
      return
    }
    setRevising(true)
    try {
      const result = await window.api.ai.reviseReport({
        title: current.title,
        sections: current.sections.map((section) => ({ title: section.title, content: section.content })),
        comment
      })
      if (!result.ok || !result.sections) {
        notify(result.error || tx('改稿失败'), 'error')
        return
      }
      const changed = result.sections
      mutateReport((previous) => ({
        ...previous,
        sections: previous.sections.map((section, index) => {
          const hit = changed.find((item) => item.index === index)
          return hit ? { ...section, content: hit.content } : section
        }),
        status: 'draft',
        review: {
          state: 'pending',
          at: new Date().toISOString(),
          comment,
          rounds: (previous.review?.rounds ?? 0) + 1
        }
      }))
      setRejectOpen(false)
      setRejectComment('')
      notify(
        tx('已按意见改了 {v1} 段：{v2}', {
          v1: changed.length,
          v2: result.note || tx('请再审核一次')
        }),
        'success'
      )
      // mutateReport 只标脏，这里显式落盘一次，免得关掉窗口就没了
      window.setTimeout(() => void save(), 0)
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('改稿失败'), 'error')
    } finally {
      setRevising(false)
    }
  }

  /** 自定义添加：用弹窗里填的标题与类型插一段，空标题就用类型名兜底 */
  const addSectionOf = (type: SectionType, title: string) => {
    const finalTitle = title.trim() || tx(SECTION_LABEL[type])
    mutateReport((previous) => ({
      ...previous,
      sections: [...previous.sections, { id: uid(), type, title: finalTitle, content: '' }]
    }))
    setSectionOpen(false)
    setSectionTitle('')
    setSectionType('custom')
  }

  const removeSection = (id: string) => {
    mutateReport((previous) =>
      previous.sections.length <= 1
        ? previous
        : { ...previous, sections: previous.sections.filter((section) => section.id !== id) }
    )
  }

  const patchTable = (id: string, next: DataTable) => {
    mutateReport(
      (previous) => ({
        ...previous,
        tables: previous.tables.map((table) => (table.id === id ? next : table))
      }),
      // 往格子里敲数字时按 900ms 合并成一步，不然撤回要走一个字符一步
      `table:${id}`
    )
  }

  /** 报告里有没有「原始数据」段落；没有的话数据表要挂到最后一个段落后面，否则整张表看不见 */
  const hasDataSection = (report?.sections ?? []).some((section) => section.type === 'data')

  /** 删表：空表尤其需要（模板自带的空壳不该赖在报告里） */
  const removeTable = (id: string) => {
    mutateReport((previous) => ({
      ...previous,
      tables: previous.tables.filter((table) => table.id !== id)
    }))
  }

  const addTable = () => {
    mutateReport((previous) => ({
      ...previous,
      tables: [
        ...previous.tables,
        {
          id: uid(),
          name: tx('新数据表'),
          columns: [
            { key: 'c1', label: tx('序号'), unit: '' },
            { key: 'c2', label: tx('数值'), unit: '' }
          ],
          rows: [{ c1: '', c2: '' }]
        }
      ]
    }))
  }

  const scrollTo = (id: string) => {
    document.getElementById(`sec-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  if (loading) {
    return (
      <>
        <PageHeader title={tx('加载中…')} />
        <div className="page-body">
          <div className="muted">{tx('正在读取报告数据…')}</div>
        </div>
      </>
    )
  }

  if (!report) {
    return (
      <>
        <PageHeader title={tx('报告不存在')} subtitle="可能已被删除" />
        <div className="page-body">
          <button className="btn" onClick={onBack}>
            <Icon name="back" size={14} />{tx('返回列表')}</button>
        </div>
      </>
    )
  }

  const stateLabel = { saved: tx('已保存'), dirty: tx('有未保存修改'), saving: tx('保存中…') }[saveState]

  return (
    <>
      <PageHeader title={report.title || tx('未命名实验报告')} subtitle={tx('更新于 {v1}', { v1: formatDateTime(report.updatedAt) })}>
        <span className={cx('save-state', saveState)}>
          <span className="led" />
          {stateLabel}
        </span>
        <div className="history-btns">
          <button
            className="btn ghost icon"
            title={tx('撤回（Ctrl+Z）')}
            aria-label={tx('撤回')}
            onClick={undo}
            disabled={!canUndo}
          >
            <Icon name="undo" size={15} />
          </button>
          <button
            className="btn ghost icon"
            title={tx('重做（Ctrl+Shift+Z）')}
            aria-label={tx('重做')}
            onClick={redo}
            disabled={!canRedo}
          >
            <Icon name="redo" size={15} />
          </button>
        </div>
        <button
          className={cx('badge', report.status)}
          style={{ border: 0, cursor: 'pointer', height: 26 }}
          title={tx('点击切换状态')}
          onClick={() =>
            mutateReport((previous) => ({
              ...previous,
              status: previous.status === 'draft' ? 'completed' : 'draft'
            }))
          }
        >
          {STATUS_LABEL[report.status]}
        </button>
        <button className="btn" onClick={() => void save()} disabled={!dirty}>
          <Icon name="save" size={14} />{tx('保存')}</button>
        <button className="btn primary" onClick={() => setExportOpen(true)}>
          <Icon name="download" size={14} />{tx('导出')}</button>
      </PageHeader>

      <div className="page-body">
        {report.review && report.review.state !== 'approved' ? (
          <div className={cx('review-bar', report.review.state)}>
            <span className="review-icon">
              <Icon name={report.review.state === 'rejected' ? 'alert' : 'shield'} size={16} />
            </span>
            <div className="review-text">
              <b>
                {report.review.state === 'pending'
                  ? tx('等待人工审核')
                  : tx('已退回，等待修改')}
              </b>
              <span>
                {report.review.comment
                  ? tx('上次的意见：{v1}', { v1: report.review.comment })
                  : tx('这份报告是模型生成的，看过没问题再点「通过审核」；定稿之后才能导出。')}
              </span>
            </div>
            <div className="review-actions">
              <button className="btn" onClick={() => setRejectOpen(true)}>
                <Icon name="edit" size={14} />{tx('提修改意见')}</button>
              <button className="btn primary" onClick={approveReview}>
                <Icon name="check" size={14} />{tx('通过审核')}</button>
            </div>
          </div>
        ) : null}
        {report.review?.state === 'approved' ? (
          <div className="review-done">
            <Icon name="check" size={12} />
            {tx('已通过人工审核')}
          </div>
        ) : null}
        <div className="editor">
          <aside className="outline">
            <div className="outline-title">{tx('文档结构')}</div>
            <button className="outline-item" onClick={onBack}>
              <Icon name="back" size={14} /> <span className="label">{tx('返回列表')}</span>
            </button>
            <div className="divider" style={{ margin: '8px 0' }} />
            {report.sections.map((section, index) => (
              <div key={section.id} className="outline-row">
                <button className="outline-item" onClick={() => scrollTo(section.id)}>
                  <span className="idx">{String(index + 1).padStart(2, '0')}</span>
                  <span className="label">{section.title || tx('未命名段落')}</span>
                  <span className={cx('fill', section.content.trim() && 'on')} />
                </button>
                <button
                  className="outline-del"
                  title={tx('删除这个段落')}
                  aria-label={tx('删除这个段落')}
                  onClick={() => removeSection(section.id)}
                  disabled={report.sections.length <= 1}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
            <button
              className="outline-item"
              onClick={() => {
                setSectionTitle('')
                setSectionType('custom')
                setSectionOpen(true)
              }}
              style={{ color: 'var(--text-3)' }}
            >
              <Icon name="plus" size={13} /> <span className="label">{tx('添加段落')}</span>
            </button>
          </aside>

          <div className="doc">
            <input
              className="doc-title-input"
              value={report.title}
              placeholder={tx('实验名称')}
              onChange={(event) =>
                mutateReport((previous) => ({ ...previous, title: event.target.value }), 'doc-title')
              }
            />

            <div className="doc-info">
              <div className="field">
                <label>{tx('课程名称')}</label>
                <input
                  className="input"
                  value={report.meta.course}
                  placeholder={tx('如：大学物理实验')}
                  onChange={(event) =>
                    mutateReport((previous) => ({
                      ...previous,
                      meta: { ...previous.meta, course: event.target.value }
                    }), 'meta-course')
                  }
                />
              </div>
              <div className="field">
                <label>{tx('实验日期')}</label>
                <input
                  className="input"
                  type="date"
                  value={report.meta.experimentDate}
                  onChange={(event) =>
                    mutateReport((previous) => ({
                      ...previous,
                      meta: { ...previous.meta, experimentDate: event.target.value }
                    }), 'meta-date')
                  }
                />
              </div>
              <div className="field">
                <label>{tx('实验人')}</label>
                <input
                  className="input"
                  value={report.meta.author}
                  placeholder={tx('姓名')}
                  onChange={(event) =>
                    mutateReport((previous) => ({
                      ...previous,
                      meta: { ...previous.meta, author: event.target.value }
                    }), 'meta-author')
                  }
                />
              </div>
              <div className="field">
                <label>{tx('学号')}</label>
                <input
                  className="input"
                  value={report.meta.studentId}
                  placeholder={tx('学号')}
                  onChange={(event) =>
                    mutateReport((previous) => ({
                      ...previous,
                      meta: { ...previous.meta, studentId: event.target.value }
                    }), 'meta-sid')
                  }
                />
              </div>
              <div className="field">
                <label>{tx('组别 / 同组人')}</label>
                <input
                  className="input"
                  value={report.meta.group}
                  placeholder={tx('如：第 3 组 / 张三')}
                  onChange={(event) =>
                    mutateReport((previous) => ({
                      ...previous,
                      meta: { ...previous.meta, group: event.target.value }
                    }), 'meta-group')
                  }
                />
              </div>
              <div className="field">
                <label>{tx('指导教师')}</label>
                <input
                  className="input"
                  value={report.meta.instructor}
                  placeholder={tx('教师姓名')}
                  onChange={(event) =>
                    mutateReport((previous) => ({
                      ...previous,
                      meta: { ...previous.meta, instructor: event.target.value }
                    }), 'meta-instructor')
                  }
                />
              </div>
              <div className="field">
                <label>{tx('标签')}</label>
                <TagEditor
                  tags={report.tags}
                  onChange={(next) => mutateReport((previous) => ({ ...previous, tags: next }), 'tags')}
                />
              </div>
            </div>

            <div className="syntax-hint">
              <Icon name="info" size={13} />
              <span>{SYNTAX_HINT}</span>
            </div>

            {report.sections.map((section, index) => (
              <section key={section.id} id={`sec-${section.id}`} className="section-block">
                <div className="section-head">
                  <span className="idx">{String(index + 1).padStart(2, '0')}</span>
                  <input
                    className="section-title-input"
                    value={section.title}
                    placeholder={tx('段落标题')}
                    onChange={(event) => patchSection(section.id, { title: event.target.value }, 'section-title')}
                  />
                  <div className="section-tools">
                    {uploadingSection === section.id ? (
                      <span className="muted" style={{ fontSize: 11.5 }}>{tx('图片上传中…')}</span>
                    ) : null}
                    <button
                      className="btn ghost icon sm"
                      title={
                        editingSection === section.id
                          ? tx('完成，回到成稿视图')
                          : tx('编辑这一段的源码')
                      }
                      disabled={section.content.trim() === ''}
                      onClick={() =>
                        setEditingSection(editingSection === section.id ? '' : section.id)
                      }
                    >
                      <Icon name={editingSection === section.id ? 'check' : 'edit'} size={13} />
                    </button>
                    <label className="btn ghost icon sm" title={tx('插入图片（也可直接粘贴 / 拖入）')}>
                      <Icon name="image" size={13} />
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        hidden
                        onChange={(event) => {
                          const files = Array.from(event.target.files ?? [])
                          files.forEach((file) => void uploadImage(file, section.id))
                          event.target.value = ''
                        }}
                      />
                    </label>
                    <button
                      className="btn ghost icon sm"
                      title={tx('删除段落')}
                      onClick={() => removeSection(section.id)}
                      disabled={report.sections.length <= 1}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </div>
                </div>
                {section.content.trim() === '' || editingSection === section.id ? (
                  <>
                    <textarea
                      ref={(element) => {
                        textareaRefs.current[section.id] = element
                      }}
                      className="section-body"
                      rows={3}
                      autoFocus={editingSection === section.id}
                      value={section.content}
                      placeholder={SECTION_PLACEHOLDER[section.type] ?? SECTION_PLACEHOLDER.custom}
                      onChange={(event) => patchSection(section.id, { content: event.target.value }, 'section-content')}
                      onPaste={(event) => handlePaste(event, section.id)}
                      onDragOver={handleDragOver}
                      onDrop={(event) => handleDrop(event, section.id)}
                    />
                    {hasRichContent(section.content) ? (
                      <div className="section-preview">
                        <div className="preview-label">
                          <Icon name="eye" size={12} />{tx('渲染预览')}</div>
                        <RichContent content={section.content} />
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div
                    className="section-read"
                    role="button"
                    tabIndex={0}
                    title={tx('点一下改这一段')}
                    onClick={() => setEditingSection(section.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setEditingSection(section.id)
                      }
                    }}
                  >
                    <RichContent content={section.content} />
                  </div>
                )}
                {section.type === 'data' ||
                (!hasDataSection && index === report.sections.length - 1) ? (
                  <>
                    {!hasDataSection && index === report.sections.length - 1 ? (
                      <div className="table-tail-title">{tx('数据表')}</div>
                    ) : null}
                    {report.tables.map((table) => (
                      <DataTableEditor
                        key={table.id}
                        table={table}
                        onChange={(next) => patchTable(table.id, next)}
                        onRemove={() => removeTable(table.id)}
                      />
                    ))}
                    <button className="btn sm ghost" onClick={addTable} style={{ marginTop: 8 }}>
                      <Icon name="plus" size={13} />{tx('添加数据表')}</button>
                  </>
                ) : null}
              </section>
            ))}

            <button
              className="btn block"
              onClick={() => {
                setSectionTitle('')
                setSectionType('custom')
                setSectionOpen(true)
              }}
              style={{ borderStyle: 'dashed' }}
            >
              <Icon name="plus" size={15} />{tx('添加自定义段落')}</button>
          </div>
        </div>
      </div>

      {sectionOpen ? (
        <Modal
          title={tx('添加段落')}
          description={tx('标题自己起，类型只决定正文的占位提示与默认标题。')}
          onClose={() => setSectionOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setSectionOpen(false)}>
                {tx('取消')}
              </button>
              <button
                className="btn primary"
                onClick={() => addSectionOf(sectionType, sectionTitle)}
              >
                {tx('添加')}
              </button>
            </>
          }
        >
          <div className="field">
            <label>{tx('段落类型')}</label>
            <select
              className="select"
              value={sectionType}
              onChange={(event) => setSectionType(event.target.value as SectionType)}
            >
              {(Object.keys(SECTION_LABEL) as SectionType[]).map((type) => (
                <option key={type} value={type}>
                  {tx(SECTION_LABEL[type])}
                </option>
              ))}
            </select>
          </div>
          <div className="field" style={{ marginTop: 12 }}>
            <label>{tx('段落标题')}</label>
            <input
              className="input"
              value={sectionTitle}
              placeholder={tx(SECTION_LABEL[sectionType])}
              onChange={(event) => setSectionTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') addSectionOf(sectionType, sectionTitle)
              }}
            />
          </div>
        </Modal>
      ) : null}

      {rejectOpen ? (
        <Modal
          title={tx('退回修改')}
          description={tx('写清楚要改哪儿，模型只会动需要改的段落，其他内容原样保留。')}
          onClose={() => (revising ? undefined : setRejectOpen(false))}
          footer={
            <>
              <button className="btn" onClick={() => setRejectOpen(false)} disabled={revising}>
                {tx('取消')}
              </button>
              <button className="btn primary" onClick={() => void submitReject()} disabled={revising}>
                {revising ? tx('改稿中…') : tx('提交意见并修改')}
              </button>
            </>
          }
        >
          <div className="field">
            <label>{tx('修改意见')}</label>
            <textarea
              className="input"
              rows={5}
              value={rejectComment}
              placeholder={tx('如：仪器清单应该放在「实验设备和仪器」，不要写在预习内容里；结论里补一句相对偏差。')}
              onChange={(event) => setRejectComment(event.target.value)}
              autoFocus
            />
          </div>
        </Modal>
      ) : null}

      {exportOpen ? (
        <Modal
          title={tx('导出实验报告')}
          description={tx('导出前会自动保存当前修改')}
          onClose={() => setExportOpen(false)}
        >
          {reviewBlocked ? (
            <div className="review-hint">
              <Icon name="alert" size={14} />
              <span>{tx('这份报告还没通过人工审核，先在上方点「通过审核」才能导出。')}</span>
            </div>
          ) : null}
          <div className="export-list">
            {EXPORT_OPTIONS.map((option) => (
              <button
                key={option.format}
                className="export-item"
                disabled={reviewBlocked}
                onClick={() => void doExport(option.format)}
              >
                <Icon name="download" size={16} style={{ color: 'var(--accent)' }} />
                <div>
                  <div className="t">{tx(option.title)}</div>
                  <div className="d">{tx(option.desc)}</div>
                </div>
              </button>
            ))}
          </div>
        </Modal>
      ) : null}
    </>
  )
}
