import { randomUUID } from 'node:crypto'
import { retargetAssetUrls } from '@shared/content'
import type { DataTable, Report, ReportSection, ReportSummary } from '@shared/types'
import { getState, mutate } from '../store/database'
import { cloneAttachments, removeReportAttachments } from './attachmentService'

/** 报告领域服务：所有写入都经由 mutate() 落到 app-data.json */

function todayISO(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function blankRow(table: Pick<DataTable, 'columns'>): Record<string, string> {
  return Object.fromEntries(table.columns.map((column) => [column.key, '']))
}

export function toSummary(report: Report): ReportSummary {
  return {
    id: report.id,
    title: report.title,
    course: report.meta.course,
    status: report.status,
    tags: report.tags,
    sectionCount: report.sections.length,
    tableCount: report.tables.length,
    ...(report.review ? { review: report.review.state } : {}),
    updatedAt: report.updatedAt
  }
}

export function listReports(): ReportSummary[] {
  return getState()
    .reports.map(toSummary)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function getReport(id: string): Report | null {
  return getState().reports.find((report) => report.id === id) ?? null
}

export function createReport(input?: { templateId?: string; title?: string }): Report {
  const state = getState()
  const template =
    state.templates.find((tpl) => tpl.id === input?.templateId) ?? state.templates[0]

  const now = new Date().toISOString()
  const sections: ReportSection[] = template.sections.map((section) => ({
    id: randomUUID(),
    type: section.type,
    title: section.title,
    content: section.content ?? ''
  }))

  const tables: DataTable[] = template.tables.map((table) => ({
    id: randomUUID(),
    name: table.name,
    columns: structuredClone(table.columns),
    rows: [blankRow(table)]
  }))

  const report: Report = {
    id: randomUUID(),
    title: input?.title?.trim() || '未命名实验报告',
    status: 'draft',
    meta: {
      course: '',
      author: state.settings.author,
      studentId: state.settings.studentId,
      group: '',
      instructor: state.settings.instructor,
      experimentDate: todayISO()
    },
    sections,
    tables,
    tags: [],
    createdAt: now,
    updatedAt: now
  }

  mutate((draft) => {
    draft.reports.push(report)
  })
  return report
}

/** 全量保存：渲染进程持有整份文档，主进程只做校验与补全 */
export function saveReport(input: Report): Report {
  if (!input || typeof input.id !== 'string') {
    throw new Error('报告数据不合法')
  }

  return mutate((state) => {
    const index = state.reports.findIndex((report) => report.id === input.id)
    if (index < 0) throw new Error('报告不存在或已被删除')

    const previous = state.reports[index]
    const saved: Report = {
      ...previous,
      ...input,
      title: input.title?.trim() || '未命名实验报告',
      status: input.status === 'completed' ? 'completed' : 'draft',
      sections: Array.isArray(input.sections) ? input.sections : previous.sections,
      tables: Array.isArray(input.tables) ? input.tables : previous.tables,
      tags: Array.isArray(input.tags) ? input.tags : previous.tags,
      meta: { ...previous.meta, ...input.meta },
      createdAt: previous.createdAt,
      updatedAt: new Date().toISOString()
    }
    // 审核状态是显式的：传了不合法的值就当「取消审核」，不要留半截对象在盘上
    if (input.review && isValidReview(input.review)) {
      saved.review = input.review
    } else if (!input.review) {
      delete saved.review
    } else {
      saved.review = previous.review
    }
    state.reports[index] = saved
    return saved
  })
}

function isValidReview(review: Report['review']): boolean {
  if (!review || typeof review !== 'object') return false
  return review.state === 'pending' || review.state === 'approved' || review.state === 'rejected'
}

export function removeReport(id: string): boolean {
  const removed = mutate((state) => {
    const before = state.reports.length
    state.reports = state.reports.filter((report) => report.id !== id)
    return state.reports.length < before
  })
  if (removed) removeReportAttachments(id)
  return removed
}

export function duplicateReport(id: string): Report {
  const source = getReport(id)
  if (!source) throw new Error('报告不存在或已被删除')

  const now = new Date().toISOString()
  const newId = randomUUID()
  const copy: Report = {
    ...structuredClone(source),
    id: newId,
    title: `${source.title}（副本）`,
    status: 'draft',
    sections: source.sections.map((section) => ({
      ...section,
      id: randomUUID(),
      content: retargetAssetUrls(section.content, source.id, newId)
    })),
    tables: source.tables.map((table) => ({ ...table, id: randomUUID() })),
    createdAt: now,
    updatedAt: now
  }

  // 图片附件也要一并复制，否则副本里的图片会 404
  cloneAttachments(source.id, newId)

  mutate((state) => {
    state.reports.push(copy)
  })
  return copy
}
