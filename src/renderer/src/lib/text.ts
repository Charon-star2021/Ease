import { getPhraseLanguage, setPhraseLanguage, translatePhrase } from '@shared/i18nPhrases'
import type { LanguageId } from '@shared/types'

/**
 * 短语翻译的渲染层入口。
 *
 * 与 useI18n() 的区别：主词典按「键」取，这里是按「中文原文」取。
 * 语言状态本身放在 shared/i18nPhrases 里（引擎也要用），这里只是转发，
 * 这样 `tx()` 能在组件外直接调用（工具里大量 title/tooltip 是就地拼的），
 * App 在渲染前同步一次语言即可。语言切换时整棵树本来就因 settings 变化重渲染。
 */
export function setTextLanguage(language: LanguageId): void {
  setPhraseLanguage(language)
}

/** 当前是不是中文；少数地方要按语言切换数据来源（如元素名） */
export function isZh(): boolean {
  return getPhraseLanguage() === 'zh-CN'
}

/** 当前语言本身，交给 Intl 之类的原生格式化器用 */
export function currentLocale(): LanguageId {
  return getPhraseLanguage()
}

export function tx(source: string, vars?: Record<string, string | number>): string {
  return translatePhrase(getPhraseLanguage(), source, vars)
}
