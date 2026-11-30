import type { LanguageId } from './types'
import { ENTRIES } from './phrases'

/**
 * 工具与页面里那些「没进主词典」的短文案（按钮、提示、表头、空态）。
 *
 * 为什么不复用 shared/i18n.ts 的键值表：
 * 基础工具当初是按中文直接写的，六百多条文案散在八个工具组件里，
 * 一条条起键名（calc.history.pin 之类）成本高、还容易起歪。
 * 这里用 gettext 那套思路——**以中文原文为键**，代码里写 `tx('历史')`：
 *   · 翻译表就是「中文 → 译文」，看代码即知译文对应哪句；
 *   · 漏翻时自然回落到英文、再回落到中文原句，不会出现空字符串；
 *   · 新增文案不用先想键名。
 * 主词典（导航、设置、对话）仍走 i18n.ts，那里键名有语义、复用率高。
 *
 * 带变量的句子用占位符：`tx('已存入「{name}」', { name })`。
 * 词条按主题拆在 ./phrases/*.ts，一条四种语言写在同一行，增删时不会被拆散。
 */
const en: Record<string, string> = {}
const ja: Record<string, string> = {}
const ru: Record<string, string> = {}

for (const [source, e, j, r] of ENTRIES) {
  en[source] = e
  ja[source] = j
  ru[source] = r
}

const TABLES: Partial<Record<LanguageId, Record<string, string>>> = {
  'en-US': en,
  'ja-JP': ja,
  'ru-RU': ru
}

/**
 * 取一条短语译文。
 *
 * 中文是「原文语言」，没有单独的译文表——直接回原文，
 * 不能落到英文兜底上，否则中文界面会显示英文。
 * 其它语言：当前语言 → 英文 → 中文原文。
 */
export function translatePhrase(
  language: LanguageId,
  source: string,
  vars?: Record<string, string | number>
): string {
  const template =
    language === 'zh-CN' ? source : (TABLES[language]?.[source] ?? en[source] ?? source)
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in vars ? String(vars[name]) : whole
  )
}

/** 供脚本核对：所有已登记的原文 */
export function phraseKeys(): string[] {
  return Object.keys(en)
}

/**
 * 当前界面语言。
 *
 * 放在 shared 而不是渲染层，是因为 shared 里的分析引擎（修约、坏点、拟合、算式求值）
 * 也会产出给人看的短句（「位数不足」「拟合没有收敛」），它们没有 React 上下文，
 * 又要跟界面同步切换，所以语言状态就落在这一层，渲染层与引擎共用同一个值。
 */
let currentLanguage: LanguageId = 'zh-CN'

export function setPhraseLanguage(language: LanguageId): void {
  currentLanguage = language
}

export function getPhraseLanguage(): LanguageId {
  return currentLanguage
}

/** 引擎侧的取词入口：`t('位数不足')` 与渲染层的 `tx('位数不足')` 读到同一份表 */
export function t(source: string, vars?: Record<string, string | number>): string {
  return translatePhrase(currentLanguage, source, vars)
}
