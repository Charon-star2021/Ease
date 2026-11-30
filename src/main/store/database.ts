import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { CustomConstant, PersistedState, PoolDataset, Template } from '@shared/types'
import { BUILTIN_TEMPLATES, DATA_VERSION, DEFAULT_SETTINGS } from '@shared/templates'
import { migrateModelName } from '@shared/ai'
import { getDataFile } from './paths'
import { SEED_REPORT } from './seed'

/**
 * 轻量 JSON 持久化层（骨架阶段刻意不引入数据库依赖）。
 *
 * 设计要点：
 * 1. 单文件全量读写，数据量在千份报告以内足够；
 * 2. 写入采用「临时文件 + rename」的原子替换，避免断电/崩溃造成半截文件；
 * 3. 文件损坏时先备份为 .corrupt-<ts>，再重建默认数据，绝不静默丢数据；
 * 4. 内置模板以代码为准，每次启动合并回状态，升级版本即可获得新模板。
 */

let cached: PersistedState | null = null

function createDefaults(): PersistedState {
  return {
    version: DATA_VERSION,
    // 一类只给一个例子：新装时不至于空得没法看，也不会像别人用过的机器
    reports: [structuredClone(SEED_REPORT)],
    templates: structuredClone(BUILTIN_TEMPLATES),
    settings: { ...DEFAULT_SETTINGS },
    // 基础工具里不放任何示例数据：数据记录库一进来就应该是空的
    dataSets: [],
    customConstants: [],
    removedTemplates: []
  }
}

function normalize(raw: Partial<PersistedState>): PersistedState {
  const fromVersion = typeof raw.version === 'number' ? raw.version : 1
  const customTemplates = Array.isArray(raw.templates)
    ? (raw.templates as Template[]).filter((tpl) => tpl && tpl.builtin === false)
    : []
  // 内置模板默认全在，用户删过的从黑名单里剔掉
  const removedTemplates = Array.isArray(raw.removedTemplates)
    ? (raw.removedTemplates as unknown[]).filter((id): id is string => typeof id === 'string')
    : []
  const hidden = new Set(removedTemplates)

  return {
    version: DATA_VERSION,
    reports: Array.isArray(raw.reports) ? raw.reports.filter(Boolean) : [],
    templates: [
      ...structuredClone(BUILTIN_TEMPLATES).filter((tpl) => !hidden.has(tpl.id)),
      ...customTemplates
    ],
    // 嵌套对象要单独合并：整对象覆盖会让旧版本数据丢掉新加的 ai / voice 默认项
    settings: (() => {
      const merged = {
        ...DEFAULT_SETTINGS,
        ...(raw.settings ?? {}),
        ai: { ...DEFAULT_SETTINGS.ai, ...(raw.settings?.ai ?? {}) },
        voice: { ...DEFAULT_SETTINGS.voice, ...(raw.settings?.voice ?? {}) }
      }
      // 停用的模型名（deepseek-chat / deepseek-reasoner）在读取时就换掉，
      // 否则老配置升级后会拿着一个已经下线的名字去请求
      merged.ai.model = migrateModelName(merged.ai.model)
      if (!merged.ai.asrModel) merged.ai.asrModel = DEFAULT_SETTINGS.ai.asrModel
      // v1 把 maxTokens 默认写死成 2048，思考型模型会把额度全用在推理上、正文为空。
      // 只在跨版本升级时迁一次，用户后来自己填的 2048 就按用户的来。
      if (fromVersion < 2 && merged.ai.maxTokens === 2048) merged.ai.maxTokens = 0
      return merged
    })(),
    // 老版本数据文件没有 dataSets 字段，这里补空数组完成平滑升级
    dataSets: Array.isArray(raw.dataSets) ? (raw.dataSets as PoolDataset[]).filter(Boolean) : [],
    customConstants: Array.isArray(raw.customConstants)
      ? (raw.customConstants as CustomConstant[]).filter(
          (item) => item && typeof item.name === 'string' && typeof item.value === 'string'
        )
      : [],
    removedTemplates
  }
}

export function persist(): void {
  if (!cached) return
  const file = getDataFile()
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(cached, null, 2), 'utf-8')
  renameSync(tmp, file)
}

export function getState(): PersistedState {
  if (cached) return cached

  const file = getDataFile()
  if (!existsSync(file)) {
    cached = createDefaults()
    persist()
    return cached
  }

  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<PersistedState>
    cached = normalize(raw)
    // 结构升过级就立刻落盘，别每次启动都重算一遍迁移
    if ((typeof raw.version === 'number' ? raw.version : 1) < DATA_VERSION) persist()
  } catch (error) {
    console.error('[store] 数据文件读取失败，已备份并重建:', error)
    try {
      copyFileSync(file, `${file}.corrupt-${Date.now()}`)
    } catch {
      /* 备份失败不阻断启动 */
    }
    cached = createDefaults()
    persist()
  }
  return cached
}

/** 修改状态并落盘，返回修改后的状态 */
export function mutate<T>(fn: (state: PersistedState) => T): T {
  const state = getState()
  const result = fn(state)
  persist()
  return result
}
