import { tx } from '../lib/text'
import { useEffect, useState } from 'react'
import type { SectionType, Template, TemplateDraft, TemplateDraftTable } from '@shared/types'
import { SECTION_LABEL } from '@shared/templates'
import { SECTION_TYPES } from '@shared/templateDraft'
import { PageHeader } from '../components/PageHeader'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import type { DragEvent as ReactDragEvent } from 'react'
import type { ToastTone } from '../components/Toast'
import { useI18n } from '../lib/i18n'

interface Props {
  templates: Template[]
  notify: (text: string, tone?: ToastTone) => void
  onUseTemplate: (templateId: string) => void
  onRefresh: () => Promise<void>
}

type DraftSource = 'manual' | 'image' | 'file'

/** 手动新建时的起步结构，省得从一片空白开始 */
const STARTER_SECTIONS: Array<{ title: string; type: SectionType }> = [
  { title: '实验目的', type: 'purpose' },
  { title: '实验原理与公式', type: 'principle' },
  { title: '仪器与用具', type: 'apparatus' },
  { title: '实验内容与步骤', type: 'procedure' },
  { title: '原始数据', type: 'data' },
  { title: '数据处理', type: 'analysis' },
  { title: '结论与讨论', type: 'conclusion' }
]

const SOURCES: Array<{ id: DraftSource; label: string; hint: string }> = [
  { id: 'manual', label: '手动定义', hint: '自己排段落、自己定表格' },
  { id: 'image', label: '图片识别', hint: '拍 / 截一张空白报告纸，自动抄结构' },
  { id: 'file', label: '文件导入', hint: 'txt / md / csv 里的提纲也能识别' }
]

/** 模板库：内置与自定义都能删；自定义的可以手动排，也可以从图片 / 文件识别出来 */
export function TemplatesPage({ templates, notify, onUseTemplate, onRefresh }: Props) {
  const t = useI18n()
  const [creating, setCreating] = useState(false)
  const [source, setSource] = useState<DraftSource>('manual')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [sections, setSections] = useState<Array<{ title: string; type: SectionType }>>([])
  const [tables, setTables] = useState<TemplateDraftTable[]>([])
  const [drafting, setDrafting] = useState(false)
  /** 待识别的图片（最多 20 张），点「开始生成」才真正发请求 */
  const [queue, setQueue] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState<Template | null>(null)
  /** 被删掉、还能恢复的内置模板数；>0 时页头出现「恢复内置模板」 */
  const [removedBuiltin, setRemovedBuiltin] = useState(0)

  const openCreate = () => {
    setSource('manual')
    setName('')
    setDescription('')
    setSections(STARTER_SECTIONS.map((item) => ({ ...item })))
    setTables([])
    setError('')
    setCreating(true)
  }

  const applyDraft = (draft: TemplateDraft) => {
    setName(draft.name)
    setDescription(draft.description)
    setSections(draft.sections.map((item) => ({ ...item })))
    setTables(draft.tables.map((table) => ({ ...table, columns: [...table.columns] })))
  }

  /** 把图 / 文字丢给模型，让它把结构抄成草稿 */
  const recognise = async (input: { text?: string; images?: string[] }) => {
    setDrafting(true)
    setError('')
    try {
      const result = await window.api.ai.draftTemplate(input)
      if (!result.ok || !result.draft) {
        setError(result.error || tx('没识别出模板结构，换一张清楚点的图，或改用「手动定义」'))
        return
      }
      applyDraft(result.draft)
      notify(
        tx('识别完成：{v1} 个段落、{v2} 张表', {
          v1: String(result.draft.sections.length),
          v2: String(result.draft.tables.length)
        }),
        'success'
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tx('识别失败'))
    } finally {
      setDrafting(false)
    }
  }

  /**
   * 图片先排队、再手动点「开始生成」。
   * 一张就生成会浪费额度（用户常常一次拍三四张），最多攒 20 张一起识别。
   */
  const addImages = (urls: string[]): void => {
    setQueue((previous) => [...previous, ...urls].slice(0, 20))
  }

  const fileToDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(new Error(tx('读取图片失败')))
      reader.readAsDataURL(file)
    })

  const dropImages = async (event: ReactDragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault()
    setDragging(false)
    const files = Array.from(event.dataTransfer.files).filter((file) =>
      file.type.startsWith('image/')
    )
    if (files.length === 0) return
    const urls = await Promise.all(files.map((file) => fileToDataUrl(file)))
    addImages(urls.filter(Boolean))
  }

  const pickImages = async () => {
    const picked = await window.api.app.pickFiles('image')
    const images = picked
      .filter((item) => item.kind === 'image' && item.dataUrl)
      .map((item) => item.dataUrl as string)
    if (images.length === 0) return
    addImages(images)
  }

  const pickFiles = async () => {
    const picked = await window.api.app.pickFiles('any')
    if (picked.length === 0) return
    const text = picked
      .filter((item) => item.kind === 'text' && item.text)
      .map((item) => `【${item.name}】\n${item.text}`)
      .join('\n\n')
    const images = picked
      .filter((item) => item.kind === 'image' && item.dataUrl)
      .map((item) => item.dataUrl as string)

    if (!text && images.length === 0) {
      setError(tx('这个文件读不出文字（PDF 麻烦先转成图片，或用 txt / md / csv）'))
      return
    }
    if (!text && images.length > 0) {
      addImages(images)
      return
    }
    await recognise({ text, images: images.slice(0, 20) })
  }

  const patchTable = (index: number, next: TemplateDraftTable) => {
    setTables((previous) => previous.map((table, i) => (i === index ? next : table)))
  }

  const submit = async () => {
    if (!name.trim()) {
      notify(tx('请填写模板名称'), 'error')
      return
    }
    if (sections.filter((section) => section.title.trim()).length === 0) {
      notify(tx('至少要有一个段落'), 'error')
      return
    }
    setSaving(true)
    try {
      await window.api.template.create({
        name: name.trim(),
        description: description.trim(),
        sections: sections
          .filter((section) => section.title.trim())
          .map((section) => ({ type: section.type, title: section.title.trim(), content: '' })),
        tables: tables
          .filter((table) => table.name.trim() && table.columns.length > 0)
          .map((table) => ({
            name: table.name.trim(),
            columns: table.columns
              .filter((column) => column.label.trim())
              .map((column, index) => ({
                key: `c${index + 1}`,
                label: column.label.trim(),
                ...(column.unit ? { unit: column.unit } : {})
              }))
          }))
      })
      await onRefresh()
      setCreating(false)
      notify(tx('模板已保存'), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('创建模板失败'), 'error')
    } finally {
      setSaving(false)
    }
  }

  /** 恢复删掉的内置模板（删除只是记进黑名单，随时能找回来） */
  const restoreBuiltin = async () => {
    try {
      const restored = await window.api.template.restoreBuiltin()
      await onRefresh()
      const left = await window.api.template.removedBuiltin()
      setRemovedBuiltin(left)
      notify(
        restored > 0 ? tx('已恢复 {v1} 套内置模板', { v1: String(restored) }) : tx('没有可恢复的模板'),
        'success'
      )
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('恢复失败'), 'error')
    }
  }

  const confirmRemove = async () => {
    if (!removing) return
    try {
      const wasBuiltin = removing.builtin
      await window.api.template.remove(removing.id)
      await onRefresh()
      if (wasBuiltin) setRemovedBuiltin(await window.api.template.removedBuiltin())
      notify(tx('模板已删除'), 'success')
      setRemoving(null)
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('删除模板失败'), 'error')
    }
  }

  useEffect(() => {
    void window.api.template
      .removedBuiltin()
      .then(setRemovedBuiltin)
      .catch(() => setRemovedBuiltin(0))
  }, [templates.length])

  return (
    <>
      <PageHeader
        title={t('templates.title')}
        subtitle={t('templates.subtitle', { n: templates.length })}
      >
        {removedBuiltin > 0 ? (
          <button className="btn" onClick={() => void restoreBuiltin()}>
            <Icon name="refresh" size={14} /> {tx('恢复内置模板')}
          </button>
        ) : null}
        <button className="btn primary" onClick={openCreate}>
          <Icon name="plus" size={15} /> {t('templates.derive')}
        </button>
      </PageHeader>

      <div className="page-body">
        <div className="tpl-grid">
          {templates.map((template) => (
            <article key={template.id} className="tpl-card">
              <h3>
                {tx(template.name)}
                <span className="badge soft">{template.builtin ? tx('内置') : tx('自定义')}</span>
              </h3>
              <p>{tx(template.description)}</p>
              <div className="tpl-foot">
                <span className="meta">
                  {tx('{s} 段落 · {t} 张表', { s: template.sections.length, t: template.tables.length })}
                </span>
                <button className="btn sm" onClick={() => onUseTemplate(template.id)}>{tx('使用此模板')}</button>
                <button className="btn sm danger" onClick={() => setRemoving(template)}>
                  {tx('删除')}
                </button>
              </div>
            </article>
          ))}
        </div>
      </div>

      {creating ? (
        <Modal
          wide
          title={tx('自定义模板')}
          description={tx('可以照图片 / 文件自动识别，也可以在这里直接排段落与表格。')}
          onClose={() => setCreating(false)}
          footer={
            <>
              <button className="btn" onClick={() => setCreating(false)}>{tx('取消')}</button>
              <button className="btn primary" onClick={() => void submit()} disabled={saving || drafting}>
                {saving ? tx('保存中…') : tx('保存模板')}
              </button>
            </>
          }
        >
          <div className="tpl-source">
            {SOURCES.map((item) => (
              <button
                key={item.id}
                className={source === item.id ? 'tpl-source-item active' : 'tpl-source-item'}
                onClick={() => setSource(item.id)}
              >
                <div className="name">{tx(item.label)}</div>
                <div className="desc">{tx(item.hint)}</div>
              </button>
            ))}
          </div>

          {source !== 'manual' ? (
            <div className="tpl-import">
              {source === 'image' ? (
                <>
                  <div
                    className={dragging ? 'tpl-drop dragging' : 'tpl-drop'}
                    onDragOver={(event) => {
                      event.preventDefault()
                      setDragging(true)
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(event) => void dropImages(event)}
                  >
                    <Icon name="upload" size={18} />
                    <p>{tx('把空白报告纸的照片拖进来，或点下面选图（最多 20 张）')}</p>
                    <span className="muted">{tx('我只抄结构，不抄已经写好的答案')}</span>
                  </div>
                  {queue.length > 0 ? (
                    <div className="tpl-thumbs">
                      {queue.map((url, index) => (
                        <span className="tpl-thumb" key={`${index}-${url.slice(-12)}`}>
                          <img src={url} alt="" />
                          <button
                            title={tx('移除这张')}
                            onClick={() =>
                              setQueue((previous) => previous.filter((_, i) => i !== index))
                            }
                          >
                            <Icon name="close" size={10} />
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="tpl-import-actions">
                    <button
                      className="btn"
                      onClick={() => void pickImages()}
                      disabled={drafting || queue.length >= 20}
                    >
                      <Icon name="camera" size={14} />
                      {tx('选择图片')}
                    </button>
                    <button
                      className="btn primary"
                      onClick={() => void recognise({ images: queue.slice(0, 20) })}
                      disabled={drafting || queue.length === 0}
                    >
                      <Icon name="spark" size={14} />
                      {drafting
                        ? tx('识别中…')
                        : tx('开始生成（{v1} 张）', { v1: queue.length })}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="muted" style={{ fontSize: 12.5, margin: '0 0 8px' }}>
                    {tx('支持 txt / md / csv / json，也可以直接选图片。')}
                  </p>
                  <button className="btn" onClick={() => void pickFiles()} disabled={drafting}>
                    <Icon name="upload" size={14} />
                    {drafting ? tx('识别中…') : tx('选择文件')}
                  </button>
                </>
              )}
              {error ? <p className="tpl-error">{error}</p> : null}
            </div>
          ) : null}

          <div className="field" style={{ marginTop: 14 }}>
            <label>{tx('模板名称')}</label>
            <input
              className="input"
              value={name}
              placeholder={tx('如：三线摆测转动惯量')}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="field" style={{ marginTop: 10 }}>
            <label>{tx('说明（可选）')}</label>
            <input
              className="input"
              value={description}
              placeholder={tx('这套模板适合哪类实验…')}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>

          <div className="tpl-editor-head">
            <span>{tx('段落结构')}</span>
            <span className="muted" style={{ fontSize: 11.5 }}>{sections.length} {tx('段')}</span>
          </div>
          <div className="tpl-sections">
            {sections.map((section, index) => (
              <div key={index} className="tpl-section-row">
                <span className="idx">{String(index + 1).padStart(2, '0')}</span>
                <input
                  className="input"
                  value={section.title}
                  placeholder={tx('段落标题')}
                  onChange={(event) =>
                    setSections((previous) =>
                      previous.map((item, i) =>
                        i === index ? { ...item, title: event.target.value } : item
                      )
                    )
                  }
                />
                <select
                  className="select"
                  value={section.type}
                  onChange={(event) =>
                    setSections((previous) =>
                      previous.map((item, i) =>
                        i === index ? { ...item, type: event.target.value as SectionType } : item
                      )
                    )
                  }
                >
                  {SECTION_TYPES.map((type) => (
                    <option key={type} value={type}>{tx(SECTION_LABEL[type])}</option>
                  ))}
                </select>
                <button
                  className="btn ghost icon sm"
                  title={tx('删除这一段')}
                  onClick={() => setSections((previous) => previous.filter((_, i) => i !== index))}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
            <button
              className="btn sm ghost"
              onClick={() => setSections((previous) => [...previous, { title: '', type: 'custom' }])}
            >
              <Icon name="plus" size={13} />{tx('添加段落')}
            </button>
          </div>

          <div className="tpl-editor-head">
            <span>{tx('表格结构')}</span>
            <span className="muted" style={{ fontSize: 11.5 }}>{tables.length} {tx('张')}</span>
          </div>
          <div className="tpl-tables">
            {tables.map((table, tableIndex) => (
              <div key={tableIndex} className="tpl-table-card">
                <div className="tpl-table-head">
                  <input
                    className="input"
                    value={table.name}
                    placeholder={tx('表格名称')}
                    onChange={(event) => patchTable(tableIndex, { ...table, name: event.target.value })}
                  />
                  <button
                    className="btn ghost icon sm"
                    title={tx('删除这张表')}
                    onClick={() => setTables((previous) => previous.filter((_, i) => i !== tableIndex))}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
                <div className="tpl-columns">
                  {table.columns.map((column, columnIndex) => (
                    <div key={columnIndex} className="tpl-column">
                      <input
                        className="input"
                        value={column.label}
                        placeholder={tx('列名')}
                        onChange={(event) =>
                          patchTable(tableIndex, {
                            ...table,
                            columns: table.columns.map((item, i) =>
                              i === columnIndex ? { ...item, label: event.target.value } : item
                            )
                          })
                        }
                      />
                      <input
                        className="input unit"
                        value={column.unit ?? ''}
                        placeholder={tx('单位')}
                        onChange={(event) =>
                          patchTable(tableIndex, {
                            ...table,
                            columns: table.columns.map((item, i) =>
                              i === columnIndex ? { ...item, unit: event.target.value } : item
                            )
                          })
                        }
                      />
                      <button
                        className="btn ghost icon sm"
                        onClick={() =>
                          patchTable(tableIndex, {
                            ...table,
                            columns: table.columns.filter((_, i) => i !== columnIndex)
                          })
                        }
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </div>
                  ))}
                  <button
                    className="btn sm ghost"
                    onClick={() =>
                      patchTable(tableIndex, {
                        ...table,
                        columns: [...table.columns, { label: '', unit: '' }]
                      })
                    }
                  >
                    <Icon name="plus" size={12} />{tx('添加列')}
                  </button>
                </div>
              </div>
            ))}
            <button
              className="btn sm ghost"
              onClick={() =>
                setTables((previous) => [
                  ...previous,
                  { name: tx('数据表'), columns: [{ label: '', unit: '' }] }
                ])
              }
            >
              <Icon name="plus" size={13} />{tx('添加表格')}
            </button>
          </div>
        </Modal>
      ) : null}

      {removing ? (
        <Modal
          title={removing.builtin ? tx('删除内置模板？') : tx('删除自定义模板？')}
          description={
            removing.builtin
              ? tx('删掉后可以用页头的「恢复内置模板」找回来；已用它创建的报告不受影响。')
              : tx('已用该模板创建的报告不受影响。')
          }
          onClose={() => setRemoving(null)}
          footer={
            <>
              <button className="btn" onClick={() => setRemoving(null)}>{tx('取消')}</button>
              <button
                className="btn primary"
                style={{ background: 'var(--danger)', borderColor: 'var(--danger)' }}
                onClick={() => void confirmRemove()}
              >{tx('确认删除')}</button>
            </>
          }
        >
          <div className="muted" style={{ fontSize: 13 }}>
            {removing.name}
          </div>
        </Modal>
      ) : null}
    </>
  )
}
