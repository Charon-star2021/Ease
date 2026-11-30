/**
 * 实验数据作图：直接生成 SVG 字符串（纯函数，无 DOM）。
 *
 * 为什么手写 SVG 而不用图表库：
 *   - 需要「误差棒 + 拟合曲线 + 图注」这种实验报告专用排版，通用图表库反而更难调；
 *   - 生成结果要能原样导出成文件、再插进 Word，SVG 比 canvas 清晰且不依赖字体打包；
 *   - 与 flowPlan 一样，深色预览与浅色导出共用同一套绘制代码，只换调色板。
 */
import { parseNumberCell } from './dataPool'
import type { PlotPoint } from './fitting'
import type { PoolDataset } from './types'

export type { PlotPoint } from './fitting'

export interface PlotPalette {
  background: string
  grid: string
  axis: string
  tick: string
  text: string
  muted: string
  point: string
  pointHalo: string
  line: string
  fit: string
}

/** 预览跟随主题；导出固定浅色（白底，插进 Word 不会变黑底） */
export const PLOT_PALETTES: Record<'light' | 'dark', PlotPalette> = {
  light: {
    background: '#ffffff',
    grid: '#eef0f3',
    axis: '#c9cdd4',
    tick: '#6b7280',
    text: '#1f2329',
    muted: '#86909c',
    point: '#3370ff',
    pointHalo: '#ffffff',
    line: '#8fb0ff',
    fit: '#f04438'
  },
  dark: {
    background: '#1f2026',
    grid: '#2b2d35',
    axis: '#4a4c55',
    tick: '#9aa0aa',
    text: '#f2f3f5',
    muted: '#9aa0aa',
    point: '#7aa2ff',
    pointHalo: '#1f2026',
    line: '#4a6fd6',
    fit: '#ff7a75'
  }
}

export interface PlotSeries {
  points: PlotPoint[]
  /** 按录入顺序把点连成折线 */
  connect: boolean
  markers: boolean
}

export interface PlotOptions {
  title?: string
  xLabel?: string
  yLabel?: string
  series: PlotSeries
  /** 拟合曲线；越界部分由裁剪区裁掉 */
  fit?: { evaluate: (x: number) => number; domain: [number, number] } | null
  grid?: boolean
  fromZeroX?: boolean
  fromZeroY?: boolean
  /** 图注（拟合公式、R² 等），画在坐标轴下方 */
  caption?: string[]
  palette: PlotPalette
  width?: number
  height?: number
}

const DEFAULT_WIDTH = 660
const DEFAULT_HEIGHT = 428
const MARGIN = { left: 72, right: 26 }
const CAPTION_LINE = 17

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/* -------------------------------- 刻度计算 -------------------------------- */

interface TickScale {
  min: number
  max: number
  step: number
  values: number[]
}

/** 1 / 2 / 2.5 / 5 / 10 倍数的「好看」步长 */
function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const normalized = raw / magnitude
  const factor =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10
  return factor * magnitude
}

function niceScale(min: number, max: number, target: number): TickScale {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1, step: 0.2, values: [0, 0.2, 0.4, 0.6, 0.8, 1] }
  }

  let low = min
  let high = max
  if (high - low < 1e-12) {
    const pad = Math.abs(high) > 0 ? Math.abs(high) * 0.1 : 1
    low -= pad
    high += pad
  }

  const step = niceStep((high - low) / Math.max(1, target))
  const niceMin = Math.floor(low / step + 1e-9) * step
  let niceMax = Math.ceil(high / step - 1e-9) * step
  if (niceMax - niceMin < step * 0.5) niceMax = niceMin + step

  const values: number[] = []
  const count = Math.min(200, Math.round((niceMax - niceMin) / step))
  for (let i = 0; i <= count; i += 1) values.push(niceMin + i * step)

  return { min: niceMin, max: niceMax, step, values }
}

/** 步长决定小数位：0.25 要 2 位，2.5 要 0 位 */
function decimalsForStep(step: number): number {
  for (let digits = 0; digits <= 6; digits += 1) {
    const scaled = step * 10 ** digits
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9) return digits
  }
  return 6
}

const TICK_POWERS: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '-': '⁻',
  '+': ''
}

/** 刻度上的 10 的幂写成上标：5.0×10¹⁴，比 5.0e14 更像实验报告 */
function tickPower(exponent: string): string {
  return String(Number(exponent))
    .split('')
    .map((char) => TICK_POWERS[char] ?? char)
    .join('')
}

function formatTick(value: number, step: number): string {
  const abs = Math.abs(value)
  if (abs < 1e-12) return '0'
  if (abs >= 1e5 || abs < 1e-4) {
    const [mantissa, exponent] = value.toExponential(1).split('e')
    return `${mantissa}×10${tickPower(exponent)}`
  }
  return value.toFixed(decimalsForStep(step))
}

/* -------------------------------- 主绘制函数 -------------------------------- */

export function buildPlotSvg(options: PlotOptions): string {
  const palette = options.palette
  const width = options.width ?? DEFAULT_WIDTH
  const height = options.height ?? DEFAULT_HEIGHT
  const caption = (options.caption ?? []).filter((line) => line.trim() !== '')
  const title = (options.title ?? '').trim()

  const top = title ? 48 : 24
  // 留出 x 轴标题，再按图注行数往下加
  const bottom = caption.length === 0 ? 46 : 64 + (caption.length - 1) * CAPTION_LINE
  const plotLeft = MARGIN.left
  const plotTop = top
  // 容器特别矮时也留出一个能看的绘图区（超出部分由外层滚动，不把刻度挤成负数）
  const plotWidth = Math.max(120, width - MARGIN.left - MARGIN.right)
  const plotHeight = Math.max(90, height - top - bottom)

  const points = options.series.points.filter(
    (point) => Number.isFinite(point.x) && Number.isFinite(point.y)
  )

  const parts: string[] = []
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="PingFang SC, Microsoft YaHei, Hiragino Sans GB, system-ui, sans-serif">`
  )
  parts.push(`<rect width="${width}" height="${height}" fill="${palette.background}"/>`)

  if (points.length === 0) {
    parts.push(
      `<text x="${width / 2}" y="${height / 2}" text-anchor="middle" font-size="13" fill="${palette.muted}">暂无数据</text>`
    )
    parts.push('</svg>')
    return parts.join('')
  }

  // ------------------------------ 数据范围 ------------------------------
  const xs = points.map((point) => point.x)

  let xLow = Math.min(...xs)
  let xHigh = Math.max(...xs)
  if (options.fit) {
    xLow = Math.min(xLow, options.fit.domain[0])
    xHigh = Math.max(xHigh, options.fit.domain[1])
  }

  let yLow = Math.min(
    ...points.map((point) => point.y - (Number.isFinite(point.yErr) ? Math.abs(point.yErr!) : 0))
  )
  let yHigh = Math.max(
    ...points.map((point) => point.y + (Number.isFinite(point.yErr) ? Math.abs(point.yErr!) : 0))
  )

  if (options.fromZeroX) xLow = Math.min(0, xLow)
  if (options.fromZeroY) yLow = Math.min(0, yLow)

  // 两端留一点呼吸空间，避免点贴在边框上
  const xSpan = xHigh - xLow || Math.max(Math.abs(xHigh), 1) * 0.2
  const ySpan = yHigh - yLow || Math.max(Math.abs(yHigh), 1) * 0.2
  if (!options.fromZeroX) xLow -= xSpan * 0.05
  xHigh += xSpan * 0.05
  if (!options.fromZeroY) yLow -= ySpan * 0.06
  yHigh += ySpan * 0.08

  const xScale = niceScale(xLow, xHigh, Math.max(3, Math.round(plotWidth / 90)))
  const yScale = niceScale(yLow, yHigh, Math.max(3, Math.round(plotHeight / 62)))

  const toX = (value: number): number =>
    plotLeft + ((value - xScale.min) / (xScale.max - xScale.min)) * plotWidth
  const toY = (value: number): number =>
    plotTop + plotHeight - ((value - yScale.min) / (yScale.max - yScale.min)) * plotHeight

  const clipId = 'er-plot-clip'
  parts.push(
    `<defs><clipPath id="${clipId}"><rect x="${plotLeft}" y="${plotTop}" width="${plotWidth}" height="${plotHeight}"/></clipPath></defs>`
  )

  // ------------------------------- 网格 -------------------------------
  if (options.grid !== false) {
    for (const value of yScale.values) {
      const y = toY(value)
      parts.push(
        `<line x1="${plotLeft}" y1="${y.toFixed(2)}" x2="${plotLeft + plotWidth}" y2="${y.toFixed(2)}" stroke="${palette.grid}" stroke-width="1"/>`
      )
    }
    for (const value of xScale.values) {
      const x = toX(value)
      parts.push(
        `<line x1="${x.toFixed(2)}" y1="${plotTop}" x2="${x.toFixed(2)}" y2="${plotTop + plotHeight}" stroke="${palette.grid}" stroke-width="1"/>`
      )
    }
  }

  // 0 轴加重，方便看正负关系
  if (yScale.min < 0 && yScale.max > 0) {
    const zeroY = toY(0)
    parts.push(
      `<line x1="${plotLeft}" y1="${zeroY.toFixed(2)}" x2="${plotLeft + plotWidth}" y2="${zeroY.toFixed(2)}" stroke="${palette.axis}" stroke-width="1"/>`
    )
  }
  if (xScale.min < 0 && xScale.max > 0) {
    const zeroX = toX(0)
    parts.push(
      `<line x1="${zeroX.toFixed(2)}" y1="${plotTop}" x2="${zeroX.toFixed(2)}" y2="${plotTop + plotHeight}" stroke="${palette.axis}" stroke-width="1"/>`
    )
  }

  // ------------------------------- 坐标轴 -------------------------------
  const axisY = plotTop + plotHeight
  parts.push(
    `<line x1="${plotLeft}" y1="${axisY}" x2="${plotLeft + plotWidth}" y2="${axisY}" stroke="${palette.axis}" stroke-width="1.2"/>`
  )
  parts.push(
    `<line x1="${plotLeft}" y1="${plotTop}" x2="${plotLeft}" y2="${axisY}" stroke="${palette.axis}" stroke-width="1.2"/>`
  )

  for (const value of xScale.values) {
    const x = toX(value)
    parts.push(
      `<line x1="${x.toFixed(2)}" y1="${axisY}" x2="${x.toFixed(2)}" y2="${axisY + 4}" stroke="${palette.axis}" stroke-width="1"/>`
    )
    parts.push(
      `<text x="${x.toFixed(2)}" y="${axisY + 18}" text-anchor="middle" font-size="11.5" fill="${palette.tick}">${escapeXml(formatTick(value, xScale.step))}</text>`
    )
  }

  for (const value of yScale.values) {
    const y = toY(value)
    parts.push(
      `<line x1="${plotLeft - 4}" y1="${y.toFixed(2)}" x2="${plotLeft}" y2="${y.toFixed(2)}" stroke="${palette.axis}" stroke-width="1"/>`
    )
    parts.push(
      `<text x="${plotLeft - 9}" y="${(y + 4).toFixed(2)}" text-anchor="end" font-size="11.5" fill="${palette.tick}">${escapeXml(formatTick(value, yScale.step))}</text>`
    )
  }

  // ------------------------------- 数据 -------------------------------
  if (options.series.connect && points.length > 1) {
    const path = points.map((point) => `${toX(point.x).toFixed(2)},${toY(point.y).toFixed(2)}`)
    parts.push(
      `<polyline points="${path.join(' ')}" fill="none" stroke="${palette.line}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>`
    )
  }

  if (points.some((point) => Number.isFinite(point.yErr) && Math.abs(point.yErr!) > 0)) {
    for (const point of points) {
      if (!Number.isFinite(point.yErr) || Math.abs(point.yErr!) <= 0) continue
      const error = Math.abs(point.yErr!)
      const x = toX(point.x)
      const high = toY(point.y + error)
      const low = toY(point.y - error)
      parts.push(
        `<g stroke="${palette.point}" stroke-width="1.1" opacity="0.75">` +
          `<line x1="${x.toFixed(2)}" y1="${high.toFixed(2)}" x2="${x.toFixed(2)}" y2="${low.toFixed(2)}"/>` +
          `<line x1="${(x - 3).toFixed(2)}" y1="${high.toFixed(2)}" x2="${(x + 3).toFixed(2)}" y2="${high.toFixed(2)}"/>` +
          `<line x1="${(x - 3).toFixed(2)}" y1="${low.toFixed(2)}" x2="${(x + 3).toFixed(2)}" y2="${low.toFixed(2)}"/>` +
          `</g>`
      )
    }
  }

  if (options.series.markers) {
    for (const point of points) {
      parts.push(
        `<circle cx="${toX(point.x).toFixed(2)}" cy="${toY(point.y).toFixed(2)}" r="3.4" fill="${palette.point}" stroke="${palette.pointHalo}" stroke-width="1.2"/>`
      )
    }
  }

  // ------------------------------ 拟合曲线 ------------------------------
  if (options.fit) {
    const { evaluate, domain } = options.fit
    const samples = 240
    const start = Math.min(domain[0], domain[1])
    const end = Math.max(domain[0], domain[1])
    const segments: string[] = []
    let current = ''

    for (let i = 0; i <= samples; i += 1) {
      const x = start + ((end - start) * i) / samples
      const y = evaluate(x)
      if (!Number.isFinite(y)) {
        if (current) segments.push(current)
        current = ''
        continue
      }
      const command = current ? 'L' : 'M'
      current += `${command}${toX(x).toFixed(2)},${toY(y).toFixed(2)} `
    }
    if (current) segments.push(current)

    if (segments.length > 0) {
      parts.push(
        `<g clip-path="url(#${clipId})"><path d="${segments.join(' ').trim()}" fill="none" stroke="${palette.fit}" stroke-width="2" stroke-linecap="round"/></g>`
      )
    }
  }

  // ------------------------------ 文字标注 ------------------------------
  if (title) {
    parts.push(
      `<text x="${width / 2}" y="27" text-anchor="middle" font-size="15" font-weight="600" fill="${palette.text}">${escapeXml(title)}</text>`
    )
  }

  const xLabel = (options.xLabel ?? '').trim()
  if (xLabel) {
    parts.push(
      `<text x="${plotLeft + plotWidth / 2}" y="${axisY + 38}" text-anchor="middle" font-size="12.5" fill="${palette.text}">${escapeXml(xLabel)}</text>`
    )
  }

  const yLabel = (options.yLabel ?? '').trim()
  if (yLabel) {
    const centerY = plotTop + plotHeight / 2
    parts.push(
      `<text x="20" y="${centerY}" text-anchor="middle" font-size="12.5" fill="${palette.text}" transform="rotate(-90 20 ${centerY})">${escapeXml(yLabel)}</text>`
    )
  }

  caption.forEach((line, index) => {
    const y = axisY + 58 + index * CAPTION_LINE
    parts.push(
      `<text x="${plotLeft}" y="${y}" font-size="11.5" fill="${palette.muted}">${escapeXml(line)}</text>`
    )
  })
  parts.push('</svg>')
  return parts.join('')
}

/* ------------------------------- 数据整理 -------------------------------- */
/** 一行一组：x、y，第三列可选为 y 的误差；分隔符支持空格、Tab、逗号、分号 */
export interface ParsedPlotData {
  points: PlotPoint[]
  /** 没能解析成数字的行数（表头、备注等） */
  skipped: number
}

export function parsePlotPoints(text: string): ParsedPlotData {
  const points: PlotPoint[] = []
  let skipped = 0

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue

    const cells = line.split(/[\s,;]+/).filter(Boolean)
    const x = parseNumberCell(cells[0])
    const y = parseNumberCell(cells[1])
    if (x === null || y === null) {
      skipped += 1
      continue
    }

    const yErr = cells.length > 2 ? parseNumberCell(cells[2]) : null
    points.push(yErr !== null && yErr > 0 ? { x, y, yErr } : { x, y })
  }

  return { points, skipped }
}

/** 从数据记录库的一张表里取两列（可选第三列误差） */
export function datasetToPoints(
  dataset: PoolDataset | null,
  keys: { xKey: string; yKey: string; yErrKey?: string }
): ParsedPlotData {
  if (!dataset) return { points: [], skipped: 0 }

  const points: PlotPoint[] = []
  let skipped = 0

  for (const row of dataset.rows) {
    const values = Object.values(row.cells)
    if (values.every((cell) => !cell || !cell.trim())) continue

    const x = parseNumberCell(row.cells[keys.xKey])
    const y = parseNumberCell(row.cells[keys.yKey])
    if (x === null || y === null) {
      skipped += 1
      continue
    }

    const yErr = keys.yErrKey ? parseNumberCell(row.cells[keys.yErrKey]) : null
    points.push(yErr !== null && yErr > 0 ? { x, y, yErr } : { x, y })
  }

  return { points, skipped }
}
