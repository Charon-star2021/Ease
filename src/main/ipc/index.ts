import { app, BrowserWindow, clipboard, ipcMain, shell } from 'electron'
import type { WebContents } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CH } from '@shared/channels'
import type { AgentPlanInput } from '@shared/agent'
import type { WindowAction } from '@shared/channels'
import type {
  AiChatInput,
  AiSettings,
  AppInfo,
  AppSettings,
  AttachmentInput,
  ChatSession,
  ClearDataInput,
  CustomConstantInput,
  ExportPayload,
  MatlabConfig,
  MatlabFixInput,
  MatlabProjectCreateInput,
  MatlabProjectPatch,
  MatlabRunInput,
  PoolCreateInput,
  PoolDataset,
  Report,
  ReportReviseInput,
  SaveFileInput,
  VoiceSettings,
  TemplateDraftInput
} from '@shared/types'
import { getDataDir } from '../store/paths'
import { getState } from '../store/database'
import * as reportService from '../services/reportService'
import * as templateService from '../services/templateService'
import * as settingsService from '../services/settingsService'
import * as dataPoolService from '../services/dataPoolService'
import { saveAttachment } from '../services/attachmentService'
import { saveFileToDisk } from '../services/fileService'
import * as constantsService from '../services/constantsService'
import * as matlabService from '../services/matlabService'
import * as matlabProjects from '../services/matlabProjects'
import * as chatService from '../services/chatService'
import * as toolWindow from '../services/toolWindow'
import * as aiService from '../services/aiService'
import { pickFiles } from '../services/attachService'
import { clearData } from '../services/resetService'
import { exportReport } from '../services/exportService'

/**
 * IPC 注册层。
 * 所有 handler 统一包裹为 { ok, data } / { ok, error }，
 * 主进程异常只把 message 传回渲染进程，避免泄露调用栈。
 */

type Handler = (...args: any[]) => unknown

/**
 * 应用版本：打包后读 asar 内的 package.json，开发态读工程根 package.json。
 * 直接依赖 app.getVersion() 在以脚本为入口启动时会拿到 Electron 自身版本。
 */
function resolveAppVersion(): string {
  // 打包后 appPath 就是 asar 根；用脚本当入口跑探针时 appPath 是脚本目录，
  // 于是再退一步看工作目录，避免左下角显示成 Electron 的 45.x 版本
  for (const base of [app.getAppPath(), process.cwd()]) {
    try {
      const raw = readFileSync(join(base, 'package.json'), 'utf-8')
      const parsed = JSON.parse(raw) as { version?: unknown; productName?: unknown }
      if (typeof parsed.version === 'string' && parsed.version) {
        // 只认带本产品名的那个 package.json，别把别人的工程版本读进来
        if (!parsed.productName || String(parsed.productName).includes('Ease')) {
          return parsed.version
        }
      }
    } catch {
      /* 这个位置没有 package.json，换下一个 */
    }
  }
  return app.getVersion()
}

function handle(channel: string, handler: Handler): void {
  ipcMain.handle(channel, async (_event, ...args: unknown[]) => {
    try {
      const data = await handler(...args)
      return { ok: true, data }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[ipc] ${channel} 处理失败:`, error)
      return { ok: false, error: message }
    }
  })
}

/** 需要知道「谁在问」的通道（AI 流式要往发起方回推片段） */
function handleFrom(
  channel: string,
  handler: (sender: WebContents, ...args: any[]) => unknown
): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    try {
      const data = await handler(event.sender, ...args)
      return { ok: true, data }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[ipc] ${channel} 处理失败:`, error)
      return { ok: false, error: message }
    }
  })
}

export function registerIpcHandlers(): void {
  // ---- 报告 ----
  handle(CH.report.list, () => reportService.listReports())
  handle(CH.report.get, (id: string) => reportService.getReport(id))
  handle(CH.report.create, (input?: { templateId?: string; title?: string }) =>
    reportService.createReport(input)
  )
  handle(CH.report.save, (report: Report) => reportService.saveReport(report))
  handle(CH.report.remove, (id: string) => reportService.removeReport(id))
  handle(CH.report.duplicate, (id: string) => reportService.duplicateReport(id))
  handle(CH.report.export, (payload: ExportPayload) => exportReport(payload))

  // ---- 模板 ----
  handle(CH.template.list, () => templateService.listTemplates())
  handle(
    CH.template.create,
    (input: { name: string; description?: string; baseTemplateId: string }) =>
      templateService.createTemplate(input)
  )
  handle(CH.template.remove, (id: string) => templateService.removeTemplate(id)),
  handle(CH.template.restoreBuiltin, () => templateService.restoreBuiltinTemplates()),
  handle(CH.template.removedBuiltin, () => templateService.countRemovedBuiltin())

  // ---- 设置 ----
  handle(CH.settings.get, () => settingsService.getSettings())
  handle(CH.settings.update, (patch: Partial<AppSettings>) => settingsService.updateSettings(patch))
  handle(CH.settings.reset, () => settingsService.resetSettings())

  // ---- AI：对话 / 测试 / 语音 ----
  handleFrom(CH.ai.chat, (sender, input: AiChatInput) => aiService.startChat(sender, input))
  handle(CH.ai.fixMatlab, (input: MatlabFixInput) => aiService.fixMatlabScript(input))
  handle(CH.ai.cancel, (requestId: string) => aiService.cancelChat(requestId))
  handle(CH.ai.test, (patch?: Partial<AiSettings>) => aiService.testAi(patch))
  handle(CH.ai.voice, (text: string, patch?: Partial<VoiceSettings>) =>
    aiService.synthesizeVoice(text, patch)
  )
  handle(CH.ai.transcribe, (dataUrl: string, mime?: string) => aiService.transcribe(dataUrl, mime))
  handle(CH.ai.planReport, (input: AgentPlanInput) => aiService.planReport(input)),
  handle(CH.ai.draftTemplate, (input: TemplateDraftInput) => aiService.draftTemplate(input)),
  handle(CH.ai.reviseReport, (input: ReportReviseInput) => aiService.reviseReport(input)),
  handle(CH.ai.readImage, (dataUrl: string, prompt?: string) =>
    aiService.readImageData(dataUrl, prompt)
  )
  handle(CH.ai.readImages, (dataUrls: string[], prompt?: string) =>
    aiService.readImages(dataUrls, prompt)
  )

  // ---- 图片附件 ----
  handle(CH.attachment.save, (input: AttachmentInput) => saveAttachment(input))

  // ---- 数据记录库（跨工具共享的数据池） ----
  handle(CH.pool.list, () => dataPoolService.listDatasets())
  handle(CH.pool.create, (input: PoolCreateInput) => dataPoolService.createDatasetInPool(input))
  handle(CH.pool.save, (dataset: PoolDataset) => dataPoolService.saveDataset(dataset))
  handle(CH.pool.remove, (id: string) => dataPoolService.removeDataset(id))
  handle(CH.pool.exportCsv, (input: { id: string; targetPath?: string }) =>
    dataPoolService.exportDatasetCsv(input)
  )
  handle(CH.pool.importCsv, (targetPath?: string) => dataPoolService.importDatasetCsv(targetPath))

  // ---- 通用文件写出（工具导出） ----
  handle(CH.file.save, (input: SaveFileInput) => saveFileToDisk(input))

  // ---- 常量库 ----
  handle(CH.constants.listCustom, () => constantsService.listCustomConstants())
  handle(CH.constants.saveCustom, (input: CustomConstantInput) =>
    constantsService.saveCustomConstant(input)
  )
  handle(CH.constants.removeCustom, (id: string) => constantsService.removeCustomConstant(id))
  handle(CH.constants.lookup, (query: string) => constantsService.lookupOnline(query))

  // ---- MATLAB ----
  handle(CH.matlab.detect, () => matlabService.detectMatlab())
  handle(CH.matlab.getConfig, () => matlabService.getMatlabConfig())
  handle(CH.matlab.saveConfig, (patch: Partial<MatlabConfig>) =>
    matlabService.saveMatlabConfig(patch)
  )
  handle(CH.matlab.browse, () => matlabService.browseMatlabPath())
  handle(CH.matlab.test, (path?: string) => matlabService.testMatlab(path))
  handle(CH.matlab.run, (input: MatlabRunInput) => matlabService.runMatlab(input))
  handle(CH.matlab.cancel, () => matlabService.cancelMatlab())
  handle(CH.matlab.openRunDir, (dir: string) => matlabService.openMatlabRunDir(dir))
  handle(CH.matlab.loadRun, (runId: string) => matlabService.loadMatlabRun(runId))

  // ---- MATLAB 项目（脚本落盘，界面与后续 AI 共用同一份文件） ----
  handle(CH.matlab.listProjects, () => matlabProjects.listProjects())
  handle(CH.matlab.getProject, (id: string) => matlabProjects.getProject(id))
  handle(CH.matlab.createProject, (input?: MatlabProjectCreateInput) =>
    matlabProjects.createProject(input)
  )
  handle(CH.matlab.saveProject, (patch: MatlabProjectPatch) => matlabProjects.saveProject(patch))
  handle(CH.matlab.duplicateProject, (id: string, name?: string) =>
    matlabProjects.duplicateProject(id, name)
  )
  handle(CH.matlab.deleteProject, (id: string) => matlabProjects.deleteProject(id))
  handle(CH.matlab.openProjectDir, (id: string) => matlabProjects.openProjectDir(id))

  // ---- 主界面对话 ----
  handle(CH.chat.list, () => chatService.listChats())
  handle(CH.chat.get, (id: string) => chatService.getChat(id))
  handle(CH.chat.create, (input?: { title?: string }) => chatService.createChat(input))
  handle(CH.chat.save, (session: ChatSession) => chatService.saveChat(session))
  handle(CH.chat.rename, (id: string, title: string) => chatService.renameChat(id, title))
  handle(CH.chat.remove, (id: string) => chatService.deleteChat(id))

  // ---- 悬浮工具窗 ----
  handle(CH.tool.open, (id: string) => toolWindow.openToolWindow(id))
  handle(CH.tool.close, () => toolWindow.closeToolWindow())
  handle(CH.tool.state, () => toolWindow.getToolWindowState())
  handle(CH.tool.setTool, (id: string) => toolWindow.setToolWindowTool(id))
  handle(CH.tool.setSize, (width: number, height: number) =>
    toolWindow.setToolWindowSize(width, height)
  )
  handle(CH.tool.togglePin, () => toolWindow.toggleToolWindowPin())
  handle(CH.tool.dock, (side?: 'left' | 'right') => toolWindow.dockToolWindow(side))
  handle(CH.tool.undock, () => toolWindow.undockToolWindow())

  // ---- 应用 ----
  handle(CH.app.info, (): AppInfo => {
    getState() // 触发一次数据初始化，确保首次启动即落盘
    return {
      name: app.getName(),
      version: resolveAppVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: `${process.platform} ${process.arch}`,
      dataDir: getDataDir()
    }
  })
  handle(CH.app.copyText, (text: string) => {
    clipboard.writeText(String(text ?? ''))
    return true
  })
  handle(CH.app.openDataDir, async () => {
    const error = await shell.openPath(getDataDir())
    if (error) throw new Error(error)
    return true
  })
  handle(CH.app.openExternal, async (url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('只允许打开 http(s) 链接')
    await shell.openExternal(url)
    return true
  })
  handle(CH.app.backup, () => aiService.exportBackup())
  handle(CH.app.checkUpdate, (feedUrl?: string) => aiService.checkUpdate(feedUrl))
  handle(CH.app.setZoom, (factor: number) => {
    const next = Math.min(2, Math.max(0.5, Number(factor) || 1))
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    window?.webContents.setZoomFactor(next)
    return next
  })
  // 自绘窗口按钮：系统不再画那三个按钮（省得白块跟主题打架），动作由渲染层发过来
  handle(CH.app.windowAction, (action: WindowAction) => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!window) return { maximized: false, fullScreen: false }
    if (action === 'minimize') window.minimize()
    else if (action === 'close') window.close()
    else if (action === 'toggle-maximize') {
      if (window.isMaximized()) window.unmaximize()
      else window.maximize()
    }
    return { maximized: window.isMaximized(), fullScreen: window.isFullScreen() }
  })
  handle(CH.app.pickFiles, (kind?: 'any' | 'image') => pickFiles(kind ?? 'any'))
  handle(CH.app.clearData, (input?: ClearDataInput) => clearData(input))
}
