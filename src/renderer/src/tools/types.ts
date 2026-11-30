import type { ComponentType } from 'react'
import type { ToastTone } from '../components/Toast'

/**
 * 每个基础工具组件都会拿到这组 props。
 * 刻意保持最小：工具是纯计算单元，不直接读写报告数据；
 * 需要落库或写进报告时，后续在这里加回调（如 onInsertToReport），由页面统一注入。
 */
export interface ToolProps {
  notify: (text: string, tone?: ToastTone) => void
}

export type ToolComponent = ComponentType<ToolProps>
