import { parseNumber } from './sigfig'

/**
 * 数字与标签的「好看一点」的呈现规则（三端共用）。
 *
 * 两件事：
 *   1. 科学计数法用 1.31×10⁻⁴，不用 1.31E-4 —— 报告、表格、聊天里都按这个显示；
 *   2. 列名里的 `s_i` / `J_thi` / `T^2` 拆成上下标，交给界面用 <sub>/<sup> 渲染。
 *
 * 只做「显示」：数据本身仍按用户原样存（CSV 导出、回写都还是纯文本），
 * 免得把上标字符写进数据文件后 Excel 打不开。
 */

export interface ScriptPart {
  text: string
  script?: 'sub' | 'sup'
}

export interface SciParts {
  mantissa: string
  exponent: number
}

const SUPERSCRIPT: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '-': '⁻',
  '+': '⁺',
  '.': '·'
}

const SUBSCRIPT: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '-': '₋',
  '+': '₊',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  h: 'ₕ',
  i: 'ᵢ',
  j: 'ⱼ',
  k: 'ₖ',
  l: 'ₗ',
  m: 'ₘ',
  n: 'ₙ',
  o: 'ₒ',
  p: 'ₚ',
  r: 'ᵣ',
  s: 'ₛ',
  t: 'ₜ',
  u: 'ᵤ',
  v: 'ᵥ',
  x: 'ₓ'
}

export const toSuperscript = (text: string): string =>
  [...text].map((char) => SUPERSCRIPT[char] ?? char).join('')

export const toSubscript = (text: string): string =>
  [...text].map((char) => SUBSCRIPT[char] ?? char).join('')

/** 这个文本看起来已经是科学计数法（模型/Excel 常见写法） */
const EXPLICIT_SCI = /^[+-]?(\d+(\.\d*)?|\.\d+)\s*(?:[eE]|[×xX*]\s*10\s*\^?)\s*[+-]?[\d⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+$/

/** 原文里的有效数字位数，用来决定尾数留几位（1.31E-4 仍是 3 位，不会被写成 1.3） */
function significantCount(text: string): number {
  const mantissa = text
    .trim()
    .replace(/[×xX*]\s*10.*$/, '')
    .replace(/[eE].*$/, '')
    .replace(/^[+-]/, '')
    .replace('.', '')
  const trimmed = mantissa.replace(/^0+/, '')
  if (trimmed === '') return 1
  return Math.min(12, trimmed.length)
}

/**
 * 数字 → { 尾数, 指数 }。
 * 返回 null 表示「不需要用科学计数法」或「压根不是数」。
 *
 * 什么时候用：原文本来就是 E 记法（用户/Excel 已经这么写了），
 * 或者量级太极端（≥1e7 或 <1e-3）。中间那些按原样显示更好读。
 */
export function sciParts(raw: string): SciParts | null {
  const text = raw.trim()
  if (!text) return null

  const parsed = parseNumber(text)
  if (!parsed || !Number.isFinite(parsed.value) || parsed.value === 0) return null

  const explicit = EXPLICIT_SCI.test(text)
  const magnitude = Math.floor(Math.log10(Math.abs(parsed.value)))
  if (!explicit && magnitude > -4 && magnitude < 7) return null

  let exponent = magnitude
  const digits = explicit ? significantCount(text) : Math.max(2, significantCount(text))
  let mantissa = parsed.value / 10 ** exponent

  // 四舍五入可能把 9.99 顶成 10.0，这时退一位
  if (Math.abs(mantissa) >= 10) {
    exponent += 1
    mantissa = parsed.value / 10 ** exponent
  }

  const decimals = Math.max(0, Math.min(10, digits - 1))
  let body = mantissa.toFixed(decimals)
  // 去掉多余的 0，但至少保留一位小数以外的整数部分
  if (body.includes('.')) body = body.replace(/0+$/, '').replace(/\.$/, '')

  return { mantissa: body, exponent }
}

/** 纯文本版：1.31×10⁻⁴（聊天正文、导出文本里用） */
export function sciText(raw: string): string | null {
  const parts = sciParts(raw)
  if (!parts) return null
  return `${parts.mantissa}×10${toSuperscript(String(parts.exponent))}`
}

/** 单元格显示：能转就转，转不了原样返回 */
export function displayNumber(raw: string): string {
  return sciText(raw) ?? raw
}

// 括号不进下标/上标：`m^2)` 里的右括号要留在外面，否则会变成 m²⁾
const SCRIPT_RE = /([_^])(?:\{([^}]*)\}|([A-Za-z0-9+\-=]+))/g

/**
 * 把 `s_i`、`J_thi`、`T^2`、`x_{max}` 拆成「正文 + 上/下标」段。
 * 认不出就整段当正文返回，界面照原样渲染。
 */
export function scriptParts(text: string): ScriptPart[] {
  const parts: ScriptPart[] = []
  let cursor = 0
  SCRIPT_RE.lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = SCRIPT_RE.exec(text)) !== null) {
    const start = match.index
    if (start > cursor) parts.push({ text: text.slice(cursor, start) })
    const body = match[2] ?? match[3] ?? ''
    if (body) {
      parts.push({ text: body, script: match[1] === '_' ? 'sub' : 'sup' })
    }
    cursor = start + match[0].length
  }

  if (cursor < text.length) parts.push({ text: text.slice(cursor) })
  return parts.length > 0 ? parts : [{ text }]
}

/** 纯文本版标签：sᵢ、Jₜₕᵢ、T²（不便渲染 JSX 的地方用） */
export function scriptText(text: string): string {
  return scriptParts(text)
    .map((part) =>
      part.script === 'sub'
        ? toSubscript(part.text)
        : part.script === 'sup'
          ? toSuperscript(part.text)
          : part.text
    )
    .join('')
}

/** 列头显示：先拆上下标，再把里面的数字按科学计数法写（如 波长 λ/nm 不会被动）*/
export function labelText(text: string): string {
  return scriptText(text)
}
