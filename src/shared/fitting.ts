/**
 * 数据拟合（纯函数层，不依赖 DOM / node）。
 *
 * 为什么自己写而不用现成库：
 *   - 学生实验要的是「斜率 ± 误差、R²、残差」这些能直接抄进报告的量，
 *     而不是一个只有曲线的黑盒；
 *   - 需要和实验报告的语气一致（中文参数名、误差用标准误差）；
 *   - 不引入额外依赖，主进程导出与渲染进程预览共用同一份计算。
 *
 * 两条求解路径：
 *   1. 线性参数模型（线性、多项式）：法方程 + 高斯消元，一次解出，精度最好；
 *   2. 非线性模型（指数、幂、对数、反比、高斯、自定义）：Levenberg–Marquardt，
 *      初值由数据线性化给出，雅可比用数值差分，协方差取 σ²(JᵀJ)⁻¹。
 *
 * 多项式在内部先做 t = (x - x̄)/s 归一化再解，避免高次幂把法方程条件数拉爆；
 * 解完再把系数与协方差变换回 x 的幂次，界面上仍然显示 y = c₀ + c₁x + …
 */
import { evaluateExpression } from './mathEval'
import { toSuperscript } from './formatDisplay'
import { t } from './i18nPhrases'

/** 一个绘图用的数据点；yErr 只用于误差棒显示，不参与加权 */
export interface PlotPoint {
  x: number
  y: number
  yErr?: number
}

export type FitModelId =
  | 'linear'
  | 'poly'
  | 'exponential'
  | 'power'
  | 'logarithmic'
  | 'inverse'
  | 'gaussian'
  | 'custom'

export interface FitModelMeta {
  id: FitModelId
  name: string
  /** 展示用公式，如 y = kx + b */
  formula: string
  hint?: string
}

/** 界面上的模型清单与顺序 */
export const FIT_MODELS: FitModelMeta[] = [
  { id: 'linear', name: '线性拟合', formula: 'y = kx + b' },
  { id: 'poly', name: '多项式拟合', formula: 'y = c₀ + c₁x + … + c_dx^d' },
  { id: 'exponential', name: '指数拟合', formula: 'y = a·e^(bx)', hint: '要求 y > 0' },
  { id: 'power', name: '幂函数拟合', formula: 'y = a·x^b', hint: '要求 x > 0、y > 0' },
  { id: 'logarithmic', name: '对数拟合', formula: 'y = a + b·ln x', hint: '要求 x > 0' },
  { id: 'inverse', name: '反比拟合', formula: 'y = a + b/x', hint: '要求 x ≠ 0' },
  { id: 'gaussian', name: '高斯拟合', formula: 'y = a·e^(-(x-μ)²/(2σ²))' },
  {
    id: 'custom',
    name: '自定义拟合',
    formula: 'y = f(x; a, b, c…)',
    hint: '参数用小写字母，乘号要写 *'
  }
]

export function fitModelName(id: FitModelId): string {
  return t(FIT_MODELS.find((model) => model.id === id)?.name ?? '拟合')
}

export interface FitParam {
  /** 表达式里的变量名，如 a / b / c1 */
  name: string
  /** 中文名，如「斜率 k」 */
  label: string
  value: number
  /** 标准误差；无法估计时为 NaN（自由度不足） */
  error: number
}

export interface FitResult {
  model: FitModelId
  params: FitParam[]
  /** 人类可读公式，如 y = 2.134x + 0.052 */
  equation: string
  /** 参与拟合的点数 */
  n: number
  /** 自由度 n - 参数个数 */
  dof: number
  sse: number
  /** 残差标准差（σ） */
  rmse: number
  /** 决定系数；总平方和为 0 时为 NaN */
  r2: number
  /** 皮尔逊相关系数，仅线性拟合给出，其余为 NaN */
  r: number
  /** 曲线定义域，取数据 x 的范围 */
  domain: [number, number]
  warnings: string[]
  /** 用拟合结果预测；越界也照算，由绘图端裁剪 */
  evaluate: (x: number) => number
}

export type FitOutcome = { ok: true; result: FitResult } | { ok: false; error: string }

export interface FitOptions {
  /** 多项式次数 */
  degree?: number
  /** 自定义拟合的表达式 */
  expression?: string
  /** 自定义拟合的初值，按参数顺序 */
  guess?: number[]
}

/* ------------------------------- 数值小工具 ------------------------------- */

function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0
  let result = 1
  for (let i = 1; i <= k; i += 1) result = (result * (n - k + i)) / i
  return result
}

/** 高斯消元解 A x = b（带部分选主元）；奇异时返回 null */
function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length
  if (n === 0) return null
  const m = a.map((row, index) => [...row, b[index]])

  for (let col = 0; col < n; col += 1) {
    let pivot = col
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row
    }
    if (!Number.isFinite(m[pivot][col]) || Math.abs(m[pivot][col]) < 1e-14) return null
    if (pivot !== col) {
      const temp = m[pivot]
      m[pivot] = m[col]
      m[col] = temp
    }
    const diagonal = m[col][col]
    for (let j = col; j <= n; j += 1) m[col][j] /= diagonal
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue
      const factor = m[row][col]
      if (factor === 0) continue
      for (let j = col; j <= n; j += 1) m[row][j] -= factor * m[col][j]
    }
  }
  return m.map((row) => row[n])
}

/** 求逆矩阵；奇异时返回 null */
function invertMatrix(a: number[][]): number[][] | null {
  const n = a.length
  const m = a.map((row, index) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (j === index ? 1 : 0))
  ])

  for (let col = 0; col < n; col += 1) {
    let pivot = col
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row
    }
    if (!Number.isFinite(m[pivot][col]) || Math.abs(m[pivot][col]) < 1e-14) return null
    if (pivot !== col) {
      const temp = m[pivot]
      m[pivot] = m[col]
      m[col] = temp
    }
    const diagonal = m[col][col]
    for (let j = 0; j < 2 * n; j += 1) m[col][j] /= diagonal
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue
      const factor = m[row][col]
      if (factor === 0) continue
      for (let j = 0; j < 2 * n; j += 1) m[row][j] -= factor * m[col][j]
    }
  }

  return m.map((row) => row.slice(n))
}

/* ------------------------------- 数值格式化 ------------------------------- */

/** 拟合结果里的数字：4 位有效数字，极大/极小切科学计数法 */
export function formatFitValue(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const abs = Math.abs(value)
  if (abs >= 1e5 || abs < 1e-3) {
    // 写成 6.5844×10⁻³⁴：拟合结果会直接进报告和聊天，不能留 e 记法
    const [mantissa, exponent] = value.toExponential(Math.max(0, digits - 1)).split('e')
    return `${mantissa}×10${toSuperscript(String(Number(exponent)))}`
  }
  return String(Number(value.toPrecision(digits)))
}

/** 带正负号的项，用于拼 y = kx + b 这类式子 */
function signedTerm(value: number, digits = 4): string {
  if (value < 0) return ` - ${formatFitValue(Math.abs(value), digits)}`
  return ` + ${formatFitValue(value, digits)}`
}

/** 误差展示：2 位有效数字（误差保留太多位没有物理意义） */
export function formatFitError(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const rounded = Number(value.toPrecision(2))
  // 极小/极大的误差（如 2.5e-17）也写成 10 的幂，否则界面上会蹦出 e 记法
  if (Math.abs(rounded) >= 1e5 || Math.abs(rounded) < 1e-3) return formatFitValue(rounded, 2)
  return String(rounded)
}

/* ------------------------------- 统计量构造 ------------------------------- */

function makeResult(input: {
  model: FitModelId
  params: FitParam[]
  points: PlotPoint[]
  sse: number
  equation: string
  evaluate: (x: number) => number
  r?: number
  warnings?: string[]
}): FitResult {
  const xs = input.points.map((point) => point.x)
  const ys = input.points.map((point) => point.y)
  const n = ys.length
  const yBar = ys.reduce((sum, value) => sum + value, 0) / n
  const sst = ys.reduce((sum, value) => sum + (value - yBar) ** 2, 0)
  const dof = n - input.params.length
  const sse = input.sse

  return {
    model: input.model,
    params: input.params,
    equation: input.equation,
    n,
    dof,
    sse,
    rmse: dof > 0 ? Math.sqrt(sse / dof) : Number.NaN,
    r2: sst > 0 ? 1 - sse / sst : Number.NaN,
    r: input.r ?? Number.NaN,
    domain: [Math.min(...xs), Math.max(...xs)],
    warnings: input.warnings ?? [],
    evaluate: input.evaluate
  }
}

/* -------------------------------- 线性拟合 -------------------------------- */

/**
 * x 的相对离散度：sxx 除以 x 的量级。
 *
 * 直接拿 sxx 跟 1e-12 比是错的——B² 这类量级在 1e-7 的数据，
 * 正常的离散度算出来也就 1e-14，会被误判成「所有 x 相同」而拒绝拟合。
 */
function relativeSpread(values: number[], meanX: number, sxx: number): number {
  if (!(sxx > 0)) return 0
  const magnitude =
    Math.abs(meanX) > 0 ? Math.abs(meanX) : Math.max(...values.map((value) => Math.abs(value)))
  if (!(magnitude > 0)) return 0
  return sxx / (values.length * magnitude * magnitude)
}

function fitLinear(points: PlotPoint[]): FitOutcome {
  const n = points.length
  if (n < 2) return { ok: false, error: t('线性拟合至少要 2 个数据点') }

  const sumX = points.reduce((sum, point) => sum + point.x, 0)
  const sumY = points.reduce((sum, point) => sum + point.y, 0)
  const meanX = sumX / n
  const meanY = sumY / n
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (const point of points) {
    const dx = point.x - meanX
    const dy = point.y - meanY
    sxx += dx * dx
    sxy += dx * dy
    syy += dy * dy
  }

  if (relativeSpread(points.map((point) => point.x), meanX, sxx) < 1e-12) {
    return { ok: false, error: t('所有 x 相同，无法做线性拟合') }
  }

  const k = sxy / sxx
  const b = meanY - k * meanX
  let sse = 0
  for (const point of points) {
    const residual = point.y - (k * point.x + b)
    sse += residual * residual
  }

  const dof = n - 2
  const sigma = dof > 0 ? Math.sqrt(sse / dof) : Number.NaN
  const kError = dof > 0 ? sigma / Math.sqrt(sxx) : Number.NaN
  const bError = dof > 0 ? sigma * Math.sqrt(1 / n + (meanX * meanX) / sxx) : Number.NaN
  const r = syy > 0 ? sxy / Math.sqrt(sxx * syy) : Number.NaN

  const warnings: string[] = []
  if (n < 3) warnings.push(t('只有 2 个点，直线必然穿过两点，误差无法估计'))
  if (Math.abs(r) < 0.8 && Number.isFinite(r)) warnings.push(t('相关系数偏低，线性关系不明显'))

  return {
    ok: true,
    result: makeResult({
      model: 'linear',
      params: [
        { name: 'k', label: t('斜率 k'), value: k, error: kError },
        { name: 'b', label: t('截距 b'), value: b, error: bError }
      ],
      points,
      sse,
      equation: `y = ${formatFitValue(k)}x${signedTerm(b)}`,
      evaluate: (x) => k * x + b,
      r,
      warnings
    })
  }
}

/* ------------------------------- 多项式拟合 ------------------------------- */

function fitPolynomial(points: PlotPoint[], degreeInput: number): FitOutcome {
  const n = points.length
  const degree = Math.max(1, Math.min(6, Math.round(degreeInput)))
  if (degree === 1) return fitLinear(points)
  if (n < degree + 1) {
    return { ok: false, error: t('{v1} 次多项式至少要 {v2} 个数据点', { v1: degree, v2: degree + 1 }) }
  }

  const meanX = points.reduce((sum, point) => sum + point.x, 0) / n
  const minX = Math.min(...points.map((point) => point.x))
  const maxX = Math.max(...points.map((point) => point.x))
  const scale = (maxX - minX) / 2
  if (!(scale > 0)) return { ok: false, error: t('所有 x 相同，无法做多项式拟合') }

  // 归一化后法方程条件数可控
  const rows = points.map((point) => {
    const t = (point.x - meanX) / scale
    const row: number[] = []
    let power = 1
    for (let i = 0; i <= degree; i += 1) {
      row.push(power)
      power *= t
    }
    return row
  })

  const size = degree + 1
  const hessian: number[][] = Array.from({ length: size }, () => new Array(size).fill(0))
  const gradient: number[] = new Array(size).fill(0)
  for (let r = 0; r < n; r += 1) {
    const row = rows[r]
    const y = points[r].y
    for (let i = 0; i < size; i += 1) {
      gradient[i] += row[i] * y
      for (let j = 0; j < size; j += 1) hessian[i][j] += row[i] * row[j]
    }
  }

  const coefficients = solveLinear(hessian, gradient)
  if (!coefficients) return { ok: false, error: t('数据点不足以唯一确定 {v1} 次多项式', { v1: degree }) }

  let sse = 0
  for (let r = 0; r < n; r += 1) {
    const row = rows[r]
    let value = 0
    for (let i = 0; i < size; i += 1) value += coefficients[i] * row[i]
    sse += (points[r].y - value) ** 2
  }

  const dof = n - size
  let covarianceT: number[][] | null = null
  if (dof > 0) {
    const inverse = invertMatrix(hessian)
    if (inverse) {
      const variance = sse / dof
      covarianceT = inverse.map((row) => row.map((value) => value * variance))
    }
  }

  // t = (x - meanX) / scale：把系数与协方差都变换回 x 的幂次
  const transform: number[][] = []
  for (let k = 0; k < size; k += 1) {
    const row = new Array(size).fill(0)
    for (let j = 0; j <= k; j += 1) {
      row[j] = (binomial(k, j) * (-meanX) ** (k - j)) / scale ** k
    }
    transform.push(row)
  }

  const coefficientsX = new Array(size).fill(0)
  for (let j = 0; j < size; j += 1) {
    for (let k = 0; k < size; k += 1) coefficientsX[j] += transform[k][j] * coefficients[k]
  }

  const errorsX = new Array(size).fill(Number.NaN)
  if (covarianceT) {
    for (let j = 0; j < size; j += 1) {
      let variance = 0
      for (let k = 0; k < size; k += 1) {
        for (let l = 0; l < size; l += 1) {
          variance += transform[k][j] * covarianceT[k][l] * transform[l][j]
        }
      }
      errorsX[j] = variance > 0 ? Math.sqrt(variance) : Number.NaN
    }
  }

  const evaluate = (x: number): number => {
    let value = 0
    for (let i = size - 1; i >= 0; i -= 1) value = value * x + coefficientsX[i]
    return value
  }

  // 从高次到低次拼式子，系数为 0 的项直接跳过
  const superscript = ['', '', '²', '³', '⁴', '⁵', '⁶']
  const terms: string[] = []
  for (let power = degree; power >= 0; power -= 1) {
    const value = coefficientsX[power]
    const magnitude = Math.abs(value)
    if (!Number.isFinite(value)) continue
    if (magnitude < 1e-12) continue

    const sign = value < 0 ? ' - ' : terms.length === 0 ? '' : ' + '
    const absText =
      Math.abs(magnitude - 1) < 1e-12 && power > 0 ? '' : formatFitValue(magnitude)
    const variable = power === 0 ? '' : power === 1 ? 'x' : `x${superscript[power] ?? `^${power}`}`
    terms.push(`${sign}${absText}${variable}`)
  }

  const warnings: string[] = []
  if (dof <= 0) warnings.push(t('数据点刚好等于参数个数，曲线会穿过所有点但无法给出误差'))
  if (dof > 0 && dof < 2) warnings.push(t('自由度很小，高次项容易过拟合'))

  return {
    ok: true,
    result: makeResult({
      model: 'poly',
      params: coefficientsX.map((value, index) => ({
        name: `c${index}`,
        label: index === 0 ? t('常数项 c₀') : t('{v1} 次项 c{v2}', { v1: index, v2: index }),
        value,
        error: errorsX[index]
      })),
      points,
      sse,
      equation: `y = ${terms.join('') || '0'}`,
      evaluate,
      warnings
    })
  }
}

/* ----------------------------- 非线性最小二乘 ----------------------------- */

function sumSquares(
  points: PlotPoint[],
  fn: (params: number[], x: number) => number,
  params: number[]
): number {
  let total = 0
  for (const point of points) {
    const value = fn(params, point.x)
    if (!Number.isFinite(value)) return Number.POSITIVE_INFINITY
    const residual = value - point.y
    total += residual * residual
  }
  return total
}

/** 数值雅可比：中心差分，步长按参数量级自适应 */
function jacobian(
  points: PlotPoint[],
  fn: (params: number[], x: number) => number,
  params: number[]
): { matrix: number[][]; residuals: number[] } | null {
  const m = params.length
  const matrix: number[][] = points.map(() => new Array(m).fill(0))
  const residuals: number[] = []

  for (let i = 0; i < points.length; i += 1) {
    const point = points[i]
    const base = fn(params, point.x)
    if (!Number.isFinite(base)) return null
    residuals.push(base - point.y)

    for (let j = 0; j < m; j += 1) {
      const step = 1e-6 * Math.max(Math.abs(params[j]), 1)
      const forward = [...params]
      const backward = [...params]
      forward[j] += step
      backward[j] -= step
      const up = fn(forward, point.x)
      const down = fn(backward, point.x)
      if (!Number.isFinite(up) || !Number.isFinite(down)) return null
      matrix[i][j] = (up - down) / (2 * step)
    }
  }

  return { matrix, residuals }
}

interface LmResult {
  params: number[]
  sse: number
  covariance: number[][] | null
}

/** Levenberg–Marquardt：阻尼最小二乘，失败返回 null */
function levenbergMarquardt(
  points: PlotPoint[],
  fn: (params: number[], x: number) => number,
  start: number[]
): LmResult | null {
  const m = start.length
  let params = [...start]
  let sse = sumSquares(points, fn, params)
  if (!Number.isFinite(sse)) return null

  let lambda = 1e-3
  const maxIterations = 60

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    const jac = jacobian(points, fn, params)
    if (!jac) return null

    // H = JᵀJ, g = Jᵀr
    const hessian: number[][] = Array.from({ length: m }, () => new Array(m).fill(0))
    const gradient: number[] = new Array(m).fill(0)
    for (let i = 0; i < jac.matrix.length; i += 1) {
      const row = jac.matrix[i]
      const residual = jac.residuals[i]
      for (let a = 0; a < m; a += 1) {
        gradient[a] += row[a] * residual
        for (let b = 0; b < m; b += 1) hessian[a][b] += row[a] * row[b]
      }
    }

    let stepAccepted = false
    let nextSse = sse
    let nextParams = params

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const damped = hessian.map((row, index) =>
        row.map((value, column) => {
          if (index !== column) return value
          // Marquardt 缩放：按对角量级加阻尼，纯 0 的列也要有落点
          return value + lambda * (Math.abs(value) + 1e-9)
        })
      )
      const delta = solveLinear(
        damped,
        gradient.map((value) => -value)
      )
      if (!delta) {
        lambda *= 8
        continue
      }

      const candidate = params.map((value, index) => value + delta[index])
      if (!candidate.every((value) => Number.isFinite(value))) {
        lambda *= 8
        continue
      }

      const candidateSse = sumSquares(points, fn, candidate)
      if (Number.isFinite(candidateSse) && candidateSse < sse) {
        nextSse = candidateSse
        nextParams = candidate
        lambda = Math.max(lambda / 3, 1e-12)
        stepAccepted = true
        break
      }
      lambda *= 6
      if (lambda > 1e10) break
    }

    if (!stepAccepted) break

    const improvement = sse - nextSse
    params = nextParams
    sse = nextSse
    if (improvement <= 1e-14 * (sse + 1e-14)) break
  }

  let covariance: number[][] | null = null
  const dof = points.length - m
  if (dof > 0) {
    const jac = jacobian(points, fn, params)
    if (jac) {
      const hessian: number[][] = Array.from({ length: m }, () => new Array(m).fill(0))
      for (const row of jac.matrix) {
        for (let a = 0; a < m; a += 1) {
          for (let b = 0; b < m; b += 1) hessian[a][b] += row[a] * row[b]
        }
      }
      const inverse = invertMatrix(hessian)
      if (inverse) {
        const variance = sse / dof
        covariance = inverse.map((row) => row.map((value) => value * variance))
      }
    }
  }

  return { params, sse, covariance }
}

/* ------------------------------- 非线性模型 ------------------------------- */

interface NonlinearModel {
  params: Array<{ name: string; label: string }>
  /** 由数据给出初值，返回 null 表示数据不满足该模型的前提 */
  initial: (points: PlotPoint[]) => number[] | null
  evaluate: (params: number[], x: number) => number
  equation: (params: number[]) => string
  reason: string
  /** 额外的数据前提检查 */
  check?: (points: PlotPoint[]) => string | null
  /** 解出来之后把参数整理成习惯形式（例如高斯宽度取正值） */
  normalize?: (params: number[]) => number[]
}

/** 用一次线性回归给非线性模型找初值（y = b + k·u 形式） */
function linearGuess(points: PlotPoint[]): { k: number; b: number } | null {
  const n = points.length
  if (n < 2) return null
  const meanX = points.reduce((sum, point) => sum + point.x, 0) / n
  const meanY = points.reduce((sum, point) => sum + point.y, 0) / n
  let sxx = 0
  let sxy = 0
  for (const point of points) {
    sxx += (point.x - meanX) ** 2
    sxy += (point.x - meanX) * (point.y - meanY)
  }
  if (relativeSpread(points.map((point) => point.x), meanX, sxx) < 1e-12) return null
  const k = sxy / sxx
  return { k, b: meanY - k * meanX }
}

function buildModels(): Record<Exclude<FitModelId, 'linear' | 'poly' | 'custom'>, NonlinearModel> {
  return {
    exponential: {
      params: [
        { name: 'a', label: t('系数 a') },
        { name: 'b', label: t('指数 b') }
      ],
      reason: '指数拟合要求所有 y > 0（指数在负值上无法取对数给初值）',
      check: (points) =>
        points.every((point) => point.y > 0) ? null : '数据里有 y ≤ 0 的点，无法做指数拟合',
      initial: (points) => {
        if (!points.every((point) => point.y > 0)) return null
        const guess = linearGuess(points.map((point) => ({ x: point.x, y: Math.log(point.y) })))
        if (!guess) return null
        return [Math.exp(guess.b), guess.k]
      },
      evaluate: (params, x) => params[0] * Math.exp(params[1] * x),
      equation: (params) =>
        `y = ${formatFitValue(params[0])}·e^(${formatFitValue(params[1])}x)`
    },
    power: {
      params: [
        { name: 'a', label: t('系数 a') },
        { name: 'b', label: t('指数 b') }
      ],
      reason: '幂函数拟合要求所有 x > 0 且 y > 0',
      check: (points) =>
        points.every((point) => point.x > 0 && point.y > 0)
          ? null
          : '数据里有 x ≤ 0 或 y ≤ 0 的点，无法做幂函数拟合',
      initial: (points) => {
        if (!points.every((point) => point.x > 0 && point.y > 0)) return null
        const guess = linearGuess(
          points.map((point) => ({ x: Math.log(point.x), y: Math.log(point.y) }))
        )
        if (!guess) return null
        return [Math.exp(guess.b), guess.k]
      },
      evaluate: (params, x) => params[0] * Math.pow(x, params[1]),
      equation: (params) => `y = ${formatFitValue(params[0])}·x^(${formatFitValue(params[1])})`
    },
    logarithmic: {
      params: [
        { name: 'a', label: t('截距 a') },
        { name: 'b', label: t('系数 b') }
      ],
      reason: '对数拟合要求所有 x > 0',
      check: (points) =>
        points.every((point) => point.x > 0) ? null : '数据里有 x ≤ 0 的点，ln x 无定义',
      initial: (points) => {
        if (!points.every((point) => point.x > 0)) return null
        const guess = linearGuess(
          points.map((point) => ({ x: Math.log(point.x), y: point.y }))
        )
        if (!guess) return null
        return [guess.b, guess.k]
      },
      evaluate: (params, x) => params[0] + params[1] * Math.log(x),
      equation: (params) =>
        `y = ${formatFitValue(params[0])} + ${formatFitValue(params[1])}·ln x`
    },
    inverse: {
      params: [
        { name: 'a', label: t('截距 a') },
        { name: 'b', label: t('系数 b') }
      ],
      reason: '反比拟合要求所有 x ≠ 0',
      check: (points) => {
        if (points.some((point) => Math.abs(point.x) < 1e-12)) return '数据里有 x = 0 的点'
        if (points.every((point) => point.x > 0) || points.every((point) => point.x < 0)) return null
        return 'x 同时有正有负，1/x 在 0 附近不连续，结果不可靠'
      },
      initial: (points) => {
        if (points.some((point) => Math.abs(point.x) < 1e-12)) return null
        const guess = linearGuess(
          points.map((point) => ({ x: 1 / point.x, y: point.y }))
        )
        if (!guess) return null
        return [guess.b, guess.k]
      },
      evaluate: (params, x) => params[0] + params[1] / x,
      equation: (params) =>
        `y = ${formatFitValue(params[0])} + ${formatFitValue(params[1])}/x`
    },
    gaussian: {
      params: [
        { name: 'a', label: t('峰值 a') },
        { name: 'mu', label: t('中心 μ') },
        { name: 'sigma', label: t('宽度 σ') }
      ],
      reason: '高斯拟合需要至少 3 个点，且峰值不为 0',
      initial: (points) => {
        if (points.length < 3) return null
        let peak = points[0]
        for (const point of points) {
          if (Math.abs(point.y) > Math.abs(peak.y)) peak = point
        }
        if (Math.abs(peak.y) < 1e-12) return null
        const xs = points.map((point) => point.x)
        const span = Math.max(...xs) - Math.min(...xs)
        if (!(span > 0)) return null
        return [peak.y, peak.x, span / 4 || 1]
      },
      normalize: (params) => [params[0], params[1], Math.abs(params[2])],
      evaluate: (params, x) =>
        params[0] * Math.exp(-((x - params[1]) ** 2) / (2 * params[2] ** 2)),
      equation: (params) =>
        `y = ${formatFitValue(params[0])}·e^(-(x-${formatFitValue(params[1])})²/(2·${formatFitValue(params[2])}²))`
    }
  }
}

const NONLINEAR_MODELS = buildModels()

function fitNonlinear(
  points: PlotPoint[],
  model: Exclude<FitModelId, 'linear' | 'poly' | 'custom'>,
  warnings: string[]
): FitOutcome {
  const meta = NONLINEAR_MODELS[model]
  const issue = meta.check?.(points)
  if (issue) return { ok: false, error: issue }

  const start = meta.initial(points)
  if (!start) return { ok: false, error: meta.reason }

  const fitted = levenbergMarquardt(points, meta.evaluate, start)
  if (!fitted) return { ok: false, error: t('拟合没有收敛，检查数据是否适合该模型，或换一个模型试试') }

  if (points.length < 4) warnings.push(t('数据点偏少，非线性拟合结果可能不稳定'))

  const solved = meta.normalize ? meta.normalize(fitted.params) : fitted.params

  return {
    ok: true,
    result: makeResult({
      model,
      params: meta.params.map((param, index) => ({
        name: param.name,
        label: param.label,
        value: solved[index],
        error:
          fitted.covariance && Number.isFinite(fitted.covariance[index][index])
            ? Math.sqrt(Math.max(0, fitted.covariance[index][index]))
            : Number.NaN
      })),
      points,
      sse: fitted.sse,
      equation: meta.equation(solved),
      evaluate: (x) => meta.evaluate(solved, x),
      warnings
    })
  }
}

/* ------------------------------- 自定义拟合 ------------------------------- */

/**
 * 表达式里不能当参数名的词：函数、常数、自变量。
 *
 * c / p 故意不列进来：它们在求值器里只是组合数的别名，只有后面紧跟括号时才算函数，
 * 而 a、b、c 是实验拟合最常用的参数名，不能因为重名就把 c 判成保留字。
 */
const RESERVED_NAMES = new Set([
  'x',
  'ans',
  'm',
  'pi',
  'tau',
  'e',
  'phi',
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'ln',
  'lg',
  'log',
  'log10',
  'log2',
  'exp',
  'sqrt',
  'cbrt',
  'pow',
  'hypot',
  'abs',
  'sign',
  'floor',
  'ceil',
  'round',
  'trunc',
  'frac',
  'min',
  'max',
  'sum',
  'avg',
  'mod',
  'gcd',
  'lcm',
  'ncr',
  'npr',
  'fac',
  'rad',
  'deg',
  'rand'
])

/** 从表达式里认出参数名（按出现顺序，最多 6 个） */
export function extractParamNames(expression: string): string[] {
  const names: string[] = []
  const regex = /[A-Za-z_][A-Za-z0-9_]*/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(expression)) !== null) {
    const name = match[0]
    if (RESERVED_NAMES.has(name.toLowerCase())) continue
    if (names.includes(name)) continue
    if (names.length >= 6) break
    names.push(name)
  }
  return names
}

function fitCustom(
  points: PlotPoint[],
  expression: string,
  guess: number[] | undefined,
  warnings: string[]
): FitOutcome {
  const source = expression.trim()
  if (!source) return { ok: false, error: t('先写一个含参数的表达式，例如 a*x + b') }

  const names = extractParamNames(source)
  if (names.length === 0) {
    return { ok: false, error: t('表达式里没找到参数，用 a、b、c 这类字母表示待定系数') }
  }
  if (names.length > 6) return { ok: false, error: t('参数最多 6 个') }

  const evaluateWith = (params: number[], x: number): number => {
    const variables: Record<string, number> = { x }
    names.forEach((name, index) => {
      variables[name] = params[index]
    })
    try {
      return evaluateExpression(source, { angleMode: 'rad', variables })
    } catch {
      return Number.NaN
    }
  }

  // 先用一个点探一下表达式是否合法，避免把语法错误当成「不收敛」
  const probe = names.map(() => 1)
  if (!Number.isFinite(evaluateWith(probe, points[0].x))) {
    try {
      evaluateExpression(source, {
        angleMode: 'rad',
        variables: { x: points[0].x, ...Object.fromEntries(names.map((name) => [name, 1])) }
      })
    } catch (cause) {
      return { ok: false, error: cause instanceof Error ? cause.message : t('表达式无法求值') }
    }
    return { ok: false, error: t('这个表达式在数据范围内算不出有效数值，检查定义域（如 ln x 要求 x > 0）') }
  }

  const provided = guess && guess.length === names.length ? guess : null
  const maxAbsY = Math.max(...points.map((point) => Math.abs(point.y)))
  const starts: number[][] = provided
    ? [provided]
    : [
        names.map(() => 1),
        names.map(() => 0.1),
        names.map((_, index) => (index === 0 ? maxAbsY || 1 : 0.1))
      ]

  let best: LmResult | null = null
  for (const start of starts) {
    const fitted = levenbergMarquardt(points, evaluateWith, start)
    if (fitted && (!best || fitted.sse < best.sse)) best = fitted
  }
  if (!best) {
    return {
      ok: false,
      error: t('拟合没有收敛，试着给更接近的初值，或换一种写法（乘号必须写成 *）')
    }
  }

  // 用最终参数替换表达式里的变量名，得到带数字的公式
  let equation = source
  names.forEach((name, index) => {
    equation = equation.replace(new RegExp(`\\b${name}\\b`, 'g'), formatFitValue(best!.params[index]))
  })

  if (points.length < names.length + 2) warnings.push(t('数据点接近参数个数，结果容易过拟合'))

  return {
    ok: true,
    result: makeResult({
      model: 'custom',
      params: names.map((name, index) => ({
        name,
        label: t('参数 {v1}', { v1: name }),
        value: best.params[index],
        error:
          best.covariance && Number.isFinite(best.covariance[index][index])
            ? Math.sqrt(Math.max(0, best.covariance[index][index]))
            : Number.NaN
      })),
      points,
      sse: best.sse,
      equation: `y = ${equation}`,
      evaluate: (x) => evaluateWith(best.params, x),
      warnings
    })
  }
}

/* --------------------------------- 入口 --------------------------------- */

export function fitPoints(
  points: PlotPoint[],
  model: FitModelId,
  options: FitOptions = {}
): FitOutcome {
  const clean = points.filter(
    (point) => Number.isFinite(point.x) && Number.isFinite(point.y)
  )
  if (clean.length === 0) return { ok: false, error: t('没有可用的数据点') }

  const warnings: string[] = []

  switch (model) {
    case 'linear':
      return fitLinear(clean)
    case 'poly':
      return fitPolynomial(clean, options.degree ?? 2)
    case 'custom':
      return fitCustom(clean, options.expression ?? '', options.guess, warnings)
    default:
      return fitNonlinear(clean, model, warnings)
  }
}

/** 复制到报告的结论文字，一行一条，直接可以粘进「数据处理」段落 */
export function fitReportText(result: FitResult): string {
  const lines: string[] = []
  lines.push(`${fitModelName(result.model)}（n = ${result.n}）`)
  lines.push(result.equation)
  const stats: string[] = []
  stats.push(Number.isFinite(result.r2) ? `R² = ${formatFitValue(result.r2, 5)}` : t('R² 无法计算'))
  if (Number.isFinite(result.rmse))
    stats.push(t('残差标准差 s = {v1}', { v1: formatFitValue(result.rmse) }))
  if (Number.isFinite(result.r))
    stats.push(t('相关系数 r = {v1}', { v1: formatFitValue(result.r, 5) }))
  lines.push(stats.join(t('，')))
  for (const param of result.params) {
    const error = Number.isFinite(param.error)
      ? ` ± ${formatFitValue(param.error, 2)}`
      : ''
    lines.push(`${param.label} = ${formatFitValue(param.value)}${error}`)
  }
  return lines.join('\n')
}
