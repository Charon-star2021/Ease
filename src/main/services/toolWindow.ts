import { BrowserWindow, screen, shell } from 'electron'
import { join } from 'node:path'
import { EVT } from '@shared/channels'
import type { ToolWindowState } from '@shared/types'

/**
 * 悬浮工具窗。
 *
 * 一个独立的无边框置顶小窗，只渲染一个工具（hash: #/tool/<id>）。
 * 这里负责三件渲染进程做不了的事：
 *   1. 窗口尺寸的上下限（360×420 ~ 1120×1500，再夹到当前屏幕可用区内）；
 *   2. 拖到屏幕左/右边缘时收成一条 30px 的竖条（贴边吸附）；
 *   3. 置顶开关。
 * 渲染进程只发意图，所有几何计算都在主进程，避免多显示器/缩放比下的偏差。
 */

const MIN_WIDTH = 360
const MIN_HEIGHT = 420
const MAX_WIDTH = 1120
const MAX_HEIGHT = 1500

/** 贴边后留下的窄条宽度与高度 */
const DOCK_WIDTH = 30
const DOCK_HEIGHT = 148
/** 拖到离屏幕边缘多少像素内触发吸附 */
const SNAP_DISTANCE = 12

let win: BrowserWindow | null = null
let toolId = 'calculator'
let docked: 'left' | 'right' | null = null
let pinned = true
/** 贴边前的窗口位置，还原时用 */
let restoreBounds: Electron.Rectangle | null = null
/**
 * 程序化改 bounds 时不要被自己的 move 监听再吸一次。
 * 'move' 事件是异步派发的，同步的布尔标记挡不住，所以用一个时间窗。
 */
let programmaticUntil = 0
let moveTimer: NodeJS.Timeout | null = null

/** 贴着屏幕边缘留一点缝，避免「程序化挪到边上 → 又被判定为拖到边上」 */
const EDGE_GAP = 10

function markProgrammatic(): void {
  programmaticUntil = Date.now() + 500
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/** 当前窗口所在的显示器可用区（已排除任务栏） */
function areaFor(bounds: Electron.Rectangle): Electron.Rectangle {
  return screen.getDisplayMatching(bounds).workArea
}

function currentState(): ToolWindowState {
  if (!win || win.isDestroyed()) {
    return { toolId, docked, pinned, width: 0, height: 0 }
  }
  const bounds = win.getBounds()
  return { toolId, docked, pinned, width: bounds.width, height: bounds.height }
}

function notify(): void {
  const state = currentState()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(EVT.toolState, state)
  }
}

function requireWindow(): BrowserWindow {
  if (!win || win.isDestroyed()) throw new Error('悬浮窗没有打开')
  return win
}

function loadTool(window: BrowserWindow, id: string): void {
  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (devServerUrl) {
    void window.loadURL(`${devServerUrl}#/tool/${id}`)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), { hash: `/tool/${id}` })
  }
}

/**
 * 双栏布局的工具（左侧参数栏 276px + 右侧结果区）在 480 宽下会挤，
 * 这些工具默认开宽一点；其余单栏工具用 480 就够。
 */
const WIDE_TOOLS = new Set(['sigfig', 'validator', 'matlab'])
const NARROW_WIDTH = 480
const WIDE_WIDTH = 760

/** 默认位置：主屏右侧偏下，避开主窗口正中，又不挡标题栏 */
function defaultBounds(id: string): Electron.Rectangle {
  const area = screen.getPrimaryDisplay().workArea
  const height = clamp(area.height - 160, MIN_HEIGHT, 800)
  const wanted = WIDE_TOOLS.has(id) ? WIDE_WIDTH : NARROW_WIDTH
  const width = clamp(wanted, MIN_WIDTH, area.width - 80)
  return {
    x: area.x + area.width - width - 36,
    y: area.y + Math.round((area.height - height) / 2),
    width,
    height
  }
}

/** 拖到边缘就收起来：这是「靠边最小化吸附」的实现 */
function maybeSnap(): void {
  if (!win || win.isDestroyed() || docked) return
  if (Date.now() < programmaticUntil) return
  const bounds = win.getBounds()
  const area = areaFor(bounds)
  if (bounds.x <= area.x + SNAP_DISTANCE) dockToolWindow('left')
  else if (bounds.x + bounds.width >= area.x + area.width - SNAP_DISTANCE) dockToolWindow('right')
}

function scheduleSnapCheck(): void {
  if (moveTimer) clearTimeout(moveTimer)
  moveTimer = setTimeout(() => {
    moveTimer = null
    maybeSnap()
  }, 180)
}

export function openToolWindow(id: string): ToolWindowState {
  if (win && !win.isDestroyed()) {
    toolId = id
    win.webContents.send(EVT.toolLoad, id)
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    notify()
    return currentState()
  }

  toolId = id
  docked = null
  restoreBounds = null
  const bounds = defaultBounds(id)

  win = new BrowserWindow({
    ...bounds,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    maxWidth: MAX_WIDTH,
    maxHeight: MAX_HEIGHT,
    frame: false,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: pinned,
    show: false,
    title: 'EaseLab 工具',
    backgroundColor: '#f2f3f5',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })

  win.once('ready-to-show', () => {
    win?.show()
    win?.setAlwaysOnTop(pinned)
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  win.on('move', scheduleSnapCheck)

  win.on('closed', () => {
    win = null
    docked = null
    restoreBounds = null
    if (moveTimer) {
      clearTimeout(moveTimer)
      moveTimer = null
    }
  })

  loadTool(win, id)
  win.webContents.once('did-finish-load', () => notify())
  return currentState()
}

export function closeToolWindow(): void {
  if (win && !win.isDestroyed()) win.close()
}

export function getToolWindowState(): ToolWindowState {
  return currentState()
}

export function setToolWindowTool(id: string): ToolWindowState {
  const window = requireWindow()
  toolId = id
  if (docked) undockToolWindow()
  window.webContents.send(EVT.toolLoad, id)
  notify()
  return currentState()
}

/** 改尺寸：保持左上角不动，只夹上下限与屏幕可用区 */
export function setToolWindowSize(width: number, height: number): ToolWindowState {
  const window = requireWindow()
  if (docked) undockToolWindow()
  const bounds = window.getBounds()
  const area = areaFor(bounds)
  const nextWidth = clamp(Math.round(width), MIN_WIDTH, Math.min(MAX_WIDTH, area.width - EDGE_GAP))
  const nextHeight = clamp(
    Math.round(height),
    MIN_HEIGHT,
    Math.min(MAX_HEIGHT, area.height - EDGE_GAP)
  )
  const x = clamp(bounds.x, area.x + EDGE_GAP, area.x + area.width - nextWidth - EDGE_GAP)
  const y = clamp(bounds.y, area.y + EDGE_GAP, area.y + area.height - nextHeight - EDGE_GAP)

  markProgrammatic()
  window.setBounds({ x, y, width: nextWidth, height: nextHeight })
  notify()
  return currentState()
}

export function toggleToolWindowPin(): ToolWindowState {
  const window = requireWindow()
  pinned = !pinned
  window.setAlwaysOnTop(pinned)
  notify()
  return currentState()
}

/**
 * 贴边吸附：窗口缩成窄条挂在左/右边缘。
 * 缩到 30px 宽会低于 minWidth，所以要先把最小尺寸放开，还原时再装回去。
 */
export function dockToolWindow(side?: 'left' | 'right'): ToolWindowState {
  const window = requireWindow()
  if (docked) return currentState()

  const bounds = window.getBounds()
  const area = areaFor(bounds)
  const target = side ?? (bounds.x + bounds.width / 2 < area.x + area.width / 2 ? 'left' : 'right')

  restoreBounds = bounds
  if (moveTimer) {
    clearTimeout(moveTimer)
    moveTimer = null
  }

  markProgrammatic()
  window.setMinimumSize(DOCK_WIDTH, DOCK_HEIGHT)
  window.setBounds({
    x: target === 'left' ? area.x : area.x + area.width - DOCK_WIDTH,
    y: clamp(bounds.y + 24, area.y + 24, area.y + area.height - DOCK_HEIGHT - 24),
    width: DOCK_WIDTH,
    height: DOCK_HEIGHT
  })

  docked = target
  notify()
  return currentState()
}

/** 从窄条还原成完整窗口，位置优先用贴边前的位置 */
export function undockToolWindow(): ToolWindowState {
  const window = requireWindow()
  if (!docked) return currentState()

  const area = areaFor(window.getBounds())
  const base = restoreBounds ?? defaultBounds(toolId)
  const width = clamp(base.width, MIN_WIDTH, Math.min(MAX_WIDTH, area.width))
  const height = clamp(base.height, MIN_HEIGHT, Math.min(MAX_HEIGHT, area.height))

  markProgrammatic()
  window.setMinimumSize(MIN_WIDTH, MIN_HEIGHT)
  window.setBounds({
    x: clamp(base.x, area.x, area.x + area.width - width),
    y: clamp(base.y, area.y, area.y + area.height - height),
    width,
    height
  })

  docked = null
  restoreBounds = null
  notify()
  return currentState()
}
