import { randomUUID } from 'node:crypto'
import type { Template } from '@shared/types'
import { SECTION_TYPES } from '@shared/templateDraft'
import { BUILTIN_TEMPLATES } from '@shared/templates'
import { getState, mutate } from '../store/database'

/** 模板服务：内置与自定义模板都可删；内置的删掉后记一份黑名单，还能一键恢复 */

export function listTemplates(): Template[] {
  return getState().templates
}

export function createTemplate(input: {
  name: string
  description?: string
  /** 以某套模板为基础复制结构（不传 sections/tables 时用） */
  baseTemplateId?: string
  /** 直接给整份结构：从图片/文件识别或手动编辑出来的模板走这里 */
  sections?: Template['sections']
  tables?: Template['tables']
}): Template {
  const name = input.name?.trim()
  if (!name) throw new Error('模板名称不能为空')

  const base = input.baseTemplateId
    ? getState().templates.find((tpl) => tpl.id === input.baseTemplateId)
    : undefined

  const ownSections = Array.isArray(input.sections) ? input.sections : []
  const sections = ownSections.length > 0
    ? ownSections
        .filter((section) => section && typeof section.title === 'string' && section.title.trim())
        .map((section) => ({
          type: SECTION_TYPES.includes(section.type) ? section.type : 'custom',
          title: section.title.trim().slice(0, 60),
          content: ''
        }))
    : structuredClone(base?.sections ?? [])

  if (sections.length === 0) throw new Error('模板至少要有一个段落')

  const ownTables = Array.isArray(input.tables) ? input.tables : []
  const tables = ownTables.length > 0
    ? ownTables
        .filter((table) => table && typeof table.name === 'string')
        .map((table) => ({
          name: table.name.trim().slice(0, 40) || '数据表',
          columns: (table.columns ?? [])
            .filter((column) => column && typeof column.label === 'string' && column.label.trim())
            .map((column, index) => ({
              key: `c${index + 1}`,
              label: column.label.trim().slice(0, 40),
              ...(column.unit ? { unit: column.unit } : {})
            }))
        }))
        .filter((table) => table.columns.length > 0)
    : structuredClone(base?.tables ?? [])

  const template: Template = {
    id: `tpl-custom-${randomUUID()}`,
    name,
    description:
      input.description?.trim() ||
      (base ? `基于「${base.name}」派生的自定义模板` : '自定义模板'),
    builtin: false,
    sections,
    tables
  }

  mutate((state) => {
    state.templates.push(template)
  })
  return template
}

export function removeTemplate(id: string): boolean {
  const target = getState().templates.find((tpl) => tpl.id === id)
  if (!target) return false

  return mutate((state) => {
    const before = state.templates.length
    state.templates = state.templates.filter((tpl) => tpl.id !== id)
    if (state.templates.length === before) return false
    // 内置模板是代码里定义的，不记黑名单下一步启动就又长回来了
    if (target.builtin) {
      const removed = state.removedTemplates ?? []
      if (!removed.includes(id)) state.removedTemplates = [...removed, id]
    }
    return true
  })
}

/**
 * 把删掉的内置模板找回来。
 * 返回恢复的数量；调用方根据它决定要不要刷新列表。
 */
export function restoreBuiltinTemplates(): number {
  const removed = getState().removedTemplates ?? []
  if (removed.length === 0) return 0

  return mutate((state) => {
    const present = new Set(state.templates.map((tpl) => tpl.id))
    let restored = 0
    for (const tpl of BUILTIN_TEMPLATES) {
      if (present.has(tpl.id)) continue
      state.templates.push(structuredClone(tpl))
      restored += 1
    }
    state.removedTemplates = []
    return restored
  })
}

/** 有没有被删掉、还能恢复的内置模板（界面据此决定是否显示「恢复」按钮） */
export function countRemovedBuiltin(): number {
  return (getState().removedTemplates ?? []).length
}
