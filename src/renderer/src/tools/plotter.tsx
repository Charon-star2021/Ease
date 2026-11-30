import { tx } from '../lib/text'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PoolDataset, Report, ReportSection } from '@shared/types'
import { parseNumberCell } from '@shared/dataPool'
import { scriptText } from '@shared/formatDisplay'
import {
  FIT_MODELS,
  extractParamNames,
  fitPoints,
  fitReportText,
  formatFitError,
  formatFitValue,
  type FitModelId,
  type FitOutcome
} from '@shared/fitting'
import {
  PLOT_PALETTES,
  buildPlotSvg,
  datasetToPoints,
  parsePlotPoints,
  type PlotPoint
} from '@shared/plot'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { useIsDark } from '../hooks/useIsDark'
import { svgToPngBase64 } from '../lib/svgImage'
import { copyToClipboard } from './ui'
import type { ToolProps } from './types'

/**
 * 绘图与数据拟合。
 *
 * 三层数据流：
 *   数据（数据记录库 / 手动粘贴） -> 拟合（共享层纯函数） -> SVG 图形（预览 / 导出 / 插入报告）
 *
 * 图表自己生成 SVG 而不是用图表库，原因见 shared/plot.ts：
 * 需要误差棒、拟合曲线与图注的原生排版，还要能原样落盘插进 Word。
 * 拟合参数与误差由 shared/fitting.ts 给出，界面只负责展示与导出。
 */

const STORAGE_KEY = 'easelab:plotter'

type PlotMode = 'scatter' | 'line' | 'both'
type DataSource = 'pool' | 'manual'

interface PlotterState {
  source: DataSource
  datasetId: string
  xKey: string
  yKey: string
  yErrKey: string
  manualText: string
  title: string
  xLabel: string
  yLabel: string
  mode: PlotMode
  showGrid: boolean
  fromZeroX: boolean
  fromZeroY: boolean
  fitModel: FitModelId | 'none'
  degree: number
  customExpression: string
  customGuess: string
}

const DEFAULT_STATE: PlotterState = {
  source: 'manual',
  datasetId: '',
  xKey: '',
  yKey: '',
  yErrKey: '',
  manualText: '',
  title: tx('实验数据拟合'),
  xLabel: 'x',
  yLabel: 'y',
  mode: 'both',
  showGrid: true,
  fromZeroX: false,
  fromZeroY: false,
  fitModel: 'linear',
  degree: 2,
  customExpression: 'a*exp(-b*x) + c',
  customGuess: ''
}

function loadState(): PlotterState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_STATE }
    const parsed = JSON.parse(raw) as Partial<PlotterState>
    const model =
      parsed.fitModel === 'none' || FIT_MODELS.some((item) => item.id === parsed.fitModel)
        ? (parsed.fitModel as FitModelId | 'none')
        : DEFAULT_STATE.fitModel

    return {
      source: parsed.source === 'pool' ? 'pool' : 'manual',
      datasetId: typeof parsed.datasetId === 'string' ? parsed.datasetId : '',
      xKey: typeof parsed.xKey === 'string' ? parsed.xKey : '',
      yKey: typeof parsed.yKey === 'string' ? parsed.yKey : '',
      yErrKey: typeof parsed.yErrKey === 'string' ? parsed.yErrKey : '',
      manualText: typeof parsed.manualText === 'string' ? parsed.manualText : '',
      title: typeof parsed.title === 'string' ? parsed.title : DEFAULT_STATE.title,
      xLabel: typeof parsed.xLabel === 'string' ? parsed.xLabel : 'x',
      yLabel: typeof parsed.yLabel === 'string' ? parsed.yLabel : 'y',
      mode: parsed.mode === 'line' || parsed.mode === 'scatter' ? parsed.mode : 'both',
      showGrid: parsed.showGrid !== false,
      fromZeroX: parsed.fromZeroX === true,
      fromZeroY: parsed.fromZeroY === true,
      fitModel: model,
      degree: typeof parsed.degree === 'number' ? Math.min(6, Math.max(2, parsed.degree)) : 2,
      customExpression:
        typeof parsed.customExpression === 'string' && parsed.customExpression.trim()
          ? parsed.customExpression
          : DEFAULT_STATE.customExpression,
      customGuess: typeof parsed.customGuess === 'string' ? parsed.customGuess : ''
    }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

/** 记住上一次「自动填」的轴标题，用来区分「用户手写的」和「跟着列变的」 */
const AUTO_AXIS_KEY = 'easelab:plotter.autoAxis'

function readAutoAxis(): { x: string; y: string } {
  try {
    const raw = localStorage.getItem(AUTO_AXIS_KEY)
    if (!raw) return { x: '', y: '' }
    const parsed = JSON.parse(raw) as Partial<{ x: string; y: string }>
    return {
      x: typeof parsed.x === 'string' ? parsed.x : '',
      y: typeof parsed.y === 'string' ? parsed.y : ''
    }
  } catch {
    return { x: '', y: '' }
  }
}

function cellText(value: number): string {
  return Number.isFinite(value) ? String(value) : ''
}

export function PlotterTool({ notify }: ToolProps) {
  const [state, setState] = useState<PlotterState>(loadState)
  const [datasets, setDatasets] = useState<PoolDataset[]>([])
  const [loading, setLoading] = useState(true)

  const [insertOpen, setInsertOpen] = useState(false)
  const [reportList, setReportList] = useState<Array<{ id: string; title: string }>>([])
  const [targetReportId, setTargetReportId] = useState('')
  const [targetReport, setTargetReport] = useState<Report | null>(null)
  const [targetSectionId, setTargetSectionId] = useState('')
  const [busy, setBusy] = useState(false)
  const [canvasNode, setCanvasNode] = useState<HTMLDivElement | null>(null)
  const [canvasSize, setCanvasSize] = useState({ width: 660, height: 420 })

  const dark = useIsDark()

  const patch = (next: Partial<PlotterState>) => setState((prev) => ({ ...prev, ...next }))

  // 停止改动 400ms 后落 localStorage：只有配置与文字，几百字节，不需要走 IPC
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {
        /* 配额写满时静默放弃，界面数据仍在内存里 */
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [state])

  useEffect(() => {
    let alive = true
    window.api.pool
      .list()
      .then((list) => {
        if (alive) setDatasets(list)
      })
      .catch(() => {
        /* 读不到数据池不影响手动输入 */
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  // 图幅跟随容器：SVG 按容器实际尺寸绘制，字号 1:1，不靠 CSS 缩放（缩了就看不清刻度）
  useEffect(() => {
    if (!canvasNode) return
    const update = () => {
      const width = Math.min(700, Math.max(320, canvasNode.clientWidth - 16))
      const height = Math.max(300, canvasNode.clientHeight - 16)
      setCanvasSize((prev) =>
        Math.abs(prev.width - width) < 2 && Math.abs(prev.height - height) < 2
          ? prev
          : { width: Math.round(width), height: Math.round(height) }
      )
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(canvasNode)
    return () => observer.disconnect()
  }, [canvasNode])

  const activeDataset = useMemo(
    () => datasets.find((dataset) => dataset.id === state.datasetId) ?? null,
    [datasets, state.datasetId]
  )

  // 切到某个数据集时自动挑两列有数字的列，省掉手动选列
  useEffect(() => {
    if (state.source !== 'pool' || !activeDataset) return
    const hasColumn = (key: string) => activeDataset.columns.some((column) => column.key === key)
    if (hasColumn(state.xKey) && hasColumn(state.yKey)) return

    const usable = activeDataset.columns.filter((column) =>
      activeDataset.rows.some((row) => parseNumberCell(row.cells[column.key]) !== null)
    )
    patch({
      xKey: usable[0]?.key ?? '',
      yKey: usable[1]?.key ?? '',
      yErrKey: ''
    })
  }, [state.source, state.xKey, state.yKey, activeDataset])

  /* -------------------------------- 数据 -------------------------------- */

  /**
   * 轴标题跟着所选列走。
   *
   * 规则：标题还是默认值（空的 / x / y）或者还是上一次自动填的那句时，跟着换；
   * 用户自己改过的标题不再覆盖——不然改完列名一刷新就被顶回去了。
   */
  const autoAxis = useRef<{ x: string; y: string }>(readAutoAxis())

  useEffect(() => {
    if (state.source !== 'pool' || !activeDataset) return

    const titleOf = (key: string): string => {
      const column = activeDataset.columns.find((item) => item.key === key)
      if (!column) return ''
      const label = scriptText(column.label)
      return column.unit ? `${label} / ${column.unit}` : label
    }

    const nextX = titleOf(state.xKey)
    const nextY = titleOf(state.yKey)
    const next: Partial<PlotterState> = {}

    // 只有「还是占位值」或「还是上次自动填的那句」才跟着列换。
    // 上次自动值要跨会话记住：否则重启后标题看着是旧的、autoAxis 却是空的，
    // 换了列就不再跟随。
    const isAuto = (label: string, previous: string): boolean =>
      label === '' || label === 'x' || label === 'y' || (previous !== '' && label === previous)

    if (nextX && isAuto(state.xLabel, autoAxis.current.x)) next.xLabel = nextX
    if (nextY && isAuto(state.yLabel, autoAxis.current.y)) next.yLabel = nextY

    autoAxis.current = {
      x: next.xLabel ?? autoAxis.current.x,
      y: next.yLabel ?? autoAxis.current.y
    }
    if (next.xLabel || next.yLabel) {
      try {
        localStorage.setItem(AUTO_AXIS_KEY, JSON.stringify(autoAxis.current))
      } catch {
        /* 存不进去不影响本次显示 */
      }
    }
    if (Object.keys(next).length > 0) patch(next)
  }, [state.source, state.xKey, state.yKey, state.xLabel, state.yLabel, activeDataset])

  const source = useMemo(() => {
    if (state.source === 'pool') {
      return datasetToPoints(activeDataset, {
        xKey: state.xKey,
        yKey: state.yKey,
        yErrKey: state.yErrKey
      })
    }
    return parsePlotPoints(state.manualText)
  }, [state.source, state.manualText, activeDataset, state.xKey, state.yKey, state.yErrKey])

  const points: PlotPoint[] = source.points

  const customParams = useMemo(
    () => extractParamNames(state.customExpression),
    [state.customExpression]
  )

  /* -------------------------------- 拟合 -------------------------------- */

  const fit: FitOutcome | null = useMemo(() => {
    if (state.fitModel === 'none' || points.length < 2) return null

    const guess =
      state.fitModel === 'custom'
        ? state.customGuess
            .split(/[\s,;]+/)
            .map((cell) => parseNumberCell(cell))
            .filter((value): value is number => value !== null)
        : undefined

    return fitPoints(points, state.fitModel, {
      degree: state.degree,
      expression: state.customExpression,
      guess: guess && guess.length > 0 ? guess : undefined
    })
  }, [points, state.fitModel, state.degree, state.customExpression, state.customGuess])

  const caption = useMemo(() => {
    if (!fit || !fit.ok) return []
    const stats = [
      Number.isFinite(fit.result.r2) ? `R² = ${formatFitValue(fit.result.r2, 5)}` : '',
      `n = ${fit.result.n}`
    ].filter(Boolean)
    return [fit.result.equation, stats.join('　')]
  }, [fit])

  const chartOptions = useMemo(
    () => ({
      title: state.title,
      xLabel: state.xLabel,
      yLabel: state.yLabel,
      series: {
        points,
        connect: state.mode !== 'scatter',
        markers: state.mode !== 'line'
      },
      fit: fit && fit.ok ? { evaluate: fit.result.evaluate, domain: fit.result.domain } : null,
      grid: state.showGrid,
      fromZeroX: state.fromZeroX,
      fromZeroY: state.fromZeroY,
      caption
    }),
    [
      points,
      state.title,
      state.xLabel,
      state.yLabel,
      state.mode,
      state.showGrid,
      state.fromZeroX,
      state.fromZeroY,
      fit,
      caption
    ]
  )

  const svg = useMemo(
    () =>
      points.length > 0
        ? buildPlotSvg({
            ...chartOptions,
            width: canvasSize.width,
            height: canvasSize.height,
            palette: dark ? PLOT_PALETTES.dark : PLOT_PALETTES.light
          })
        : '',
    [chartOptions, dark, points.length, canvasSize]
  )

  const exportSvg = useMemo(
    () => (points.length > 0 ? buildPlotSvg({ ...chartOptions, palette: PLOT_PALETTES.light }) : ''),
    [chartOptions, points.length]
  )

  /* -------------------------------- 动作 -------------------------------- */

  const copyConclusion = async () => {
    if (!fit || !fit.ok) return
    const ok = await copyToClipboard(fitReportText(fit.result))
    notify(ok ? tx('拟合结论已复制，可直接粘进报告') : tx('复制失败，请手动选中文本'), ok ? 'success' : 'error')
  }

  const saveSvg = async () => {
    try {
      const outcome = await window.api.file.save({
        name: state.title.trim() || tx('实验数据图'),
        extension: 'svg',
        content: exportSvg,
        filters: [{ name: tx('SVG 矢量图'), extensions: ['svg'] }]
      })
      if (!outcome.canceled) notify(tx('已导出到 {v1}', { v1: outcome.path ?? '' }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('导出失败'), 'error')
    }
  }

  const saveToPool = async () => {
    if (points.length === 0) return
    const hasError = points.some((point) => Number.isFinite(point.yErr) && (point.yErr ?? 0) > 0)
    try {
      const columns = [
        { key: 'x', label: state.xLabel.trim() || 'x' },
        { key: 'y', label: state.yLabel.trim() || 'y' },
        ...(hasError ? [{ key: 'yerr', label: tx('y 误差') }] : [])
      ]
      const dataset = await window.api.pool.create({
        name: state.title.trim() || tx('绘图数据'),
        note: fit && fit.ok ? fit.result.equation : '',
        columns,
        rows: points.map((point) => ({
          x: cellText(point.x),
          y: cellText(point.y),
          ...(hasError ? { yerr: cellText(point.yErr ?? Number.NaN) } : {})
        })),
        source: 'manual'
      })
      const list = await window.api.pool.list()
      setDatasets(list)
      notify(tx('已存入数据记录库「{v1}」，{v2} 行', { v1: dataset.name, v2: points.length }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('保存失败'), 'error')
    }
  }

  const openInsert = async () => {
    try {
      const list = await window.api.report.list()
      if (list.length === 0) {
        notify(tx('还没有实验报告，先在「实验报告」里新建一份'), 'error')
        return
      }
      setReportList(list.map((item) => ({ id: item.id, title: item.title })))
      setTargetReportId(list[0].id)
      setInsertOpen(true)
      void loadReport(list[0].id)
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('读取报告失败'), 'error')
    }
  }

  const loadReport = async (id: string) => {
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

  const insertToReport = async () => {
    if (!targetReportId || !targetSectionId) return
    setBusy(true)
    try {
      const base64 = await svgToPngBase64(exportSvg, 2)
      const saved = await window.api.attachment.save({
        reportId: targetReportId,
        base64,
        mimeType: 'image/png',
        name: tx('{v1}.png', { v1: state.title.trim() || '实验数据图' })
      })

      const report = await window.api.report.get(targetReportId)
      if (!report) throw new Error(tx('报告不存在'))
      const section = report.sections.find((item) => item.id === targetSectionId)
      if (!section) throw new Error(tx('段落不存在'))

      const content = section.content.trimEnd()
      section.content = `${content}${content ? '\n\n' : ''}![](${saved.url})`
      await window.api.report.save(report)

      setInsertOpen(false)
      notify(tx('已插入「{v1}」的「{v2}」', { v1: report.title, v2: section.title }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('插入失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  /* -------------------------------- 渲染 -------------------------------- */

  const columnOptions = activeDataset?.columns ?? []
  const modelMeta = FIT_MODELS.find((item) => item.id === state.fitModel)

  return (
    <div className="plot">
      <aside className="plot-side">
        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('数据来源')}</span>
            <span className="plot-tag">{tx('{n} 点', { n: points.length })}</span>
          </div>

          <div className="plot-seg">
            <button
              className={state.source === 'pool' ? 'active' : ''}
              onClick={() => patch({ source: 'pool' })}
            >{tx('数据记录库')}</button>
            <button
              className={state.source === 'manual' ? 'active' : ''}
              onClick={() => patch({ source: 'manual' })}
            >{tx('手动输入')}</button>
          </div>

          {state.source === 'pool' ? (
            loading ? (
              <p className="plot-hint">{tx('正在读取数据记录库…')}</p>
            ) : datasets.length === 0 ? (
              <p className="plot-hint">{tx('数据记录库里还没有数据集。先在「数据记录库」新建一张，或切到「手动输入」直接粘数据。')}</p>
            ) : (
              <>
                <label className="plot-field">
                  <span>{tx('数据集')}</span>
                  <select
                    className="select"
                    value={state.datasetId}
                    onChange={(event) =>
                      patch({
                        datasetId: event.target.value,
                        xKey: '',
                        yKey: '',
                        yErrKey: ''
                      })
                    }
                  >
                    <option value="">{tx('请选择')}</option>
                    {datasets.map((dataset) => (
                      <option key={dataset.id} value={dataset.id}>
                        {tx('{name}（{rows} 行）', { name: dataset.name, rows: dataset.rows.length })}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="plot-fields">
                  <label className="plot-field">
                    <span>{tx('x 列')}</span>
                    <select
                      className="select"
                      value={state.xKey}
                      onChange={(event) => patch({ xKey: event.target.value })}
                    >
                      <option value="">—</option>
                      {columnOptions.map((column) => (
                        <option key={column.key} value={column.key}>
                          {column.label}
                          {column.unit ? ` / ${column.unit}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="plot-field">
                    <span>{tx('y 列')}</span>
                    <select
                      className="select"
                      value={state.yKey}
                      onChange={(event) => patch({ yKey: event.target.value })}
                    >
                      <option value="">—</option>
                      {columnOptions.map((column) => (
                        <option key={column.key} value={column.key}>
                          {column.label}
                          {column.unit ? ` / ${column.unit}` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="plot-field">
                  <span>{tx('y 误差列（误差棒，可选）')}</span>
                  <select
                    className="select"
                    value={state.yErrKey}
                    onChange={(event) => patch({ yErrKey: event.target.value })}
                  >
                    <option value="">{tx('不画误差棒')}</option>
                    {columnOptions.map((column) => (
                      <option key={column.key} value={column.key}>
                        {column.label}
                      </option>
                    ))}
                  </select>
                </label>

                {source.skipped > 0 ? (
                  <p className="plot-hint warn">
                    {tx('有 {n} 行缺少有效数字，已跳过', { n: source.skipped })}
                  </p>
                ) : null}
              </>
            )
          ) : (
            <>
              <textarea
                className="textarea plot-data-text"
                value={state.manualText}
                placeholder={tx('一行一组，x,y 用空格 / 逗号 / Tab 分隔\n10, 1.02, 0.02\n20, 2.05, 0.02')}
                onChange={(event) => patch({ manualText: event.target.value })}
              />
              <div className="plot-inline">
                <span className="plot-hint">{tx('第三列可选，作为 y 的误差；表头会自动跳过')}</span>
              </div>
              {source.skipped > 0 ? (
                <p className="plot-hint warn">{tx('有 {n} 行没识别成数字，已跳过', { n: source.skipped })}</p>
              ) : null}
            </>
          )}
        </div>

        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('坐标轴')}</span>
          </div>
          <label className="plot-field">
            <span>{tx('图名')}</span>
            <input
              className="input"
              value={state.title}
              placeholder={tx('实验数据拟合')}
              onChange={(event) => patch({ title: event.target.value })}
            />
          </label>
          <div className="plot-fields">
            <label className="plot-field">
              <span>{tx('x 轴标题')}</span>
              <input
                className="input"
                value={state.xLabel}
                placeholder="I / mA"
                onChange={(event) => patch({ xLabel: event.target.value })}
              />
            </label>
            <label className="plot-field">
              <span>{tx('y 轴标题')}</span>
              <input
                className="input"
                value={state.yLabel}
                placeholder="U / V"
                onChange={(event) => patch({ yLabel: event.target.value })}
              />
            </label>
          </div>
          <div className="plot-checks">
            <label className="plot-check">
              <input
                type="checkbox"
                checked={state.showGrid}
                onChange={(event) => patch({ showGrid: event.target.checked })}
              />{tx('网格')}</label>
            <label className="plot-check">
              <input
                type="checkbox"
                checked={state.fromZeroX}
                onChange={(event) => patch({ fromZeroX: event.target.checked })}
              />{tx('x 从 0 起')}</label>
            <label className="plot-check">
              <input
                type="checkbox"
                checked={state.fromZeroY}
                onChange={(event) => patch({ fromZeroY: event.target.checked })}
              />{tx('y 从 0 起')}</label>
          </div>
        </div>

        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('绘图方式')}</span>
          </div>
          <div className="plot-seg">
            <button
              className={state.mode === 'scatter' ? 'active' : ''}
              onClick={() => patch({ mode: 'scatter' })}
            >{tx('散点')}</button>
            <button
              className={state.mode === 'line' ? 'active' : ''}
              onClick={() => patch({ mode: 'line' })}
            >{tx('直接连线')}</button>
            <button
              className={state.mode === 'both' ? 'active' : ''}
              onClick={() => patch({ mode: 'both' })}
            >{tx('散点 + 连线')}</button>
          </div>
        </div>

        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('拟合')}</span>
            <span className="plot-tag">{modelMeta?.formula ?? ''}</span>
          </div>
          <label className="plot-field">
            <span>{tx('模型')}</span>
            <select
              className="select"
              value={state.fitModel}
              onChange={(event) =>
                patch({ fitModel: event.target.value as FitModelId | 'none' })
              }
            >
              <option value="none">{tx('不拟合（只画点）')}</option>
              {FIT_MODELS.map((model) => (
                <option key={model.id} value={model.id}>
                  {tx(model.name)} ({model.formula})
                </option>
              ))}
            </select>
          </label>

          {state.fitModel === 'poly' ? (
            <label className="plot-field">
              <span>{tx('次数')}</span>
              <select
                className="select"
                value={state.degree}
                onChange={(event) => patch({ degree: Number(event.target.value) })}
              >
                {[2, 3, 4, 5, 6].map((degree) => (
                  <option key={degree} value={degree}>
                    {tx('{n} 次', { n: degree })}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {state.fitModel === 'custom' ? (
            <>
              <label className="plot-field">
                <span>{tx('表达式（自变量 x，参数用字母）')}</span>
                <input
                  className="input plot-mono"
                  value={state.customExpression}
                  placeholder="a*x + b"
                  onChange={(event) => patch({ customExpression: event.target.value })}
                />
              </label>
              <label className="plot-field">
                <span>{tx('初值（可选，按顺序逗号分隔）')}</span>
                <input
                  className="input plot-mono"
                  value={state.customGuess}
                  placeholder={customParams.length > 0 ? customParams.map(() => '1').join(',') : ''}
                  onChange={(event) => patch({ customGuess: event.target.value })}
                />
              </label>
              <p className="plot-hint">
                {customParams.length > 0
                  ? tx('识别到参数：{v1}', { v1: customParams.join('、') })
                  : tx('还没识别到参数，用 a、b、c 表示待定系数')}
                {tx('乘号写 *，可用 ln/exp/sqrt/sin 等函数')}
              </p>
            </>
          ) : null}

          {modelMeta?.hint ? <p className="plot-hint">{modelMeta.hint}</p> : null}
        </div>

        <div className="plot-side-foot">
          <button
            className="btn ghost sm block"
            disabled={points.length === 0}
            onClick={() => void saveToPool()}
          >
            <Icon name="save" size={13} />{tx('存入数据记录库')}</button>
        </div>
      </aside>

      <section className="plot-main">
        <div className="plot-toolbar">
          <span className="plot-meta">
            {tx('{n} 个数据点', { n: points.length })}
            {state.mode === 'scatter' ? tx(' · 散点') : state.mode === 'line' ? tx(' · 折线') : tx(' · 散点 + 折线')}
            {fit && fit.ok ? ` · ${fitModelLabel(fit)}` : ''}
          </span>
          <div className="plot-actions">
            <button
              className="btn ghost sm"
              disabled={!fit || !fit.ok}
              onClick={() => void copyConclusion()}
            >
              <Icon name="copy" size={13} />{tx('复制结论')}</button>
            <button
              className="btn ghost sm"
              disabled={points.length === 0}
              onClick={() => void saveSvg()}
            >
              <Icon name="download" size={13} />{tx('导出 SVG')}</button>
            <button
              className="btn ghost sm"
              disabled={points.length === 0}
              onClick={() => void openInsert()}
            >
              <Icon name="doc" size={13} />{tx('插入报告')}</button>
          </div>
        </div>

        {points.length > 0 ? (
          <div className="plot-canvas" ref={setCanvasNode}>
            <div className="plot-canvas-inner" dangerouslySetInnerHTML={{ __html: svg }} />
          </div>
        ) : (
          <div className="plot-empty">
            <div className="plot-empty-icon">
              <Icon name="chart" size={22} />
            </div>
            <h3>{tx('还没有数据')}</h3>
            <p>{tx('左边选一张数据记录库里的表，或直接把手上的数据粘进来。')}<br />{tx('一行一组 x,y，第三列可以写 y 的误差。')}</p>
          </div>
        )}

        <div className="plot-result">
          {!fit ? (
            <p className="plot-result-empty">
              {state.fitModel === 'none'
                ? tx('当前只画点。左侧「拟合」里选一个模型，就能得到公式、R² 与参数误差。')
                : tx('至少需要 2 个有效数据点才能拟合。')}
            </p>
          ) : fit.ok ? (
            <>
              <div className="plot-eq-row">
                <span className="plot-eq">{fit.result.equation}</span>
                <button
                  className="btn ghost icon sm"
                  title={tx('复制公式')}
                  onClick={() => void copyToClipboard(fit.result.equation)}
                >
                  <Icon name="copy" size={13} />
                </button>
              </div>
              <div className="plot-stats">
                <span className="plot-stat">{tx('数据点')}<b>{fit.result.n}</b>
                </span>
                <span className="plot-stat">
                  R² <b>{Number.isFinite(fit.result.r2) ? formatFitValue(fit.result.r2, 5) : '—'}</b>
                </span>
                {Number.isFinite(fit.result.r) ? (
                  <span className="plot-stat">
                    r <b>{formatFitValue(fit.result.r, 5)}</b>
                  </span>
                ) : null}
                <span className="plot-stat">{tx('残差标准差 s')}<b>{formatFitValue(fit.result.rmse)}</b>
                </span>
              </div>
              <div className="plot-params">
                {fit.result.params.map((param) => (
                  <span className="plot-param" key={param.name}>
                    <span>{tx(param.label)}</span> = {formatFitValue(param.value)}
                    {Number.isFinite(param.error)
                      ? ` ± ${formatFitError(param.error)}`
                      : ''}
                  </span>
                ))}
              </div>
              {fit.result.warnings.length > 0 ? (
                <p className="plot-warn">{fit.result.warnings.join(tx('；'))}</p>
              ) : null}
            </>
          ) : (
            <p className="plot-error">
              <Icon name="info" size={13} /> {fit.error}
            </p>
          )}
        </div>
      </section>

      {insertOpen ? (
        <Modal
          title={tx('插入到实验报告')}
          description={tx('把当前图形渲染成 PNG，追加到所选段落的末尾。')}
          onClose={() => setInsertOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setInsertOpen(false)}>{tx('取消')}</button>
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
            <p className="plot-hint">{tx('图形会以白色背景的图片形式插入，报告导出后依然清晰。')}</p>
          </div>
        </Modal>
      ) : null}
    </div>
  )
}

function fitModelLabel(fit: FitOutcome): string {
  if (!fit.ok) return ''
  return FIT_MODELS.find((model) => model.id === fit.result.model)?.name ?? ''
}
