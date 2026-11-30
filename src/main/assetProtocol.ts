import { net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { ASSET_SCHEME } from '@shared/constants'
import { resolveAttachmentPath } from './services/attachmentService'

/**
 * lab-asset://<reportId>/<fileName> 自定义协议。
 * 渲染进程可以直接 <img src="lab-asset://...">，无需把图片读成 base64 走 IPC，
 * 也不必给界面开放 file:// 访问权限。
 */

/** 必须在 app ready 之前调用 */
export function registerAssetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: ASSET_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true
      }
    }
  ])
}

/** 必须在 app ready 之后调用 */
export function handleAssetProtocol(): void {
  protocol.handle(ASSET_SCHEME, async (request) => {
    try {
      const url = new URL(request.url)
      const reportId = url.hostname
      const fileName = decodeURIComponent(url.pathname.replace(/^\//, ''))
      const filePath = resolveAttachmentPath(reportId, fileName)
      if (!filePath) {
        return new Response('附件不存在', { status: 404 })
      }
      return await net.fetch(pathToFileURL(filePath).toString())
    } catch (error) {
      console.error('[asset] 读取附件失败:', error)
      return new Response('附件读取失败', { status: 400 })
    }
  })
}
