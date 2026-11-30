import { BrowserWindow, dialog } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { DataColumn, ExportOutcome, PoolCreateInput, PoolDataset, PoolRow, PoolSource } from '@shared/types'
import {
  createDataset,
  createRow,
  matrixToTable,
  nowIso,
  parseLooseTable,
  toCsv
} from '@shared/dataPool'
import { getState, mutate } from '../store/database'

/**
 * 数据记录库服务。
 *
 * 所有写入都走 saveDataset 这一条路径，好处是校验、id 补齐、时间戳更新
 * 只有一处实现；渲染进程无论从哪个工具调用，落库结果都一致。
 */

const MAX_COLUMNS = 60
const MAX_ROWS = 20000
const SOURCES: PoolSource[] = ['manual', 'paste', 'import', 'calculator', 'speech', 'ocr']

function sanitizeColumns(input: unknown): DataColumn[] {
  if (!Array.isArray(input)) return []
  const used = new Set<string>()
  const columns: DataColumn[] = []

  for (const [index, raw] of input.slice(0, MAX_COLUMNS).entries()) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<DataColumn>
    let key = typeof item.key === 'string' && item.key.trim() ? item.key.trim() : `c${index + 1}`
    while (used.has(key)) key = `${key}_`
    used.add(key)
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : key
    const unit = typeof item.unit === 'string' && item.unit.trim() ? item.unit.trim() : undefined
    columns.push({ key, label, ...(unit ? { unit } : {}) })
  }

  return columns
}

function sanitizeRows(input: unknown, columns: DataColumn[]): PoolRow[] {
  if (!Array.isArray(input)) return []
  if (input.length > MAX_ROWS) throw new Error(`单张数据集最多 ${MAX_ROWS} 行`)

  const allowed = new Set(columns.map((column) => column.key))

  return input.slice(0, MAX_ROWS).map((raw) => {
    // 两种入参都支持：{ id, cells } 完整行，或 { c1: '1', c2: '2' } 纯单元格映射
    const item = (raw ?? {}) as Partial<PoolRow> & Record<string, unknown>
    const wrapped = item.cells && typeof item.cells === 'object'
    const source = wrapped ? (item.cells as Record<string, unknown>) : item
    const cells: Record<string, string> = {}
    for (const [key, value] of Object.entries(source)) {
      // 只保留当前列定义内的字段，避免改名后残留脏数据把文件撑大
      if (!allowed.has(key)) continue
      cells[key] = value == null ? '' : String(value)
    }
    const id = typeof item.id === 'string' && item.id ? item.id : createRow().id
    return { id, cells }
  })
}

export function listDatasets(): PoolDataset[] {
  return getState().dataSets
}

export function getDataset(id: string): PoolDataset | null {
  return getState().dataSets.find((dataset) => dataset.id === id) ?? null
}

export function createDatasetInPool(input: PoolCreateInput): PoolDataset {
  const columns = sanitizeColumns(input.columns)
  const dataset = createDataset({
    name: input.name ?? '',
    note: input.note,
    columns,
    rows: sanitizeRows(input.rows, columns),
    source: SOURCES.includes(input.source as PoolSource) ? (input.source as PoolSource) : 'manual'
  })

  mutate((state) => {
    state.dataSets.push(dataset)
  })
  return dataset
}

/** 整体保存（按 id upsert）：界面上的所有编辑最终都汇聚到这里 */
export function saveDataset(input: PoolDataset): PoolDataset {
  if (!input || typeof input !== 'object') throw new Error('数据集格式不正确')
  if (!input.id || typeof input.id !== 'string') throw new Error('数据集缺少 id')

  const columns = sanitizeColumns(input.columns)
  const rows = sanitizeRows(input.rows, columns)

  const next: PoolDataset = {
    id: input.id,
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : '未命名数据集',
    note: typeof input.note === 'string' ? input.note : '',
    columns,
    rows,
    source: SOURCES.includes(input.source) ? input.source : 'manual',
    createdAt: input.createdAt || nowIso(),
    updatedAt: nowIso()
  }

  return mutate((state) => {
    const index = state.dataSets.findIndex((dataset) => dataset.id === next.id)
    if (index >= 0) {
      next.createdAt = state.dataSets[index].createdAt || next.createdAt
      state.dataSets[index] = next
    } else {
      state.dataSets.push(next)
    }
    return next
  })
}

export function removeDataset(id: string): boolean {
  return mutate((state) => {
    const before = state.dataSets.length
    state.dataSets = state.dataSets.filter((dataset) => dataset.id !== id)
    return state.dataSets.length < before
  })
}

export async function exportDatasetCsv(input: {
  id: string
  targetPath?: string
}): Promise<ExportOutcome> {
  const dataset = getDataset(input.id)
  if (!dataset) throw new Error('数据集不存在或已被删除')

  let targetPath = input.targetPath
  if (!targetPath) {
    const window = BrowserWindow.getFocusedWindow()
    const safeName = dataset.name.replace(/[\\/:*?"<>|]/g, '_')
    const result = await (window
      ? dialog.showSaveDialog(window, {
          title: '导出 CSV',
          defaultPath: `${safeName}.csv`,
          filters: [{ name: 'CSV 表格', extensions: ['csv'] }]
        })
      : dialog.showSaveDialog({
          title: '导出 CSV',
          defaultPath: `${safeName}.csv`,
          filters: [{ name: 'CSV 表格', extensions: ['csv'] }]
        }))
    if (result.canceled || !result.filePath) return { canceled: true }
    targetPath = result.filePath
  }

  // BOM 让 Excel 正确识别 UTF-8，否则中文表头会变乱码
  writeFileSync(targetPath, `\ufeff${toCsv(dataset)}`, 'utf-8')
  return { canceled: false, path: targetPath }
}

export async function importDatasetCsv(targetPath?: string): Promise<PoolDataset> {
  let filePath = targetPath
  if (!filePath) {
    const window = BrowserWindow.getFocusedWindow()
    const options = {
      title: '导入 CSV',
      properties: ['openFile' as const],
      filters: [{ name: '表格文件', extensions: ['csv', 'txt', 'tsv'] }]
    }
    const result = await (window
      ? dialog.showOpenDialog(window, options)
      : dialog.showOpenDialog(options))
    if (result.canceled || result.filePaths.length === 0) throw new Error('已取消导入')
    filePath = result.filePaths[0]
  }

  const raw = readFileSync(filePath, 'utf-8').replace(/^\ufeff/, '')
  const matrix = parseLooseTable(raw)
  if (matrix.length === 0) throw new Error('文件里没有可识别的数据')

  const table = matrixToTable(matrix)
  const dataset = createDataset({
    name: basename(filePath).replace(/\.(csv|txt|tsv)$/i, '') || '导入的数据',
    note: `由「${basename(filePath)}」导入`,
    columns: table.columns,
    rows: table.rows,
    source: 'import'
  })

  mutate((state) => {
    state.dataSets.push(dataset)
  })
  return dataset
}
