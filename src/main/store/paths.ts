import { app } from 'electron'
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 应用旧称对应的 userData 目录名（改名前用过的，从新到旧）。
 * EaseLab 之前的两个名字都列上，迁移时按顺序找第一个有数据的。
 */
const LEGACY_USER_DATA_DIRS = ['Easy Report', 'easy-report', 'lab-report-tool']

/** 数据目录环境变量：新名字优先，旧名字仍然兼容（开发脚本/自动化测试不动） */
const DATA_DIR_ENV = ['EASELAB_DATA_DIR', 'EASY_REPORT_DATA_DIR', 'LAB_REPORT_DATA_DIR']

function envOverride(): string {
  for (const name of DATA_DIR_ENV) {
    const value = process.env[name]
    if (value && value.trim()) return value.trim()
  }
  return ''
}

/**
 * 数据目录解析。
 * 默认放在 userData 下（Windows: %APPDATA%/EaseLab/data）。
 * 设置环境变量 EASELAB_DATA_DIR 可指向任意目录，便于开发调试与自动化测试。
 */
export function getDataDir(): string {
  const override = envOverride()
  const dir = override || join(app.getPath('userData'), 'data')
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 改名带来的一次性数据迁移：userData 目录名变了，旧数据不会自动被读到。
 * 仅当「新目录还没有数据文件」且「旧目录存在数据文件」时复制一份过来，
 * 旧目录原样保留作为回滚点，不删除任何用户数据。
 */
export function migrateLegacyData(): void {
  if (envOverride()) return
  try {
    const targetDir = app.getPath('userData')
    const legacyDir = LEGACY_USER_DATA_DIRS.map((name) => join(app.getPath('appData'), name)).find(
      (dir) => dir !== targetDir && existsSync(join(dir, 'data', 'app-data.json'))
    )
    if (!legacyDir) return

    if (existsSync(join(targetDir, 'data', 'app-data.json'))) return

    cpSync(join(legacyDir, 'data'), join(targetDir, 'data'), { recursive: true })
    console.log(`[migrate] 已从旧数据目录迁移：${legacyDir} -> ${targetDir}`)
  } catch (error) {
    console.error('[migrate] 旧数据迁移失败，已跳过（不影响新数据）:', error)
  }
}

export function getDataFile(): string {
  return join(getDataDir(), 'app-data.json')
}

export function getTempDir(): string {
  return app.getPath('temp')
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

/** 报告 ID 只允许安全字符，防止拼路径时越出数据目录 */
export function assertSafeId(id: string): string {
  if (!SAFE_ID.test(id)) throw new Error('非法的报告 ID')
  return id
}

/** 单份报告的图片附件目录：<data>/attachments/<reportId>/（默认按需创建） */
export function getAttachmentsDir(reportId: string, create = true): string {
  const dir = join(getDataDir(), 'attachments', assertSafeId(reportId))
  if (create) mkdirSync(dir, { recursive: true })
  return dir
}
