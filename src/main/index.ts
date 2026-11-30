import { app, BrowserWindow, shell, Menu } from 'electron'
import { join } from 'node:path'
import { registerIpcHandlers } from './ipc'
import { buildAppMenu } from './menu'
import { registerAssetScheme, handleAssetProtocol } from './assetProtocol'
import { getState } from './store/database'
import * as chatService from './services/chatService'
import { migrateLegacyData } from './store/paths'
import { APP_NAME } from '@shared/constants'
import { EVT } from '@shared/channels'

const isDev = !app.isPackaged

/**
 * 应用名在这里钉死：Electron 默认读 package.json 的 name/productName，
 * 但用脚本方式启动（验证脚手架）时会拿到 Electron 本身。
 * 显式设置后，userData（%APPDATA%/EaseLab）与关于信息都稳定。
 */
app.setName(APP_NAME)

// 自定义协议必须在 ready 之前声明
registerAssetScheme()

/** 只允许停留在本地页面 / 开发服务器，其余导航交给系统浏览器 */
/**
 * 输入框 / 文本域的原生右键菜单：剪切、复制、粘贴、全选。
 *
 * 消息气泡上的「复制 / 引用 / 修改 / 重做」由渲染层自绘菜单负责，
 * 这里只接可编辑控件，两边不抢。标签不写死，交给系统按语言本地化。
 */
function registerEditContextMenu(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('context-menu', (_menuEvent, params) => {
      if (!params.isEditable) return
      const window = BrowserWindow.fromWebContents(contents)
      const menu = Menu.buildFromTemplate([
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll' }
      ])
      menu.popup(window ? { window } : undefined)
    })
  })
}

function isInternalUrl(url: string): boolean {
  const devServer = process.env['ELECTRON_RENDERER_URL']
  if (devServer && url.startsWith(devServer)) return true
  return url.startsWith('file://')
}

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    show: false,
    backgroundColor: '#f2f3f5',
    /*
     * 自绘标题栏：不用系统的 titleBarOverlay。
     * 系统画的那三个按钮只是给覆盖层上色，主题一换就容易露一块白，
     * 所以按钮也交给渲染层画（见 components/WindowControls.tsx）。
     */
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })

  window.once('ready-to-show', () => window.show())

  // 自绘按钮要知道现在是最大化还是还原（图标要变），状态变化时推给渲染层
  const sendWindowState = (): void => {
    if (window.isDestroyed()) return
    window.webContents.send(EVT.windowState, {
      maximized: window.isMaximized(),
      fullScreen: window.isFullScreen()
    })
  }
  window.on('maximize', sendWindowState)
  window.on('unmaximize', sendWindowState)
  window.on('enter-full-screen', sendWindowState)
  window.on('leave-full-screen', sendWindowState)
  window.webContents.on('did-finish-load', sendWindowState)

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    if (!isInternalUrl(url)) {
      event.preventDefault()
      void shell.openExternal(url)
    }
  })

  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (isDev && devServerUrl) {
    void window.loadURL(devServerUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return window
}

// 同一时间只允许一个实例，避免两个进程同时写 app-data.json
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows()
    if (window) {
      if (window.isMinimized()) window.restore()
      window.focus()
    }
  })

  app.whenReady().then(() => {
    migrateLegacyData() // 应用改名前后的数据目录迁移，必须先于任何读写
    getState() // 首次启动即初始化数据文件与内置模板
    chatService.seedExampleChatIfFresh() // 新装时放一段示例对话，删掉不再出现
    handleAssetProtocol()
    registerIpcHandlers()
    buildAppMenu()
    registerEditContextMenu()
    createMainWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
