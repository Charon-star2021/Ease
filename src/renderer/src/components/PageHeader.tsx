import type { ReactNode } from 'react'
import { WindowControls } from './WindowControls'

interface Props {
  title: string
  subtitle?: string
  children?: ReactNode
}

/** 页面头部：左侧标题、右侧操作；整条作为窗口拖拽区 */
export function PageHeader({ title, subtitle, children }: Props) {
  return (
    <header className="page-header drag">
      <div className="page-heading">
        <div className="page-title">{title}</div>
        {subtitle ? <div className="page-sub">{subtitle}</div> : null}
      </div>
      {children ? <div className="header-actions no-drag">{children}</div> : null}
      <WindowControls />
    </header>
  )
}
