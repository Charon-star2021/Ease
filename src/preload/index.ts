import { contextBridge, ipcRenderer } from 'electron'
import { CH, EVT, type MenuAction, type WindowState } from '@shared/channels'
import type { LabApi } from '@shared/api'
import type { AiStreamDelta, AiStreamDone, Result, ToolWindowState } from '@shared/types'

/**
 * 预加载层唯一职责：把受控的 IPC 能力以 window.api 暴露给渲染进程。
 * 渲染进程拿不到 ipcRenderer、node 或 fs，只能调用这里列出的方法。
 */

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const response = (await ipcRenderer.invoke(channel, ...args)) as Result<T> | undefined
  if (!response) throw new Error('主进程无响应')
  if (!response.ok) throw new Error(response.error)
  return response.data
}

const api: LabApi = {
  report: {
    list: () => call(CH.report.list),
    get: (id) => call(CH.report.get, id),
    create: (input) => call(CH.report.create, input),
    save: (report) => call(CH.report.save, report),
    remove: (id) => call(CH.report.remove, id),
    duplicate: (id) => call(CH.report.duplicate, id),
    export: (payload) => call(CH.report.export, payload)
  },
  template: {
    list: () => call(CH.template.list),
    create: (input) => call(CH.template.create, input),
    remove: (id) => call(CH.template.remove, id),
    restoreBuiltin: () => call(CH.template.restoreBuiltin),
    removedBuiltin: () => call(CH.template.removedBuiltin)
  },
  settings: {
    get: () => call(CH.settings.get),
    update: (patch) => call(CH.settings.update, patch),
    reset: () => call(CH.settings.reset)
  },
  ai: {
    chat: (input) => call(CH.ai.chat, input),
    cancel: (requestId) => call(CH.ai.cancel, requestId),
    test: (patch) => call(CH.ai.test, patch),
    voice: (text, patch) => call(CH.ai.voice, text, patch),
    transcribe: (dataUrl, mime) => call(CH.ai.transcribe, dataUrl, mime),
    readImage: (dataUrl, prompt) => call(CH.ai.readImage, dataUrl, prompt),
    readImages: (dataUrls, prompt) => call(CH.ai.readImages, dataUrls, prompt),
    planReport: (input) => call(CH.ai.planReport, input),
    draftTemplate: (input) => call(CH.ai.draftTemplate, input),
    reviseReport: (input) => call(CH.ai.reviseReport, input),
    fixMatlab: (input) => call(CH.ai.fixMatlab, input),
    onDelta: (callback) => {
      const listener = (_event: unknown, payload: AiStreamDelta): void => callback(payload)
      ipcRenderer.on(EVT.aiDelta, listener)
      return () => {
        ipcRenderer.removeListener(EVT.aiDelta, listener)
      }
    },
    onDone: (callback) => {
      const listener = (_event: unknown, payload: AiStreamDone): void => callback(payload)
      ipcRenderer.on(EVT.aiDone, listener)
      return () => {
        ipcRenderer.removeListener(EVT.aiDone, listener)
      }
    }
  },
  attachment: {
    save: (input) => call(CH.attachment.save, input)
  },
  pool: {
    list: () => call(CH.pool.list),
    create: (input) => call(CH.pool.create, input),
    save: (dataset) => call(CH.pool.save, dataset),
    remove: (id) => call(CH.pool.remove, id),
    exportCsv: (input) => call(CH.pool.exportCsv, input),
    importCsv: (targetPath) => call(CH.pool.importCsv, targetPath)
  },
  file: {
    save: (input) => call(CH.file.save, input)
  },
  constants: {
    listCustom: () => call(CH.constants.listCustom),
    saveCustom: (input) => call(CH.constants.saveCustom, input),
    removeCustom: (id) => call(CH.constants.removeCustom, id),
    lookup: (query) => call(CH.constants.lookup, query)
  },
  matlab: {
    detect: () => call(CH.matlab.detect),
    getConfig: () => call(CH.matlab.getConfig),
    saveConfig: (patch) => call(CH.matlab.saveConfig, patch),
    browse: () => call(CH.matlab.browse),
    test: (path) => call(CH.matlab.test, path),
    run: (input) => call(CH.matlab.run, input),
    cancel: () => call(CH.matlab.cancel),
    openRunDir: (dir) => call(CH.matlab.openRunDir, dir),
    listProjects: () => call(CH.matlab.listProjects),
    getProject: (id) => call(CH.matlab.getProject, id),
    createProject: (input) => call(CH.matlab.createProject, input),
    saveProject: (patch) => call(CH.matlab.saveProject, patch),
    duplicateProject: (id, name) => call(CH.matlab.duplicateProject, id, name),
    deleteProject: (id) => call(CH.matlab.deleteProject, id),
    openProjectDir: (id) => call(CH.matlab.openProjectDir, id),
    loadRun: (runId) => call(CH.matlab.loadRun, runId)
  },
  chat: {
    list: () => call(CH.chat.list),
    get: (id) => call(CH.chat.get, id),
    create: (input) => call(CH.chat.create, input),
    save: (session) => call(CH.chat.save, session),
    rename: (id, title) => call(CH.chat.rename, id, title),
    remove: (id) => call(CH.chat.remove, id)
  },
  tool: {
    open: (toolId) => call(CH.tool.open, toolId),
    close: () => call(CH.tool.close),
    getState: () => call(CH.tool.state),
    setTool: (toolId) => call(CH.tool.setTool, toolId),
    setSize: (width, height) => call(CH.tool.setSize, width, height),
    togglePin: () => call(CH.tool.togglePin),
    dock: (side) => call(CH.tool.dock, side),
    undock: () => call(CH.tool.undock),
    onState: (callback) => {
      const listener = (_event: unknown, state: ToolWindowState): void => callback(state)
      ipcRenderer.on(EVT.toolState, listener)
      return () => {
        ipcRenderer.removeListener(EVT.toolState, listener)
      }
    },
    onLoadTool: (callback) => {
      const listener = (_event: unknown, toolId: string): void => callback(toolId)
      ipcRenderer.on(EVT.toolLoad, listener)
      return () => {
        ipcRenderer.removeListener(EVT.toolLoad, listener)
      }
    }
  },
  app: {
    info: () => call(CH.app.info),
    openDataDir: () => call(CH.app.openDataDir),
    copyText: (text) => call(CH.app.copyText, text),
    openExternal: (url) => call(CH.app.openExternal, url),
    backup: () => call(CH.app.backup),
    checkUpdate: (feedUrl) => call(CH.app.checkUpdate, feedUrl),
    setZoom: (factor) => call(CH.app.setZoom, factor),
    windowAction: (action) => call(CH.app.windowAction, action),
    onWindowState: (callback) => {
      const listener = (_event: unknown, state: WindowState): void => callback(state)
      ipcRenderer.on(EVT.windowState, listener)
      return () => {
        ipcRenderer.removeListener(EVT.windowState, listener)
      }
    },
    pickFiles: (kind) => call(CH.app.pickFiles, kind),
    clearData: (input) => call(CH.app.clearData, input),
    onMenuAction: (callback) => {
      const listener = (_event: unknown, action: MenuAction): void => callback(action)
      ipcRenderer.on(EVT.menu, listener)
      return () => {
        ipcRenderer.removeListener(EVT.menu, listener)
      }
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
