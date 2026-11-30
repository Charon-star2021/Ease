import { dialog } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { AttachmentKind, PickedFile } from '@shared/types'

/**
 * 对话附件：选文件 → 主进程读内容 → 交给渲染进程。
 *
 * 为什么要走主进程：
 *   - 渲染进程拿不到磁盘路径，`<input type=file>` 给的是 File 对象，
 *     但「拖进来的文件 / 之前保存的文件」还是要有统一的读取入口；
 *   - 读取大小上限、文本截断、图片转 dataURL 这些规则只在这里写一次。
 */

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'])
const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonc', 'log', 'xml', 'yml', 'yaml',
  'tex', 'bib', 'm', 'mlx', 'py', 'js', 'ts', 'jsx', 'tsx', 'c', 'h', 'cpp', 'hpp',
  'java', 'r', 'sql', 'html', 'css', 'ini', 'cfg', 'toml'
])

const IMAGE_LIMIT = 8 * 1024 * 1024
const TEXT_LIMIT_BYTES = 2 * 1024 * 1024
const TEXT_KEEP_CHARS = 20000

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  csv: 'text/csv',
  md: 'text/markdown',
  json: 'application/json'
}

function classify(ext: string): AttachmentKind {
  if (IMAGE_EXT.has(ext)) return 'image'
  if (TEXT_EXT.has(ext)) return 'text'
  return 'file'
}

async function readOne(path: string): Promise<PickedFile> {
  const info = await stat(path)
  const ext = extname(path).slice(1).toLowerCase()
  const kind = classify(ext)
  const base: PickedFile = {
    name: basename(path),
    path,
    size: info.size,
    mime: MIME[ext] ?? 'application/octet-stream',
    kind
  }

  if (kind === 'image') {
    if (info.size > IMAGE_LIMIT) {
      // 太大就不读了：既占内存也塞不进模型上下文
      return { ...base, kind: 'file' }
    }
    const buffer = await readFile(path)
    return { ...base, dataUrl: `data:${base.mime};base64,${buffer.toString('base64')}` }
  }

  if (kind === 'text') {
    if (info.size > TEXT_LIMIT_BYTES) return { ...base, kind: 'file' }
    const raw = await readFile(path, 'utf-8')
    const text = raw.slice(0, TEXT_KEEP_CHARS)
    return { ...base, text, truncated: text.length < raw.length }
  }

  return base
}

/** 弹系统选择框；kind='image' 时只让选图片（拍照录入用） */
export async function pickFiles(kind: 'any' | 'image' = 'any'): Promise<PickedFile[]> {
  const filters =
    kind === 'image'
      ? [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }]
      : [
          { name: '常用', extensions: ['png', 'jpg', 'jpeg', 'webp', 'pdf', 'csv', 'txt', 'md', 'json'] },
          { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
          { name: '全部文件', extensions: ['*'] }
        ]

  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: kind === 'image' ? '选择照片' : '选择要发给助手的文件',
    properties: ['openFile', 'multiSelections'],
    filters
  })
  if (canceled || filePaths.length === 0) return []

  const picked: PickedFile[] = []
  // 一次最多读 20 个文件：拍照录入要支持多页数据表
  for (const path of filePaths.slice(0, 20)) {
    try {
      picked.push(await readOne(path))
    } catch {
      /* 单个文件读不了就跳过，不阻断其它文件 */
    }
  }
  return picked
}
