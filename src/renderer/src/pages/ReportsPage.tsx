import { tx } from '../lib/text'
import { useMemo, useState } from 'react'
import type { ReportSummary } from '@shared/types'
import { STATUS_LABEL } from '@shared/constants'
import { PageHeader } from '../components/PageHeader'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { cx, formatRelative } from '../lib/format'
import { useI18n } from '../lib/i18n'

interface Props {
  reports: ReportSummary[]
  onRequestCreate: () => void
  onOpen: (id: string) => void
  onDuplicate: (id: string) => void
  onDelete: (id: string) => Promise<void>
}

type Filter = 'all' | 'draft' | 'completed'

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'draft', label: '草稿' },
  { key: 'completed', label: '已完成' }
]

export function ReportsPage({ reports, onRequestCreate, onOpen, onDuplicate, onDelete }: Props) {
  const t = useI18n()
  const [keyword, setKeyword] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [pendingDelete, setPendingDelete] = useState<ReportSummary | null>(null)
  const [deleting, setDeleting] = useState(false)

  const visible = useMemo(() => {
    const key = keyword.trim().toLowerCase()
    return reports.filter((report) => {
      if (filter !== 'all' && report.status !== filter) return false
      if (!key) return true
      return (
        report.title.toLowerCase().includes(key) ||
        report.course.toLowerCase().includes(key) ||
        report.tags.some((tag) => tag.toLowerCase().includes(key))
      )
    })
  }, [reports, keyword, filter])

  const confirmDelete = async () => {
    if (!pendingDelete) return
    setDeleting(true)
    try {
      await onDelete(pendingDelete.id)
      setPendingDelete(null)
    } finally {
      setDeleting(false)
    }
  }

  return (
    <>
      <PageHeader
        title={t('reports.title')}
        subtitle={
          reports.length > 0
            ? t('reports.subtitleCount', { n: reports.length })
            : t('reports.subtitleEmpty')
        }
      >
        <div className="search">
          <Icon name="search" size={14} />
          <input
            className="input"
            placeholder={tx('搜索标题 / 课程 / 标签')}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
        <button className="btn primary" onClick={onRequestCreate}>
          <Icon name="plus" size={15} /> {t('reports.new')}
        </button>
      </PageHeader>

      <div className="page-body">
        <div className="list-toolbar">
          <div className="chip-row">
            {FILTERS.map((item) => (
              <button
                key={item.key}
                className={cx('chip', filter === item.key && 'active')}
                onClick={() => setFilter(item.key)}
              >
                {tx(item.label)}
              </button>
            ))}
          </div>
          {keyword ? (
            <span className="muted" style={{ fontSize: 12.5 }}>
              {tx('筛选出 {n} 份', { n: visible.length })}
            </span>
          ) : null}
        </div>

        {reports.length === 0 ? (
          <div className="empty">
            <div className="empty-icon">
              <Icon name="book" size={26} />
            </div>
            <h3>{tx('从一份空白报告开始')}</h3>
            <p>{tx('选择模板后即可录入实验目的、原理、数据与结论，完成后一键导出 PDF 交给老师。')}</p>
            <button className="btn primary" onClick={onRequestCreate} style={{ marginTop: 6 }}>
              <Icon name="plus" size={15} />{tx('新建实验报告')}</button>
          </div>
        ) : visible.length === 0 ? (
          <div className="empty">
            <div className="empty-icon">
              <Icon name="search" size={24} />
            </div>
            <h3>{tx('没有匹配的报告')}</h3>
            <p>{tx('换个关键词，或把筛选条件切回「全部」。')}</p>
          </div>
        ) : (
          <div className="report-grid">
            {visible.map((report) => (
              <article
                key={report.id}
                className="report-card"
                onClick={() => onOpen(report.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') onOpen(report.id)
                }}
              >
                <div className="report-card-top">
                  <h3>{report.title}</h3>
                  {report.review && report.review !== 'approved' ? (
                    <span className={cx('badge', 'review', report.review)}>
                      {report.review === 'pending' ? tx('待审核') : tx('待修改')}
                    </span>
                  ) : (
                    <span className={cx('badge', report.status)}>{tx(STATUS_LABEL[report.status])}</span>
                  )}
                </div>
                <div className="course">{report.course || tx('未填写课程')}</div>
                {report.tags.length > 0 ? (
                  <div className="chip-row" style={{ gap: 4 }}>
                    {report.tags.map((tag) => (
                      <span key={tag} className="badge soft">
                        {tag}
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="report-card-meta">
                  <span>{tx('{time}更新', { time: formatRelative(report.updatedAt) })}</span>
                  <span className="dot-sep">{tx('{n} 个段落', { n: report.sectionCount })}</span>
                  <span className="dot-sep">{tx('{n} 张表', { n: report.tableCount })}</span>
                </div>
                <div className="report-card-foot" onClick={(event) => event.stopPropagation()}>
                  <button className="btn ghost" onClick={() => onOpen(report.id)}>{tx('打开')}</button>
                  <button className="btn ghost" onClick={() => onDuplicate(report.id)}>
                    <Icon name="copy" size={13} />{tx('复制')}</button>
                  <button
                    className="btn danger"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => setPendingDelete(report)}
                  >{tx('删除')}</button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {pendingDelete ? (
        <Modal
          title={tx('删除这份报告？')}
          description={tx('删除后不可恢复，建议先导出 PDF 备份。')}
          onClose={() => setPendingDelete(null)}
          footer={
            <>
              <button className="btn" onClick={() => setPendingDelete(null)}>{tx('取消')}</button>
              <button
                className="btn primary"
                style={{ background: 'var(--danger)', borderColor: 'var(--danger)' }}
                onClick={confirmDelete}
                disabled={deleting}
              >
                {deleting ? tx('删除中…') : tx('确认删除')}
              </button>
            </>
          }
        >
          <div className="card card-pad" style={{ boxShadow: 'none' }}>
            <strong style={{ fontSize: 13.5 }}>{pendingDelete.title}</strong>
            <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>
              {pendingDelete.course || tx('未填写课程')} · {tx('{time}更新', { time: formatRelative(pendingDelete.updatedAt) })}
            </div>
          </div>
        </Modal>
      ) : null}
    </>
  )
}
