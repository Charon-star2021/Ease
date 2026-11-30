import { app, dialog } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExportOutcome, SaveFileInput } from '@shared/types'

/**
 * 通用文件写出服务：只做「弹保存对话框 + 写内容」。
 * 基础工具导出流程图 SVG / 大纲时用它，省得每个工具各加一条 IPC 通道。
 */

const SAFE_EXT = /^[a-z0-9]{1,8}$/

function safeName(input: string, fallback: string): string {
  const cleaned = input.replace(/[\\/:*?"<>|]/g, '_').trim()
  return cleaned || fallback
}

export async function saveFileToDisk(input: SaveFileInput): Promise<ExportOutcome> {
  const extension = (input.extension || 'txt').toLowerCase().replace(/^\./, '')
  if (!SAFE_EXT.test(extension)) throw new Error('非法的文件扩展名')

  let targetPath = input.targetPath
  if (!targetPath) {
    const filters =
      input.filters && input.filters.length > 0
        ? input.filters
        : [{ name: extension.toUpperCase(), extensions: [extension] }]

    const { canceled, filePath } = await dialog.showSaveDialog({
      title: '保存文件',
      defaultPath: join(app.getPath('documents'), `${safeName(input.name, '导出文件')}.${extension}`),
      filters
    })
    if (canceled || !filePath) return { canceled: true }
    targetPath = filePath
  }

  await writeFile(targetPath, input.content, input.encoding === 'base64' ? 'base64' : 'utf-8')
  return { canceled: false, path: targetPath }
}
