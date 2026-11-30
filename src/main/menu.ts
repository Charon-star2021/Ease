import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { APP_NAME } from '@shared/constants'
import { EVT, type MenuAction } from '@shared/channels'

function dispatch(action: MenuAction): void {
  const target = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  target?.webContents.send(EVT.menu, action)
}

const isMac = process.platform === 'darwin'

/** 原生菜单：把「新建 / 保存 / 导出」做成快捷键，同时保留开发者工具入口 */
export function buildAppMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.getName(),
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { type: 'separator' as const },
              { role: 'quit' as const }
            ]
          }
        ]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '新建对话',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => dispatch('new-chat')
        },
        {
          label: '新建报告',
          accelerator: 'CmdOrCtrl+N',
          click: () => dispatch('new-report')
        },
        {
          label: '保存',
          accelerator: 'CmdOrCtrl+S',
          click: () => dispatch('save')
        },
        { type: 'separator' },
        {
          label: '导出为 PDF',
          accelerator: 'CmdOrCtrl+Shift+E',
          click: () => dispatch('export-pdf')
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: '关闭窗口' } : { role: 'quit', label: '退出' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        {
          label: '设置',
          accelerator: 'CmdOrCtrl+,',
          click: () => dispatch('settings')
        },
        { type: 'separator' },
        { role: 'minimize', label: '最小化' },
        { role: 'close', label: '关闭窗口' }
      ]
    },
    {
      label: '帮助',
      submenu: [{ label: `关于 ${APP_NAME}`, click: () => dispatch('about') }]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
