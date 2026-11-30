import { currentLocale, tx } from './text'

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ')
}

const pad = (n: number): string => String(n).padStart(2, '0')

function parse(iso: string): Date | null {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * 「11月26日」这类日期交给 Intl，各语言的月序、缩写、标点都符合本地习惯，
 * 比自己拼「{月}月{日}日」再逐语翻译稳。中文走 zh-CN 才有「11月26日」的写法。
 */
function formatDay(date: Date, withYear: boolean): string {
  try {
    return new Intl.DateTimeFormat(currentLocale(), {
      year: withYear ? 'numeric' : undefined,
      month: currentLocale() === 'zh-CN' ? 'numeric' : 'short',
      day: 'numeric'
    }).format(date)
  } catch {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }
}

/** 列表场景：刚刚 / 12 分钟前 / 3 小时前 / 昨天 14:20 / 11月26日 */
export function formatRelative(iso: string): string {
  const date = parse(iso)
  if (!date) return '—'
  const diff = Date.now() - date.getTime()
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour

  if (diff < 0) return tx('刚刚')
  if (diff < minute) return tx('刚刚')
  if (diff < hour) return tx('{v1} 分钟前', { v1: Math.floor(diff / minute) })
  if (diff < day) return tx('{v1} 小时前', { v1: Math.floor(diff / hour) })

  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (diff < 2 * day) return tx('昨天 {v1}', { v1: time })
  if (diff < 7 * day) return tx('{v1} 天前', { v1: Math.floor(diff / day) })
  return formatDay(date, date.getFullYear() !== new Date().getFullYear())
}

export function formatDateTime(iso: string): string {
  const date = parse(iso)
  if (!date) return '—'
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
}

/** 今天 / 昨天 / 2026-11-27，用于实验日期默认值展示 */
export function todayISO(): string {
  const now = new Date()
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
