import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { ToolWindow } from './ToolWindow'
import './styles/global.css'

/** 旧的本地存储前缀（改名 EaseLab 之前），首次启动搬到新前缀，不覆盖已有新值 */
const LEGACY_PREFIX = 'easy-report:'
const PREFIX = 'easelab:'

function migrateLocalKeys(): void {
  try {
    const legacyKeys: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key && key.startsWith(LEGACY_PREFIX)) legacyKeys.push(key)
    }
    for (const key of legacyKeys) {
      const value = localStorage.getItem(key)
      const next = `${PREFIX}${key.slice(LEGACY_PREFIX.length)}`
      if (value !== null && localStorage.getItem(next) === null) localStorage.setItem(next, value)
    }
  } catch {
    // 隐私模式 / 存储被禁用时直接跳过，不影响功能
  }
}

migrateLocalKeys()

const container = document.getElementById('root')
if (!container) throw new Error('未找到 #root 挂载点')

/**
 * 同一个渲染包有两个入口：
 *   - 主窗口：什么都不带
 *   - 悬浮工具窗：主进程加载时带 #/tool/<id>
 */
const toolMatch = /#\/tool\/([A-Za-z0-9_-]+)/.exec(window.location.hash)

createRoot(container).render(
  <StrictMode>
    {toolMatch ? <ToolWindow toolId={toolMatch[1]} /> : <App />}
  </StrictMode>
)
