import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { ALLOWED_IMAGE_MIME, MAX_ATTACHMENT_BYTES } from '@shared/constants'
import { buildAssetUrl } from '@shared/content'
import type { AttachmentInput, AttachmentResult } from '@shared/types'
import { assertSafeId, getAttachmentsDir } from '../store/paths'

/**
 * 图片附件服务。
 * 文件按报告分目录存放，正文里只保存 lab-asset://<reportId>/<fileName> 引用，
 * 这样报告 JSON 保持轻量，导出时再决定内联还是外链。
 */

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp'
}

const SAFE_FILE = /^[A-Za-z0-9._-]{1,128}$/

function extOf(mimeType: string, name?: string): string {
  const byMime = MIME_EXT[mimeType]
  if (byMime) return byMime
  const fromName = name?.toLowerCase().match(/\.(png|jpe?g|gif|webp|bmp)$/)?.[1]
  return fromName === 'jpeg' ? 'jpg' : (fromName ?? 'png')
}

export function saveAttachment(input: AttachmentInput): AttachmentResult {
  const mimeType = (input.mimeType || '').toLowerCase()
  if (!(ALLOWED_IMAGE_MIME as readonly string[]).includes(mimeType)) {
    throw new Error('仅支持 PNG / JPEG / GIF / WebP / BMP 格式的图片')
  }

  const base64 = input.base64.replace(/^data:[^;]+;base64,/, '').trim()
  if (!base64) throw new Error('图片内容为空')

  const buffer = Buffer.from(base64, 'base64')
  if (buffer.length === 0) throw new Error('图片解析失败，请重试')
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`图片过大（${(buffer.length / 1024 / 1024).toFixed(1)} MB），单张上限 12 MB`)
  }

  const fileName = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}.${extOf(mimeType, input.name)}`
  writeFileSync(join(getAttachmentsDir(input.reportId), fileName), buffer)

  return {
    fileName,
    url: buildAssetUrl(input.reportId, fileName),
    size: buffer.length
  }
}

/** 解析附件绝对路径；任何越界或非法文件名一律返回 null */
export function resolveAttachmentPath(reportId: string, fileName: string): string | null {
  if (!SAFE_FILE.test(fileName)) return null
  if (fileName.includes('..')) return null

  let dir: string
  try {
    dir = getAttachmentsDir(assertSafeId(reportId), false)
  } catch {
    return null
  }

  const filePath = join(dir, fileName)
  if (!filePath.startsWith(dir)) return null
  return existsSync(filePath) ? filePath : null
}

const DATA_URL_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp'
}

/** 导出用：把附件读成 data URL 直接内联，保证 HTML/PDF 单文件自包含 */
export function readAttachmentDataUrl(reportId: string, fileName: string): string | null {
  const filePath = resolveAttachmentPath(reportId, fileName)
  if (!filePath) return null

  const ext = fileName.split('.').pop()?.toLowerCase() ?? 'png'
  const mime = DATA_URL_MIME[ext] ?? 'image/png'
  try {
    return `data:${mime};base64,${readFileSync(filePath).toString('base64')}`
  } catch {
    return null
  }
}

/** 复制报告：把源报告的附件整体复制到新报告目录 */
export function cloneAttachments(fromReportId: string, toReportId: string): number {
  const fromDir = getAttachmentsDir(fromReportId, false)
  if (!existsSync(fromDir)) return 0

  const toDir = getAttachmentsDir(toReportId)
  let count = 0
  for (const fileName of readdirSync(fromDir)) {
    if (!SAFE_FILE.test(fileName)) continue
    const source = join(fromDir, fileName)
    try {
      if (!statSync(source).isFile()) continue
      copyFileSync(source, join(toDir, fileName))
      count += 1
    } catch (error) {
      console.error('[attachment] 复制附件失败:', fileName, error)
    }
  }
  return count
}

/** 报告删除时清空其附件目录（仅限本应用数据目录内） */
export function removeReportAttachments(reportId: string): void {
  try {
    const dir = getAttachmentsDir(reportId, false)
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return
    rmSync(dir, { recursive: true, force: true })
  } catch (error) {
    console.error('[attachment] 清理附件目录失败:', error)
  }
}
