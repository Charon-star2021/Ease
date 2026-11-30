import { Icon } from './Icon'

export type ToastTone = 'info' | 'success' | 'error'

export interface ToastItem {
  id: number
  text: string
  tone: ToastTone
}

const ICON = { info: 'info', success: 'check', error: 'close' } as const

export function ToastLayer({ items }: { items: ToastItem[] }) {
  if (items.length === 0) return null
  return (
    <div className="toast-layer">
      {items.map((item) => (
        <div key={item.id} className={`toast ${item.tone}`}>
          <Icon name={ICON[item.tone]} size={14} />
          <span>{item.text}</span>
        </div>
      ))}
    </div>
  )
}
