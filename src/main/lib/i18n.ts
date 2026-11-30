import { translatePhrase } from '@shared/i18nPhrases'
import type { LanguageId } from '@shared/types'
import { getState } from '../store/database'

/**
 * 主进程侧的取词入口。
 *
 * 服务层（MATLAB 运行摘要、导出、附件读取）也会产出给人看的短句，
 * 它们没有渲染层的模块状态，也不该为一个字符串把语言一路传下来，
 * 所以直接从用户设置里读当前语言。渲染层改语言会立刻落盘，下一次调用即生效。
 */
export function mt(source: string, vars?: Record<string, string | number>): string {
  const language = (getState().settings.language ?? 'zh-CN') as LanguageId
  return translatePhrase(language, source, vars)
}
