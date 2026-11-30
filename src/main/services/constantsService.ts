import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { elementLabel, findElement, toLookupTerm, type ElementRow } from '@shared/constantsLibrary'
import { newId } from '@shared/dataPool'
import type {
  CompoundDetail,
  CustomConstant,
  CustomConstantInput,
  ElementDetail,
  OnlineConstantResult
} from '@shared/types'
import { getState, mutate } from '../store/database'
import { getDataDir } from '../store/paths'

/**
 * 常量库服务。
 *
 * 两块职责：
 *   1. 用户自建常量的增删查（落在 app-data.json，跟报告同一份数据文件）；
 *   2. 联网查询：元素走 PubChem 的周期表接口（一次取 118 条，缓存 7 天），
 *      化合物走 PubChem 的 name 查询。
 *
 * 联网放在主进程的原因：渲染进程的 CSP 只允许连本地，主进程没有这个限制，
 * 而且这里能顺便把结果缓存到磁盘，断网后元素资料仍然能显示。
 */

const PUBCHEM = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug'
const REQUEST_TIMEOUT = 9000
const TABLE_TTL = 7 * 24 * 60 * 60 * 1000
const MAX_QUERY = 80

/* ----------------------------- 自定义常量 ------------------------------ */
const MAX_NAME = 60
const MAX_VALUE = 120

function cleanCustom(input: CustomConstantInput): CustomConstant {
  const name = String(input.name ?? '').trim()
  const value = String(input.value ?? '').trim()
  if (!name) throw new Error('常量名称不能为空')
  if (name.length > MAX_NAME) throw new Error('常量名称过长')
  if (!value) throw new Error('常量数值不能为空')
  if (value.length > MAX_VALUE) throw new Error('常量数值过长')

  const now = new Date().toISOString()
  return {
    id: input.id?.trim() || newId('cst'),
    name,
    symbol: String(input.symbol ?? '').trim().slice(0, 30),
    value,
    unit: String(input.unit ?? '').trim().slice(0, 40),
    note: String(input.note ?? '').trim().slice(0, 200),
    source: String(input.source ?? '').trim().slice(0, 80),
    createdAt: now,
    updatedAt: now
  }
}

export function listCustomConstants(): CustomConstant[] {
  return getState().customConstants ?? []
}

export function saveCustomConstant(input: CustomConstantInput): CustomConstant {
  const entry = cleanCustom(input)
  return mutate((state) => {
    const list = state.customConstants ?? []
    const index = list.findIndex((item) => item.id === entry.id)
    if (index >= 0) {
      // 更新时保留原始创建时间，只刷新修改时间
      const merged: CustomConstant = { ...entry, createdAt: list[index].createdAt }
      list[index] = merged
      state.customConstants = list
      return merged
    }
    state.customConstants = [entry, ...list]
    return entry
  })
}

export function removeCustomConstant(id: string): boolean {
  return mutate((state) => {
    const list = state.customConstants ?? []
    const next = list.filter((item) => item.id !== id)
    state.customConstants = next
    return next.length !== list.length
  })
}

/* ------------------------------- 联网查询 ------------------------------- */
/** PubChem 周期表一行的解析结果，字段名与官方 Columns 一致 */
type ElementCells = Record<string, string>

interface TableCache {
  fetchedAt: string
  cells: Record<string, ElementCells>
}

let memoryCache: TableCache | null = null

function cacheFile(): string {
  return join(getDataDir(), 'cache', 'periodic-table.json')
}

function readCacheFile(): TableCache | null {
  try {
    const file = cacheFile()
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<TableCache>
    if (!raw || typeof raw.fetchedAt !== 'string' || !raw.cells) return null
    return { fetchedAt: raw.fetchedAt, cells: raw.cells }
  } catch {
    // 缓存损坏当作没有，下次成功请求会覆盖
    return null
  }
}

function writeCacheFile(cache: TableCache): void {
  try {
    const file = cacheFile()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(cache), 'utf-8')
  } catch (error) {
    console.error('[constants] 元素表缓存写入失败（不影响本次查询）:', error)
  }
}

function isFresh(fetchedAt: string): boolean {
  const time = Date.parse(fetchedAt)
  return Number.isFinite(time) && Date.now() - time < TABLE_TTL
}

async function fetchJson(url: string): Promise<any> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    headers: {
      Accept: 'application/json',
      'User-Agent': 'EaseLab/1.0 (offline-first lab report tool)'
    }
  })
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`) as Error & { status?: number }
    error.status = response.status
    throw error
  }
  return response.json()
}

/**
 * 取元素表。优先内存 -> 磁盘（7 天内）-> 网络。
 * 网络失败但磁盘有旧缓存时用旧数据，只标记 cached，不阻断查询。
 */
async function loadTable(force = false): Promise<{ cache: TableCache; cached: boolean }> {
  if (!force && memoryCache && isFresh(memoryCache.fetchedAt)) {
    return { cache: memoryCache, cached: true }
  }

  if (!force) {
    const disk = readCacheFile()
    if (disk && isFresh(disk.fetchedAt)) {
      memoryCache = disk
      return { cache: disk, cached: true }
    }
  }

  const json = await fetchJson(`${PUBCHEM}/periodictable/JSON`)
  const table = json?.Table
  const columns: string[] = Array.isArray(table?.Columns?.Column) ? table.Columns.Column : []
  const rows: Array<{ Cell?: unknown[] }> = Array.isArray(table?.Row) ? table.Row : []
  if (columns.length === 0 || rows.length === 0) throw new Error('元素表数据格式异常')

  const cells: Record<string, ElementCells> = {}
  for (const row of rows) {
    const values = Array.isArray(row.Cell) ? row.Cell : []
    const record: ElementCells = {}
    columns.forEach((column, index) => {
      const value = values[index]
      record[column] = value == null ? '' : String(value)
    })
    const symbol = record.Symbol
    if (symbol) cells[symbol] = record
  }

  const cache: TableCache = { fetchedAt: new Date().toISOString(), cells }
  memoryCache = cache
  writeCacheFile(cache)
  return { cache, cached: false }
}

function pick(record: ElementCells | undefined, key: string): string {
  const value = record?.[key]
  return value && value !== 'null' ? value : ''
}

function buildElementDetail(element: ElementRow, record?: ElementCells): ElementDetail {
  return {
    atomicNumber: element.z,
    symbol: element.symbol,
    nameZh: elementLabel(element),
    nameEn: element.nameEn,
    // 本地数值是 IUPAC 标准值，优先用它；联网数据只作补充
    atomicWeight: String(element.weight),
    electronConfiguration: pick(record, 'ElectronConfiguration'),
    electronegativity: pick(record, 'Electronegativity'),
    atomicRadius: pick(record, 'AtomicRadius'),
    ionizationEnergy: pick(record, 'IonizationEnergy'),
    meltingPoint: pick(record, 'MeltingPoint'),
    boilingPoint: pick(record, 'BoilingPoint'),
    density: pick(record, 'Density'),
    oxidationStates: pick(record, 'OxidationStates'),
    standardState: pick(record, 'StandardState'),
    yearDiscovered: pick(record, 'YearDiscovered'),
    groupBlock: pick(record, 'GroupBlock')
  }
}

async function lookupElement(
  query: string,
  element: ElementRow,
  force: boolean
): Promise<OnlineConstantResult> {
  try {
    const { cache, cached } = await loadTable(force)
    return {
      kind: 'element',
      query,
      element: buildElementDetail(element, cache.cells[element.symbol]),
      source: 'PubChem 元素周期表（NCBI）',
      cached,
      fetchedAt: cache.fetchedAt
    }
  } catch (error) {
    // 断网时仍然给出本地原子量，只是没有电子排布、熔点这些扩展字段
    console.error('[constants] 元素表联网失败，退回本地数据:', error)
    return {
      kind: 'element',
      query,
      element: buildElementDetail(element),
      source: '本地内置数据（联网失败，仅含相对原子质量）',
      cached: true,
      fetchedAt: new Date().toISOString()
    }
  }
}

async function lookupCompound(query: string, term: string): Promise<OnlineConstantResult> {
  const url = `${PUBCHEM}/compound/name/${encodeURIComponent(
    term
  )}/property/MolecularFormula,MolecularWeight,IUPACName,CanonicalSMILES/JSON`

  try {
    const json = await fetchJson(url)
    const property = json?.PropertyTable?.Properties?.[0]
    if (!property) {
      return { kind: 'miss', query, message: `没有查到「${query}」，换个英文名或化学式再试` }
    }
    const compound: CompoundDetail = {
      formula: String(property.MolecularFormula ?? ''),
      molecularWeight: String(property.MolecularWeight ?? ''),
      iupacName: String(property.IUPACName ?? ''),
      smiles: String(property.CanonicalSMILES ?? ''),
      cid: Number(property.CID) || 0
    }
    return {
      kind: 'compound',
      query,
      compound,
      source: `PubChem CID ${compound.cid}（NCBI）`,
      cached: false,
      fetchedAt: new Date().toISOString()
    }
  } catch (error) {
    const status = (error as Error & { status?: number }).status
    if (status === 404) {
      return {
        kind: 'miss',
        query,
        message: `没有查到「${query}」。化合物检索需要英文名或化学式，例如 sulfuric acid、H2SO4`
      }
    }
    throw new Error('联网查询失败：网络不可用或请求超时，本地常量仍可正常使用')
  }
}

/**
 * 联网查询入口。
 * 先判断是不是元素（中文名 / 英文名 / 符号 / 「26 号元素」），
 * 不是的话按化合物查；中文物质名先用 SUBSTANCE_ALIASES 换成英文。
 */
export async function lookupOnline(query: string, force = false): Promise<OnlineConstantResult> {
  const text = String(query ?? '').trim()
  if (!text) throw new Error('请输入要查的名称')
  if (text.length > MAX_QUERY) throw new Error('查询内容过长')

  const element = findElement(text)
  if (element) return lookupElement(text, element, force)

  const term = toLookupTerm(text)
  if (!term) return { kind: 'miss', query: text, message: '请输入要查的名称' }
  return lookupCompound(text, term)
}
