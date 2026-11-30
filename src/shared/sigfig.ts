/**
 * 有效数字与数值修约（纯函数层）。
 *
 * 为什么不用 toPrecision / toFixed：
 *   1. 它们返回的是「数值格式化」，但二进制浮点误差会先污染数值，
 *      再修约就多出无意义的末位（0.1 + 0.2 -> 0.30000000000000004）；
 *   2. 实验室关心的是「写出来的位数」，而不是浮点数本身。
 * 所以这里全程用十进制字符串做移位、进位与补零，只有展示时才转 Number。
 *
 * 支持三种修约规则：
 *   half-up   四舍五入
 *   half-even 四舍六入五留双（GB/T 8170 推荐，避免系统偏大）
 *   truncate  截断（直接舍去）
 */
import { t } from './i18nPhrases'

export type RoundMode = 'half-up' | 'half-even' | 'truncate'
export type NumberStyle = 'auto' | 'plain' | 'scientific'

export interface ParsedNumber {
  /** 原样输入 */
  raw: string
  /** 规范化后的写法（排错用） */
  normalized: string
  sign: '' | '-'
  /** 去掉符号与小数点的数字串，可能带前导零 */
  digits: string
  /** 小数点前的位数：value = digits × 10^(pointPos - digits.length) */
  pointPos: number
  /** 是否写有小数点（1200 与 1200. 的有效位数含义不同） */
  hasDot: boolean
  /** 原写法里的指数（×10^n 已并入 pointPos，这里保留原值便于展示） */
  exponent: number
  value: number
}

const SUPERSCRIPT_TO_DIGIT: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
  '⁺': '+'
}

const DIGIT_TO_SUPERSCRIPT: Record<string, string> = {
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
  '+': '⁺'
}

export function toSuperscript(text: string): string {
  return [...text].map((char) => DIGIT_TO_SUPERSCRIPT[char] ?? char).join('')
}

/** 把 ×10^ 与上标指数统一成 e 记法，后面只用一个正则 */
function normalizeForParse(raw: string): string {
  let text = raw.trim().replace(/[\u00a0\u3000\s]/g, '')
  text = text.replace(/[×xX*]\s*10\s*(?:\^|\*\*)?/g, 'e')
  text = text.replace(/[⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (match) =>
    [...match].map((char) => SUPERSCRIPT_TO_DIGIT[char] ?? char).join('')
  )
  return text.replace(/[−–—]/g, '-')
}

/**
 * 解析一个数。
 * 允许：-1.20 / .5 / 1200. / 6.02e23 / 6.02×10²³ / 1.5E-3
 * 不接受千分位、百分号、单位（这些属于文本，交给调用方剥离）。
 */
export function parseNumber(raw: string): ParsedNumber | null {
  if (typeof raw !== 'string') return null
  const normalized = normalizeForParse(raw)
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(normalized)
  if (!match) return null

  const [, signText, intText, fracText = '', expText] = match
  if (!intText && !fracText) return null

  const hasDot = normalized.includes('.')
  const exponent = expText === undefined ? 0 : Number(expText)
  if (!Number.isFinite(exponent) || Math.abs(exponent) > 400) return null

  const digits = `${intText}${fracText}`
  if (!digits) return null
  const pointPos = intText.length + exponent
  const value = Number(`${signText}${intText || '0'}.${fracText || '0'}e${exponent}`)
  if (!Number.isFinite(value)) return null

  return {
    raw,
    normalized,
    sign: signText === '-' ? '-' : '',
    digits,
    pointPos,
    hasDot,
    exponent,
    value
  }
}

/* -------------------------------- 位数判定 -------------------------------- */

export interface NumberInfo {
  parsed: ParsedNumber
  /** 有效数字位数；0 表示全零（位数无意义） */
  digits: number
  /** 小数位数（科学计数法按实际数值的定点写法算） */
  decimals: number
  /** 整数末尾的零是否有效不明确，例如 1500 */
  ambiguous: boolean
  /** 全部为零，例如 0.000 */
  zero: boolean
  /** 末位有效数字的 10 的幂（2.50 -> -2） */
  lastPlace: number
}

/**
 * 数有效数字。规则与实验课一致：
 *   - 前导零不算，夹在中间的零算，末尾的零「有小数点就算」；
 *   - 整数末尾的零含义不明确（1500 可能是 2/3/4 位），标记 ambiguous；
 *   - 全零写法（0.000）没有有效数字，单独标记。
 */
export function analyzeNumber(raw: string): NumberInfo | null {
  const parsed = parseNumber(raw)
  if (!parsed) return null

  const { digits, pointPos, hasDot } = parsed
  const first = digits.search(/[1-9]/)

  if (first < 0) {
    return {
      parsed,
      digits: 0,
      decimals: Math.max(0, digits.length - pointPos),
      ambiguous: false,
      zero: true,
      lastPlace: pointPos - digits.length
    }
  }

  let significant = digits.length - first
  let ambiguous = false
  if (!hasDot) {
    const trimmed = digits.slice(first).replace(/0+$/, '')
    if (trimmed.length !== significant) {
      ambiguous = true
      significant = Math.max(1, trimmed.length)
    }
  }

  return {
    parsed,
    digits: significant,
    decimals: Math.max(0, digits.length - pointPos),
    ambiguous,
    zero: false,
    lastPlace: pointPos - (first + significant)
  }
}

/* --------------------------------- 修约 --------------------------------- */

export interface RoundResult {
  text: string
  plain: string
  value: number
  /** 修约后有效数字位数 */
  digits: number
  /** 末位的 10 的幂 */
  lastPlace: number
  changed: boolean
  /** 靠补零凑出的位数（原数位数不足） */
  padded: boolean
}

function stripLeadingZeros(intPart: string): string {
  return intPart.replace(/^0+(?=\d)/, '')
}

/** 把「有效数字串 + 相对小数点位置」还原成定点写法 */
function toPlainText(digits: string, pointPos: number): string {
  if (pointPos <= 0) {
    return `0.${'0'.repeat(-pointPos)}${digits}`
  }
  if (pointPos >= digits.length) {
    return stripLeadingZeros(`${digits}${'0'.repeat(pointPos - digits.length)}`)
  }
  const intPart = stripLeadingZeros(digits.slice(0, pointPos)) || '0'
  return `${intPart}.${digits.slice(pointPos)}`
}

/** 科学计数法：digits 必须以非零数字开头，pointPos 是相对小数点位置 */
function toScientificText(digits: string, pointPos: number): string {
  const mantissa = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits
  const exponent = pointPos - 1
  return `${mantissa}×10${toSuperscript(String(exponent))}`
}

function shouldRoundUp(next: string | undefined, rest: string, lastKept: string, mode: RoundMode): boolean {
  if (mode === 'truncate' || next === undefined) return false
  if (next > '5') return true
  if (next < '5') return false
  if (mode === 'half-up') return true
  // 四舍六入五留双：5 后面还有非零 -> 进；5 后面全零 -> 看末位奇偶
  if (/[1-9]/.test(rest)) return true
  return Number(lastKept) % 2 === 1
}

/**
 * 在「第 keepEnd 位有效数字之后」切开并修约。
 * 传入的 digits 必须从第一个非零数字开始（前导零已剥离），
 * 这样进位、补零与末位位置的推导才不会被前导零干扰。
 */
function roundDigits(
  digits: string,
  pointPos: number,
  keepEnd: number,
  mode: RoundMode,
  /** 有效数字修约：进位后仍只保留 n 位；小数位修约必须保留进位多出的零（9.96 -> 10.0） */
  trimOnCarry = true
): { digits: string; pointPos: number; changed: boolean; padded: boolean } {
  if (keepEnd <= 0) {
    return { digits: '0', pointPos: 0, changed: true, padded: true }
  }

  let work = digits
  let padded = false
  if (keepEnd > work.length) {
    // 右侧补零不改变数值：pointPos 保持不变即可
    work += '0'.repeat(keepEnd - work.length)
    padded = true
  }

  const next = work[keepEnd]
  const kept = work.slice(0, keepEnd)
  if (next === undefined) {
    return { digits: kept, pointPos, changed: false, padded }
  }

  if (!shouldRoundUp(next, work.slice(keepEnd + 1), kept[kept.length - 1] ?? '0', mode)) {
    return { digits: kept, pointPos, changed: false, padded }
  }

  const chars = kept.split('')
  let carry = 1
  for (let index = chars.length - 1; index >= 0 && carry > 0; index -= 1) {
    const sum = Number(chars[index]) + carry
    chars[index] = String(sum % 10)
    carry = Math.floor(sum / 10)
  }

  let result = chars.join('')
  if (carry > 0) {
    // 999 -> 1000：多出一位，数量级抬一位
    result = `1${result}`
    if (trimOnCarry) result = result.slice(0, keepEnd)
    return { digits: result, pointPos: pointPos + 1, changed: true, padded }
  }

  return { digits: result, pointPos, changed: true, padded }
}

/** 有效数字修约：n 位有效数字 */
export function roundSignificant(
  raw: string,
  n: number,
  mode: RoundMode = 'half-even',
  style: NumberStyle = 'auto',
  pad = false
): RoundResult | null {
  const parsed = parseNumber(raw)
  const info = analyzeNumber(raw)
  if (!parsed || !info) return null

  const target = Math.max(1, Math.min(15, Math.round(n)))

  if (info.zero) {
    const text = target === 1 ? '0' : `0.${'0'.repeat(target - 1)}`
    return {
      text,
      plain: text,
      value: 0,
      digits: 0,
      lastPlace: -(target - 1),
      changed: false,
      padded: false
    }
  }

  const first = parsed.digits.search(/[1-9]/)
  const sig = parsed.digits.slice(first)
  const pointPos = parsed.pointPos - first

  if (target > info.digits && !pad) {
    const plain = toPlainText(sig, pointPos)
    return {
      text: style === 'scientific' ? toScientificText(sig, pointPos) : plain,
      plain,
      value: parsed.value,
      digits: info.digits,
      lastPlace: info.lastPlace,
      changed: false,
      padded: false
    }
  }

  const rounded = roundDigits(sig, pointPos, target, mode)
  const plain = toPlainText(rounded.digits, rounded.pointPos)
  const exponent10 = rounded.pointPos - 1
  const useScientific =
    style === 'scientific' ||
    (style === 'auto' &&
      rounded.digits !== '0' &&
      (exponent10 >= 6 || exponent10 <= -4 || (info.ambiguous && !parsed.hasDot)))

  return {
    text: useScientific ? toScientificText(rounded.digits, rounded.pointPos) : plain,
    plain,
    value: Number(plain),
    digits: target,
    lastPlace: rounded.pointPos - rounded.digits.length,
    changed: rounded.changed,
    padded: rounded.padded || (target > info.digits && pad)
  }
}

/** 小数位修约：保留 p 位小数（不足补零） */
export function roundDecimal(
  raw: string,
  places: number,
  mode: RoundMode = 'half-even',
  style: NumberStyle = 'auto'
): RoundResult | null {
  const parsed = parseNumber(raw)
  const info = analyzeNumber(raw)
  if (!parsed || !info) return null

  const p = Math.max(0, Math.min(15, Math.round(places)))

  if (info.zero) {
    const text = p === 0 ? '0' : `0.${'0'.repeat(p)}`
    return {
      text,
      plain: text,
      value: 0,
      digits: 0,
      lastPlace: -p,
      changed: false,
      padded: false
    }
  }

  const first = parsed.digits.search(/[1-9]/)
  const sig = parsed.digits.slice(first)
  const pointPos = parsed.pointPos - first
  const keepEnd = pointPos + p

  if (keepEnd <= 0) {
    const text = p === 0 ? '0' : `0.${'0'.repeat(p)}`
    return { text, plain: text, value: 0, digits: 0, lastPlace: -p, changed: true, padded: true }
  }

  const rounded = roundDigits(sig, pointPos, keepEnd, mode, false)
  const plain = toPlainText(rounded.digits, rounded.pointPos)
  const digits = rounded.digits.replace(/0+$/, '').length || 1
  const useScientific = style === 'scientific'

  return {
    text: useScientific ? toScientificText(rounded.digits, rounded.pointPos) : plain,
    plain,
    value: Number(plain),
    digits,
    lastPlace: -p,
    changed: rounded.changed,
    padded: rounded.padded
  }
}

/** 修约到 10^place 的整数倍（place = 1 表示修约到十位） */
function roundToPlaceText(value: number, place: number, mode: RoundMode): string {
  if (place <= 0) return roundDecimal(String(value), -place, mode, 'plain')?.plain ?? String(value)
  const parsed = parseNumber(String(value))
  if (!parsed) return String(value)
  const first = parsed.digits.search(/[1-9]/)
  if (first < 0) return '0'
  const sig = parsed.digits.slice(first)
  const pointPos = parsed.pointPos - first
  const rounded = roundDigits(sig, pointPos, pointPos - place, mode, false)
  return toPlainText(rounded.digits, rounded.pointPos)
}

/* ------------------------------ 不确定度对齐 ------------------------------ */

export interface AlignedResult {
  /** 3.46 ± 0.02 */
  text: string
  valueText: string
  uncertaintyText: string
  /** 末位所在的 10 的幂 */
  lastPlace: number
  /** 不确定度实际保留的位数 */
  uncertaintyDigits: number
  note: string
}

/**
 * 不确定度修约（实验报告的标准做法）：
 *   1. 不确定度先修约到 1 位（或 2 位）有效数字；
 *   2. 测量值修约到与不确定度末位相同的位置；
 *   3. 不确定度首位是 1 或 2 时，保留 2 位更稳妥——只提示，不替用户改。
 */
export function alignUncertainty(
  valueRaw: string,
  uRaw: string,
  options: { uDigits?: 1 | 2; mode?: RoundMode } = {}
): AlignedResult | null {
  const valueParsed = parseNumber(valueRaw)
  const uParsed = parseNumber(uRaw)
  if (!valueParsed || !uParsed) return null

  const uValue = Math.abs(uParsed.value)
  if (!Number.isFinite(uValue) || uValue === 0) return null

  const requested: 1 | 2 = options.uDigits ?? 1
  const mode: RoundMode = options.mode ?? 'half-even'
  const uRounded = roundSignificant(String(uValue), requested, mode, 'auto', true)
  if (!uRounded) return null

  const place = uRounded.lastPlace
  const valueText = roundToPlaceText(valueParsed.value, place, mode)

  const lead = String(uValue).replace(/[^1-9]/g, '')[0] ?? '1'
  let note = ''
  if (requested === 2 && Number(lead) >= 3) {
    note = '不确定度首位为 3 以上，通常保留 1 位即可'
  } else if (requested === 1 && (lead === '1' || lead === '2')) {
    note = '不确定度首位为 1 或 2，可考虑保留 2 位'
  }

  return {
    text: `${valueText} ± ${uRounded.text}`,
    valueText,
    uncertaintyText: uRounded.text,
    lastPlace: place,
    uncertaintyDigits: requested,
    note
  }
}

/* -------------------------------- 文本审查 -------------------------------- */

export interface NumberToken {
  raw: string
  start: number
  end: number
  info: NumberInfo | null
}

const NUMBER_TOKEN =
  /(?<![\w.])[+-−]?(?:\d+(?:\.\d*)?|\.\d+)(?:\s*[eE]\s*[+-−]?\d+|\s*[×xX*]\s*10\s*(?:\^|\*\*)?\s*[⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹0-9{} ]+)?/g

/** 从文本中切出所有数值（带位置，便于局部审查与回写） */
export function tokenizeNumbers(text: string): NumberToken[] {
  const tokens: NumberToken[] = []
  NUMBER_TOKEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = NUMBER_TOKEN.exec(text)) !== null) {
    const raw = match[0].replace(/\s+$/, '')
    if (!raw) continue
    tokens.push({
      raw,
      start: match.index,
      end: match.index + raw.length,
      info: analyzeNumber(raw)
    })
  }
  return tokens
}

export type AuditVerdict = 'ok' | 'round' | 'ambiguous' | 'insufficient' | 'zero' | 'invalid'

export interface AuditRow {
  index: number
  raw: string
  start: number
  end: number
  digits: number
  decimals: number
  target: number
  verdict: AuditVerdict
  rounded: string
  note: string
  inScope: boolean
}

export interface AuditOptions {
  targetKind: 'sf' | 'dp'
  target: number
  mode: RoundMode
  style: NumberStyle
  /** 位数不足时是否补零凑位数（默认否，补零会凭空增加精度） */
  pad?: boolean
  /** 只审查选中的字符区间（部分审查）；不传为全局审查 */
  range?: { start: number; end: number } | null
}

export interface AuditReport {
  rows: AuditRow[]
  total: number
  scoped: number
  ok: number
  needsRound: number
  ambiguous: number
  insufficient: number
  targetLabel: string
  text: string
}

export const VERDICT_LABEL: Record<AuditVerdict, string> = {
  ok: '合规',
  round: '需修约',
  ambiguous: '位数不明',
  insufficient: '位数不足',
  zero: '零值',
  invalid: '无法识别'
}

export function auditText(text: string, options: AuditOptions): AuditReport {
  const tokens = tokenizeNumbers(text)
  const target = Math.max(1, Math.min(15, Math.round(options.target)))
  const range = options.range
  const rows: AuditRow[] = []

  tokens.forEach((token, index) => {
    const { info, raw } = token
    const inScope = !range || (token.start >= range.start && token.end <= range.end)
    if (!info) {
      rows.push({
        index,
        raw,
        start: token.start,
        end: token.end,
        digits: 0,
        decimals: 0,
        target,
        verdict: 'invalid',
        rounded: raw,
        note: '无法识别的数字写法',
        inScope
      })
      return
    }

    let rounded = raw
    let verdict: AuditVerdict = 'ok'
    let note = ''

    if (info.zero) {
      verdict = 'zero'
      note = t('全零写法，有效位数按约定处理')
      rounded = raw
    } else if (options.targetKind === 'sf') {
      const result = roundSignificant(raw, target, options.mode, options.style, options.pad === true)
      rounded = result?.text ?? raw
      if (info.ambiguous) {
        verdict = 'ambiguous'
        note = t('整数末尾的零不确定（按 {v1} 位计），建议写成科学计数法', { v1: info.digits })
      } else if (info.digits === target) {
        verdict = 'ok'
      } else if (info.digits < target) {
        if (options.pad) {
          verdict = 'round'
          note = t('补零到 {v1} 位（会显得比原始记录更精确）', { v1: target })
        } else {
          verdict = 'insufficient'
          note = t('只有 {v1} 位，需补零才能凑到 {v2} 位', { v1: info.digits, v2: target })
          rounded = raw
        }
      } else {
        verdict = 'round'
        note = ''
      }
    } else {
      const result = roundDecimal(raw, target, options.mode, options.style)
      rounded = result?.text ?? raw
      if (info.decimals === target) {
        verdict = 'ok'
      } else if (info.decimals < target) {
        verdict = 'round'
        note = t('补到 {v1} 位小数', { v1: target })
      } else {
        verdict = 'round'
        note = ''
      }
    }

    rows.push({
      index,
      raw,
      start: token.start,
      end: token.end,
      digits: info.digits,
      decimals: info.decimals,
      target,
      verdict,
      rounded,
      note,
      inScope
    })
  })

  const scopedRows = rows.filter((row) => row.inScope)
  const ok = scopedRows.filter((row) => row.verdict === 'ok' || row.verdict === 'zero').length
  const needsRound = scopedRows.filter((row) => row.verdict === 'round').length
  const ambiguous = scopedRows.filter((row) => row.verdict === 'ambiguous').length
  const insufficient = scopedRows.filter((row) => row.verdict === 'insufficient').length
  const targetLabel =
    options.targetKind === 'sf'
      ? t('{v1} 位有效数字', { v1: target })
      : t('{v1} 位小数', { v1: target })

  const lines =
    scopedRows.length === 0
      ? [t('没有检测到需要审查的数值。')]
      : [
          t('有效数字审查（标准：{v1}）', { v1: targetLabel }),
          t('共检测 {v1} 个数值，其中 {v2} 个在审查范围内：合规 {v3} 个', {
            v1: rows.length,
            v2: scopedRows.length,
            v3: ok
          }),
          ...(needsRound > 0 ? [t('{v1} 个需要修约', { v1: needsRound })] : []),
          ...(ambiguous > 0 ? [t('{v1} 个整数尾零位数不明确', { v1: ambiguous })] : []),
          ...(insufficient > 0 ? [t('{v1} 个位数不足，不能靠补零凑位数', { v1: insufficient })] : []),
          needsRound === 0 && ambiguous === 0
            ? t('结论：数据位数符合要求。')
            : t('结论：请按上表修约后再写进报告。')
        ]

  return {
    rows,
    total: rows.length,
    scoped: scopedRows.length,
    ok,
    needsRound,
    ambiguous,
    insufficient,
    targetLabel,
    text: lines.join('\n')
  }
}

/** 把审查结果按 token 位置回写；未改动部分原样保留 */
export function applyAudit(text: string, rows: AuditRow[], onlyScope = true): string {
  const editable = rows
    .filter((row) => (!onlyScope || row.inScope) && row.rounded !== row.raw)
    .filter((row) => row.verdict !== 'insufficient' && row.verdict !== 'invalid')
    .sort((a, b) => b.start - a.start)

  let result = text
  for (const row of editable) {
    result = `${result.slice(0, row.start)}${row.rounded}${result.slice(row.end)}`
  }
  return result
}

/* ---------------------------- 不确定度逐行审查 ---------------------------- */

export interface UncertaintyLine {
  index: number
  raw: string
  /** 「±」之前的文字，回写时原样保留 */
  prefix: string
  valueRaw: string
  uRaw: string
  /** 「±」之后的文字（单位、其它数值），回写时原样保留 */
  suffix: string
  aligned: AlignedResult | null
  verdict: 'ok' | 'round' | 'invalid'
  note: string
}

const UNCERTAINTY_NUMBER = /[+-−]?(?:\d+(?:\.\d*)?|\.\d+)(?:\s*[eE]\s*[+-]?\d+)?/g
const UNCERTAINTY_PAIR =
  /([+-−]?(?:\d+(?:\.\d*)?|\.\d+)(?:\s*[eE]\s*[+-]?\d+)?)\s*(?:±|\+-|\+\/-)\s*([+-−]?(?:\d+(?:\.\d*)?|\.\d+)(?:\s*[eE]\s*[+-]?\d+)?)/

/**
 * 从文本中找「测量值 ± 不确定度」。
 * 允许整段粘进来：只替换命中的那一对，前后文字原样保留；
 * 不含 ± 的行直接跳过（这通常是标题或说明，不该算错误）。
 */
export function parseUncertaintyLines(
  text: string,
  options: { uDigits: 1 | 2; mode: RoundMode }
): UncertaintyLine[] {
  const result: UncertaintyLine[] = []

  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .forEach((line, index) => {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) return

      let prefix = ''
      let valueRaw = ''
      let uRaw = ''
      let suffix = ''
      let matched = false

      const pair = UNCERTAINTY_PAIR.exec(trimmed)
      if (pair) {
        matched = true
        prefix = trimmed.slice(0, pair.index)
        valueRaw = pair[1]
        uRaw = pair[2]
        suffix = trimmed.slice(pair.index + pair[0].length)
      } else {
        // 退一步：整行恰好只有两个数（3.456, 0.023）
        UNCERTAINTY_NUMBER.lastIndex = 0
        const cells = trimmed.match(UNCERTAINTY_NUMBER)
        const remainder = trimmed.replace(UNCERTAINTY_NUMBER, '').replace(/[\s,，;；]+/g, '')
        if (cells && cells.length === 2 && remainder === '') {
          matched = true
          valueRaw = cells[0]
          uRaw = cells[1]
        }
      }

      if (!matched) {
        if (trimmed.includes('±') || /\+\-|\+\//.test(trimmed)) {
          result.push({
            index,
            raw: line,
            prefix: '',
            valueRaw: '',
            uRaw: '',
            suffix: '',
            aligned: null,
            verdict: 'invalid',
            note: '有 ± 但两侧不是可解析的数字'
          })
        }
        return
      }

      const aligned = alignUncertainty(valueRaw, uRaw, {
        uDigits: options.uDigits,
        mode: options.mode
      })

      if (!aligned) {
        result.push({
          index,
          raw: line,
          prefix,
          valueRaw,
          uRaw,
          suffix,
          aligned: null,
          verdict: 'invalid',
          note: '数值或不确定度无法解析'
        })
        return
      }

      const needsRound =
        aligned.valueText !== valueRaw.trim() || aligned.uncertaintyText !== uRaw.trim()
      result.push({
        index,
        raw: line,
        prefix,
        valueRaw,
        uRaw,
        suffix,
        aligned,
        verdict: needsRound ? 'round' : 'ok',
        note: aligned.note || (needsRound ? '测量值与不确定度末位未对齐' : '末位已对齐')
      })
    })

  return result
}

/** 把不确定度审查结果按行回写；只替换「值 ± 不确定度」，前后文字保留 */
export function applyUncertaintyLines(text: string, lines: UncertaintyLine[]): string {
  const rows = text.replace(/\r\n?/g, '\n').split('\n')
  for (const line of lines) {
    if (!line.aligned) continue
    rows[line.index] = `${line.prefix}${line.aligned.text}${line.suffix}`
  }
  return rows.join('\n')
}
