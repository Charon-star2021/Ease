import { createContext, useContext } from 'react'
import { translate, type I18nKey } from '@shared/i18n'

/**
 * 渲染层的 i18n 入口。
 * 用 Context 而不是每个组件传 language：设置页一改语言，整棵树立刻重渲染，
 * 不必重启，也不用把 language 一路 prop 下去。
 */

export type TFn = (key: I18nKey, vars?: Record<string, string | number>) => string

const fallback: TFn = (key, vars) => translate('zh-CN', key, vars)

export const I18nContext = createContext<TFn>(fallback)

export function useI18n(): TFn {
  return useContext(I18nContext)
}
