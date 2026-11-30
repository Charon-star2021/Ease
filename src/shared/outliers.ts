/**
 * 异常数据检测（纯函数层）。
 *
 * 实验数据里的「坏点」通常有两种来源：
 *   1. 记录/仪器偶发错误 —— 与其余数据明显不在一个分布里；
 *   2. 物理上不可能 —— 超出量程、负的浓度、超过 100% 的透过率。
 * 前者用统计检验（格拉布斯、狄克逊、3σ、四分位、MAD），后者用量程检查。
 *
 * 多个方法同时命中才判为「坏点」，单一方法命中记为「可疑」：
 * 小样本下任何单一检验的误判率都不低，直接删数据比留下坏点更危险。
 */

import { parseNumberCell } from './dataPool'
import { t } from './i18nPhrases'
import { toSuperscript } from './formatDisplay'

export interface OutlierStats {
  n: number
  mean: number
  sd: number
  sem: number
  median: number
  mad: number
  q1: number
  q3: number
  iqr: number
  min: number
  max: number
  range: number
  /** 变异系数 sd/|mean|，均值接近 0 时为 NaN */
  cv: number
}

export interface OutlierPointInput {
  label?: string
  value: number
}

export type OutlierMethod = 'grubbs' | 'dixon' | 'sigma' | 'iqr' | 'mad' | 'jump' | 'range'

export interface OutlierOptions {
  methods: Record<Exclude<OutlierMethod, 'range'>, boolean> & { range: boolean }
  alpha: 0.05 | 0.01
  /** 3σ 的倍数 */
  sigmaK: number
  /** 四分位 fences 的倍数 */
  iqrK: number
  /** 修正 z 分数阈值 */
  madZ: number
  /** 相邻差值超过中位差值的倍数 */
  jumpK: number
  min?: number | null
  max?: number | null
  /** 至少多少个方法同时命中才判为坏点 */
  consensus: number
  /** 格拉布斯迭代剔除多个坏点 */
  iterativeGrubbs: boolean
}

export interface MethodHit {
  method: OutlierMethod
  label: string
  /** 检验统计量 */
  score: number
  /** 临界值 */
  critical: number
  detail: string
}

export interface OutlierPoint {
  index: number
  label: string
  value: number
  /** 相对均值的标准化偏差 */
  z: number
  hits: MethodHit[]
  severity: 'ok' | 'suspect' | 'bad'
  /** 被迭代格拉布斯剔除 */
  removedByIteration: boolean
}

export interface OutlierReport {
  stats: OutlierStats
  cleanedStats: OutlierStats
  points: OutlierPoint[]
  suspected: number[]
  bad: number[]
  text: string
  notes: string[]
  methodCounts: Array<{ method: OutlierMethod; label: string; count: number }>
}

export const DEFAULT_OUTLIER_OPTIONS: OutlierOptions = {
  methods: { grubbs: true, dixon: true, sigma: true, iqr: true, mad: true, jump: false, range: true },
  alpha: 0.05,
  sigmaK: 3,
  iqrK: 1.5,
  madZ: 3.5,
  jumpK: 5,
  min: null,
  max: null,
  consensus: 2,
  iterativeGrubbs: true
}

/* ------------------------------- 基础统计 -------------------------------- */

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function variance(values: number[], center: number): number {
  if (values.length < 2) return 0
  return values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1)
}

/** 分位数（线性插值，等价于 Excel 的 QUARTILE.INC） */
export function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN
  if (sorted.length === 1) return sorted[0]
  const position = (sorted.length - 1) * p
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  if (lower === upper) return sorted[lower]
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower)
}

export function computeStats(values: number[]): OutlierStats {
  if (values.length === 0) {
    return {
      n: 0,
      mean: Number.NaN,
      sd: Number.NaN,
      sem: Number.NaN,
      median: Number.NaN,
      mad: Number.NaN,
      q1: Number.NaN,
      q3: Number.NaN,
      iqr: Number.NaN,
      min: Number.NaN,
      max: Number.NaN,
      range: Number.NaN,
      cv: Number.NaN
    }
  }

  const sorted = [...values].sort((a, b) => a - b)
  const center = mean(values)
  const sd = Math.sqrt(variance(values, center))
  const median = quantile(sorted, 0.5)
  const deviations = values.map((value) => Math.abs(value - median)).sort((a, b) => a - b)
  const q1 = quantile(sorted, 0.25)
  const q3 = quantile(sorted, 0.75)

  return {
    n: values.length,
    mean: center,
    sd,
    sem: values.length > 1 ? sd / Math.sqrt(values.length) : 0,
    median,
    mad: quantile(deviations, 0.5),
    q1,
    q3,
    iqr: q3 - q1,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    range: sorted[sorted.length - 1] - sorted[0],
    cv: center === 0 ? Number.NaN : sd / Math.abs(center)
  }
}

/* ------------------------------ 临界值表 -------------------------------- */

/** 格拉布斯临界值（双侧），n = 3..30 */
const GRUBBS_TABLE: Record<'0.05' | '0.01', number[]> = {
  '0.05': [
    1.155, 1.481, 1.715, 1.887, 2.02, 2.126, 2.215, 2.29, 2.355, 2.412, 2.462, 2.507, 2.549,
    2.585, 2.62, 2.651, 2.681, 2.709, 2.733, 2.758, 2.781, 2.802, 2.822, 2.841, 2.859, 2.876,
    2.893, 2.908
  ],
  '0.01': [
    1.155, 1.492, 1.749, 1.944, 2.097, 2.221, 2.323, 2.41, 2.485, 2.55, 2.607, 2.659, 2.705,
    2.747, 2.785, 2.821, 2.854, 2.884, 2.912, 2.939, 2.963, 2.987, 3.009, 3.029, 3.049, 3.068,
    3.085, 3.103
  ]
}

/** 正态分位数（Acklam 近似），用于 n > 30 的格拉布斯临界值估算 */
function normalQuantile(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239]
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572]
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]
  const low = 0.02425
  const high = 1 - low

  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  if (p > high) {
    const q = Math.sqrt(-2 * Math.log(1 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  const q = p - 0.5
  const r = q * q
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
}

export function grubbsCritical(n: number, alpha: 0.05 | 0.01): number {
  if (n < 3) return Number.NaN
  if (n <= 30) return GRUBBS_TABLE[alpha === 0.01 ? '0.01' : '0.05'][n - 3]
  // n > 30：用 t 分布极限形式估算，略偏保守
  const p = 1 - alpha / (2 * n)
  const z = normalQuantile(p)
  const t = z + (z ** 3 + z) / (4 * (n - 2))
  return ((n - 1) / Math.sqrt(n)) * Math.sqrt((t * t) / (n - 2 + t * t))
}

/** 狄克逊 Q 临界值，n = 3..30 */
const DIXON_TABLE: Record<'0.05' | '0.01', number[]> = {
  '0.05': [
    0.97, 0.829, 0.71, 0.625, 0.568, 0.526, 0.493, 0.466, 0.444, 0.426, 0.41, 0.396, 0.384, 0.374,
    0.365, 0.356, 0.349, 0.342, 0.337, 0.331, 0.326, 0.321, 0.317, 0.312, 0.308, 0.305, 0.301, 0.298
  ],
  '0.01': [
    0.994, 0.926, 0.821, 0.74, 0.68, 0.634, 0.598, 0.568, 0.544, 0.522, 0.503, 0.488, 0.474, 0.462,
    0.45, 0.44, 0.431, 0.422, 0.413, 0.406, 0.399, 0.393, 0.387, 0.381, 0.375, 0.37, 0.365, 0.36
  ]
}

export function dixonCritical(n: number, alpha: 0.05 | 0.01): number {
  if (n < 3 || n > 30) return Number.NaN
  return DIXON_TABLE[alpha === 0.01 ? '0.01' : '0.05'][n - 3]
}

/* -------------------------------- 各检验 -------------------------------- */

interface GrubbsHit {
  index: number
  g: number
  critical: number
}

function grubbsOnce(values: number[], alpha: 0.05 | 0.01): GrubbsHit | null {
  if (values.length < 3) return null
  const stats = computeStats(values)
  if (!(stats.sd > 0)) return null
  let index = 0
  let max = -1
  values.forEach((value, i) => {
    const g = Math.abs(value - stats.mean) / stats.sd
    if (g > max) {
      max = g
      index = i
    }
  })
  const critical = grubbsCritical(values.length, alpha)
  return { index, g: max, critical }
}

/** 迭代格拉布斯：一次剔除一个，直到没有超过临界值 */
function grubbsIterative(
  values: number[],
  alpha: 0.05 | 0.01
): { hits: Map<number, { g: number; critical: number }>; removed: Set<number> } {
  const hits = new Map<number, { g: number; critical: number }>()
  const removed = new Set<number>()
  let current = values.map((value, index) => ({ value, index }))

  while (current.length >= 3 && removed.size < Math.floor(values.length * 0.3)) {
    const hit = grubbsOnce(current.map((item) => item.value), alpha)
    if (!hit || !(hit.g > hit.critical)) break
    const target = current[hit.index]
    hits.set(target.index, { g: hit.g, critical: hit.critical })
    removed.add(target.index)
    current = current.filter((_, index) => index !== hit.index)
  }

  return { hits, removed }
}

interface DixonResult {
  index: number
  hit: MethodHit
}

/** 狄克逊检验：只对排序后的两端做判断 */
function dixonHits(values: number[], alpha: 0.05 | 0.01): DixonResult[] {
  const n = values.length
  if (n < 3 || n > 30) return []
  const sorted = values
    .map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value)
  const critical = dixonCritical(n, alpha)
  if (!Number.isFinite(critical)) return []

  const xs = sorted.map((item) => item.value)
  const range = xs[n - 1] - xs[0]
  if (!(range > 0)) return []

  let lowGap = Number.NaN
  let highGap = Number.NaN
  let lowDen = range
  let highDen = range

  if (n <= 7) {
    // r10：(x2-x1)/(xn-x1)
    lowGap = xs[1] - xs[0]
    highGap = xs[n - 1] - xs[n - 2]
  } else if (n <= 10) {
    // r11：(x2-x1)/(x_{n-1}-x1)
    lowGap = xs[1] - xs[0]
    highGap = xs[n - 1] - xs[n - 2]
    lowDen = xs[n - 2] - xs[0]
    highDen = xs[n - 1] - xs[1]
  } else if (n <= 13) {
    // r21：(x3-x1)/(x_{n-1}-x1)
    lowGap = xs[2] - xs[0]
    highGap = xs[n - 1] - xs[n - 3]
    lowDen = xs[n - 2] - xs[0]
    highDen = xs[n - 1] - xs[1]
  } else {
    // r22：(x3-x1)/(x_{n-2}-x1)
    lowGap = xs[2] - xs[0]
    highGap = xs[n - 1] - xs[n - 3]
    lowDen = xs[n - 3] - xs[0]
    highDen = xs[n - 1] - xs[2]
  }

  const low = lowDen > 0 ? lowGap / lowDen : Number.NaN
  const high = highDen > 0 ? highGap / highDen : Number.NaN
  const best = Math.max(low, high)
  if (!Number.isFinite(best) || best <= critical) return []

  const highEnd = high >= low
  const item = highEnd ? sorted[n - 1] : sorted[0]
  const score = highEnd ? high : low

  return [
    {
      index: item.index,
      hit: {
        method: 'dixon',
        label: '狄克逊',
        score,
        critical,
        detail: t('Q = {v1} > Q临界 {v2}（{v3}）', {
          v1: score.toFixed(3),
          v2: critical.toFixed(3),
          v3: highEnd ? t('高端') : t('低端')
        })
      }
    }
  ]
}

/* -------------------------------- 主流程 -------------------------------- */

const METHOD_LABELS: Record<OutlierMethod, string> = {
  grubbs: '格拉布斯',
  dixon: '狄克逊',
  sigma: '3σ',
  iqr: '四分位',
  mad: 'MAD',
  jump: '相邻跳变',
  range: '量程'
}

export function detectOutliers(
  input: OutlierPointInput[],
  options: OutlierOptions = DEFAULT_OUTLIER_OPTIONS
): OutlierReport {
  const points = input.filter((point) => Number.isFinite(point.value))
  const values = points.map((point) => point.value)
  const stats = computeStats(values)
  const notes: string[] = []
  const results: OutlierPoint[] = points.map((point, index) => ({
    index,
    label: point.label ?? t('第 {v1} 个', { v1: index + 1 }),
    value: point.value,
    z: stats.sd > 0 ? (point.value - stats.mean) / stats.sd : 0,
    hits: [],
    severity: 'ok',
    removedByIteration: false
  }))

  if (points.length < 3) {
    notes.push(t('数据点少于 3 个，统计检验没有意义，只做了量程检查。'))
  }

  /* 格拉布斯 */
  if (options.methods.grubbs && points.length >= 3) {
    if (options.iterativeGrubbs) {
      const { hits, removed } = grubbsIterative(values, options.alpha)
      hits.forEach((hit, index) => {
        results[index].hits.push({
          method: 'grubbs',
          label: '格拉布斯',
          score: hit.g,
          critical: hit.critical,
          detail: t('G = {v1} > G临界 {v2}（迭代剔除）', {
            v1: hit.g.toFixed(3),
            v2: hit.critical.toFixed(3)
          })
        })
        results[index].removedByIteration = removed.has(index)
      })
    } else {
      const hit = grubbsOnce(values, options.alpha)
      if (hit && hit.g > hit.critical) {
        results[hit.index].hits.push({
          method: 'grubbs',
          label: '格拉布斯',
          score: hit.g,
          critical: hit.critical,
          detail: t('G = {v1} > G临界 {v2}', {
            v1: hit.g.toFixed(3),
            v2: hit.critical.toFixed(3)
          })
        })
      }
    }
    if (points.length > 30) {
      notes.push(t('n > 30，格拉布斯临界值按 t 分布近似计算。'))
    }
  }

  /* 狄克逊 */
  if (options.methods.dixon && points.length >= 3 && points.length <= 30) {
    for (const entry of dixonHits(values, options.alpha)) {
      results[entry.index].hits.push(entry.hit)
    }
  } else if (options.methods.dixon && points.length > 30) {
    notes.push(t('狄克逊检验只适用于 3～30 个数据点，已跳过。'))
  }

  /* 3σ / 拉依达 */
  if (options.methods.sigma && points.length >= 3 && stats.sd > 0) {
    results.forEach((point) => {
      const score = Math.abs(point.z)
      if (score > options.sigmaK) {
        point.hits.push({
          method: 'sigma',
          label: '3σ',
          score,
          critical: options.sigmaK,
          detail: t('|z| = {v1} > {v2}', { v1: score.toFixed(2), v2: options.sigmaK })
        })
      }
    })
    if (points.length < 10) notes.push(t('3σ 准则在 n < 10 时灵敏度偏低，建议同时看格拉布斯。'))
  }

  /* 四分位 */
  if (options.methods.iqr && points.length >= 4 && stats.iqr > 0) {
    const low = stats.q1 - options.iqrK * stats.iqr
    const high = stats.q3 + options.iqrK * stats.iqr
    results.forEach((point) => {
      if (point.value < low || point.value > high) {
        point.hits.push({
          method: 'iqr',
          label: '四分位',
          score: point.value < low ? (low - point.value) / stats.iqr : (point.value - high) / stats.iqr,
          critical: options.iqrK,
          detail: t('超出 [{v1}, {v2}]', { v1: formatNumber(low), v2: formatNumber(high) })
        })
      }
    })
  }

  /* MAD 修正 z 分数 */
  if (options.methods.mad && points.length >= 4) {
    const deviations = values.map((value) => Math.abs(value - stats.median))
    let mad = quantile([...deviations].sort((a, b) => a - b), 0.5)
    if (!(mad > 0)) {
      const meanDeviation = deviations.reduce((sum, value) => sum + value, 0) / deviations.length
      if (meanDeviation > 0) {
        mad = meanDeviation
        notes.push(t('MAD 为 0（多数数据相同），改用平均绝对偏差计算修正 z 分数。'))
      }
    }
    if (mad > 0) {
      results.forEach((point) => {
        const score = (0.6745 * Math.abs(point.value - stats.median)) / mad
        if (score > options.madZ) {
          point.hits.push({
            method: 'mad',
            label: 'MAD',
            score,
            critical: options.madZ,
            detail: t('修正 z = {v1} > {v2}', { v1: score.toFixed(2), v2: options.madZ })
          })
        }
      })
    }
  }

  /* 相邻跳变：适合按时间/次序记录的数据 */
  if (options.methods.jump && points.length >= 4) {
    const diffs = values.slice(1).map((value, index) => Math.abs(value - values[index]))
    const sortedDiffs = [...diffs].sort((a, b) => a - b)
    const medianDiff = quantile(sortedDiffs, 0.5)
    if (medianDiff > 0) {
      const threshold = options.jumpK * medianDiff
      diffs.forEach((diff, index) => {
        if (diff > threshold) {
          const detail = t('|Δ| = {v1} > {v2}×中位差 {v3}', {
            v1: formatNumber(diff),
            v2: options.jumpK,
            v3: formatNumber(medianDiff)
          })
          for (const target of [index, index + 1]) {
            const exists = results[target].hits.some((hit) => hit.method === 'jump')
            if (!exists) {
              results[target].hits.push({
                method: 'jump',
                label: '相邻跳变',
                score: diff,
                critical: threshold,
                detail
              })
            }
          }
        }
      })
    }
  }

  /* 量程 / 物理范围 */
  if (options.methods.range && (options.min !== null || options.max !== null)) {
    results.forEach((point) => {
      if (options.min !== null && options.min !== undefined && point.value < options.min) {
        point.hits.push({
          method: 'range',
          label: '量程',
          score: options.min - point.value,
          critical: 0,
          detail: t('低于下限 {v1}', { v1: formatNumber(options.min) })
        })
      }
      if (options.max !== null && options.max !== undefined && point.value > options.max) {
        point.hits.push({
          method: 'range',
          label: '量程',
          score: point.value - options.max,
          critical: 0,
          detail: t('高于上限 {v1}', { v1: formatNumber(options.max) })
        })
      }
    })
  }

  /* 判定 */
  const consensus = Math.max(2, Math.round(options.consensus))
  results.forEach((point) => {
    const hasRange = point.hits.some((hit) => hit.method === 'range')
    if (hasRange || point.hits.length >= consensus) point.severity = 'bad'
    else if (point.hits.length > 0) point.severity = 'suspect'
  })

  const bad = results.filter((point) => point.severity === 'bad').map((point) => point.index)
  const suspected = results.filter((point) => point.severity !== 'ok').map((point) => point.index)
  const kept = results.filter((point) => point.severity !== 'bad').map((point) => point.value)
  const cleanedStats = computeStats(kept)

  const methodCounts = (Object.keys(METHOD_LABELS) as OutlierMethod[])
    .map((method) => ({
      method,
      label: METHOD_LABELS[method],
      count: results.filter((point) => point.hits.some((hit) => hit.method === method)).length
    }))
    .filter((item) => item.count > 0)

  return {
    stats,
    cleanedStats,
    points: results,
    suspected,
    bad,
    notes,
    methodCounts,
    text: buildReportText({ results, stats, cleanedStats, methodCounts, consensus, notes })
  }
}

export function formatNumber(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const abs = Math.abs(value)
  if (abs >= 1e6 || abs < 1e-4) {
    const [mantissa, exponent] = value.toExponential(3).split('e')
    return `${mantissa}×10${toSuperscript(String(Number(exponent)))}`
  }
  const rounded = Number(value.toPrecision(digits))
  return String(rounded)
}

function buildReportText(input: {
  results: OutlierPoint[]
  stats: OutlierStats
  cleanedStats: OutlierStats
  methodCounts: Array<{ label: string; count: number }>
  consensus: number
  notes: string[]
}): string {
  const { results, stats, cleanedStats, methodCounts, consensus } = input
  const lines: string[] = []
  lines.push(t('异常数据检测（n = {v1}）', { v1: stats.n }))
  lines.push(
    t('原始数据：平均值 {v1}，标准差 {v2}，中位数 {v3}', {
      v1: formatNumber(stats.mean),
      v2: formatNumber(stats.sd),
      v3: formatNumber(stats.median)
    })
  )

  const badPoints = results.filter((point) => point.severity === 'bad')
  if (badPoints.length === 0) {
    lines.push(t('结论：在 {v1} 个方法同时命中的判定标准下，未发现坏点。', { v1: consensus }))
    if (methodCounts.length > 0) {
      lines.push(
        t('单一方法提示：{v1}', {
          v1: methodCounts.map((item) => `${item.label} ${item.count}`).join(t('；'))
        })
      )
    }
  } else {
    lines.push(
      t('判定为坏点 {v1} 个：{v2}', {
        v1: badPoints.length,
        v2: badPoints
          .map(
            (point) =>
              `${point.label} (${formatNumber(point.value)}, ${point.hits
                .map((hit) => hit.label)
                .join('/')})`
          )
          .join(t('；'))
      })
    )
    lines.push(
      t('剔除后：平均值 {v1}，标准差 {v2}，n = {v3}', {
        v1: formatNumber(cleanedStats.mean),
        v2: formatNumber(cleanedStats.sd),
        v3: cleanedStats.n
      })
    )
    lines.push(t('建议：先核对原始记录与仪器状态，确认是记录错误后再剔除；报告中应说明剔除依据。'))
  }

  if (methodCounts.length > 0) {
    lines.push(
      t('各方法命中：{v1}', {
        v1: methodCounts.map((item) => `${item.label} ${item.count}`).join(t('，'))
      })
    )
  }
  for (const note of input.notes) lines.push(t('注：{v1}', { v1: note }))
  return lines.join('\n')
}

/** 一行一个数（也容忍逗号/空格分隔），返回可检测的点 */
export function parseOutlierValues(text: string): {
  points: OutlierPointInput[]
  skipped: number
} {
  const points: OutlierPointInput[] = []
  let skipped = 0
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const cells = trimmed.split(/[,，\t;；\s]+/).filter(Boolean)
    for (const cell of cells) {
      const value = parseNumberCell(cell)
      if (value === null) skipped += 1
      else points.push({ value, label: t('第 {v1} 个', { v1: points.length + 1 }) })
    }
  }
  return { points, skipped }
}
