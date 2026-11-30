import { tx } from '../lib/text'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type {
  MatlabBindings,
  MatlabProject,
  MatlabProjectMeta,
  PoolDataset,
  Report,
  ReportSection
} from '@shared/types'
import type {
  MatlabConfig,
  MatlabDetection,
  MatlabFigure,
  MatlabTable,
  MatlabRunResult,
  MatlabTestResult
} from '@shared/types'
import { MATLAB_TEMPLATES, MATLAB_TEMPLATE_GROUPS, findMatlabTemplate } from '@shared/matlab'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { copyToClipboard } from './ui'
import type { ToolProps } from './types'

/**
 * MATLAB / Simulink 建模与仿真。
 *
 * 连接方式是 `matlab -batch`：每次运行启动一个 MATLAB 进程，跑完退出。
 * 这样不需要匹配版本的 Engine API，装好 MATLAB 就能用；
 * 代价是冷启动慢，界面上把「运行中」与耗时显示清楚，并支持取消。
 *
 * 项目管理：一个项目 = 数据目录下 matlab-projects/<id>/ 的 main.m + project.json。
 * 脚本以文件形式落盘而不是塞进 localStorage，一是能用别的编辑器改、能被 Git 管，
 * 二是以后接入 AI 时，AI 直接读写这两个文件就能完成建模与实验。
 */

const LAST_PROJECT_KEY = 'easelab:matlab:last'
/** 旧版本把脚本存在 localStorage，首次升级时搬进项目 */
const LEGACY_KEY = 'easelab:matlab'
const COPY_START = '__copy__'
const EMPTY_BINDINGS: MatlabBindings = { datasetId: '', xKey: '', yKey: '', keepWorkspace: false }

type SaveState = 'saved' | 'saving' | 'dirty' | 'error'

function clock(timestamp: number): string {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return date.toDateString() === now.toDateString()
    ? time
    : `${date.getMonth() + 1}-${pad(date.getDate())} ${time}`
}

function metaText(project: MatlabProjectMeta): string {
  if (project.lastRun) {
    return tx('{v1} · {v2}', { v1: project.lastRun.ok ? tx('上次运行成功') : tx('上次运行失败'), v2: clock(project.lastRun.at) })
  }
  return project.runCount > 0 ? tx('已运行 {v1} 次', { v1: project.runCount }) : tx('尚未运行')
}

function sortProjects(list: MatlabProjectMeta[]): MatlabProjectMeta[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 首次使用（或从旧版升级）：给一个能直接跑起来的项目 */
/**
 * 旧版把 MATLAB 代码直接存在 localStorage 里，第一次打开新版时迁进一个项目。
 * 没有旧代码就返回空串——不替用户建空项目，更不塞示例代码。
 */
function legacyCode(): string {
  try {
    const raw = localStorage.getItem(LEGACY_KEY)
    if (!raw) return ''
    const parsed = JSON.parse(raw) as { code?: string }
    return typeof parsed.code === 'string' ? parsed.code : ''
  } catch {
    /* 旧数据坏了就当没有 */
    return ''
  }
}

function base64Of(dataUrl: string): string {
  const index = dataUrl.indexOf(',')
  return index >= 0 ? dataUrl.slice(index + 1) : dataUrl
}

export function MatlabTool({ notify }: ToolProps) {
  /* -------------------------------- 项目 -------------------------------- */
  const [projects, setProjects] = useState<MatlabProjectMeta[]>([])
  const [projectId, setProjectId] = useState('')
  const [projectName, setProjectName] = useState('')
  const [templateId, setTemplateId] = useState('blank')
  const [bindings, setBindings] = useState<MatlabBindings>(EMPTY_BINDINGS)
  const [code, setCode] = useState('')
  const [extraFiles, setExtraFiles] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [savedAt, setSavedAt] = useState(0)
  const [booting, setBooting] = useState(true)
  const [busyProject, setBusyProject] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [startName, setStartName] = useState('')
  const [startKey, setStartKey] = useState('blank')
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [restoreOpen, setRestoreOpen] = useState(false)

  /* -------------------------------- 连接 -------------------------------- */

  const [detection, setDetection] = useState<MatlabDetection | null>(null)
  const [config, setConfig] = useState<MatlabConfig>({ matlabPath: '', timeoutSec: 300 })
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState<MatlabTestResult | null>(null)
  const [pathOpen, setPathOpen] = useState(false)
  const [pathDraft, setPathDraft] = useState('')
  const [timeoutDraft, setTimeoutDraft] = useState(300)

  /* -------------------------------- 运行 -------------------------------- */

  const [datasets, setDatasets] = useState<PoolDataset[]>([])
  const [running, setRunning] = useState(false)
  const [canceling, setCanceling] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [result, setResult] = useState<MatlabRunResult | null>(null)
  const [error, setError] = useState('')

  const [insertFigure, setInsertFigure] = useState<MatlabFigure | null>(null)
  const [previewFigure, setPreviewFigure] = useState<MatlabFigure | null>(null)
  const [reportList, setReportList] = useState<Array<{ id: string; title: string }>>([])
  const [targetReportId, setTargetReportId] = useState('')
  const [targetReport, setTargetReport] = useState<Report | null>(null)
  const [targetSectionId, setTargetSectionId] = useState('')
  const [busy, setBusy] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement | null>(null)

  /* ------------------------------- 保存调度 ------------------------------- */
  const draftRef = useRef({ projectId, code, bindings })
  draftRef.current = { projectId, code, bindings }
  const saveTimer = useRef<number | null>(null)
  const savingRef = useRef(false)
  const pendingRef = useRef(false)
  const hydratingRef = useRef(true)
  const activeIdRef = useRef('')

  const template = findMatlabTemplate(templateId)
  const dataset = datasets.find((item) => item.id === bindings.datasetId) ?? null
  const columns = dataset?.columns ?? []

  /* -------------------------------- 初始化 -------------------------------- */

  useEffect(() => {
    let alive = true

    void (async () => {
      try {
        let list = await window.api.matlab.listProjects()
        if (list.length === 0) {
          const code = legacyCode()
          if (code.trim()) {
            const created = await window.api.matlab.createProject({
              name: tx('我的 MATLAB 项目'),
              templateId: 'blank',
              code
            })
            list = [created]
          }
          try {
            localStorage.removeItem(LEGACY_KEY)
          } catch {
            /* 清不掉也不影响 */
          }
        }
        if (!alive) return
        setProjects(sortProjects(list))
        if (list.length === 0) {
          // 一个项目都没有：停在空状态，让用户自己点「新建」
          setBooting(false)
          hydratingRef.current = false
          return
        }
        let last = ''
        try {
          last = localStorage.getItem(LAST_PROJECT_KEY) ?? ''
        } catch {
          last = ''
        }
        const target = list.find((item) => item.id === last) ?? list[0]
        await openProject(target.id)
      } catch (cause) {
        if (!alive) return
        notify(cause instanceof Error ? cause.message : tx('读取 MATLAB 项目失败'), 'error')
        setBooting(false)
        hydratingRef.current = false
      }
    })()

    // 检测与配置分开取：检测可能因为安全策略失败，但不能连带把已有的配置也丢掉
    Promise.allSettled([window.api.matlab.detect(), window.api.matlab.getConfig()]).then(
      ([detectResult, configResult]) => {
        if (!alive) return
        const nextDetection = detectResult.status === 'fulfilled' ? detectResult.value : null
        const nextConfig = configResult.status === 'fulfilled' ? configResult.value : null
        if (nextDetection) setDetection(nextDetection)
        if (nextConfig) {
          setConfig(nextConfig)
          setTimeoutDraft(nextConfig.timeoutSec)
          setPathDraft(nextConfig.matlabPath || (nextDetection?.installs[0]?.path ?? ''))
        } else if (nextDetection?.installs[0]) {
          setPathDraft(nextDetection.installs[0].path)
        }
      }
    )
    window.api.pool
      .list()
      .then((list) => {
        if (alive) setDatasets(list)
      })
      .catch(() => {
        /* 没有数据池不影响脚本运行 */
      })

    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 自动保存：用户改动后 800ms 落盘，切项目/运行前会先强制保存一次
  useEffect(() => {
    if (revision === 0 || hydratingRef.current) return
    setSaveState('dirty')
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      void saveNow()
    }, 800)
    return () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision])

  useEffect(() => {
    if (!running) return
    const started = Date.now()
    setElapsed(0)
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [running])

  // 选数据集时自动挑两列数值
  useEffect(() => {
    if (!dataset || hydratingRef.current) return
    const has = (key: string): boolean => dataset.columns.some((column) => column.key === key)
    if (has(bindings.xKey) && has(bindings.yKey)) return
    patchBindings({
      xKey: dataset.columns[0]?.key ?? '',
      yKey: dataset.columns[1]?.key ?? dataset.columns[0]?.key ?? ''
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset])

  // Ctrl+S：立即保存，不等防抖
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      void saveManual()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* -------------------------------- 动作 -------------------------------- */

  async function saveNow(): Promise<void> {
    if (hydratingRef.current) return
    const snapshot = draftRef.current
    if (!snapshot.projectId) return
    if (savingRef.current) {
      pendingRef.current = true
      return
    }
    savingRef.current = true
    setSaveState((prev) => (prev === 'dirty' ? 'dirty' : 'saving'))
    try {
      const meta = await window.api.matlab.saveProject({
        id: snapshot.projectId,
        code: snapshot.code,
        bindings: snapshot.bindings
      })
      setProjects((prev) => sortProjects(prev.map((item) => (item.id === meta.id ? meta : item))))
      setSaveState('saved')
      setSavedAt(meta.updatedAt)
      setExtraFiles(meta.extraFiles)
    } catch (cause) {
      setSaveState('error')
      notify(cause instanceof Error ? cause.message : tx('保存失败'), 'error')
    } finally {
      savingRef.current = false
      if (pendingRef.current) {
        pendingRef.current = false
        void saveNow()
      }
    }
  }

  async function saveManual(): Promise<void> {
    if (hydratingRef.current || !draftRef.current.projectId) return
    await saveNow()
    notify(tx('项目已保存'), 'success')
  }

  async function openProject(id: string): Promise<void> {
    if (!id) return
    activeIdRef.current = id
    hydratingRef.current = true
    setBooting(true)
    setProjectId(id)
    setResult(null)
    setError('')
    try {
      const project: MatlabProject = await window.api.matlab.getProject(id)
      if (activeIdRef.current !== id) return
      setProjectName(project.name)
      setTemplateId(project.templateId)
      setBindings(project.bindings)
      setCode(project.code)
      setExtraFiles(project.extraFiles)
      setSavedAt(project.updatedAt)
      setSaveState('saved')
      try {
        localStorage.setItem(LAST_PROJECT_KEY, id)
      } catch {
        /* 隐私模式写不进去也不影响 */
      }
      if (project.lastRun?.runId) {
        const past = await window.api.matlab.loadRun(project.lastRun.runId)
        if (activeIdRef.current === id && past) setResult(past)
      }
    } catch (cause) {
      if (activeIdRef.current === id) {
        notify(cause instanceof Error ? cause.message : tx('打开项目失败'), 'error')
      }
    } finally {
      if (activeIdRef.current === id) {
        hydratingRef.current = false
        setBooting(false)
      }
    }
  }

  async function switchProject(id: string): Promise<void> {
    if (!id || id === projectId) return
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    await saveNow()
    await openProject(id)
  }

  function patchCode(next: string): void {
    setCode(next)
    setRevision((prev) => prev + 1)
  }

  function patchBindings(next: Partial<MatlabBindings>): void {
    setBindings((prev) => ({ ...prev, ...next }))
    setRevision((prev) => prev + 1)
  }

  async function createProject(): Promise<void> {
    setBusyProject('create')
    const copy = startKey === COPY_START
    const picked = copy ? undefined : findMatlabTemplate(startKey)
    try {
      const meta = await window.api.matlab.createProject({
        name:
          startName.trim() ||
          (copy ? tx('{v1} 副本', { v1: projectName }) : picked?.name) ||
          tx('未命名项目'),
        templateId: copy ? templateId : (picked?.id ?? 'blank'),
        ...(copy ? { code, bindings } : {})
      })
      setCreateOpen(false)
      setProjects((prev) => sortProjects([meta, ...prev.filter((item) => item.id !== meta.id)]))
      notify(tx('已新建项目「{v1}」', { v1: meta.name }), 'success')
      await openProject(meta.id)
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('新建项目失败'), 'error')
    } finally {
      setBusyProject('')
    }
  }

  function openCreate(): void {
    setStartName('')
    setStartKey('blank')
    setCreateOpen(true)
  }

  function openRename(): void {
    setRenameValue(projectName)
    setRenameOpen(true)
  }

  async function renameProject(): Promise<void> {
    const name = renameValue.trim()
    if (!name) return
    setBusyProject('rename')
    try {
      const meta = await window.api.matlab.saveProject({ id: projectId, name })
      setProjectName(meta.name)
      setProjects((prev) => sortProjects(prev.map((item) => (item.id === meta.id ? meta : item))))
      setRenameOpen(false)
      notify(tx('已重命名为「{v1}」', { v1: meta.name }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('重命名失败'), 'error')
    } finally {
      setBusyProject('')
    }
  }

  async function duplicateProject(): Promise<void> {
    setBusyProject('duplicate')
    try {
      const meta = await window.api.matlab.duplicateProject(projectId)
      setProjects((prev) => sortProjects([meta, ...prev]))
      notify(tx('已复制为「{v1}」', { v1: meta.name }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('复制失败'), 'error')
    } finally {
      setBusyProject('')
    }
  }

  async function deleteProject(): Promise<void> {
    setBusyProject('delete')
    try {
      await window.api.matlab.deleteProject(projectId)
      let list = await window.api.matlab.listProjects()
      if (list.length === 0) {
        const created = await window.api.matlab.createProject({
          name: tx('未命名项目'),
          templateId: 'blank'
        })
        list = [created]
      }
      setProjects(sortProjects(list))
      setDeleteOpen(false)
      notify(tx('项目已移到回收站'), 'success')
      await openProject(list[0].id)
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('删除失败'), 'error')
    } finally {
      setBusyProject('')
    }
  }

  async function openProjectDir(): Promise<void> {
    try {
      await window.api.matlab.openProjectDir(projectId)
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('打不开项目目录'), 'error')
    }
  }

  function restoreTemplate(): void {
    if (!template) return
    setRestoreOpen(false)
    patchCode(template.code)
    notify(tx('已恢复为模板原始代码，稍后自动保存'), 'success')
  }

  const refreshDetection = async (): Promise<void> => {
    try {
      const next = await window.api.matlab.detect()
      setDetection(next)
      setTest(null)
      notify(
        next.installs.length > 0
          ? tx('找到 {v1} 个 MATLAB 安装', { v1: next.installs.length })
          : tx('没有自动找到 MATLAB，可手动指定路径'),
        next.installs.length > 0 ? 'success' : 'error'
      )
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('检测失败'), 'error')
    }
  }

  const testConnection = async (): Promise<void> => {
    setTesting(true)
    setError('')
    try {
      const outcome = await window.api.matlab.test(config.matlabPath || undefined)
      setTest(outcome)
      notify(
        outcome.ok
          ? tx('已连接 MATLAB {v1}{v2}', { v1: outcome.version, v2: outcome.simulink ? '（Simulink 可用）' : '' })
          : outcome.message,
        outcome.ok ? 'success' : 'error'
      )
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : tx('连接失败')
      setError(message)
      notify(message, 'error')
    } finally {
      setTesting(false)
    }
  }

  const openPathModal = (): void => {
    setPathDraft(config.matlabPath || detection?.installs[0]?.path || '')
    setTimeoutDraft(config.timeoutSec)
    setPathOpen(true)
  }

  const browse = async (): Promise<void> => {
    try {
      const path = await window.api.matlab.browse()
      if (path) setPathDraft(path)
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('无法打开文件选择框'), 'error')
    }
  }

  const savePath = async (): Promise<void> => {
    try {
      const next = await window.api.matlab.saveConfig({
        matlabPath: pathDraft,
        timeoutSec: timeoutDraft
      })
      setConfig(next)
      setTest(null)
      setPathOpen(false)
      notify(
        next.matlabPath ? tx('MATLAB 路径已保存，建议点「测试连接」确认') : tx('已清空手动路径'),
        'success'
      )
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('保存失败'), 'error')
    }
  }

  const injectedData = useMemo(() => {
    if (!dataset || !bindings.xKey || !bindings.yKey) return undefined
    return {
      header: [
        dataset.columns.find((column) => column.key === bindings.xKey)?.label ?? 'x',
        dataset.columns.find((column) => column.key === bindings.yKey)?.label ?? 'y'
      ],
      rows: dataset.rows.map((row) => [
        row.cells[bindings.xKey] ?? '',
        row.cells[bindings.yKey] ?? ''
      ])
    }
  }, [dataset, bindings.xKey, bindings.yKey])

  const consoleText = useMemo(() => {
    if (error) return error
    if (!result) return ''
    const parts: string[] = []
    parts.push(`> matlab -batch "run('${result.runId}/easyreport_job.m')"`)
    if (result.stdout.trim()) parts.push(result.stdout.trimEnd())
    if (result.stderr.trim()) parts.push(`[stderr]\n${result.stderr.trimEnd()}`)
    parts.push(tx('— {v1}（退出码 {v2}）', { v1: result.message, v2: result.exitCode ?? '无' }))
    return parts.join('\n\n')
  }, [result, error])

  const run = async (): Promise<void> => {
    if (running) return
    if (!code.trim()) {
      notify(tx('脚本是空的'), 'error')
      return
    }
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
    await saveNow()
    // 运行期间允许切项目，但结果只能落回发起运行的那个项目
    const runProjectId = projectId
    setRunning(true)
    setCanceling(false)
    setError('')
    setResult(null)
    notify(tx('正在启动 MATLAB，首次运行可能需要 10～30 秒…'), 'info')
    try {
      const outcome = await window.api.matlab.run({
        code,
        data: injectedData,
        timeoutSec: config.timeoutSec,
        keepWorkspace: bindings.keepWorkspace,
        projectId
      })
      if (activeIdRef.current === runProjectId) setResult(outcome)
      notify(outcome.message, outcome.ok ? 'success' : outcome.canceled ? 'info' : 'error')
      setProjects(sortProjects(await window.api.matlab.listProjects()))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : tx('运行失败')
      if (activeIdRef.current === runProjectId) setError(message)
      notify(message, 'error')
    } finally {
      setRunning(false)
      setCanceling(false)
    }
  }

  const cancel = async (): Promise<void> => {
    setCanceling(true)
    try {
      const stopped = await window.api.matlab.cancel()
      notify(stopped ? tx('已发送终止信号') : tx('当前没有运行中的 MATLAB'), stopped ? 'info' : 'error')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('取消失败'), 'error')
    }
  }

  const copyOutput = async (): Promise<void> => {
    if (!consoleText) return
    const ok = await copyToClipboard(consoleText)
    notify(ok ? tx('输出已复制') : tx('复制失败'), ok ? 'success' : 'error')
  }

  const saveFigure = async (figure: MatlabFigure): Promise<void> => {
    try {
      const outcome = await window.api.file.save({
        name: figure.name.replace(/\.[^.]+$/, ''),
        extension: figure.name.slice(figure.name.lastIndexOf('.') + 1) || 'png',
        content: base64Of(figure.dataUrl),
        encoding: 'base64'
      })
      if (!outcome.canceled) notify(tx('已保存到 {v1}', { v1: outcome.path ?? '' }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('保存失败'), 'error')
    }
  }

  const openInsert = async (figure: MatlabFigure): Promise<void> => {
    setPreviewFigure(null)
    try {
      const list = await window.api.report.list()
      if (list.length === 0) {
        notify(tx('还没有实验报告，先在「实验报告」里新建一份'), 'error')
        return
      }
      setReportList(list.map((item) => ({ id: item.id, title: item.title })))
      setTargetReportId(list[0].id)
      setInsertFigure(figure)
      void loadReport(list[0].id)
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('读取报告失败'), 'error')
    }
  }

  const loadReport = async (id: string): Promise<void> => {
    try {
      const report = await window.api.report.get(id)
      setTargetReport(report)
      const preferred: ReportSection | undefined =
        report?.sections.find((section) => section.type === 'data') ??
        report?.sections.find((section) => section.type === 'analysis') ??
        report?.sections[0]
      setTargetSectionId(preferred?.id ?? '')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('读取报告失败'), 'error')
    }
  }

  const insertToReport = async (): Promise<void> => {
    if (!insertFigure || !targetReportId || !targetSectionId) return
    setBusy(true)
    try {
      const saved = await window.api.attachment.save({
        reportId: targetReportId,
        base64: base64Of(insertFigure.dataUrl),
        mimeType: 'image/png',
        name: insertFigure.name
      })
      const report = await window.api.report.get(targetReportId)
      if (!report) throw new Error(tx('报告不存在'))
      const section = report.sections.find((item) => item.id === targetSectionId)
      if (!section) throw new Error(tx('段落不存在'))
      const content = section.content.trimEnd()
      section.content = `${content}${content ? '\n\n' : ''}![](${saved.url})`
      await window.api.report.save(report)
      setInsertFigure(null)
      notify(tx('已插入「{v1}」的「{v2}」', { v1: report.title, v2: section.title }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('插入失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const saveTableToPool = async (table: MatlabTable): Promise<void> => {
    try {
      const poolColumns = table.header.map((label, index) => ({
        key: `c${index + 1}`,
        label: label || tx('第 {v1} 列', { v1: index + 1 })
      }))
      const created = await window.api.pool.create({
        name: tx('MATLAB · {v1} · {v2}', { v1: projectName || '项目', v2: table.name.replace(/\.csv$/i, '') }),
        note: tx('MATLAB 运行 {v1} 生成', { v1: result?.runId ?? '' }),
        columns: poolColumns,
        rows: table.rows.map((row) => {
          const cells: Record<string, string> = {}
          poolColumns.forEach((column, index) => {
            cells[column.key] = row[index] ?? ''
          })
          return cells
        }),
        source: 'manual'
      })
      setDatasets(await window.api.pool.list())
      notify(tx('已存入数据记录库「{v1}」', { v1: created.name }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('保存失败'), 'error')
    }
  }

  const onEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Tab') return
    event.preventDefault()
    const target = event.currentTarget
    const start = target.selectionStart
    const end = target.selectionEnd
    const next = `${code.slice(0, start)}  ${code.slice(end)}`
    patchCode(next)
    requestAnimationFrame(() => {
      editorRef.current?.setSelectionRange(start + 2, start + 2)
    })
  }

  const connectionDot = test?.ok
    ? 'ok'
    : running || testing
      ? 'busy'
      : config.matlabPath || detection?.installs.length
        ? 'ready'
        : 'off'
  const connectionText = test?.ok
    ? tx('已连接 {v1}', { v1: test.version })
    : testing
      ? tx('正在启动 MATLAB…')
      : config.matlabPath
        ? tx('已指定路径，未测试')
        : detection && detection.installs.length > 0
          ? tx('检测到 {v1} 个安装', { v1: detection.installs.length })
          : tx('未检测到 MATLAB')

  const figures = result?.figures ?? []
  const tables = result?.tables ?? []
  const saveLabel =
    saveState === 'saving'
      ? tx('保存中…')
      : saveState === 'error'
        ? tx('保存失败')
        : saveState === 'dirty'
          ? tx('未保存')
          : savedAt
            ? tx('已保存 {v1}', { v1: clock(savedAt) })
            : tx('已保存')

  return (
    <div className="ml">
      <aside className="ml-side">
        <div className="ml-conn">
          <div className="ml-conn-head">
            <span className={`ml-dot ${connectionDot}`} />
            <div className="ml-conn-title">
              <b>MATLAB</b>
              <em title={connectionText}>{connectionText}</em>
            </div>
          </div>
          <div className="ml-path-row">
            <p className="ml-path" title={config.matlabPath || detection?.installs[0]?.path || ''}>
              {config.matlabPath || detection?.installs[0]?.path || tx('未指定 matlab 可执行文件')}
            </p>
            <button className="plot-link" onClick={openPathModal}>{tx('更换')}</button>
          </div>
          <div className="ml-conn-actions">
            <button className="btn ghost sm" disabled={testing} onClick={() => void testConnection()}>
              <Icon name="check" size={13} /> {testing ? tx('测试中…') : tx('测试连接')}
            </button>
            <button className="btn ghost sm" disabled={testing} onClick={() => void refreshDetection()}>
              <Icon name="search" size={13} />{tx('重新检测')}</button>
          </div>
          {test?.ok ? (
            <p className="ml-conn-note">
              Simulink {test.simulink ? tx('可用') : tx('未授权，仿真模板会失败')} · {tx('启动耗时')}{' '}
              {(test.durationMs / 1000).toFixed(1)} s
            </p>
          ) : detection?.notes.length ? (
            <p className="ml-conn-note">{detection.notes[0]}</p>
          ) : null}
        </div>

        <div className="plot-section ml-projects">
          <div className="plot-section-head">
            <span>{tx('我的项目')}</span>
            <button className="plot-link ml-new" onClick={openCreate}>
              <Icon name="plus" size={11} />{tx('新建')}</button>
          </div>
          <div className="ml-proj-list">
            {projects.length === 0 ? (
              <p className="plot-hint">{booting ? tx('正在读取项目…') : tx('还没有项目，点「新建」开始')}</p>
            ) : (
              projects.map((item) => (
                <button
                  key={item.id}
                  className={item.id === projectId ? 'ml-proj active' : 'ml-proj'}
                  title={
                    item.extraFiles.length > 0
                      ? tx('{v1}\n另有函数文件：{v2}', { v1: item.name, v2: item.extraFiles.join('、') })
                      : item.name
                  }
                  onClick={() => void switchProject(item.id)}
                >
                  <span className="ml-proj-name">{item.name}</span>
                  <span className="ml-proj-meta">
                    <span className="ml-proj-time">{metaText(item)}</span>
                    {item.extraFiles.length > 0 ? <em>{tx('+{n} 函数', { n: item.extraFiles.length })}</em> : null}
                  </span>
                </button>
              ))
            )}
          </div>
          <div className="ml-proj-ops">
            <button
              className="btn ghost icon sm"
              title={tx('重命名项目')}
              disabled={!projectId}
              onClick={openRename}
            >
              <Icon name="edit" size={13} />
            </button>
            <button
              className="btn ghost icon sm"
              title={tx('复制项目（含函数文件）')}
              disabled={!projectId || busyProject !== ''}
              onClick={() => void duplicateProject()}
            >
              <Icon name="copy" size={13} />
            </button>
            <button
              className="btn ghost icon sm"
              title={tx('打开项目目录：可以往里放自己的 .m 函数，运行时会一起进场')}
              disabled={!projectId}
              onClick={() => void openProjectDir()}
            >
              <Icon name="folder" size={13} />
            </button>
            <button
              className="btn ghost icon sm"
              title={tx('删除项目（移到回收站）')}
              disabled={!projectId}
              onClick={() => setDeleteOpen(true)}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
        </div>

        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('注入数据')}</span>
            <span className="plot-tag">
              {injectedData ? tx('{v1} 行', { v1: injectedData.rows.length }) : tx('未注入')}
            </span>
          </div>
          {datasets.length === 0 ? (
            <p className="plot-hint">{tx('数据记录库里还没有数据集，脚本只能用自己写的变量。')}</p>
          ) : (
            <>
              <label className="plot-field">
                <span>{tx('数据集')}</span>
                <select
                  className="select"
                  value={bindings.datasetId}
                  onChange={(event) =>
                    patchBindings({ datasetId: event.target.value, xKey: '', yKey: '' })
                  }
                >
                  <option value="">{tx('不注入（用脚本里的数据）')}</option>
                  {datasets.map((item) => (
                    <option key={item.id} value={item.id}>
                      {tx('{name}（{rows} 行）', { name: item.name, rows: item.rows.length })}
                    </option>
                  ))}
                </select>
              </label>
              {dataset ? (
                <div className="plot-fields">
                  <label className="plot-field">
                    <span>{tx('x 列')}</span>
                    <select
                      className="select"
                      value={bindings.xKey}
                      onChange={(event) => patchBindings({ xKey: event.target.value })}
                    >
                      {columns.map((column) => (
                        <option key={column.key} value={column.key}>
                          {column.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="plot-field">
                    <span>{tx('y 列')}</span>
                    <select
                      className="select"
                      value={bindings.yKey}
                      onChange={(event) => patchBindings({ yKey: event.target.value })}
                    >
                      {columns.map((column) => (
                        <option key={column.key} value={column.key}>
                          {column.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : null}
            </>
          )}
          <p className="plot-hint">{tx('数据写成 data.csv，脚本里用 easyDataFile 读取前两列。')}</p>
        </div>

        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('运行选项')}</span>
          </div>
          <label className="plot-check">
            <input
              type="checkbox"
              checked={bindings.keepWorkspace}
              onChange={(event) => patchBindings({ keepWorkspace: event.target.checked })}
            />{tx('保留工作区变量（下次运行接着算）')}</label>
          {extraFiles.length > 0 ? (
            <p className="plot-hint" title={extraFiles.join('、')}>
              {tx('项目目录另有 {n} 个函数文件，运行时会一起复制进运行目录。', { n: extraFiles.length })}
            </p>
          ) : null}
          <p className="plot-hint">
            {tx('单次超时 {n} 秒；Ctrl+S 立即保存。冷启动较慢，请耐心等待或点「终止」。', { n: config.timeoutSec })}
          </p>
        </div>
      </aside>

      <section className="ml-main">
        <div className="plot-toolbar">
          <span className="plot-meta ml-title">
            <b title={projectName || tx('未命名项目')}>{projectName || tx('未命名项目')}</b>
            {template && template.name !== projectName ? (
              <em className="ml-origin" title={tx('项目起点模板')}>
                {template.name}
              </em>
            ) : null}
            <em className={`ml-save ${saveState}`} title={tx('脚本保存在项目目录的 main.m')}>
              {saveLabel}
            </em>
            {running ? (
              <em className="ml-run">{tx('运行中 {n}s', { n: elapsed })}</em>
            ) : result ? (
              <em className="ml-run">{`${(result.durationMs / 1000).toFixed(1)}s`}</em>
            ) : null}
          </span>
          <div className="plot-actions">
            {template && templateId !== 'blank' && code !== template.code ? (
              <button
                className="btn ghost sm"
                onClick={() => setRestoreOpen(true)}
                title={tx('把脚本恢复成「{v1}」的原始代码', { v1: template.name })}
              >
                <Icon name="back" size={13} />{tx('模板原样')}</button>
            ) : null}
            {running ? (
              <button className="btn ghost sm" disabled={canceling} onClick={() => void cancel()}>
                <Icon name="stop" size={13} /> {canceling ? tx('终止中…') : tx('终止')}
              </button>
            ) : (
              <button className="btn primary sm" onClick={() => void run()}>
                <Icon name="play" size={13} />{tx('运行')}</button>
            )}
          </div>
        </div>

        <p className="ml-hint">
          <Icon name="info" size={12} />
          {template?.hint
            ? tx(template.hint)
            : tx('脚本就是项目目录里的 main.m；运行时自动注入 data.csv 与输出目录，图与 CSV 会回收到下面。')}
        </p>
        {template?.simulink && test?.ok && !test.simulink ? (
          <p className="ml-warn">
            <Icon name="info" size={13} />{tx('当前 MATLAB 没有 Simulink 许可，这个模板可能无法运行。')}</p>
        ) : null}

        <textarea
          ref={editorRef}
          className="textarea ml-code"
          value={code}
          spellCheck={false}
          placeholder={tx('% 在这里写 MATLAB 代码，或者用左侧「新建」从模板开始')}
          onChange={(event) => patchCode(event.target.value)}
          onKeyDown={onEditorKeyDown}
        />

        <div className="ml-bottom">
          <div className="ml-panel ml-console">
            <div className="ml-panel-head">
              <span>{tx('输出')}</span>
              <div className="ml-panel-ops">
                {result ? (
                  <button
                    className="plot-link"
                    onClick={() => void window.api.matlab.openRunDir(result.dir)}
                  >{tx('打开目录')}</button>
                ) : null}
                <button
                  className="btn ghost icon sm"
                  title={tx('复制输出')}
                  disabled={!consoleText}
                  onClick={() => void copyOutput()}
                >
                  <Icon name="copy" size={12} />
                </button>
              </div>
            </div>
            <pre className="ml-console-text">
              {consoleText ||
                tx('运行后这里会显示 MATLAB 的控制台输出。\n提示：fprintf / disp 的内容都会回收；中文输出会自动识别 GBK。')}
            </pre>
          </div>

          <div className="ml-panel ml-results">
            <div className="ml-panel-head">
              <span>
                {tx('结果')}
                {figures.length + tables.length > 0
                  ? tx(' · {v1} 图 / {v2} 表', { v1: figures.length, v2: tables.length })
                  : ''}
              </span>
              {result?.at && !running ? (
                <span className="ml-panel-note">{clock(result.at)}</span>
              ) : null}
            </div>
            <div className="ml-result-body">
              {figures.length === 0 && tables.length === 0 ? (
                <p className="ml-empty">{tx('脚本用 easyreport_save_fig 导出的图片、写到 easyOutDir 的 CSV 会出现在这里，可直接插进报告。 重新打开项目也会带出上次的结果。')}</p>
              ) : (
                <>
                  {figures.length > 0 ? (
                    <div className="ml-figs">
                      {figures.map((figure) => (
                        <div className="ml-fig" key={figure.name}>
                          <img
                            src={figure.dataUrl}
                            alt={figure.name}
                            title={tx('点击查看大图')}
                            onClick={() => setPreviewFigure(figure)}
                          />
                          <div className="ml-fig-foot">
                            <span title={figure.name}>{figure.name}</span>
                            <div className="ml-fig-ops">
                              <button
                                className="btn ghost icon sm"
                                title={tx('插入报告')}
                                onClick={() => void openInsert(figure)}
                              >
                                <Icon name="doc" size={12} />
                              </button>
                              <button
                                className="btn ghost icon sm"
                                title={tx('另存为')}
                                onClick={() => void saveFigure(figure)}
                              >
                                <Icon name="download" size={12} />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {tables.map((table) => (
                    <div className="ml-table" key={table.name}>
                      <div className="ml-table-head">
                        <span title={table.name}>{table.name}</span>
                        <button className="plot-link" onClick={() => void saveTableToPool(table)}>{tx('存入数据记录库')}</button>
                      </div>
                      <div className="ml-table-body">
                        <table>
                          <thead>
                            <tr>
                              {table.header.map((cell, index) => (
                                <th key={`${cell}-${index}`}>{cell}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {table.rows.slice(0, 6).map((row, rowIndex) => (
                              <tr key={rowIndex}>
                                {table.header.map((_, cellIndex) => (
                                  <td key={cellIndex}>{row[cellIndex] ?? ''}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {table.rows.length > 6 ? (
                          <p className="ml-empty">{tx('共 {n} 行，存入数据记录库后可看全部。', { n: table.rows.length })}</p>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {createOpen ? (
        <Modal
          title={tx('新建 MATLAB 项目')}
          description={tx('项目会存到数据目录的 matlab-projects/<id>/，脚本就是里面的 main.m。')}
          wide
          onClose={() => setCreateOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setCreateOpen(false)}>{tx('取消')}</button>
              <button
                className="btn primary"
                disabled={busyProject === 'create'}
                onClick={() => void createProject()}
              >
                {busyProject === 'create' ? tx('正在创建…') : tx('创建项目')}
              </button>
            </>
          }
        >
          <div className="ml-start">
            <label className="plot-field">
              <span>{tx('项目名称')}</span>
              <input
                className="input"
                maxLength={60}
                value={startName}
                placeholder={
                  startKey === COPY_START
                    ? tx('{v1} 副本', { v1: projectName })
                    : findMatlabTemplate(startKey)?.name ?? tx('例如：单摆周期测量')
                }
                onChange={(event) => setStartName(event.target.value)}
              />
            </label>

            <div className="ml-start-list">
              <div className="ml-tpl-head">{tx('从空白或现有项目开始')}</div>
              <button
                className={startKey === 'blank' ? 'ml-start-item active' : 'ml-start-item'}
                onClick={() => setStartKey('blank')}
              >
                <b>{tx('空白项目')}</b>
                <em>{tx('只放一个能跑的骨架，自己写代码')}</em>
              </button>
              <button
                className={startKey === COPY_START ? 'ml-start-item active' : 'ml-start-item'}
                onClick={() => setStartKey(COPY_START)}
                disabled={!projectId}
              >
                <b>{tx('复制当前项目')}</b>
                <em>{tx('以「{name}」为起点，改动不影响原项目', { name: projectName || tx('当前项目') })}</em>
              </button>

              {MATLAB_TEMPLATE_GROUPS.map((group) => (
                <div key={group}>
                  <div className="ml-tpl-head">{tx(group)}</div>
                  {MATLAB_TEMPLATES.filter(
                    (item) => item.category === group && item.id !== 'blank'
                  ).map((item) => (
                    <button
                      key={item.id}
                      className={startKey === item.id ? 'ml-start-item active' : 'ml-start-item'}
                      title={tx(item.description)}
                      onClick={() => {
                        setStartKey(item.id)
                        if (!startName.trim()) setStartName(item.name)
                      }}
                    >
                      <b>{tx(item.name)}</b>
                      <em>{tx(item.description)}</em>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </Modal>
      ) : null}

      {renameOpen ? (
        <Modal
          title={tx('重命名项目')}
          onClose={() => setRenameOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setRenameOpen(false)}>{tx('取消')}</button>
              <button
                className="btn primary"
                disabled={busyProject === 'rename' || !renameValue.trim()}
                onClick={() => void renameProject()}
              >{tx('保存')}</button>
            </>
          }
        >
          <label className="plot-field">
            <span>{tx('项目名称')}</span>
            <input
              className="input"
              maxLength={60}
              autoFocus
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void renameProject()
              }}
            />
          </label>
        </Modal>
      ) : null}

      {deleteOpen ? (
        <Modal
          title={tx('删除项目')}
          description={tx('删除后项目目录会移到系统回收站，脚本还能从回收站找回。')}
          onClose={() => setDeleteOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setDeleteOpen(false)}>{tx('取消')}</button>
              <button
                className="btn danger"
                disabled={busyProject === 'delete'}
                onClick={() => void deleteProject()}
              >
                {busyProject === 'delete' ? tx('正在删除…') : tx('删除项目')}
              </button>
            </>
          }
        >
          <p className="ml-confirm">{tx('将删除「')}<b>{projectName}</b>{tx('」及其 main.m、函数文件与运行记录引用。')}</p>
        </Modal>
      ) : null}

      {restoreOpen && template ? (
        <Modal
          title={tx('恢复为模板原始代码')}
          description={tx('模板：{v1}', { v1: template.name })}
          onClose={() => setRestoreOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setRestoreOpen(false)}>{tx('取消')}</button>
              <button className="btn primary" onClick={restoreTemplate}>{tx('恢复')}</button>
            </>
          }
        >
          <p className="ml-confirm">{tx('当前的 main.m 会被模板代码覆盖（脚本文件不保留历史版本）。需要留底的话，先点「复制项目」。')}</p>
        </Modal>
      ) : null}

      {pathOpen ? (
        <Modal
          title={tx('MATLAB 连接设置')}
          description={tx('选择本机的 matlab 可执行文件。自动检测不到时，手动指到 MATLAB 安装目录\\bin\\matlab.exe。')}
          onClose={() => setPathOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setPathOpen(false)}>{tx('取消')}</button>
              <button className="btn primary" onClick={() => void savePath()}>{tx('保存')}</button>
            </>
          }
        >
          <div className="ml-path-form">
            {detection && detection.installs.length > 0 ? (
              <div className="ml-installs">
                <span className="plot-field-label">{tx('检测到的安装')}</span>
                {detection.installs.map((install) => (
                  <label
                    className={`ml-install${pathDraft === install.path ? ' active' : ''}`}
                    key={install.path}
                  >
                    <input
                      type="radio"
                      name="matlab-path"
                      checked={pathDraft === install.path}
                      onChange={() => setPathDraft(install.path)}
                    />
                    <span className="ml-install-main">
                      <b>{install.version || 'MATLAB'}</b>
                      <em>{install.path}</em>
                    </span>
                    <span className="ml-install-src">{install.source}</span>
                  </label>
                ))}
              </div>
            ) : null}

            <label className="plot-field">
              <span>{tx('matlab 可执行文件')}</span>
              <div className="ml-path-row">
                <input
                  className="input plot-mono"
                  value={pathDraft}
                  placeholder="C:\Program Files\MATLAB\R2023b\bin\matlab.exe"
                  onChange={(event) => setPathDraft(event.target.value)}
                />
                <button className="btn ghost sm" onClick={() => void browse()}>{tx('浏览…')}</button>
              </div>
            </label>
            <label className="plot-field">
              <span>{tx('单次运行超时（秒）')}</span>
              <input
                className="input"
                type="number"
                min={30}
                max={1800}
                value={timeoutDraft}
                onChange={(event) => setTimeoutDraft(Number(event.target.value) || 300)}
              />
            </label>
            <p className="plot-hint">{tx('运行方式为 matlab -batch：每次启动一个新进程，不依赖 MATLAB Engine API 或 Python。')}</p>
          </div>
        </Modal>
      ) : null}

      {previewFigure ? (
        <Modal
          title={previewFigure.name}
          description={tx('MATLAB 导出的原图（PNG，150 dpi）')}
          wide
          onClose={() => setPreviewFigure(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setPreviewFigure(null)}>{tx('关闭')}</button>
              <button className="btn ghost" onClick={() => void saveFigure(previewFigure)}>
                <Icon name="download" size={13} />{tx('另存为')}</button>
              <button className="btn primary" onClick={() => void openInsert(previewFigure)}>
                <Icon name="doc" size={13} />{tx('插入报告')}</button>
            </>
          }
        >
          <img className="ml-insert-preview" src={previewFigure.dataUrl} alt={previewFigure.name} />
        </Modal>
      ) : null}

      {insertFigure ? (
        <Modal
          title={tx('插入到实验报告')}
          description={tx('把 MATLAB 导出的 PNG 追加到所选段落末尾。')}
          onClose={() => setInsertFigure(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setInsertFigure(null)}>{tx('取消')}</button>
              <button
                className="btn primary"
                disabled={busy || !targetReportId || !targetSectionId}
                onClick={() => void insertToReport()}
              >
                {busy ? tx('正在插入…') : tx('插入')}
              </button>
            </>
          }
        >
          <div className="plot-insert">
            <label className="plot-field">
              <span>{tx('报告')}</span>
              <select
                className="select"
                value={targetReportId}
                onChange={(event) => {
                  setTargetReportId(event.target.value)
                  void loadReport(event.target.value)
                }}
              >
                {reportList.map((report) => (
                  <option key={report.id} value={report.id}>
                    {report.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="plot-field">
              <span>{tx('段落')}</span>
              <select
                className="select"
                value={targetSectionId}
                onChange={(event) => setTargetSectionId(event.target.value)}
              >
                {(targetReport?.sections ?? []).map((section) => (
                  <option key={section.id} value={section.id}>
                    {section.title}
                  </option>
                ))}
              </select>
            </label>
            <img className="ml-insert-preview" src={insertFigure.dataUrl} alt={insertFigure.name} />
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
