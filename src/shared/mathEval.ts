/**
 * 表达式求值器（纯 TS，不依赖 eval）。
 *
 * 为什么要自己写而不直接用 eval / Function：
 *   - 渲染进程有 CSP，且 eval 在打包后行为不可控；
 *   - 需要自定义语义：角度/弧度、阶乘、百分号、隐式乘法（2π、3(4+5)）。
 *
 * 优先级（低 -> 高）：加减 < 乘除/隐式乘法 < 正负号 < 幂 < 后缀(! %) < 原子
 * 幂为右结合（2^3^2 = 512），且 -2^2 = -4，与主流计算器一致。
 */
import { t } from './i18nPhrases'
import { toSuperscript } from './formatDisplay'

export type AngleMode = 'deg' | 'rad'

export interface EvalOptions {
  angleMode?: AngleMode
  /** 额外变量，如 ans（上次结果）、m（记忆值） */
  variables?: Record<string, number>
  /**
   * 变量名是否区分大小写。
   * 计算器面向手输，习惯不区分；报告智能体的公式里 `K`（线圈常数）
   * 和 `k`（拟合斜率）是两个不同的量，必须区分，否则会算错。
   */
  caseSensitive?: boolean
}

type TokenType = 'num' | 'ident' | 'op' | 'lparen' | 'rparen' | 'comma' | 'sqrt' | 'postfix'

interface Token {
  type: TokenType
  text: string
  value?: number
}

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  tau: Math.PI * 2,
  e: Math.E,
  phi: (1 + Math.sqrt(5)) / 2
}

/** 把用户可能输入的展示符号统一成可解析写法 */
export function preprocess(input: string): string {
  return input
    .replace(/[×∗✕]/g, '*')
    .replace(/[÷∕]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',')
    .replace(/％/g, '%')
    .replace(/π/g, 'pi')
    .replace(/τ/g, 'tau')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
}

function factorial(value: number): number {
  if (!Number.isInteger(value) || value < 0) throw new Error(t('阶乘只支持非负整数'))
  if (value > 170) throw new Error(t('阶乘结果超出可表示范围'))
  let result = 1
  for (let index = 2; index <= value; index += 1) result *= index
  return result
}

function combination(n: number, r: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n) {
    throw new Error(t('组合数要求 0 ≤ r ≤ n 且均为整数'))
  }
  const k = Math.min(r, n - r)
  let result = 1
  for (let index = 1; index <= k; index += 1) {
    result = (result * (n - k + index)) / index
  }
  return Math.round(result)
}

function permutation(n: number, r: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n) {
    throw new Error(t('排列数要求 0 ≤ r ≤ n 且均为整数'))
  }
  let result = 1
  for (let index = 0; index < r; index += 1) result *= n - index
  return result
}

function gcd(a: number, b: number): number {
  if (!Number.isInteger(a) || !Number.isInteger(b)) throw new Error(t('最大公约数要求整数'))
  let x = Math.abs(a)
  let y = Math.abs(b)
  while (y) [x, y] = [y, x % y]
  return x
}

interface FunctionDef {
  min: number
  max: number
  apply: (args: number[]) => number
}

/** 三角函数按角度模式换算 */
function createFunctions(angleMode: AngleMode): Record<string, FunctionDef> {
  const toRad = (value: number): number =>
    angleMode === 'deg' ? (value * Math.PI) / 180 : value
  const fromRad = (value: number): number =>
    angleMode === 'deg' ? (value * 180) / Math.PI : value

  const one = (fn: (value: number) => number): FunctionDef => ({
    min: 1,
    max: 1,
    apply: ([value]) => fn(value)
  })
  const many = (fn: (args: number[]) => number, min = 1, max = Number.POSITIVE_INFINITY): FunctionDef => ({
    min,
    max,
    apply: fn
  })
  const two = (fn: (a: number, b: number) => number): FunctionDef => ({
    min: 2,
    max: 2,
    apply: ([a, b]) => fn(a, b)
  })

  return {
    // 三角函数（角度模式敏感）
    sin: one((value) => Math.sin(toRad(value))),
    cos: one((value) => Math.cos(toRad(value))),
    tan: one((value) => {
      if (angleMode === 'deg') {
        const ratio = value / 90
        if (Math.abs(ratio - Math.round(ratio)) < 1e-12 && Math.round(ratio) % 2 !== 0) {
          throw new Error(t('tan 在该角度无定义'))
        }
      }
      return Math.tan(toRad(value))
    }),
    asin: one((value) => fromRad(Math.asin(value))),
    acos: one((value) => fromRad(Math.acos(value))),
    atan: one((value) => fromRad(Math.atan(value))),
    atan2: two((y, x) => fromRad(Math.atan2(y, x))),
    // 双曲
    sinh: one(Math.sinh),
    cosh: one(Math.cosh),
    tanh: one(Math.tanh),
    asinh: one(Math.asinh),
    acosh: one(Math.acosh),
    atanh: one(Math.atanh),
    // 对数与指数
    ln: one(Math.log),
    lg: one(Math.log10),
    log10: one(Math.log10),
    log2: one(Math.log2),
    log: many((args) => (args.length === 1 ? Math.log10(args[0]) : Math.log(args[0]) / Math.log(args[1]))),
    exp: one(Math.exp),
    // 幂与根
    sqrt: one((value) => {
      if (value < 0) throw new Error(t('负数不能开平方'))
      return Math.sqrt(value)
    }),
    cbrt: one(Math.cbrt),
    pow: two(Math.pow),
    hypot: many((args) => Math.hypot(...args), 1),
    // 取整与符号
    abs: one(Math.abs),
    sign: one(Math.sign),
    floor: one(Math.floor),
    ceil: one(Math.ceil),
    round: one(Math.round),
    trunc: one(Math.trunc),
    frac: one((value) => value - Math.trunc(value)),
    // 聚合
    min: many((args) => Math.min(...args), 1),
    max: many((args) => Math.max(...args), 1),
    sum: many((args) => args.reduce((acc, value) => acc + value, 0), 1),
    avg: many((args) => args.reduce((acc, value) => acc + value, 0) / args.length, 1),
    // 整数与组合
    mod: two((a, b) => {
      if (b === 0) throw new Error(t('取余的除数不能为 0'))
      return a % b
    }),
    gcd: two(gcd),
    lcm: two((a, b) => {
      const base = gcd(a, b)
      return base === 0 ? 0 : Math.abs(a * b) / base
    }),
    ncr: two(combination),
    c: two(combination),
    npr: two(permutation),
    p: two(permutation),
    fac: one(factorial),
    // 角度换算（不受模式影响，始终是显式语义）
    rad: one((value) => (value * Math.PI) / 180),
    deg: one((value) => (value * 180) / Math.PI),
    // 随机
    rand: many(() => Math.random(), 0, 0)
  }
}

function tokenize(input: string, caseSensitive = false): Token[] {
  const source = preprocess(input)
  const tokens: Token[] = []
  let index = 0

  while (index < source.length) {
    const char = source[index]

    if (/\s/.test(char)) {
      index += 1
      continue
    }

    if (/[0-9.]/.test(char)) {
      const match = /^(\d*\.?\d+)([eE][+-]?\d+)?/.exec(source.slice(index))
      if (!match) throw new Error(t('数字写法有误：「{v1}」', { v1: source.slice(index, index + 6) }))
      tokens.push({ type: 'num', text: match[0], value: Number(match[1] + (match[2] ?? '')) })
      index += match[0].length
      continue
    }

    if (/[a-zA-Z_]/.test(char)) {
      const match = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(source.slice(index))
      if (!match) throw new Error(t('无法识别的字符「{v1}」', { v1: char }))
      tokens.push({ type: 'ident', text: caseSensitive ? match[0] : match[0].toLowerCase() })
      index += match[0].length
      continue
    }

    if (char === '*' && source[index + 1] === '*') {
      tokens.push({ type: 'op', text: '^' })
      index += 2
      continue
    }

    if (char === '√') {
      tokens.push({ type: 'sqrt', text: '√' })
      index += 1
      continue
    }
    if (char === '(' || char === '[') {
      tokens.push({ type: 'lparen', text: '(' })
      index += 1
      continue
    }
    if (char === ')' || char === ']') {
      tokens.push({ type: 'rparen', text: ')' })
      index += 1
      continue
    }
    if (char === ',') {
      tokens.push({ type: 'comma', text: ',' })
      index += 1
      continue
    }
    if (char === '!') {
      tokens.push({ type: 'postfix', text: '!' })
      index += 1
      continue
    }
    if (char === '%') {
      tokens.push({ type: 'postfix', text: '%' })
      index += 1
      continue
    }
    if ('+-*/^'.includes(char)) {
      tokens.push({ type: 'op', text: char })
      index += 1
      continue
    }

    throw new Error(t('无法识别的字符「{v1}」', { v1: char }))
  }

  return tokens
}

class Parser {
  private index = 0
  /** 不区分大小写时用的小写变量表，避免 token 已转小写而变量名还是原样 */
  private readonly lowerVariables: Record<string, number>

  constructor(
    private readonly tokens: Token[],
    private readonly functions: Record<string, FunctionDef>,
    private readonly variables: Record<string, number>,
    private readonly caseSensitive = false
  ) {
    this.lowerVariables = {}
    if (!caseSensitive) {
      for (const [key, value] of Object.entries(variables)) this.lowerVariables[key.toLowerCase()] = value
    }
  }

  parse(): number {
    if (this.tokens.length === 0) throw new Error(t('请输入算式'))
    const value = this.parseAdditive()
    const rest = this.peek()
    if (rest) throw new Error(t('算式有多余内容「{v1}」', { v1: rest.text }))
    return value
  }

  private peek(): Token | undefined {
    return this.tokens[this.index]
  }

  private parseAdditive(): number {
    let value = this.parseMultiplicative()
    for (;;) {
      const token = this.peek()
      if (!token || token.type !== 'op' || (token.text !== '+' && token.text !== '-')) break
      this.index += 1
      const right = this.parseMultiplicative()
      value = token.text === '+' ? value + right : value - right
    }
    return value
  }

  private parseMultiplicative(): number {
    let value = this.parseUnary()
    for (;;) {
      const token = this.peek()
      if (!token) break

      if (token.type === 'op' && (token.text === '*' || token.text === '/')) {
        this.index += 1
        const right = this.parseUnary()
        value = token.text === '*' ? value * right : value / right
        continue
      }

      // 隐式乘法：2π、3(4+5)、(1+2)(3+4)、2sin(30)
      if (
        token.type === 'num' ||
        token.type === 'ident' ||
        token.type === 'lparen' ||
        token.type === 'sqrt'
      ) {
        value *= this.parseUnary()
        continue
      }

      break
    }
    return value
  }

  private parseUnary(): number {
    const token = this.peek()
    if (token && token.type === 'op' && (token.text === '-' || token.text === '+')) {
      this.index += 1
      const value = this.parseUnary()
      return token.text === '-' ? -value : value
    }
    return this.parsePower()
  }

  private parsePower(): number {
    const base = this.parsePostfix()
    const token = this.peek()
    if (token && token.type === 'op' && token.text === '^') {
      this.index += 1
      const exponent = this.parseUnary()
      return Math.pow(base, exponent)
    }
    return base
  }

  private parsePostfix(): number {
    let value = this.parsePrimary()
    for (;;) {
      const token = this.peek()
      if (!token || token.type !== 'postfix') break
      this.index += 1
      value = token.text === '!' ? factorial(value) : value / 100
    }
    return value
  }

  private parsePrimary(): number {
    const token = this.peek()
    if (!token) throw new Error(t('算式不完整'))
    if (token.type === 'num') {
      this.index += 1
      return token.value ?? 0
    }

    if (token.type === 'sqrt') {
      this.index += 1
      const value = this.parseUnary()
      if (value < 0) throw new Error(t('负数不能开平方'))
      return Math.sqrt(value)
    }

    if (token.type === 'lparen') {
      this.index += 1
      const value = this.parseAdditive()
      const next = this.peek()
      if (!next || next.type !== 'rparen') throw new Error(t('括号没有闭合'))
      this.index += 1
      return value
    }

    if (token.type === 'ident') {
      this.index += 1
      return this.resolveName(token.text)
    }

    throw new Error(t('算式不完整，多出一个「{v1}」', { v1: token.text }))
  }

  private resolveName(name: string): number {
    const next = this.peek()

    if (next && next.type === 'lparen') {
      const definition = this.functions[name] ?? this.functions[name.toLowerCase()]
      if (!definition) throw new Error(t('未知函数「{v1}」', { v1: name }))
      this.index += 1
      const args: number[] = []
      if (this.peek()?.type !== 'rparen') {
        args.push(this.parseAdditive())
        while (this.peek()?.type === 'comma') {
          this.index += 1
          args.push(this.parseAdditive())
        }
      }
      if (this.peek()?.type !== 'rparen') throw new Error(t('函数「{v1}」缺少右括号', { v1: name }))
      this.index += 1
      if (args.length < definition.min || args.length > definition.max) {
        throw new Error(t('函数「{v1}」参数个数不对', { v1: name }))
      }
      return definition.apply(args)
    }

    // 绑定的变量优先于内置常量：公式里的 e 常用来表示元电荷，
    // 不能被自然常数 e 顶掉
    if (name in this.variables) return this.variables[name]
    if (!this.caseSensitive) {
      if (name in this.lowerVariables) return this.lowerVariables[name]
      if (name in CONSTANTS) return CONSTANTS[name]
    } else if (name.toLowerCase() in CONSTANTS) {
      return CONSTANTS[name.toLowerCase()]
    }
    throw new Error(t('未知名称「{v1}」', { v1: name }))
  }
}

/** 求值，失败时抛出带中文说明的错误 */
export function evaluateExpression(input: string, options: EvalOptions = {}): number {
  const angleMode = options.angleMode ?? 'deg'
  const functions = createFunctions(angleMode)
  const caseSensitive = options.caseSensitive ?? false
  const parser = new Parser(
    tokenize(input, caseSensitive),
    functions,
    options.variables ?? {},
    caseSensitive
  )
  const value = parser.parse()
  if (Number.isNaN(value)) throw new Error(t('结果不是有效数字'))
  if (!Number.isFinite(value)) throw new Error(t('结果超出可表示范围（可能除以了 0）'))
  return value
}

export type EvalOutcome =
  | { ok: true; value: number }
  | { ok: false; error: string }

/** 求值，不抛异常 —— 适合「边输入边预览」的场景 */
export function tryEvaluate(input: string, options: EvalOptions = {}): EvalOutcome {
  if (!input.trim()) return { ok: false, error: '' }
  try {
    return { ok: true, value: evaluateExpression(input, options) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 数字展示：默认 12 位有效数字。
 * 0.1 + 0.2 会显示 0.3 而不是 0.30000000000000004；
 * 过大/过小的数自动切科学计数法，避免一屏全是 0。
 */
export function formatNumber(value: number): string {
  if (Number.isNaN(value)) return 'NaN'
  if (!Number.isFinite(value)) return value > 0 ? '∞' : '-∞'
  if (value === 0) return '0'

  const abs = Math.abs(value)
  if (abs >= 1e12 || abs < 1e-9) {
    const [mantissa, exponent] = value.toExponential(9).split('e')
    const trimmed = mantissa.replace(/0+$/, '').replace(/\.$/, '')
    return `${trimmed}×10${toSuperscript(String(Number(exponent)))}`
  }

  const rounded = Number(value.toPrecision(12))
  const text = String(rounded)
  if (!text.includes('e')) return text
  return rounded.toFixed(20).replace(/0+$/, '').replace(/\.$/, '')
}