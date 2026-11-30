import { tx } from '../lib/text'
import { useEffect, type ReactNode } from 'react'
import { Icon } from './Icon'

interface ModalProps {
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  wide?: boolean
  onClose: () => void
}

/** 通用弹层：ESC 关闭、点击遮罩关闭（点击内容区不关闭） */
export function Modal({ title, description, children, footer, wide, onClose }: ModalProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="modal-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className={wide ? 'modal wide' : 'modal'} role="dialog" aria-modal="true">
        <div className="modal-header">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: 1 }}>{title}</span>
            <button className="btn ghost icon sm" onClick={onClose} aria-label={tx('关闭')}>
              <Icon name="close" size={14} />
            </button>
          </h3>
          {description ? <p>{description}</p> : null}
        </div>
        {children ? <div className="modal-body">{children}</div> : null}
        {footer ? <div className="modal-footer">{footer}</div> : null}
      </div>
    </div>
  )
}
