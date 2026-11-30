/**
 * 数据记录库（全局数据池）的纯函数工具层。
 *
 * 这里刻意不放任何 node / electron 依赖：
 * 主进程（CSV 导入导出、落盘校验）与渲染进程（表格编辑、统计、粘贴解析）
 * 共用同一套逻辑，避免「界面算出来」和「导出算出来」不一致。
 */

import { t } from './i18nPhrases'
import type { DataColumn, PoolDataset, PoolRow, PoolSource } from './types'

/** 轻量 id：数据行/列这种高频小对象不需要加密强度，只要在一份数据集内唯一 */
export function newId(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

/** 计算器把结果「存入数据记录库」时，默认写到这张表 */
export const CALC_DATASET_NAME = '计算记录'

/** 计算器数据集的固定列 */
export function calculatorColumns(): DataColumn[] {
  return [
    { key: 'label', label: '名称' },
    { key: 'value', label: '数值' },
    { key: 'unit', label: '单位' }
  ]
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function createRow(cells: Record<string, string> = {}): PoolRow {
  return { id: newId('row'), cells: { ...cells } }
}

export function createDataset(input: {
  name: string
  note?: string
  columns?: DataColumn[]
  /** 既可传「纯单元格映射」，也可传已带 id 的行对象 */
  rows?: Array<Record<string, string> | PoolRow>
  source?: PoolSource
}): PoolDataset {
  const at = nowIso()
  return {
    id: newId('ds'),
    name: input.name.trim() || t('未命名数据集'),
    note: input.note ?? '',
    columns: (input.columns ?? []).map((column) => ({ ...column })),
    rows: (input.rows ?? []).map((row) =>
      row && typeof row === 'object' && 'cells' in row
        ? { id: (row as PoolRow).id || newId('row'), cells: { ...(row as PoolRow).cells } }
        : createRow(row as Record<string, string>)
    ),
    source: input.source ?? 'manual',
    createdAt: at,
    updatedAt: at
  }
}

/** 生成不与已有列冲突的 key */
export function nextColumnKey(columns: DataColumn[], start = 1): string {
  let index = start
  const used = new Set(columns.map((column) => column.key))
  while (used.has(`c${index}`)) index += 1
  return `c${index}`
}

/* ----------------------------- 数值解析与统计 ----------------------------- */

/**
 * 单元格转数字：容忍千分位逗号、全角空格、Unicode 减号与首尾空白。
 * 不合法时返回 null（而不是 0），避免把「无数据」当 0 算进平均值。
 */
export function parseNumberCell(raw: string | null | undefined): number | null {
  if (raw == null) return null
  const text = String(raw)
    .replace(/[\s\u00a0,]/g, '')
    .replace(/[−–—]/g, '-')
    .replace(/。$/, '')
  if (!text) return null
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

export interface ColumnStats {
  key: string
  label: string
  unit?: string
  /** 参与统计的有效数值个数 */
  n: number
  sum: number
  mean: number
  /** 样本标准差（n-1） */
  sd: number
  /** 平均值的标准误差 = sd / √n，即 A 类不确定度 */
  sem: number
  min: number
  max: number
  range: number
}

/** 单列统计；没有任何数值时返回 null，界面据此隐藏该列统计 */
export function columnStats(column: DataColumn, rows: PoolRow[]): ColumnStats | null {
  const values: number[] = []
  for (const row of rows) {
    const value = parseNumberCell(row.cells[column.key])
    if (value !== null) values.push(value)
  }
  if (values.length === 0) return null

  const n = values.length
  const sum = values.reduce((acc, value) => acc + value, 0)
  const mean = sum / n
  const variance =
    n > 1 ? values.reduce((acc, value) => acc + (value - mean) ** 2, 0) / (n - 1) : 0
  const sd = Math.sqrt(variance)
  const min = Math.min(...values)
  const max = Math.max(...values)

  return {
    key: column.key,
    label: column.label,
    unit: column.unit,
    n,
    sum,
    mean,
    sd,
    sem: n > 1 ? sd / Math.sqrt(n) : 0,
    min,
    max,
    range: max - min
  }
}

export function datasetStats(dataset: PoolDataset): ColumnStats[] {
  return dataset.columns
    .map((column) => columnStats(column, dataset.rows))
    .filter((stats): stats is ColumnStats => stats !== null)
}

/** 统计量展示：保留 6 位有效数字，去掉无意义的尾零 */
export function formatStat(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const abs = Math.abs(value)
  if (abs >= 1e6 || abs < 1e-4) return value.toExponential(4)
  const rounded = Number(value.toPrecision(6))
  return String(rounded)
}

/* --------------------------------- CSV --------------------------------- */

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** 导出 CSV：表头写成「标签(单位)」，可直接被 Excel 打开再导回 */
export function toCsv(dataset: PoolDataset): string {
  const header = dataset.columns.map((column) =>
    csvCell(column.unit ? `${column.label}(${column.unit})` : column.label)
  )
  const lines = [header.join(',')]
  for (const row of dataset.rows) {
    lines.push(dataset.columns.map((column) => csvCell(row.cells[column.key] ?? '')).join(','))
  }
  return lines.join('\r\n')
}

/** RFC4180 解析：支持引号包裹、引号转义、字段内换行 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const source = text.replace(/\r\n?/g, '\n')

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]

    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }

    if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  return rows.filter((line) => line.some((cell) => cell.trim() !== ''))
}

/**
 * 宽松解析：把「随手粘进来的一段文本」变成二维表。
 * 依次尝试 Tab（Excel 复制）、逗号（CSV）、空白（OCR / 语音常见格式）。
 */
export function parseLooseTable(text: string): string[][] {
  const source = text.replace(/\r\n?/g, '\n')
  if (!source.trim()) return []

  if (source.includes('\t')) {
    return source
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => line.split('\t').map((cell) => cell.trim()))
  }

  if (source.includes(',')) {
    return parseCsv(source).map((line) => line.map((cell) => cell.trim()))
  }

  return source
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.trim().split(/\s+/))
}

/** 从表头文字里剥出单位：「长度(mm)」「长度/mm」-> label=长度, unit=mm */
function splitHeaderCell(raw: string): { label: string; unit?: string } {
  const text = raw.trim()
  if (!text) return { label: '' }

  const bracket = /^(.*?)\s*[(（[【]\s*([^)）\]】]{1,10})\s*[)）\]】]$/.exec(text)
  if (bracket && bracket[1].trim()) {
    return { label: bracket[1].trim(), unit: bracket[2].trim() }
  }

  const slash = /^([^/]{1,20})\/([^/\d]{1,6})$/.exec(text)
  if (slash && slash[1].trim()) {
    return { label: slash[1].trim(), unit: slash[2].trim() }
  }

  return { label: text }
}

/**
 * 二维文本 -> 列定义 + 数据行。
 * 首行是否为表头的判定：首行存在非数字、且后续行存在数字。
 */
export function matrixToTable(matrix: string[][]): {
  columns: DataColumn[]
  rows: Array<Record<string, string>>
  hasHeader: boolean
} {
  const width = matrix.reduce((max, line) => Math.max(max, line.length), 0)
  if (width === 0) return { columns: [], rows: [], hasHeader: false }

  const body = matrix.slice(1)
  const hasHeader =
    matrix.length > 1 &&
    matrix[0].some((cell) => cell.trim() !== '' && parseNumberCell(cell) === null) &&
    body.some((line) => line.some((cell) => parseNumberCell(cell) !== null))

  const columns: DataColumn[] = []
  for (let index = 0; index < width; index += 1) {
    const rawHeader = hasHeader ? (matrix[0][index] ?? '') : ''
    const parsed = splitHeaderCell(rawHeader)
    columns.push({
      key: `c${index + 1}`,
      label: parsed.label || t('第 {v1} 列', { v1: index + 1 }),
      ...(parsed.unit ? { unit: parsed.unit } : {})
    })
  }

  const rows = (hasHeader ? body : matrix).map((line) => {
    const cells: Record<string, string> = {}
    columns.forEach((column, index) => {
      const value = (line[index] ?? '').trim()
      if (value) cells[column.key] = value
    })
    return cells
  })

  return { columns, rows, hasHeader }
}

/* ------------------------------ 数据集辅助 ------------------------------ */

export function findDatasetByName(list: PoolDataset[], name: string): PoolDataset | undefined {
  return list.find((dataset) => dataset.name === name)
}

/** 计算器专用的「计算记录」表：没有就按固定结构建一张 */
export function buildCalcDataset(): PoolDataset {
  return createDataset({
    name: CALC_DATASET_NAME,
    note: t('计算器保存的结果，所有工具共享'),
    columns: calculatorColumns(),
    source: 'calculator'
  })
}

/** 追加前先占位：把缺失的 key 补成空串，保证导出列对齐 */
export function fillRow(columns: DataColumn[], cells: Record<string, string>): Record<string, string> {
  const filled: Record<string, string> = {}
  for (const column of columns) filled[column.key] = cells[column.key] ?? ''
  return filled
}

/** 数据集概览文本，用于列表项副标题 */
export function describeDataset(dataset: PoolDataset): string {
  const numeric = datasetStats(dataset).length
  const parts = [
    t('{v1} 行', { v1: dataset.rows.length }),
    t('{v1} 列', { v1: dataset.columns.length })
  ]
  if (numeric) parts.push(t('{v1} 列含数值', { v1: numeric }))
  return parts.join(' · ')
}
