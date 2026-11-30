import { defaultStepSection, sortSteps } from '@shared/agent'
import type { AgentStep, ReportPlan } from '@shared/agent'
import {
  LIB_CONSTANTS,
  findElement,
  formatUncertainty,
  formatValueNumber,
  searchConstants
} from '@shared/constantsLibrary'
import { newId, parseCsv } from '@shared/dataPool'
import { fitPoints, fitReportText, type PlotPoint } from '@shared/fitting'
import { PLOT_PALETTES, buildPlotSvg } from '@shared/plot'
import { evaluateExpression } from '@shared/mathEval'
import { DEFAULT_OUTLIER_OPTIONS, computeStats, detectOutliers, formatNumber } from '@shared/outliers'
import { auditText } from '@shared/sigfig'
import type { DataColumn, DataTable, Report, SectionType } from '@shared/types'
import { svgToPngBase64 } from './svgImage'
import { isZh, tx } from './text'
import type { DraftPresets } from '@shared/templateDraft'
import { stripPlaceholderCell, stripPlaceholders } from '@shared/templateDraft'

/**
 * 报告智能体的执行器。
 *
 * 模型给的是一张 DAG（steps + need），这里按拓扑序跑：
 *   · 能算的都交给 shared 里的引擎（统计 / 修约 / 坏点 / 拟合 / 常量），
 *     模型本身不产出任何数字，所以结果一定是可复核的；
 *   · 每步的结果变成一段文字，按默认段落（或模型指定的 section）写进报告；
 *   · 单步失败只记一行提示，不让整份计划崩掉。
 *
 * 刻意分成「先算完，再建报告」两段：计算阶段不碰磁盘，
 * 中途出错不会给用户留一份空报告。
 */

interface Matrix {
  headers: string[]
  rows: string[][]
  /** 由这张表生成的报告数据表；derive 加列时同步过去，报告里能看到新列 */
  table?: DataTable
}

/** 每列抽出来的一串数值，供统计 / 坏点 / 拟合共用 */
interface NumericColumn {
  label: string
  values: number[]
}

export interface RunHooks {
  /** index 从 0 开始；total 是总步数 */
  onStep?: (index: number, total: number, title: string) => void
  /** 每步结束后追加一行日志，卡片上实时显示 */
  onLog?: (line: string) => void
}

export interface RunOutcome {
  reportId: string
  report: Report
  logs: string[]
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function asNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(asText(value))
  return Number.isFinite(parsed) ? parsed : null
}

/** 单元格转数值：容忍千分位、单位后缀、全角符号 */
export function cellNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null
  const cleaned = String(raw)
    .replace(/[\u3000\uff0c，]/g, ',')
    .replace(/[,\s]/g, '')
    .replace(/[−–—]/g, '-')
  const match = cleaned.match(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/)
  if (!match) return null
  const value = Number.parseFloat(match[0])
  return Number.isFinite(value) ? value : null
}

function splitCsv(text: string): Matrix | null {
  const matrix = parseCsv(text.trim())
  if (matrix.length === 0) return null
  const width = Math.max(...matrix.map((row) => row.length))
  if (width === 0) return null
  const headers = Array.from({ length: width }, (_, index) => {
    const raw = (matrix[0][index] ?? '').trim()
    return raw || tx('列 {v1}', { v1: index + 1 })
  })
  const rows = matrix.slice(1).filter((row) => row.some((cell) => (cell ?? '').trim() !== ''))
  return { headers, rows }
}

/** 按列名取值；没指定列名就返回全部「含数值」的列 */
function numericColumns(matrix: Matrix, wanted: string[]): NumericColumn[] {
  const picked: NumericColumn[] = []
  const indices =
    wanted.length > 0
      ? wanted
          .map((name) => matrix.headers.findIndex((header) => header.includes(name) || name.includes(header)))
          .filter((index) => index >= 0)
      : matrix.headers.map((_, index) => index)

  for (const index of indices) {
    const values: number[] = []
    for (const row of matrix.rows) {
      const value = cellNumber(row[index])
      if (value !== null) values.push(value)
    }
    if (values.length > 0) picked.push({ label: matrix.headers[index] ?? '', values })
  }
  return picked
}

function toTable(name: string, matrix: Matrix): DataTable {
  const columns: DataColumn[] = matrix.headers.map((label, index) => ({
    key: `c${index + 1}`,
    label
  }))
  return {
    id: newId('tbl'),
    name,
    columns,
    rows: matrix.rows.map((row) => {
      const record: Record<string, string> = {}
      columns.forEach((column, index) => {
        record[column.key] = row[index] ?? ''
      })
      return record
    })
  }
}

/** 新列里的数字：大数小数用科学计数法，其余保留 8 位有效数字，避免一长串 0 */
function formatCell(value: number): string {
  if (value === 0) return '0'
  const abs = Math.abs(value)
  if (abs >= 1e5 || abs < 1e-3) return value.toExponential(4)
  return String(Number(value.toPrecision(6)))
}

function sectionLines(): Map<SectionType, string[]> {
  return new Map<SectionType, string[]>()
}

function pushLines(target: Map<SectionType, string[]>, section: SectionType, lines: string[]): void {
  const clean = lines.map((line) => line.trim()).filter(Boolean)
  if (clean.length === 0) return
  const bucket = target.get(section) ?? []
  bucket.push(...clean)
  target.set(section, bucket)
}

/** 带段落编号的结果：直接按模板里的第 N 段攒着，落位时不做任何猜测 */
function pushAt(target: Map<number, string[]>, index: number, lines: string[]): void {
  const clean = lines.map((line) => line.trim()).filter(Boolean)
  if (clean.length === 0) return
  const bucket = target.get(index) ?? []
  bucket.push(...clean)
  target.set(index, bucket)
}

function stepSection(step: AgentStep): SectionType {
  return step.section ?? defaultStepSection(step.kind)
}

/**
 * 带变量求值。
 *
 * 变量名之间没有「只差大小写」的冲突时，按不区分大小写算（模型写 X / x 都认）；
 * 一旦出现 K 和 k 这种真正冲突（线圈常数 vs 拟合斜率），就必须区分，
 * 否则会拿 5.5e-4 当 66.5 用，算出来的结果看着像模像样却是错的。
 */
function evalWithVariables(expression: string, variables: Record<string, number>): number {
  const keys = Object.keys(variables)
  const distinct = new Set(keys.map((key) => key.toLowerCase()))
  const collision = distinct.size !== keys.length
  return evaluateExpression(expression, { variables, caseSensitive: collision })
}

const POWER_TEXT: Record<string, string> = {  '0': '⁰',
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

/** 报告正文里的数值：5 位有效数字，大数小数写成 10 的幂，符合实验报告写法 */
function formatMeasure(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const abs = Math.abs(value)
  if (abs >= 1e5 || abs < 1e-3) {
    const [mantissa, exponent] = value.toExponential(4).split('e')
    const power = String(Number(exponent))
      .split('')
      .map((char) => POWER_TEXT[char] ?? char)
      .join('')
    return `${mantissa} × 10${power}`
  }
  return String(Number(value.toPrecision(5)))
}

/* --------------------------------- 单步执行 -------------------------------- */

interface StepContext {
  matrices: Map<string, Matrix>
  /** 最近一个 data 步骤：模型忘了写 need 时兜底 */
  fallback: Matrix | null
  tables: DataTable[]
  lines: Map<SectionType, string[]>
  /** 按模板段落编号攒的结果：编号来自模型，落位不猜 */
  byIndex: Map<number, string[]>
  /** 每步算出来的可复用数值：fit 的斜率截距、stats 的均值、calc 的结果 */
  values: Map<string, Record<string, number>>
  /** 待画的图：作图要等报告建好才能落盘插图，先攒着 */
  plots: PlotRequest[]
}

interface PlotRequest {
  section: SectionType
  /** 计划里指定的模板段落下标（有就按它落位） */
  index?: number
  title: string
  xLabel: string
  yLabel: string
  withFit: boolean
  points: PlotPoint[]
}

/** 引用解析结果：数值 + 一句人话（写进报告时说明这个数从哪来） */
interface RefHit {
  value: number
  label: string
}

const SUPERSCRIPT: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
  '⁺': '+'
}

/** 「5.5×10⁻⁴」这类写法转成能 parse 的数字；转不了返回 null */
export function looseNumber(raw: string): number | null {
  const text = raw
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]/g, (char) => SUPERSCRIPT[char] ?? char)
    .replace(/[×xX]\s*10\s*\^?/g, 'e')
    .replace(/[，,\s]/g, '')
    .replace(/[−–—]/g, '-')
  if (!/^-?\d+(?:\.\d+)?(?:e-?\d+)?$/i.test(text)) return null
  const value = Number.parseFloat(text)
  return Number.isFinite(value) ? value : null
}

/**
 * 解析 calc 的引用：
 *   fit:s3.slope / s3.slope / stats:s2.mean / calc:s5.value / const:元电荷 / 5.5e-4
 * 找不到就返回 null，由调用方报错，避免静默算错。
 */
function resolveRef(spec: string, context: StepContext): RefHit | null {
  const raw = spec.trim()
  if (!raw) return null

  if (/^const:/i.test(raw)) {
    const query = raw.slice(6).trim()
    const hit = searchConstants(query, LIB_CONSTANTS)[0]
    if (!hit) return null
    return { value: hit.item.value, label: tx(hit.item.name) }
  }

  const literal = looseNumber(raw)
  if (literal !== null) return { value: literal, label: raw }

  const match = raw.match(/^(?:fit|stats|calc|step)?:?\s*([A-Za-z][\w-]*)\.([A-Za-z]\w*)$/)
  if (!match) return null
  const [, stepId, key] = match
  const bucket = context.values.get(stepId)
  if (!bucket) return null
  // 斜率截距兼容几种叫法：a/b、k/b、slope/intercept
  const alias: Record<string, string[]> = {
    slope: ['slope', 'a', 'k'],
    intercept: ['intercept', 'b', 'b0'],
    value: ['value']
  }
  const candidates = [key, ...(alias[key] ?? [])]
  for (const name of candidates) {
    const value = bucket[name]
    if (typeof value === 'number' && Number.isFinite(value)) {
      const label =
        key === 'slope'
          ? tx('{v1} 的斜率', { v1: stepId })
          : key === 'intercept'
            ? tx('{v1} 的截距', { v1: stepId })
            : tx('{v1}.{v2}', { v1: stepId, v2: key })
      return { value, label }
    }
  }
  return null
}

function resolveMatrix(step: AgentStep, context: StepContext): Matrix | null {
  for (const dep of step.need) {
    const found = context.matrices.get(dep)
    if (found) return found
  }
  return context.fallback
}

function runStep(step: AgentStep, context: StepContext): string {
  const params = step.params ?? {}
  const section = stepSection(step)
  /**
   * 这一步的结果往哪儿写：
   * 计划里给了段落编号就按编号写（模板段落名不可靠，编号才是硬坐标），
   * 没给才退回按类型找。
   */
  const emit = (lines: string[]): void => {
    if (step.index !== undefined) pushAt(context.byIndex, step.index, lines)
    else pushLines(context.lines, section, lines)
  }

  switch (step.kind) {
    case 'data': {
      const csv = asText(params.csv)
      const matrix = csv ? splitCsv(csv) : null
      if (!matrix) throw new Error(tx('模型没给出可解析的数据表'))
      const name = asText(params.name) || tx('原始数据')
      matrix.table = toTable(name, matrix)
      context.matrices.set(step.id, matrix)
      context.fallback = matrix
      context.tables.push(matrix.table)
      // 概览文字等全部步骤跑完再写：derive 会加列，这里写会少一列
      return tx('录入 {v1} 行 × {v2} 列', { v1: matrix.rows.length, v2: matrix.headers.length })
    }

    case 'derive': {
      const matrix = resolveMatrix(step, context)
      if (!matrix) throw new Error(tx('这一步缺上游数据'))
      const expression = asText(params.expr)
      if (!expression) throw new Error(tx('没给出计算公式'))
      const varsRaw =
        params.vars && typeof params.vars === 'object'
          ? (params.vars as Record<string, unknown>)
          : {}

      // 变量名 → 列下标；列名允许只写一部分（模型常把单位省掉）
      const bindings: Array<{ name: string; index: number }> = []
      const missing: string[] = []
      for (const [name, column] of Object.entries(varsRaw)) {
        const wanted = asText(column)
        if (!wanted) continue
        let index = matrix.headers.findIndex((header) => header === wanted)
        if (index < 0) index = matrix.headers.findIndex((header) => header.includes(wanted) || wanted.includes(header))
        if (index >= 0) bindings.push({ name, index })
        else missing.push(wanted)
      }
      // 引用了不存在的列：直接报清楚，不要拿第一列硬算出一串看着合理的错数
      if (missing.length > 0) {
        throw new Error(
          tx('数据里没有列「{v1}」（现有列：{v2}）', {
            v1: missing.join(tx('、')),
            v2: matrix.headers.join(tx('、'))
          })
        )
      }
      // 没写 vars 时按约定：表达式里的变量都取第一列数值
      if (bindings.length === 0) bindings.push({ name: 'x', index: 0 })

      const header = asText(params.name) || expression
      const values: string[] = []
      let valid = 0
      for (const row of matrix.rows) {
        const variables: Record<string, number> = {}
        let ok = true
        for (const binding of bindings) {
          const value = cellNumber(row[binding.index])
          if (value === null) {
            ok = false
            break
          }
          variables[binding.name] = value
        }
        if (!ok) {
          values.push('')
          continue
        }
        try {
          const computed = evalWithVariables(expression, variables)
          if (!Number.isFinite(computed)) {
            values.push('')
            continue
          }
          values.push(formatCell(computed))
          valid += 1
        } catch {
          values.push('')
        }
      }

      matrix.headers.push(header)
      const columnIndex = matrix.headers.length - 1
      matrix.rows.forEach((row, index) => {
        row[columnIndex] = values[index] ?? ''
      })
      if (matrix.table) {
        const key = `c${matrix.table.columns.length + 1}`
        matrix.table.columns.push({ key, label: header })
        matrix.table.rows.forEach((row, index) => {
          row[key] = values[index] ?? ''
        })
      }
      if (valid === 0) throw new Error(tx('公式一行都没算出来，检查列名和写法'))
      return tx('新增「{v1}」列，{v2}/{v3} 行有值', {
        v1: header,
        v2: valid,
        v3: matrix.rows.length
      })
    }

    case 'stats': {
      const matrix = resolveMatrix(step, context)
      if (!matrix) throw new Error(tx('这一步缺上游数据'))
      const wanted = Array.isArray(params.columns)
        ? (params.columns as unknown[]).map(asText).filter(Boolean)
        : [asText(params.column), asText(params.columns), asText(params.target), asText(params.name)].filter(
            (value) => typeof value === 'string' && value.trim() !== ''
          )
      let columns = numericColumns(matrix, wanted)
      // 模型写的列名对不上时不要整步丢掉，退回统计全部数值列
      if (columns.length === 0 && wanted.length > 0) columns = numericColumns(matrix, [])
      if (columns.length === 0) throw new Error(tx('数据里没有可计算的数值列'))
      const out: string[] = []
      for (const column of columns) {
        const stats = computeStats(column.values)
        out.push(
          tx('{v1}：平均值 {v2}，标准差 {v3}，中位数 {v4}，n = {v5}', {
            v1: column.label,
            v2: formatNumber(stats.mean),
            v3: formatNumber(stats.sd),
            v4: formatNumber(stats.median),
            v5: stats.n
          })
        )
        // 第一列登记进数值池，供 calc 引用（stats:sX.mean / .sd / .n）
        if (!context.values.has(step.id)) {
          context.values.set(step.id, {
            mean: stats.mean,
            sd: stats.sd,
            sem: stats.sem,
            median: stats.median,
            n: stats.n
          })
        }
      }
      emit(out)
      return tx('统计 {v1} 列', { v1: columns.length })
    }

    case 'sigfig': {
      const target = asNumber(params.target) ?? 3
      const kind = asText(params.kind) === 'dec' ? 'dp' : 'sf'
      const explicit = asText(params.text)
      const matrix = explicit ? null : resolveMatrix(step, context)
      // 优先审模型指定的文字，否则把整张数据表拼起来审
      const source =
        explicit || (matrix ? matrix.rows.map((row) => row.join(' ')).join('\n') : '')
      if (!source.trim()) throw new Error(tx('没有可审查的数值'))
      const report = auditText(source, {
        targetKind: kind,
        target: Math.max(1, Math.min(12, Math.round(target))),
        mode: 'half-even',
        style: 'auto'
      })
      emit(report.text.split('\n'))
      return tx('审查 {v1} 个数值，{v2} 个需修约', {
        v1: report.total,
        v2: report.needsRound
      })
    }

    case 'outlier': {
      const matrix = resolveMatrix(step, context)
      if (!matrix) throw new Error(tx('这一步缺上游数据'))
      const wanted = [asText(params.column)].filter(Boolean)
      const columns = numericColumns(matrix, wanted)
      if (columns.length === 0) throw new Error(tx('数据里没有可检验的数值列'))
      const out: string[] = []
      for (const column of columns.slice(0, 4)) {
        const report = detectOutliers(
          column.values.map((value, index) => ({ value, label: `${column.label} #${index + 1}` })),
          DEFAULT_OUTLIER_OPTIONS
        )
        if (columns.length > 1) out.push(tx('【{v1}】', { v1: column.label }))
        out.push(...report.text.split('\n'))
      }
      emit(out)
      return tx('检验 {v1} 列', { v1: Math.min(columns.length, 4) })
    }

    case 'fit': {
      const matrix = resolveMatrix(step, context)
      if (!matrix) throw new Error(tx('这一步缺上游数据'))
      const xName = asText(params.x)
      const yName = asText(params.y)
      const [xColumn, yColumn] = numericColumns(matrix, [xName, yName])
      if (!xColumn || !yColumn) throw new Error(tx('没有找到拟合用的两列数值'))
      const length = Math.min(xColumn.values.length, yColumn.values.length)
      const points = Array.from({ length }, (_, index) => ({
        x: xColumn.values[index],
        y: yColumn.values[index]
      }))
      const model = asText(params.model) === 'poly' ? 'poly' : 'linear'
      const outcome = fitPoints(points, model, {
        degree: Math.max(2, Math.min(6, Math.round(asNumber(params.degree) ?? 2)))
      })
      if (!outcome.ok) {
        throw new Error(
          tx('{v1}（数据列：{v2}–{v3}）', {
            v1: outcome.error,
            v2: xColumn.label,
            v3: yColumn.label
          })
        )
      }
      const fit = outcome.result
      context.values.set(step.id, {
        ...Object.fromEntries(fit.params.map((param) => [param.name, param.value])),
        slope: fit.params[0]?.value ?? Number.NaN,
        intercept: fit.params[1]?.value ?? Number.NaN,
        r2: fit.r2,
        r: fit.r,
        n: fit.n
      })
      emit(fitReportText(outcome.result).split('\n'))
      return tx('拟合 {v1}–{v2}，{v3} 个点', {
        v1: xColumn.label,
        v2: yColumn.label,
        v3: points.length
      })
    }

    case 'constant': {
      const query = asText(params.name) || asText(params.query)
      if (!query) throw new Error(tx('没给出要查的常量'))
      const element = findElement(query)
      if (element) {
        emit([
          tx('{v1}（{v2}，Z = {v3}）：相对原子质量 {v4}', {
            v1: isZh() ? element.nameZh || element.nameEn : element.nameEn,
            v2: element.symbol,
            v3: element.z,
            v4: formatValueNumber(element.weight).display
          })
        ])
        return tx('查到 {v1}', { v1: element.symbol })
      }
      const hit = searchConstants(query, LIB_CONSTANTS)[0]
      if (!hit) throw new Error(tx('常量库里没有「{v1}」', { v1: query }))
      const item = hit.item
      const uncertainty = formatUncertainty(item.uncertainty)
      context.values.set(step.id, { value: item.value })
      emit([
        tx('{v1}{v2} = {v3}{v4}{v5}', {
          v1: tx(item.name),
          v2: item.symbol ? ` ${item.symbol}` : '',
          v3: formatValueNumber(item.value).display,
          v4: item.unit ? ` ${item.unit}` : '',
          v5: uncertainty ? tx('（标准不确定度 {v1}）', { v1: uncertainty }) : ''
        })
      ])
      return tx('查到 {v1}', { v1: item.name })
    }

    case 'calc': {
      const expression = asText(params.expr)
      if (!expression) throw new Error(tx('没给出计算公式'))
      const varsRaw =
        params.vars && typeof params.vars === 'object'
          ? (params.vars as Record<string, unknown>)
          : {}
      const variables: Record<string, number> = {}
      const missing: string[] = []
      for (const [name, spec] of Object.entries(varsRaw)) {
        const ref = asText(spec)
        if (!ref) continue
        const hit = resolveRef(ref, context)
        if (!hit) {
          missing.push(ref)
          continue
        }
        variables[name] = hit.value
      }
      // 引用错一个就整步失败：宁可少一行结论，也不要拿 0 当斜率算出个假常量
      if (missing.length > 0) {
        throw new Error(tx('引用取不到值：{v1}', { v1: missing.join(tx('、')) }))
      }
      let computed = 0
      try {
        computed = evalWithVariables(expression, variables)
      } catch {
        throw new Error(tx('公式写法有问题：{v1}', { v1: expression }))
      }
      if (!Number.isFinite(computed)) throw new Error(tx('公式算不出数值'))

      const name = asText(params.name) || expression
      const unit = asText(params.unit)
      const shown = `${formatMeasure(computed)}${unit ? ` ${unit}` : ''}`
      context.values.set(step.id, { value: computed })

      // 有参考值就顺带给出相对偏差，报告里直接可以写「与公认值相符」
      const refRaw = asText(params.ref)
      const refHit = refRaw ? resolveRef(refRaw, context) : null
      if (refHit && refHit.value !== 0) {
        const deviation = ((computed - refHit.value) / refHit.value) * 100
        const off = Math.abs(deviation)
        emit([
          tx('{v1} = {v2}；公认值 {v3}{v4}，相对偏差 {v5}%', {
            v1: name,
            v2: shown,
            v3: formatMeasure(refHit.value),
            v4: unit ? ` ${unit}` : '',
            v5: off.toFixed(off < 1 ? 2 : 1)
          })
        ])
        // 偏差大得离谱基本不是数据问题，而是公式漏了仪器常数或没换单位：
        // 与其让用户看到一串「像模像样」的错数，不如直接在报告里标出来
        if (off > 20) {
          emit([
            tx(
              '⚠ {v1} 与公认值相差 {v2}%，请核对公式是否漏了仪器常数（如线圈常数 K、束半径 r）或单位换算。',
              { v1: name, v2: off.toFixed(0) }
            )
          ])
        }
        return tx('{v1} = {v2}（偏差 {v3}%）', {
          v1: name,
          v2: shown,
          v3: Math.abs(deviation).toFixed(1)
        })
      }
      emit([tx('{v1} = {v2}', { v1: name, v2: shown })])
      return tx('{v1} = {v2}', { v1: name, v2: shown })
    }

    case 'plot': {
      const matrix = resolveMatrix(step, context)
      if (!matrix) throw new Error(tx('这一步缺上游数据'))
      const xName = asText(params.x)
      const yName = asText(params.y)
      const [xColumn, yColumn] = numericColumns(matrix, [xName, yName])
      if (!xColumn || !yColumn) throw new Error(tx('没有找到作图用的两列数值'))
      const length = Math.min(xColumn.values.length, yColumn.values.length)
      const points: PlotPoint[] = Array.from({ length }, (_, index) => ({
        x: xColumn.values[index],
        y: yColumn.values[index]
      }))
      if (points.length < 2) throw new Error(tx('可作图的点太少'))
      const yLabel = asText(params.ylabel) || yColumn.label
      const xLabel = asText(params.xlabel) || xColumn.label
      context.plots.push({
        section,
        ...(step.index === undefined ? {} : { index: step.index }),
        title: asText(params.title) || tx('{v1} 与 {v2} 的关系', { v1: yLabel, v2: xLabel }),
        xLabel,
        yLabel,
        withFit: params.fit !== false && (asText(params.fit) === 'linear' || params.fit === true),
        points
      })
      return tx('准备作图 {v1} 个点', { v1: points.length })
    }

    default:
      throw new Error(tx('不认识的步骤类型'))
  }
}

/* -------------------------------- 填进报告 -------------------------------- */

const SECTION_TITLE: Record<SectionType, string> = {
  purpose: '实验目的',
  principle: '实验原理',
  apparatus: '实验器材',
  procedure: '实验步骤',
  data: '实验数据',
  analysis: '数据处理与分析',
  conclusion: '结论',
  custom: '补充'
}

/** 按标题精确落位：模板里有多个 custom 段落时靠它区分 */
function appendToTitledSection(report: Report, title: string, lines: string[]): boolean {
  const wanted = title.trim()
  if (!wanted) return false
  const target =
    report.sections.find((section) => section.title.trim() === wanted) ??
    report.sections.find(
      (section) => section.title.includes(wanted) || wanted.includes(section.title.trim())
    )
  if (!target) return false
  appendBlock(target, lines.join('\n'))
  return true
}

/** 比对用：去掉空白与标点，只留字（同一句话换个标点也算同一句） */
function looseForCompare(value: string): string {
  return value
    .replace(/[\s\u3000，。；：、,.;:!?！？（）()「」『』【】"“”'’]/g, '')
    .toLowerCase()
}

/**
 * 往段落追加一段文字，逐行去重。
 *
 * 模型偶尔会把题目连着答案一起复述一遍，整段追加就会看到两份题目；
 * 已经在段落里的行直接丢掉，只把新内容接在后面。
 */
function appendBlock(section: { content: string }, block: string): void {
  const existing = looseForCompare(section.content)
  const lines = block
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !existing.includes(looseForCompare(line)))
  if (lines.length === 0) return
  const next = lines.join('\n')
  section.content = section.content.trim() ? `${section.content.trim()}\n\n${next}` : next
}

function appendToIndexedSection(report: Report, index: number, lines: string[]): boolean {
  const target = report.sections[index]
  if (!target) return false
  const block = lines.join('\n').trim()
  if (!block) return true
  appendBlock(target, block)
  return true
}

const EQUIP_TITLE = /仪器|器材|设备|装置|用具/
const EQUIP_WORDS = [
  '实验台',
  '仪器',
  '器材',
  '设备',
  '装置',
  '水平仪',
  '卷尺',
  '秒表',
  '天平',
  '示波器',
  '电源',
  '支架',
  '导轨',
  '滑块',
  '游标卡尺',
  '千分尺',
  '计时',
  '温度计',
  '电流表',
  '电压表',
  '电阻箱',
  '光具座',
  '砝码'
]

/**
 * 这段字看着像不像「仪器清单」。
 *
 * 纯启发式，判错也不会丢内容（只是换个段落写），所以宁可宽松一点：
 * 短、含两个以上器材名、用顿号逗号分隔，就认它是清单。
 */
function looksLikeEquipmentList(text: string): boolean {
  const head = text.trim()
  if (!head || head.length > 220) return false
  const hits = EQUIP_WORDS.filter((word) => head.includes(word)).length
  return hits >= 2 && /[、；;，]/.test(head)
}

/**
 * 把一段正文写进报告。
 *
 * 顺序：段落编号 → 标题 → 类型 → 兜底新建。中间还有一道防呆：
 * 明明是仪器清单，却被指到了没有「仪器/设备」字样的段落（典型是「预习内容」），
 * 而模板里另有一段专门讲仪器——那就写回那一段去，别让它串栏。
 */
function appendToSection(
  report: Report,
  type: SectionType,
  lines: string[],
  options: { index?: number; title?: string; stepResult?: boolean } = {}
): void {
  if (lines.length === 0) return
  const block = lines.join('\n')
  if (!block.trim()) return

  const byIndex = options.index !== undefined ? report.sections[options.index] : undefined

  /*
   * 计算结果是数字，不是「问题讨论」。
   * 模型有时把 calc/stats 的 index 指到最后的思考题段落，报告读起来就变成
   * 「（3）答：…；平均浓度 = 0.08941」。指到思考题/讨论题的结果一律挪到数据段落。
   */
  if (options.stepResult && byIndex && /思考题|讨论题|问答题/.test(byIndex.title)) {
    const home =
      report.sections.find((section) => /数据|记录|处理/.test(section.title)) ??
      report.sections.find((section) => section.type === 'data' || section.type === 'analysis')
    if (home && home.id !== byIndex.id) {
      appendBlock(home, block)
      return
    }
  }

  // 先做防呆，再落位：编号对上了也别把仪器清单写进「预习内容」
  const equipped = report.sections.find((section) => EQUIP_TITLE.test(section.title))
  if (
    byIndex &&
    equipped &&
    equipped.id !== byIndex.id &&
    !EQUIP_TITLE.test(byIndex.title) &&
    looksLikeEquipmentList(block)
  ) {
    appendBlock(equipped, block)
    return
  }

  if (byIndex) {
    appendToIndexedSection(report, options.index as number, lines)
    return
  }
  if (options.title && appendToTitledSection(report, options.title, lines)) return

  const target =
    report.sections.find((section) => section.type === type) ??
    // 模板里没有这个段落就退到「数据处理与分析」，再没有就新建一段
    report.sections.find((section) => section.type === 'analysis')

  if (target) {
    appendBlock(target, block)
    return
  }
  report.sections.push({
    id: newId('sec'),
    type,
    title: tx(SECTION_TITLE[type]),
    content: block
  })
}

/**
 * 跑完整份计划：算 → 建报告 → 填 → 存。
 * 返回新报告 id，界面上直接打开它。
 */
export async function runReportPlan(
  plan: ReportPlan,
  hooks: RunHooks = {},
  presets?: DraftPresets
): Promise<RunOutcome> {
  const ordered = sortSteps(plan.steps)
  const logs: string[] = []
  const log = (line: string): void => {
    logs.push(line)
    hooks.onLog?.(line)
  }

  const context: StepContext = {
    matrices: new Map(),
    fallback: null,
    tables: [],
    lines: sectionLines(),
    byIndex: new Map(),
    values: new Map(),
    plots: []
  }

  let failed = 0
  ordered.forEach((step, index) => {
    hooks.onStep?.(index, ordered.length, step.title)
    try {
      const summary = runStep(step, context)
      log(`${index + 1}/${ordered.length} ${step.title} — ${summary}`)
    } catch (error) {
      failed += 1
      const reason = error instanceof Error ? error.message : String(error)
      log(`${index + 1}/${ordered.length} ${step.title} — ${tx('跳过：{v1}', { v1: reason })}`)
      pushLines(context.lines, stepSection(step), [tx('（{v1}这一步未能完成：{v2}）', {
        v1: step.title,
        v2: reason
      })])
    }
  })

  // 模型写的文字：目的 / 原理 / 步骤 / 结论，按段落落位
  // 模型写的文字统一在报告建好之后落位（见下面），这样能按标题定位 custom 段落

  const report = await window.api.report.create({
    templateId: plan.templateId,
    title: plan.title
  })

  /*
   * 先把手上的东西抄进去：用户拿「写了一半的报告」要求补全时，
   * 图上已经有的正文与表格数据必须先落进对应段落/数据表，
   * 后面模型补的只是空缺部分——顺序反过来就会被覆盖或错位。
   */
  let carried = 0
  /** 已经照抄了原文的段落：模型再原样写一遍就是重复，跳过（但补答案要放进来） */
  const prefilled = new Set<string>()
  /** 只有题目、没有答案的段落：模型给的答案必须追加进去 */
  const awaitingAnswer = new Set<string>()
  for (const preset of presets?.sections ?? []) {
    const target = report.sections.find((section) => section.title.trim() === preset.title.trim())
    if (!target || target.content.trim()) continue
    target.content = preset.content
    prefilled.add(target.id)
    if (preset.needsAnswer) awaitingAnswer.add(target.id)
    carried += 1
  }
  if (carried > 0) {
    log(tx('已抄录图上已有的 {v1} 段正文', { v1: carried }))
  }
  if (awaitingAnswer.size > 0) {
    log(tx('有 {v1} 段只有题目没有答案，正在补写答案', { v1: awaitingAnswer.size }))
  }

  // 图上的表格数据同样先抄进模板里的同名表（列数对不上的行直接丢，免得串列）
  let carriedRows = 0
  for (const preset of presets?.tables ?? []) {
    const table = report.tables.find((item) => item.name.trim() === preset.name.trim())
    if (!table) continue
    const rows = preset.rows.filter((row) => row.length === table.columns.length)
    if (rows.length === 0) continue
    table.rows = rows.map((row) =>
      Object.fromEntries(table.columns.map((column, index) => [column.key, row[index] ?? '']))
    )
    carriedRows += rows.length
  }
  if (carriedRows > 0) {
    log(tx('已抄录图上已有的 {v1} 行表格数据', { v1: carriedRows }))
  }

  // 数据表：模板里已有同名表就填它；否则占用模板里的空表（避免留一张空表），
  // 空表也用完了才追加新的
  const resolved: DataTable[] = []
  /** 「表 1 NaOH 溶液标定」和「表1 NaOH溶液标定」是同一张：名字去空格后再比 */
  const normName = (value: string): string => value.replace(/[\s\u3000]+/g, '').toLowerCase()
  /** 前两列的数据指纹：名字对不上时靠它认人（模型很爱自己起名） */
  const rowSignature = (table: DataTable): string =>
    table.rows
      .map((row) =>
        table.columns
          .slice(0, 2)
          .map((column) => String(row[column.key] ?? '').trim())
          .join('|')
      )
      .join(';')
  const findSameTable = (name: string, incoming: DataTable): DataTable | undefined => {
    const wanted = normName(name)
    const byName = wanted
      ? report.tables.find((item) => {
          const existing = normName(item.name)
          if (existing === wanted) return true
          // 长短差太多的不要硬配（「表 1」和「表 1 与表 2」）
          if (existing.length < 4 || wanted.length < 4) return false
          return existing.includes(wanted) || wanted.includes(existing)
        })
      : undefined
    if (byName) return byName

    const signature = rowSignature(incoming)
    if (!signature || signature.startsWith('|') || signature.length < 4) return undefined
    return report.tables.find(
      (item) =>
        item.rows.length === incoming.rows.length &&
        item.columns.length >= 2 &&
        incoming.columns.length >= 2 &&
        rowSignature(item) === signature
    )
  }
  const blankTables = report.tables.filter((table) =>
    table.rows.every((row) => Object.values(row).every((cell) => !String(cell).trim()))
  )
  const hasContent = (table: DataTable): boolean =>
    table.rows.some((row) => Object.values(row).some((cell) => String(cell).trim() !== ''))

  for (const table of context.tables) {
    const sameName = findSameTable(table.name, table)
    let target = sameName ?? null
    if (target) {
      // 同名表可能同时在「空表」候选里，先摘掉，免得多张计算结果抢同一张表
      const index = blankTables.indexOf(target)
      if (index >= 0) blankTables.splice(index, 1)
    } else {
      target = blankTables.shift() ?? null
    }
    if (!target) {
      report.tables.push(table)
      resolved.push(table)
      continue
    }
    if (hasContent(target)) {
      /*
       * 这张表里已经有从图上抄下来的原始数据了：
       * 不能整张覆盖（会把原文冲掉），只把计算出来的新列接在后面。
       * 不这么做，报告里就会出现两张几乎一样的表。
       */
      if (!resolved.includes(target)) {
        const extra = table.columns.slice(target.columns.length)
        if (extra.length > 0) {
          target.columns = [...target.columns, ...extra]
          target.rows = target.rows.map((row, rowIndex) => {
            const added: Record<string, string> = {}
            extra.forEach((column) => {
              added[column.key] = table.rows[rowIndex]?.[column.key] ?? ''
            })
            return { ...row, ...added }
          })
        }
        resolved.push(target)
      }
      continue
    }
    target.columns = table.columns
    target.rows = table.rows
    resolved.push(target)
  }

  // 计划跑完后清掉仍为空的表：模板里带的空表如果没被填上，就不要再留给用户
  // （「不确定度计算 0 行 1 列」那种空壳，用户明确说不要）
  report.tables = report.tables.filter((table) =>
    table.rows.some((row) => Object.values(row).some((cell) => String(cell).trim() !== ''))
  )

  // 数据概览：放在所有步骤之后，列名与列数都是最终状态
  for (const table of resolved) {
    // 卷面上本来就写了表名（「表 1 NaOH 标准溶液的测试数据」）：再补一句就是重复
    const named = report.sections.some((section) =>
      looseForCompare(section.content).includes(looseForCompare(table.name))
    )
    if (named) continue
    pushLines(context.lines, 'data', [
      tx('{v1}　共 {v2} 行、{v3} 列，详见下表。', {
        v1: table.name,
        v2: table.rows.length,
        v3: table.columns.length
      })
    ])
  }

  // 顺序：模型写的方法描述在前，本地算出的结果在后——读起来是「怎么做的 → 得到什么」
  let rewritten = 0
  for (const item of plan.texts) {
    const text = stripPlaceholders(item.text)
    if (!text) continue
    const at = item.index === undefined ? undefined : report.sections[item.index]
    /*
     * 这一段刚才是从图上照抄的。
     *
     * 以前是一律丢弃——结果「只有题目、没人作答」的思考题段落永远等不到答案。
     * 现在分两种：模型又把原文/题目复述一遍（已包含在原文里）就丢掉；
     * 写的是一段新话（典型就是答案）照常追加。
     */
    if (at && prefilled.has(at.id)) {
      const existing = looseForCompare(at.content)
      const incoming = looseForCompare(text)
      if (!incoming || existing.includes(incoming)) {
        rewritten += 1
        continue
      }
    }
    appendToSection(report as Report, item.section, [text], {
      index: item.index,
      title: item.title
    })
  }
  if (rewritten > 0) {
    log(tx('已抄录 {v1} 段原文，跳过模型的重写', { v1: rewritten }))
  }

  // 计算步骤的结果：有段落编号的按编号落位，其余按类型（标记成 stepResult，指到思考题会被挪走）
  for (const [index, lines] of context.byIndex) {
    appendToSection(report as Report, 'analysis', lines, { index, stepResult: true })
  }
  for (const [type, lines] of context.lines) {
    appendToSection(report as Report, type, lines, { stepResult: true })
  }

  // 图：等报告建好再画，落成 PNG 附件后以 ![](…) 插进正文
  let figures = 0
  for (const plot of context.plots) {
    try {
      const fit = plot.withFit ? fitPoints(plot.points, 'linear') : null
      const caption: string[] = []
      let fitLayer: { evaluate: (x: number) => number; domain: [number, number] } | null = null
      if (fit?.ok) {
        fitLayer = { evaluate: fit.result.evaluate, domain: fit.result.domain }
        const lines = fitReportText(fit.result).split('\n')
        // 图注只放公式和 R²，参数细节交给正文段落
        caption.push(...lines.slice(1, 3).filter(Boolean))
      }
      const svg = buildPlotSvg({
        title: plot.title,
        xLabel: plot.xLabel,
        yLabel: plot.yLabel,
        series: { points: plot.points, connect: false, markers: true },
        fit: fitLayer,
        grid: true,
        caption,
        palette: PLOT_PALETTES.light
      })
      const base64 = await svgToPngBase64(svg, 2)
      const asset = await window.api.attachment.save({
        reportId: report.id,
        base64,
        mimeType: 'image/png',
        name: `${plot.title}.png`
      })
      figures += 1
      appendToSection(
        report as Report,
        plot.section,
        [`![](${asset.url})`, tx('图 {v1}　{v2}', { v1: figures, v2: plot.title })],
        { index: plot.index }
      )
      log(tx('图 {v1}「{v2}」已插入（{v3} 个点）', {
        v1: figures,
        v2: plot.title,
        v3: plot.points.length
      }))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      log(tx('作图「{v1}」失败：{v2}', { v1: plot.title, v2: reason }))
    }
  }

  /*
   * 最后再扫一遍占位符。
   *
   * 「（空白）」「（未作答）」「□」是读图时的信号，不该出现在成稿里；
   * 模型偶尔也会把材料里的标记原样抄进来，这里统一清掉。
   */
  let cleared = 0
  for (const section of report.sections) {
    const next = stripPlaceholders(section.content)
    if (next !== section.content) {
      section.content = next
      cleared += 1
    }
  }
  for (const table of report.tables) {
    for (const row of table.rows) {
      for (const key of Object.keys(row)) {
        // 单元格只清「空白/未作答」这类空值写法；1、2、3 这种纯数字是数据，不能删
        const next = stripPlaceholderCell(row[key] ?? '')
        if (next !== (row[key] ?? '')) row[key] = next
      }
    }
  }
  if (cleared > 0) {
    log(tx('清掉 {v1} 处「空白 / 未作答」占位符', { v1: cleared }))
  }

  const hasData = report.tables.some((table) => table.rows.length > 0)
  /*
   * 生成完不等于定稿：挂上「待审核」，等用户自己看过一遍。
   * 审核通过之后才回到 completed 并允许导出，退回则带一句修改意见重新改；
   * 待审期间一律按草稿算，列表里显示的是「待审核」。
   */
  report.review = { state: 'pending', at: new Date().toISOString() }
  report.status = 'draft'
  if (failed === 0 && !hasData) {
    log(tx('这份报告还没有数据表，数据部分可能需要你补一下'))
  }

  const saved = await window.api.report.save(report)
  log(
    tx('报告已生成：{v1}（{v2} 个段落、{v3} 张表、{v4} 张图）', {
      v1: saved.title,
      v2: saved.sections.filter((section) => section.content.trim()).length,
      v3: saved.tables.length,
      v4: figures
    })
  )
  log(tx('等待人工审核：看过没问题点「通过审核」才会定稿'))
  return { reportId: saved.id, report: saved, logs }
}
