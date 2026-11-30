import {
  fitModelName,
  fitPoints,
  formatFitError,
  formatFitValue,
  type FitModelId,
  type PlotPoint
} from '@shared/fitting'
import { PLOT_PALETTES, buildPlotSvg } from '@shared/plot'
import { evaluateExpression } from '@shared/mathEval'
import {
  DEFAULT_OUTLIER_OPTIONS,
  computeStats,
  detectOutliers,
  formatNumber
} from '@shared/outliers'
import { roundSignificant } from '@shared/sigfig'
import { LIB_CONSTANTS } from '@shared/constantsLibrary'
import { createRow, findDatasetByName, nowIso } from '@shared/dataPool'
import type {
  ChatToolCall,
  ChatToolResult,
  ChatToolTable,
  DataColumn,
  MatlabRunResult,
  PoolDataset,
  PoolRow
} from '@shared/types'
import { svgToPngBase64 } from './svgImage'
import { isZh, tx } from './text'

/**
 * 「工具调用」的执行器。
 *
 * 模型只负责决定「用哪个工具、给什么参数」，所有计算仍然落在 shared 里的纯函数上，
 * 所以对话里给出的数字和工具页算出来的完全一致，可以复核。
 *
 * 每个工具都遵守同一个约定：失败不抛错，返回 ok:false + note，
 * 因为一条回复里可能连着调 2~3 个工具，一个错了不该把别的结果一起吞掉。
 */

export interface ChatToolContext {
  /** 当前主题，决定图的配色（深色界面配深色图不刺眼） */
  dark: boolean
}

/* ------------------------------- 参数取用 ------------------------------- */

const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

const asNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const text = value
      .trim()
      .replace(/[×xX*]\s*10\s*\^?\s*([+-]?\d+)/, 'e$1')
      .replace(/[，,]/g, '')
    const parsed = Number(text)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** 一串数字：接受 [1,2,3]、["1","2"]、"1 2 3"、"1,2,3" 这几种写法 */
function asNumberList(value: unknown): number[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => asNumber(item))
      .filter((item): item is number => item !== null)
  }
  if (typeof value === 'string') {
    return value
      .split(/[\s,，;；]+/)
      .map((item) => asNumber(item))
      .filter((item): item is number => item !== null)
  }
  return []
}

/** 点列：[[x,y],…] 或 [{x,y},…] 都认 */
function asPoints(value: unknown): PlotPoint[] {
  if (!Array.isArray(value)) return []
  const points: PlotPoint[] = []
  for (const item of value) {
    if (Array.isArray(item) && item.length >= 2) {
      const x = asNumber(item[0])
      const y = asNumber(item[1])
      if (x !== null && y !== null) points.push({ x, y })
      continue
    }
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      const x = asNumber(record.x)
      const y = asNumber(record.y)
      if (x !== null && y !== null) points.push({ x, y })
    }
  }
  return points
}

const fmt = (value: number): string =>
  Number.isFinite(value) ? formatNumber(value, 6) : String(value)

/* ------------------------------- 各工具实现 ------------------------------- */

/**
 * 入库：建表 + 录入一步完成。
 * 同名的表已存在且列一致时**追加**——用户常说「这些也录进去」，
 * 每次都新建一张同名的表反而更难用。
 */
async function runPoolSave(args: Record<string, unknown>): Promise<ChatToolResult> {
  const title = tx('录入数据记录库')

  const rawColumns = Array.isArray(args.columns) ? args.columns : []
  const columns: DataColumn[] = []
  for (const [index, raw] of rawColumns.slice(0, 20).entries()) {
    const item = typeof raw === 'string' ? { label: raw } : (raw as Record<string, unknown>)
    if (!item || typeof item !== 'object') continue
    const label = asText(item.label) || asText(item.name) || `列 ${index + 1}`
    const unit = asText(item.unit)
    columns.push({ key: `c${index + 1}`, label, ...(unit ? { unit } : {}) })
  }

  const rawRows = Array.isArray(args.rows) ? args.rows : []
  const cells: Array<Record<string, string>> = []
  for (const raw of rawRows.slice(0, 2000)) {
    if (Array.isArray(raw)) {
      const row: Record<string, string> = {}
      raw.slice(0, columns.length).forEach((value, index) => {
        row[`c${index + 1}`] = value == null ? '' : String(value).trim()
      })
      cells.push(row)
      continue
    }
    if (raw && typeof raw === 'object') {
      const record = raw as Record<string, unknown>
      const row: Record<string, string> = {}
      columns.forEach((column, index) => {
        const value = record[column.key] ?? record[column.label] ?? ''
        row[`c${index + 1}`] = value == null ? '' : String(value).trim()
      })
      cells.push(row)
    }
  }

  if (columns.length === 0 || cells.length === 0) {
    return {
      toolId: 'pool.save',
      ok: false,
      title,
      note: tx('没有拿到列定义或数据行，这次没有写入。')
    }
  }

  const name = asText(args.name) || tx('未命名数据集')
  const note = asText(args.note)
  const list = await window.api.pool.list()
  const existing = findDatasetByName(list, name)
  const sameShape =
    existing &&
    existing.columns.length === columns.length &&
    existing.columns.every((column, index) => column.label === columns[index].label)

  if (existing && sameShape) {
    const added: PoolRow[] = cells.map((row) => createRow(row))
    const merged: PoolDataset = {
      ...existing,
      rows: [...existing.rows, ...added],
      updatedAt: nowIso()
    }
    const saved = await window.api.pool.save(merged)
    return {
      toolId: 'pool.save',
      ok: true,
      title,
      lines: [
        tx('已追加到已有数据集「{v1}」：新增 {v2} 行', {
          v1: saved.name,
          v2: String(added.length)
        }),
        tx('现在共 {v1} 行 × {v2} 列', {
          v1: String(saved.rows.length),
          v2: String(saved.columns.length)
        })
      ],
      table: previewTable(saved),
      actions: [{ kind: 'open-tool', toolId: 'data-pool', name: tx('数据记录库') }]
    }
  }

  const created = await window.api.pool.create({
    name,
    note,
    columns,
    rows: cells,
    source: 'paste'
  })

  const missing = created.rows.filter((row) =>
    created.columns.every((column) => !(row.cells[column.key] ?? '').trim())
  ).length

  return {
    toolId: 'pool.save',
    ok: true,
    title,
    lines: [
      tx('已新建数据集「{v1}」：{v2} 行 × {v3} 列', {
        v1: created.name,
        v2: String(created.rows.length),
        v3: String(created.columns.length)
      })
    ],
    table: previewTable(created),
    note: missing > 0 ? tx('其中 {v1} 行是空的，记得回数据记录库补一下', { v1: String(missing) }) : undefined,
    actions: [{ kind: 'open-tool', toolId: 'data-pool', name: tx('数据记录库') }]
  }
}

function previewTable(dataset: PoolDataset): ChatToolTable {
  return {
    columns: dataset.columns.map((column) =>
      column.unit ? `${column.label} / ${column.unit}` : column.label
    ),
    rows: dataset.rows
      .slice(0, 6)
      .map((row) => dataset.columns.map((column) => row.cells[column.key] ?? ''))
  }
}

/** 作图：散点 + 可选线性拟合，图直接作为结果返回（data URL） */
async function runPlot(
  args: Record<string, unknown>,
  context: ChatToolContext
): Promise<ChatToolResult> {
  const title = asText(args.title) || tx('数据图')
  const points = asPoints(args.points)
  if (points.length < 2) {
    return {
      toolId: 'plot.line',
      ok: false,
      title,
      note: tx('至少要有 2 个数据点才能画图（这次拿到 {v1} 个）。', { v1: String(points.length) })
    }
  }

  const wantFit = args.fit !== false && args.fit !== 'false'
  const fit = wantFit ? fitPoints(points, 'linear') : null
  const caption: string[] = []
  let fitLayer: { evaluate: (x: number) => number; domain: [number, number] } | null = null

  if (fit?.ok) {
    fitLayer = { evaluate: fit.result.evaluate, domain: fit.result.domain }
    if (fit.result.equation) caption.push(fit.result.equation)
    caption.push(`R² = ${formatFitValue(fit.result.r2, 4)}`)
  }

  const svg = buildPlotSvg({
    title,
    xLabel: [asText(args.xLabel) || 'x', asText(args.xUnit) ? `/${asText(args.xUnit)}` : '']
      .join(' ')
      .trim(),
    yLabel: [asText(args.yLabel) || 'y', asText(args.yUnit) ? `/${asText(args.yUnit)}` : '']
      .join(' ')
      .trim(),
    series: {
      points,
      connect: args.connect === true,
      markers: true
    },
    fit: fitLayer,
    grid: true,
    caption,
    palette: context.dark ? PLOT_PALETTES.dark : PLOT_PALETTES.light
  })

  const base64 = await svgToPngBase64(svg, 2)
  const lines = [tx('{v1} 个数据点', { v1: String(points.length) })]

  if (fit?.ok) {
    lines.push(
      tx('拟合：{v1}，R² = {v2}', {
        v1: fit.result.equation,
        v2: formatFitValue(fit.result.r2, 4)
      })
    )
  } else if (wantFit && fit && !fit.ok) {
    lines.push(tx('拟合失败：{v1}', { v1: fit.error }))
  }

  return {
    toolId: 'plot.line',
    ok: true,
    title,
    lines,
    image: `data:image/png;base64,${base64}`,
    actions: [
      { kind: 'open-tool', toolId: 'plotter', name: tx('绘图与拟合') }
    ]
  }
}

function runStats(args: Record<string, unknown>): ChatToolResult {
  const title = tx('统计')
  const values = asNumberList(args.values)
  if (values.length === 0) {
    return { toolId: 'stats.summary', ok: false, title, note: tx('没拿到数据。') }
  }
  const stats = computeStats(values)
  const label = asText(args.label)
  return {
    toolId: 'stats.summary',
    ok: true,
    title: label ? tx('统计：{v1}', { v1: label }) : title,
    lines: [
      tx('n = {v1}', { v1: String(stats.n) }),
      tx('均值 = {v1}', { v1: fmt(stats.mean) }),
      tx('标准差 s = {v1}', { v1: fmt(stats.sd) }),
      tx('A 类不确定度 u = s/√n = {v1}', { v1: fmt(stats.sem) }),
      tx('极值 = {v1} ~ {v2}', { v1: fmt(stats.min), v2: fmt(stats.max) })
    ]
  }
}

function runFit(args: Record<string, unknown>): ChatToolResult {
  const title = tx('拟合')
  const points = asPoints(args.points) // 兼容旧写法
  const xs = asNumberList(args.x)
  const ys = asNumberList(args.y)
  const list =
    points.length >= 2 ? points : xs.slice(0, ys.length).map((x, index) => ({ x, y: ys[index] }))
  if (list.length < 2) {
    return { toolId: 'fit.line', ok: false, title, note: tx('x 与 y 至少各 2 个点。') }
  }

  const model = asText(args.model) || 'linear'
  const degree = Math.max(2, Math.min(6, Math.round(asNumber(args.degree) ?? 2)))
  const outcome = fitPoints(list, model as FitModelId, { degree })
  if (!outcome.ok) {
    return { toolId: 'fit.line', ok: false, title, note: outcome.error }
  }

  const result = outcome.result
  const lines = [
    tx('{v1}（n = {v2}）', { v1: fitModelName(result.model), v2: String(result.n) }),
    result.equation,
    ...result.params.map((param) =>
      Number.isFinite(param.error)
        ? `${param.label} = ${formatFitValue(param.value, 6)} ± ${formatFitError(param.error)}`
        : `${param.label} = ${formatFitValue(param.value, 6)}`
    ),
    `R² = ${formatFitValue(result.r2, 4)}`
  ]
  if (result.warnings.length > 0) lines.push(...result.warnings.slice(0, 2))
  return { toolId: 'fit.line', ok: true, title, lines }
}

function runSigfig(args: Record<string, unknown>): ChatToolResult {
  const title = tx('修约')
  const raw = asText(args.value) || (args.value != null ? String(args.value) : '')
  const digits = Math.round(asNumber(args.digits) ?? 4)
  if (!raw) {
    return { toolId: 'sigfig.round', ok: false, title, note: tx('没拿到要修约的数。') }
  }
  const outcome = roundSignificant(raw, digits)
  if (!outcome) {
    return { toolId: 'sigfig.round', ok: false, title, note: tx('「{v1}」不是有效的数。', { v1: raw }) }
  }
  return {
    toolId: 'sigfig.round',
    ok: true,
    title,
    lines: [
      tx('{v1} 保留 {v2} 位有效数字 → **{v3}**', {
        v1: raw,
        v2: String(digits),
        v3: outcome.text
      })
    ]
  }
}

function runCalc(args: Record<string, unknown>): ChatToolResult {
  const title = tx('计算')
  const expression = asText(args.expression)
  if (!expression) {
    return { toolId: 'calc.eval', ok: false, title, note: tx('没拿到算式。') }
  }
  try {
    const value = evaluateExpression(expression, { angleMode: 'deg' })
    if (!Number.isFinite(value)) {
      return { toolId: 'calc.eval', ok: false, title, note: tx('结果不是有限数：{v1}', { v1: expression }) }
    }
    return {
      toolId: 'calc.eval',
      ok: true,
      title,
      lines: [`\`${expression}\` = **${formatNumber(value, 10)}**`]
    }
  } catch (error) {
    return {
      toolId: 'calc.eval',
      ok: false,
      title,
      note: error instanceof Error ? error.message : tx('算式算不出来')
    }
  }
}

function runOutlier(args: Record<string, unknown>): ChatToolResult {
  const title = tx('异常值检测')
  const values = asNumberList(args.values)
  if (values.length < 3) {
    return { toolId: 'outlier.check', ok: false, title, note: tx('至少要 3 个数。') }
  }
  const report = detectOutliers(
    values.map((value) => ({ value })),
    DEFAULT_OUTLIER_OPTIONS
  )
  const lines = [tx('n = {v1}，均值 = {v2}', { v1: String(report.stats.n), v2: fmt(report.stats.mean) })]
  if (report.bad.length === 0) {
    lines.push(tx('没有发现异常值。'))
  } else {
    lines.push(
      tx('可疑数据 {v1} 个：{v2}', {
        v1: String(report.bad.length),
        v2: report.bad.map((index) => fmt(values[index])).join('、')
      })
    )
  }
  if (report.notes.length > 0) lines.push(...report.notes.slice(0, 3))
  return { toolId: 'outlier.check', ok: true, title, lines }
}

function runConstant(args: Record<string, unknown>): ChatToolResult {
  const title = tx('查常量')
  const query = asText(args.name).toLowerCase()
  if (!query) {
    return { toolId: 'constant.lookup', ok: false, title, note: tx('没拿到要查的名字。') }
  }
  const hit = LIB_CONSTANTS.find((item) => {
    const names = [item.name, item.symbol, item.nameEn ?? '', ...(item.aliases ?? [])]
    return names.some((name) => name && name.toLowerCase().includes(query))
  })
  if (!hit) {
    return {
      toolId: 'constant.lookup',
      ok: false,
      title,
      note: tx('离线常量库里没有「{v1}」，去常量库联网查一下。', { v1: asText(args.name) }),
      actions: [{ kind: 'open-tool', toolId: 'constants', name: tx('常量库') }]
    }
  }
  const display = isZh() || !hit.nameEn ? hit.name : hit.nameEn
  const lines = [`${display}${hit.symbol ? `（${hit.symbol}）` : ''} = ${formatNumber(hit.value, 12)}${hit.unit ? ` ${hit.unit}` : ''}`]
  if (hit.uncertainty != null) {
    lines.push(tx('标准不确定度 = {v1}', { v1: formatNumber(hit.uncertainty, 4) }))
  }
  if (hit.exact) lines.push(tx('（定义值，无不确定度）'))
  return { toolId: 'constant.lookup', ok: true, title, lines }
}

/* ------------------------------- 统一入口 ------------------------------- */

/* --------------------------- MATLAB / Simulink --------------------------- */

/**
 * 从 MATLAB 的 stdout 里挑出「k = 1.23」这种结论行。
 * -batch 的输出里混着启动路径、警告和空行，全丢给用户看等于没回显。
 */
export function matlabHighlights(stdout: string): string[] {
  const out: string[] = []
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.length > 140) continue
    if (/^(ans|easy\w+)\s*=/.test(line)) continue
    if (/^[A-Za-z]:[\\/]/.test(line)) continue
    if (!/[=:]\s*[-+]?[\d.]/.test(line)) continue
    out.push(line)
  }
  return out.slice(-12)
}

/**
 * 卡里只展示 5 位有效数字。
 * MATLAB 出来的是 0.00319633171895003 这种 17 位小数，原样贴进对话能占好几屏，
 * 完整精度仍然留在数据记录库里，不影响后续计算。
 */
function trimFloat(value: string): string {
  const text = value.trim()
  if (!/^[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?$/.test(text)) return value
  const num = Number(text)
  if (!Number.isFinite(num)) return value
  if (num === 0) return '0'
  const abs = Math.abs(num)
  if (abs >= 1e-3 && abs < 1e5) return String(Number(num.toPrecision(5)))
  const exponent = Math.floor(Math.log10(abs))
  return `${Number((num / 10 ** exponent).toPrecision(5))}e${exponent}`
}

/** 一次运行 → 对话里的结果卡（表 + 图 + 关键数字），并顺带把表写进数据记录库 */
async function matlabOutcome(
  toolId: 'matlab.run' | 'matlab.result',
  title: string,
  run: MatlabRunResult,
  poolName: string
): Promise<ChatToolResult> {
  const lines: string[] = []
  lines.push(
    tx('MATLAB 用时 {v1} 秒，退出码 {v2}', {
      v1: (run.durationMs / 1000).toFixed(1),
      v2: String(run.exitCode ?? '-')
    })
  )
  lines.push(...matlabHighlights(run.stdout))

  if (!run.ok) {
    const tail = run.stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^}?\s*$/.test(line))
      .slice(-6)
      .join('\n')
    const reason = [run.message, tail].filter(Boolean).join('\n')
    return {
      toolId,
      ok: false,
      title,
      lines: lines.slice(0, 4),
      note: reason || tx('MATLAB 没有跑通')
    }
  }

  const first = run.tables[0]
  const table: ChatToolTable | undefined = first
    ? {
        columns: first.header,
        rows: first.rows.slice(0, 8).map((row) => row.map((cell) => trimFloat(cell)))
      }
    : undefined

  // 表直接进数据记录库：用户要的是「跑完就有数据」，不是再复制一遍
  if (first && first.header.length > 0) {
    const columns = first.header.map((label, index) => {
      const guess = /^(.+?)\s*[（(\[]\s*([^）)\]]+)[）)\]]?$/.exec(label)
      return guess
        ? { label: guess[1].trim() || `列 ${index + 1}`, unit: guess[2].trim() }
        : { label: label.trim() || `列 ${index + 1}` }
    })
    try {
      const saved = await runPoolSave({ name: poolName, columns, rows: first.rows })
      if (saved.ok) lines.push(tx('结果表已写进数据记录库「{v1}」', { v1: poolName }))
      else if (saved.note) lines.push(tx('结果表没能入库：{v1}', { v1: saved.note }))
    } catch {
      lines.push(tx('结果表没能入库，但图和数据还在这条回复里。'))
    }
  }

  if (first && first.rows.length > 8) {
    lines.push(tx('表共 {v1} 行，卡里只显示前 8 行，完整数据在数据记录库里。', {
      v1: String(first.rows.length)
    }))
  }
  if (run.figures.length > 0) {
    lines.push(tx('出了 {v1} 张图，已贴在下面。', { v1: String(run.figures.length) }))
  }
  if (run.tables.length > 1) {
    lines.push(tx('另有 {v1} 张表在 MATLAB 运行目录里。', { v1: String(run.tables.length - 1) }))
  }

  return {
    toolId,
    ok: true,
    title,
    lines,
    table,
    image: run.figures[0]?.dataUrl,
    actions: [
      { kind: 'open-tool', toolId: 'matlab', name: tx('MATLAB') },
      { kind: 'open-tool', toolId: 'data-pool', name: tx('数据记录库') }
    ]
  }
}

/** 让本机 MATLAB 真的跑一遍脚本（可以建 Simulink 模型并仿真） */
async function runMatlabScript(args: Record<string, unknown>): Promise<ChatToolResult> {
  const title = tx('MATLAB / Simulink 运行')
  const code = typeof args.code === 'string' ? args.code : ''
  if (!code.trim()) {
    return { toolId: 'matlab.run', ok: false, title, note: tx('没给脚本内容，这次没有运行。') }
  }
  const name = asText(args.name) || tx('对话里的仿真')
  const timeoutSec = Math.min(900, Math.max(30, Math.round(asNumber(args.timeoutSec) ?? 240)))

  // 归到一个 MATLAB 项目里：这样结果在「基础工具 → MATLAB」里能回看、能重跑
  let projectId: string | undefined
  try {
    const projects = await window.api.matlab.listProjects()
    const hit = projects.find((project) => project.name.trim() === name)
    if (hit) {
      projectId = hit.id
      await window.api.matlab.saveProject({ id: hit.id, code })
    } else {
      projectId = (await window.api.matlab.createProject({ name, code })).id
    }
  } catch {
    // 项目建不上不影响跑脚本
  }

  let run = await window.api.matlab.run({
    code,
    timeoutSec,
    ...(projectId ? { projectId } : {})
  })

  // 脚本报错（模型最爱猜 sim 的输出形状）：把报错交回模型改一遍，只重试一次。
  // 不这么做的话，用户看到的就是「MATLAB 运行失败（退出码 1）」，还得自己去改代码。
  if (!run.ok && !run.timedOut && !run.canceled) {
    try {
      const fixed = await window.api.ai.fixMatlab({
        code,
        error: [run.message, run.stderr].filter(Boolean).join('\n').slice(0, 4000),
        stdout: run.stdout.slice(-2000),
        goal: name
      })
      if (fixed.ok && fixed.code) {
        const retry = await window.api.matlab.run({
          code: fixed.code,
          timeoutSec,
          ...(projectId ? { projectId } : {})
        })
        if (projectId) {
          await window.api.matlab.saveProject({ id: projectId, code: fixed.code }).catch(() => undefined)
        }
        if (retry.ok) {
          const out = await matlabOutcome('matlab.run', title, retry, name)
          return {
            ...out,
            lines: [
              tx('第一遍没跑通，已按报错改了脚本并重跑：{v1}', {
                v1: fixed.note ?? tx('修正了出错的几行')
              }),
              ...(out.lines ?? [])
            ]
          }
        }
        run = retry
      }
    } catch {
      // 修不了就把原始失败结果交出去，不吞掉原因
    }
  }

  const result = await matlabOutcome('matlab.run', title, run, name)
  return { ...result, title }
}

/** 读 MATLAB 栏目里最近一次运行的结果，不用用户复述数字 */
async function readMatlabResult(args: Record<string, unknown>): Promise<ChatToolResult> {
  const title = tx('读仿真结果')
  const want = asText(args.project)
  const projects = await window.api.matlab.listProjects()
  const withRun = projects.filter((project) => project.lastRun)
  if (withRun.length === 0) {
    return {
      toolId: 'matlab.result',
      ok: false,
      title,
      note: tx('MATLAB 栏目里还没有跑过任何脚本，先让我跑一次仿真吧。')
    }
  }
  const hit = want
    ? (withRun.find((project) => project.name.includes(want)) ?? withRun[0])
    : [...withRun].sort((a, b) => (b.lastRun?.at ?? 0) - (a.lastRun?.at ?? 0))[0]
  const run = await window.api.matlab.loadRun(hit.lastRun?.runId ?? '')
  if (!run) {
    return {
      toolId: 'matlab.result',
      ok: false,
      title: `${title} · ${hit.name}`,
      note: tx('那次运行的结果文件不在了，重新跑一遍更稳。')
    }
  }
  return matlabOutcome('matlab.result', `${title} · ${hit.name}`, run, hit.name)
}

export async function runChatTool(
  call: ChatToolCall,
  context: ChatToolContext
): Promise<ChatToolResult> {
  const title = call.title?.trim()
  try {
    const result = await (async (): Promise<ChatToolResult> => {
      switch (call.toolId) {
        case 'pool.save':
          return runPoolSave(call.args)
        case 'plot.line':
          return runPlot(call.args, context)
        case 'stats.summary':
          return runStats(call.args)
        case 'fit.line':
          return runFit(call.args)
        case 'sigfig.round':
          return runSigfig(call.args)
        case 'calc.eval':
          return runCalc(call.args)
        case 'outlier.check':
          return runOutlier(call.args)
        case 'constant.lookup':
          return runConstant(call.args)
        case 'matlab.run':
          return runMatlabScript(call.args)
        case 'matlab.result':
          return readMatlabResult(call.args)
        default:
          return { toolId: call.toolId, ok: false, title: '未知工具', note: tx('这个工具还不支持。') }
      }
    })()
    return title ? { ...result, title } : result
  } catch (error) {
    return {
      toolId: call.toolId,
      ok: false,
      title: title || call.toolId,
      note: error instanceof Error ? error.message : tx('工具执行失败')
    }
  }
}

/** 给界面用：一次调用的失败是否需要提示 */
export function toolFailureText(result: ChatToolResult): string {
  return tx('{v1}没成功：{v2}', { v1: result.title, v2: result.note ?? '' })
}
