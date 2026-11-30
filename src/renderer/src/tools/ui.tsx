import { tx } from '../lib/text'
import type { ReactNode } from 'react'
import { Icon } from '../components/Icon'

/**
 * 工具 UI 原子组件：让后续每个工具都长得一样，不必各写一套样式。
 * 只放真正通用的三件套——输入项、结果展示、按钮行。
 */

/**
 * 复制文本。
 *
 * 优先走主进程剪贴板：渲染进程的 navigator.clipboard 依赖窗口焦点与权限，
 * 窗口失焦时（例如从别的窗口切回来点一下）会静默失败；
 * 主进程的 clipboard.writeText 没有这些限制。两条路都断了才退回 textarea。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false
  try {
    if (window.api?.app?.copyText) {
      await window.api.app.copyText(text)
      return true
    }
  } catch {
    /* 主进程失败，继续尝试浏览器 API */
  }
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const area = document.createElement('textarea')
      area.value = text
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(area)
      return ok
    } catch {
      return false
    }
  }
}

interface FieldProps {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  /** 单位后缀，如 mm / Ω */
  unit?: string
  hint?: string
  /** 一行多列时用 flex 比例控制宽度 */
  grow?: number
  disabled?: boolean
}

export function ToolField({
  label,
  value,
  onChange,
  placeholder,
  unit,
  hint,
  grow,
  disabled
}: FieldProps) {
  return (
    <label className="tool-field" style={grow ? { flexGrow: grow, flexBasis: 0 } : undefined}>
      <span className="tool-field-label">{label}</span>
      <span className="tool-field-input">
        <input
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        {unit ? <span className="tool-field-unit">{unit}</span> : null}
      </span>
      {hint ? <span className="tool-field-hint">{hint}</span> : null}
    </label>
  )
}

interface ResultProps {
  label: string
  value: ReactNode
  unit?: string
  /** 传入即显示复制按钮 */
  copyText?: string
  onCopied?: () => void
  tone?: 'default' | 'muted'
}

export function ToolResult({
  label,
  value,
  unit,
  copyText,
  onCopied,
  tone = 'default'
}: ResultProps) {
  const copy = async () => {
    if (!copyText) return
    await copyToClipboard(copyText)
    onCopied?.()
  }

  return (
    <div className={tone === 'muted' ? 'tool-result muted' : 'tool-result'}>
      <span className="tool-result-label">{label}</span>
      <span className="tool-result-value">
        {value}
        {unit ? <em className="tool-result-unit">{unit}</em> : null}
      </span>
      {copyText ? (
        <button className="btn ghost icon sm" title={tx('复制结果')} onClick={() => void copy()}>
          <Icon name="copy" size={13} />
        </button>
      ) : null}
    </div>
  )
}

/** 一行并排若干输入项 */
export function ToolRow({ children }: { children: ReactNode }) {
  return <div className="tool-row">{children}</div>
}
