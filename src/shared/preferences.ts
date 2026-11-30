/**
 * 外观与语言的可选项。
 * 颜色本身写在 global.css（按 data-accent 切换 CSS 变量），
 * 这里只放界面需要的名字与色板预览值，避免两处维护同一份色值。
 */

import type { AccentId, LanguageId } from './types'

export interface AccentOption {
  id: AccentId
  label: string
  hint: string
  /** 色板预览用的主色（浅色 / 深色），仅用于设置页的小圆点 */
  light: string
  dark: string
}

/**
 * 经典蓝 + 莫兰迪色系。
 * 莫兰迪的共同点是「加灰」：饱和度压到 20% 上下，明度抬到 55%~70%，
 * 放在大面积白底上不刺眼，也压得住深色模式。
 */
/**
 * 配色方案。
 * label / hint 是中文原文（也是 gettext 式短语表的键）：
 * 界面按当前语言用 tx(label) 取译文，色值不变。
 */
export const ACCENTS: AccentOption[] = [
  { id: 'classic', label: '经典', hint: 'EaseLab 默认蓝', light: '#3370ff', dark: '#4a7dff' },
  { id: 'mist', label: '雾蓝', hint: '低饱和蓝灰，安静', light: '#7d94a8', dark: '#8fa8bd' },
  { id: 'sage', label: '鼠尾草', hint: '带灰的浅绿', light: '#8a9a8f', dark: '#9cad9f' },
  { id: 'clay', label: '陶土', hint: '暖橘棕，像陶坯', light: '#b98a70', dark: '#c79b83' },
  { id: 'oat', label: '燕麦', hint: '米杏色，偏纸感', light: '#b2a184', dark: '#c2b196' },
  { id: 'mauve', label: '烟紫', hint: '灰调紫，冷静', light: '#9a8fa6', dark: '#aa9fb6' },
  { id: 'rose', label: '豆沙', hint: '暗粉，柔和', light: '#b18487', dark: '#bf9699' },
  { id: 'graphite', label: '石墨', hint: '近乎无彩的灰', light: '#6f7681', dark: '#848c98' }
]

export function findAccent(id: AccentId): AccentOption {
  return ACCENTS.find((item) => item.id === id) ?? ACCENTS[0]
}

export interface LanguageOption {
  id: LanguageId
  /** 语言自称，按习惯用本国文字 */
  native: string
  label: string
}

export const LANGUAGES: LanguageOption[] = [
  { id: 'zh-CN', native: '简体中文', label: 'Chinese' },
  { id: 'en-US', native: 'English', label: 'English' },
  { id: 'ja-JP', native: '日本語', label: 'Japanese' },
  { id: 'ru-RU', native: 'Русский', label: 'Russian' }
]

export const ZOOM_OPTIONS = [
  { value: 0.9, label: '90%' },
  { value: 1, label: '100%' },
  { value: 1.1, label: '110%' },
  { value: 1.25, label: '125%' }
]

/** 报告页与新建弹窗共用的起始页选项 */
export const START_VIEWS = ['chat', 'reports', 'tools'] as const
