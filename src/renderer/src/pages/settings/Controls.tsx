import { tx } from '../../lib/text'
import type { ReactNode } from 'react'
import { Icon, type IconName } from '../../components/Icon'
import { cx } from '../../lib/format'

/**
 * 设置页的通用控件。
 * 统一在这里定义，是为了让 10 个分组的行高、留白、开关尺寸完全一致——
 * 设置页最容易做「花」的地方就是每个面板各写一套控件。
 */

export function Panel({
  icon,
  title,
  desc,
  children
}: {
  icon: IconName
  title: string
  desc?: string
  children: ReactNode
}) {
  return (
    <section className="sp-card">
      <header className="sp-card-head">
        <span className="sp-card-icon">
          <Icon name={icon} size={14} />
        </span>
        <div>
          <h3>{title}</h3>
          {desc ? <p>{desc}</p> : null}
        </div>
      </header>
      <div className="sp-rows">{children}</div>
    </section>
  )
}

export function Row({
  label,
  hint,
  children,
  stack
}: {
  label: string
  hint?: ReactNode
  children: ReactNode
  /** 控件需要整行（长输入框、文本框）时用 */
  stack?: boolean
}) {
  return (
    <div className={cx('sp-row', stack && 'stack')}>
      <div className="sp-row-text">
        <b>{label}</b>
        {hint ? <span>{hint}</span> : null}
      </div>
      <div className="sp-row-ctl">{children}</div>
    </div>
  )
}

export function Toggle({
  value,
  onChange,
  disabled
}: {
  value: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
}) {
  return (
    <button
      className={cx('switch', value && 'on')}
      onClick={() => onChange(!value)}
      disabled={disabled}
      aria-pressed={value}
      aria-label={tx('切换')}
    />
  )
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange
}: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (next: T) => void
}) {
  return (
    <div className="seg">
      {options.map((option) => (
        <button
          key={String(option.value)}
          className={cx('seg-item', value === option.value && 'active')}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Slider({
  value,
  min,
  max,
  step,
  onChange,
  format
}: {
  value: number
  min: number
  max: number
  step: number
  onChange: (next: number) => void
  format?: (value: number) => string
}) {
  return (
    <div className="sp-slider">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="sp-slider-value">{format ? format(value) : value}</span>
    </div>
  )
}

export function TextInput({
  value,
  onChange,
  placeholder,
  type = 'text',
  mono,
  wide
}: {
  value: string
  onChange: (next: string) => void
  placeholder?: string
  type?: 'text' | 'password' | 'email' | 'number' | 'url'
  mono?: boolean
  wide?: boolean
}) {
  return (
    <input
      className={cx('input', mono && 'sp-mono', wide && 'sp-wide')}
      type={type}
      value={value}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      spellCheck={false}
      autoComplete="off"
    />
  )
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix
}: {
  value: number
  onChange: (next: number) => void
  min: number
  max: number
  step?: number
  suffix?: string
}) {
  return (
    <div className="sp-number">
      <input
        className="input"
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const next = Number(event.target.value)
          if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, next)))
        }}
      />
      {suffix ? <span>{suffix}</span> : null}
    </div>
  )
}

export function TextArea({
  value,
  onChange,
  placeholder,
  rows = 3
}: {
  value: string
  onChange: (next: string) => void
  placeholder?: string
  rows?: number
}) {
  return (
    <textarea
      className="input sp-textarea"
      value={value}
      rows={rows}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      spellCheck={false}
    />
  )
}

export function Note({
  tone = 'muted',
  children
}: {
  tone?: 'muted' | 'ok' | 'warn' | 'error'
  children: ReactNode
}) {
  return <div className={cx('sp-note', tone !== 'muted' && `is-${tone}`)}>{children}</div>
}
