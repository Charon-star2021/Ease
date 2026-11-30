import { isZh, tx } from '../lib/text'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CATEGORY_HINTS,
  CONSTANT_CATEGORIES,
  LIB_CONSTANTS,
  formatUncertainty,
  formatValueNumber,
  localizeElementField,
  searchConstants,
  toCsvText,
  type ConstantCategory
} from '@shared/constantsLibrary'
import { parseNumberCell } from '@shared/dataPool'
import type {
  CustomConstant,
  CustomConstantInput,
  ElementDetail,
  OnlineConstantResult
} from '@shared/types'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { copyToClipboard } from './ui'
import type { ToolProps } from './types'

/**
 * 常量库。
 *
 * 三层数据：
 *   1. 内置（shared/constantsLibrary.ts）：CODATA 物理常量、化学常用量、数学常数、
 *      天文地球量、118 种元素的相对原子质量——全部离线可用；
 *   2. 自定义：用户自己补的常量，存在 app-data.json 里；
 *   3. 联网：元素与化合物走 PubChem，查到的结果可以一键存成自定义常量。
 *
 * 检索是本地纯函数，输入即出结果；联网只在点按钮时发生，不联网也不影响使用。
 */

type RowCategory = ConstantCategory | '我的'
type CategoryFilter = '全部' | RowCategory

const CATEGORY_LABEL: Record<RowCategory, string> = {
  物理: '物理常量',
  化学: '化学常量',
  数学: '数学常数',
  天文地球: '天文地球',
  元素: '元素原子量',
  我的: '我的常量'
}

interface Row {
  id: string
  name: string
  symbol: string
  /** 展示用数值：内置走统一格式化，自定义保留用户输入原样 */
  display: string
  /** 复制用纯数值：能直接粘回计算器 */
  plain: string
  unit: string
  /** 不确定度（已格式化），精确值或自定义为空 */
  uncertainty: string
  exact: boolean
  source: string
  category: RowCategory
  note: string
  aliases: string[]
  /** 元素条目的英文名与原子序数：非中文界面用英文名，说明按语言拼 */
  nameEn?: string
  elementZ?: number
  radioactive?: boolean
  value?: number
  custom?: CustomConstant
}

/** 内置条目只需构造一次 */
const BUILTIN_ROWS: Row[] = LIB_CONSTANTS.map((item) => {
  const formatted = formatValueNumber(item.value)
  return {
    id: item.id,
    name: item.name,
    symbol: item.symbol,
    display: formatted.display,
    plain: formatted.plain,
    unit: item.unit,
    uncertainty: item.exact ? '' : formatUncertainty(item.uncertainty),
    exact: Boolean(item.exact),
    source: item.source,
    category: item.category,
    note: item.note ?? '',
    aliases: item.aliases ?? [],
    nameEn: item.nameEn,
    elementZ: item.elementZ,
    radioactive: item.radioactive,
    value: item.value
  }
})

function customToRow(item: CustomConstant): Row {
  const numeric = parseNumberCell(item.value)
  return {
    id: item.id,
    name: item.name,
    symbol: item.symbol,
    display: item.value,
    plain: item.value,
    unit: item.unit,
    uncertainty: '',
    exact: false,
    source: item.source || tx('自定义'),
    category: '我的',
    note: item.note,
    aliases: [],
    value: numeric ?? undefined,
    custom: item
  }
}

/** 复制成「c = 2.997 924 58 × 10⁸ m·s⁻¹」这种能直接写进报告的一行 */
/** 非中文界面下，元素字段保留 PubChem 原值（英文），不硬翻成中文 */
function fieldValue(field: string, value: string): string {
  return isZh() ? localizeElementField(field, value) : value
}

function rowAsEquation(row: Row): string {
  const left = row.category === '元素' ? `Aᵣ(${row.symbol})` : row.symbol || row.name
  const unit = row.unit ? ` ${row.unit}` : ''
  return `${left} = ${row.display}${unit}`
}

export function ConstantsTool({ notify }: ToolProps) {
  const [customs, setCustoms] = useState<CustomConstant[]>([])
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<CategoryFilter>('全部')
  const [draft, setDraft] = useState<CustomConstantInput | null>(null)
  const [draftError, setDraftError] = useState('')
  const [saving, setSaving] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<CustomConstant | null>(null)

  const [online, setOnline] = useState<OnlineConstantResult | null>(null)
  const [onlineBusy, setOnlineBusy] = useState(false)
  const [onlineError, setOnlineError] = useState('')

  const listRef = useRef<HTMLDivElement | null>(null)

  const refresh = useCallback(
    async (hint?: string) => {
      try {
        const list = await window.api.constants.listCustom()
        setCustoms(list)
        if (hint) notify(hint)
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('读取自定义常量失败'), 'error')
      }
    },
    [notify]
  )

  useEffect(() => {
    void refresh()
  }, [refresh])

  const customRows = useMemo(() => customs.map(customToRow), [customs])

  const pool = useMemo<Row[]>(() => {
    if (category === '我的') return customRows
    if (category === '全部') return [...customRows, ...BUILTIN_ROWS]
    return BUILTIN_ROWS.filter((row) => row.category === category)
  }, [category, customRows])

  const rows = useMemo(
    () => searchConstants(query, pool).map((hit) => hit.item),
    [query, pool]
  )

  const counts = useMemo(() => {
    const map: Record<string, number> = {
      全部: BUILTIN_ROWS.length + customRows.length,
      我的: customRows.length
    }
    for (const item of CONSTANT_CATEGORIES) map[item] = 0
    for (const row of BUILTIN_ROWS) map[row.category] = (map[row.category] ?? 0) + 1
    return map
  }, [customRows.length])

  // 换分类或改关键词时列表回到顶部，否则从中间开始看很迷惑
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [query, category])

  const copy = async (text: string, label: string) => {
    const ok = await copyToClipboard(text)
    notify(ok ? tx('已复制{v1}', { v1: label }) : '复制失败，请手动选中文本', ok ? 'success' : 'error')
  }

  const openDraft = (input: Partial<CustomConstantInput>) => {
    setDraft({
      name: '',
      symbol: '',
      value: '',
      unit: '',
      note: '',
      source: '',
      ...input
    })
    setDraftError('')
  }

  const submitDraft = async () => {
    if (!draft) return
    setSaving(true)
    setDraftError('')
    try {
      await window.api.constants.saveCustom(draft)
      const isUpdate = Boolean(draft.id)
      setDraft(null)
      await refresh(isUpdate ? tx('常量已更新') : tx('已加入我的常量'))
    } catch (error) {
      setDraftError(error instanceof Error ? error.message : tx('保存失败'))
    } finally {
      setSaving(false)
    }
  }

  const removeCustom = async () => {
    if (!pendingDelete) return
    try {
      await window.api.constants.removeCustom(pendingDelete.id)
      setPendingDelete(null)
      await refresh(tx('已删除自定义常量'))
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('删除失败'), 'error')
    }
  }

  const lookup = async (term?: string) => {
    const text = (term ?? query).trim()
    if (!text) {
      notify(tx('先输入要查的名称，例如「铁」「Fe」或「sulfuric acid」'))
      return
    }
    setOnlineBusy(true)
    setOnlineError('')
    try {
      const result = await window.api.constants.lookup(text)
      setOnline(result)
    } catch (error) {
      setOnline(null)
      setOnlineError(error instanceof Error ? error.message : tx('联网查询失败'))
    } finally {
      setOnlineBusy(false)
    }
  }

  const exportCsv = async () => {
    if (rows.length === 0) {
      notify(tx('当前没有可导出的条目'))
      return
    }
    const header = [
    tx('名称'),
    tx('符号'),
    tx('数值'),
    tx('单位'),
    tx('不确定度'),
    tx('分类'),
    tx('来源'),
    tx('备注')
  ]
    const content = toCsvText(
      header,
      rows.map((row) => [
        row.name,
        row.symbol,
        row.plain,
        row.unit,
        row.uncertainty,
        tx(CATEGORY_LABEL[row.category]),
        row.source,
        row.note
      ])
    )
    try {
      const outcome = await window.api.file.save({
        name: tx('常量库'),
        extension: 'csv',
        content,
        filters: [{ name: tx('CSV 表格'), extensions: ['csv'] }]
      })
      if (!outcome.canceled) notify(tx('已导出 {v1} 条常量', { v1: rows.length }))
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('导出失败'), 'error')
    }
  }

  const saveElementAsCustom = (element: ElementDetail) => {
    openDraft({
      name: element.nameZh || element.nameEn,
      symbol: element.symbol,
      value: element.atomicWeight,
      unit: '',
      note: tx('原子序数 {v1}，相对原子质量', { v1: element.atomicNumber }),
      source: 'PubChem / IUPAC'
    })
  }

  return (
    <div className="cst">
      <aside className="cst-side">
        <div className="tools-search">
          <Icon name="search" size={14} />
          <input
            value={query}
            placeholder={tx('名称 / 符号 / 数值')}
            onChange={(event) => {
              setQuery(event.target.value)
              // 旧的联网结果属于上一次查询，词一变就收起，免得张冠李戴
              if (online && online.query !== event.target.value.trim()) setOnline(null)
              if (onlineError) setOnlineError('')
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && rows.length === 0 && query.trim()) {
                void lookup(query)
              }
            }}
          />
          {query ? (
            <button className="tools-search-clear" title={tx('清空')} onClick={() => setQuery('')}>
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </div>

        <div className="cst-cats">
          {(['全部', '我的', ...CONSTANT_CATEGORIES] as CategoryFilter[]).map((item) => (
            <button
              key={item}
              className={item === category ? 'cst-cat active' : 'cst-cat'}
              onClick={() => setCategory(item)}
            >
              <span>{item === '全部' ? tx('全部') : tx(CATEGORY_LABEL[item as RowCategory])}</span>
              <em>{counts[item] ?? 0}</em>
            </button>
          ))}
        </div>

        <p className="cst-hint">
          {category === '全部' || category === '我的'
            ? tx('物理常量取自 CODATA 2018，元素原子量取自 IUPAC 2021，离线可用。')
            : tx(CATEGORY_HINTS[category as ConstantCategory])}
        </p>

        <button className="btn cst-new" onClick={() => openDraft({})}>
          <Icon name="plus" size={14} />{tx('新建常量')}</button>
      </aside>

      <div className="cst-main">
        <div className="cst-toolbar">
          <span className="cst-count">
            {tx('{n} 条', { n: rows.length })}
            {query.trim() ? tx(' · 匹配「{v1}」', { v1: query.trim() }) : ''}
          </span>
          <div className="cst-tools">
            <button
              className="btn sm"
              disabled={onlineBusy}
              title={tx('在 PubChem 上查元素或化合物')}
              onClick={() => void lookup()}
            >
              <Icon name="globe" size={14} />
              {onlineBusy ? tx('查询中…') : tx('联网查询')}
            </button>
            <button
              className="btn ghost sm"
              disabled={rows.length === 0}
              onClick={() => void exportCsv()}
            >
              <Icon name="download" size={14} />{tx('导出 CSV')}</button>
          </div>
        </div>

        <div className="cst-body" ref={listRef}>
          {onlineError ? (
            <div className="cst-error">
              <Icon name="info" size={15} />
              <span>{onlineError}</span>
              <button className="cst-link" onClick={() => void lookup()}>{tx('重试')}</button>
            </div>
          ) : null}

          {online ? (
            <OnlineCard
              result={online}
              onClose={() => setOnline(null)}
              onCopy={(text, label) => void copy(text, label)}
              onSave={(draftInput) => openDraft(draftInput)}
              onSaveElement={saveElementAsCustom}
            />
          ) : null}

          {rows.length === 0 ? (
            <div className="cst-empty">
              <div className="cst-empty-icon">
                <Icon name="book" size={20} />
              </div>
              <p>
                {query.trim()
                  ? category === '全部' || category === '我的'
                    ? tx('本地没有「{v1}」', { v1: query.trim() })
                    : tx('{v1}里没有「{v2}」', {
                        v1: tx(CATEGORY_LABEL[category as RowCategory]),
                        v2: query.trim()
                      })
                  : tx('这个分类还没有内容')}
              </p>
              <div className="cst-empty-ops">
                {query.trim() ? (
                  <>
                    <button className="btn sm" onClick={() => void lookup(query)}>
                      <Icon name="globe" size={14} />{tx('联网查询')}</button>
                    <button className="btn ghost sm" onClick={() => openDraft({ name: query.trim() })}>{tx('新建为自定义常量')}</button>
                  </>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="cst-list">
              {rows.map((row) => (
                <div className="cst-row" key={row.id}>
                  <div className="cst-row-main">
                    <div className="cst-row-title">
                      <span className="cst-name">
                        {isZh() || !row.nameEn ? tx(row.name) : row.nameEn}
                      </span>
                      {row.symbol ? <span className="cst-symbol">{row.symbol}</span> : null}
                      {category === '全部' ? (
                        <span className="cst-badge">{tx(CATEGORY_LABEL[row.category])}</span>
                      ) : null}
                      {row.custom ? <span className="cst-badge own">{tx('自定义')}</span> : null}
                    </div>
                    <div className="cst-row-value">
                      <b>{row.display}</b>
                      {row.unit ? <span className="cst-unit">{row.unit}</span> : null}
                    </div>
                    <div className="cst-row-meta">
                      {row.exact ? <span className="cst-tag">{tx('定义值')}</span> : null}
                      {row.uncertainty ? <span>± {row.uncertainty}</span> : null}
                      {row.elementZ ? (
                        <span className="cst-note">
                          {tx('原子序数 {v1} · 相对原子质量 Aᵣ', { v1: row.elementZ })}
                          {row.radioactive ? tx('（放射性元素，取质量数）') : ''}
                        </span>
                      ) : row.note ? (
                        <span className="cst-note">{tx(row.note)}</span>
                      ) : null}
                      <span className="cst-source">· {tx(row.source)}</span>
                    </div>
                  </div>

                  <div className="cst-row-ops">
                    <button
                      className="btn ghost icon sm"
                      title={tx('复制数值')}
                      onClick={() => void copy(row.plain, tx(' {v1} 的数值', { v1: row.name }))}
                    >
                      <Icon name="copy" size={13} />
                    </button>
                    <button
                      className="btn ghost icon sm"
                      title={tx('复制整行（可直接写进报告）')}
                      onClick={() => void copy(rowAsEquation(row), tx(' 整行'))}
                    >
                      <Icon name="doc" size={13} />
                    </button>
                    {row.custom ? (
                      <>
                        <button
                          className="btn ghost icon sm"
                          title={tx('编辑')}
                          onClick={() =>
                            openDraft({
                              id: row.custom?.id,
                              name: row.custom?.name ?? '',
                              symbol: row.custom?.symbol ?? '',
                              value: row.custom?.value ?? '',
                              unit: row.custom?.unit ?? '',
                              note: row.custom?.note ?? '',
                              source: row.custom?.source ?? ''
                            })
                          }
                        >
                          <Icon name="edit" size={13} />
                        </button>
                        <button
                          className="btn ghost icon sm"
                          title={tx('删除')}
                          onClick={() => setPendingDelete(row.custom ?? null)}
                        >
                          <Icon name="trash" size={13} />
                        </button>
                      </>
                    ) : (
                      <button
                        className="btn ghost icon sm"
                        title={tx('加入我的常量（可修改数值与备注）')}
                        onClick={() =>
                          openDraft({
                            name: row.name,
                            symbol: row.symbol,
                            value: row.plain,
                            unit: row.unit,
                            note: row.note,
                            source: row.source
                          })
                        }
                      >
                        <Icon name="pin" size={13} />
                      </button>
                    )}
                  </div>
                </div>
              ))}

              {/* 结果太少时给一条出路：库外的东西要么联网查，要么自己存 */}
              {query.trim() && rows.length <= 3 && !online ? (
                <div className="cst-more">
                  <span>{tx('没找到想要的？')}</span>
                  <button className="cst-link" onClick={() => void lookup(query)}>
                    {tx('联网查询「{q}」', { q: query.trim() })}
                  </button>
                  <span className="cst-more-dot">·</span>
                  <button className="cst-link" onClick={() => openDraft({ name: query.trim() })}>{tx('存为自定义常量')}</button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {draft ? (
        <Modal
          title={draft.id ? tx('编辑常量') : tx('新建常量')}
          description={tx('自定义常量会和内置数据一起参与检索，可随时修改数值与备注。')}
          onClose={() => setDraft(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setDraft(null)}>{tx('取消')}</button>
              <button className="btn primary" disabled={saving} onClick={() => void submitDraft()}>
                {saving ? tx('保存中…') : tx('保存')}
              </button>
            </>
          }
        >
          <div className="cst-form">
            <label className="tool-field">
              <span className="tool-field-label">{tx('名称')}</span>
              <span className="tool-field-input">
                <input
                  value={draft.name}
                  placeholder={tx('例如：本实验所用光栅常数')}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </span>
            </label>
            <div className="cst-form-row">
              <label className="tool-field">
                <span className="tool-field-label">{tx('符号')}</span>
                <span className="tool-field-input">
                  <input
                    value={draft.symbol ?? ''}
                    placeholder="d"
                    onChange={(event) => setDraft({ ...draft, symbol: event.target.value })}
                  />
                </span>
              </label>
              <label className="tool-field">
                <span className="tool-field-label">{tx('单位')}</span>
                <span className="tool-field-input">
                  <input
                    value={draft.unit ?? ''}
                    placeholder="mm"
                    onChange={(event) => setDraft({ ...draft, unit: event.target.value })}
                  />
                </span>
              </label>
            </div>
            <label className="tool-field">
              <span className="tool-field-label">{tx('数值')}</span>
              <span className="tool-field-input">
                <input
                  value={draft.value}
                  placeholder={tx('3.33e-3 或 1/300')}
                  onChange={(event) => setDraft({ ...draft, value: event.target.value })}
                />
              </span>
              <span className="tool-field-hint">{tx('原样保存，不会被改写有效位数')}</span>
            </label>
            <label className="tool-field">
              <span className="tool-field-label">{tx('出处')}</span>
              <span className="tool-field-input">
                <input
                  value={draft.source ?? ''}
                  placeholder={tx('例如：实验指导书 P12')}
                  onChange={(event) => setDraft({ ...draft, source: event.target.value })}
                />
              </span>
            </label>
            <label className="tool-field">
              <span className="tool-field-label">{tx('备注')}</span>
              <span className="tool-field-input">
                <input
                  value={draft.note ?? ''}
                  placeholder={tx('补充说明（可选）')}
                  onChange={(event) => setDraft({ ...draft, note: event.target.value })}
                />
              </span>
            </label>
            {draftError ? <p className="cst-form-error">{draftError}</p> : null}
          </div>
        </Modal>
      ) : null}

      {pendingDelete ? (
        <Modal
          title={tx('删除自定义常量')}
          description={tx('「{v1}」删除后无法恢复。', { v1: pendingDelete.name })}
          onClose={() => setPendingDelete(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setPendingDelete(null)}>{tx('取消')}</button>
              <button className="btn danger" onClick={() => void removeCustom()}>{tx('删除')}</button>
            </>
          }
        />
      ) : null}
    </div>
  )
}

/* ----------------------------- 联网结果卡片 ----------------------------- */
interface OnlineCardProps {
  result: OnlineConstantResult
  onClose: () => void
  onCopy: (text: string, label: string) => void
  onSave: (input: Partial<CustomConstantInput>) => void
  onSaveElement: (element: ElementDetail) => void
}

function OnlineCard({ result, onClose, onCopy, onSave, onSaveElement }: OnlineCardProps) {
  if (result.kind === 'miss') {
    return (
      <div className="cst-online">
        <div className="cst-online-head">
          <span className="cst-online-title">{tx('没有查到「{q}」', { q: result.query })}</span>
          <button className="btn ghost icon sm" title={tx('关闭')} onClick={onClose}>
            <Icon name="close" size={13} />
          </button>
        </div>
        <p className="cst-online-miss">{result.message}</p>
        <div className="cst-online-foot">
          <a
            className="cst-link"
            href={`https://pubchem.ncbi.nlm.nih.gov/#query=${encodeURIComponent(result.query)}`}
            target="_blank"
            rel="noreferrer"
          >{tx('在 PubChem 网页上搜索')}</a>
        </div>
      </div>
    )
  }

  if (result.kind === 'element') {
    const element = result.element
    const statsAll: Array<[string, string, string]> = [
      [tx('相对原子质量'), element.atomicWeight, ''],
      [tx('电子排布'), element.electronConfiguration, ''],
      [tx('电负性'), element.electronegativity, ''],
      [tx('原子半径'), element.atomicRadius, 'pm'],
      [tx('第一电离能'), element.ionizationEnergy, 'eV'],
      [tx('熔点'), element.meltingPoint, 'K'],
      [tx('沸点'), element.boilingPoint, 'K'],
      [tx('密度'), element.density, 'g·cm⁻³'],
      [tx('常见氧化态'), element.oxidationStates, ''],
      [tx('标准状态'), fieldValue('standardState', element.standardState), ''],
      [tx('分类'), fieldValue('groupBlock', element.groupBlock), ''],
      [tx('发现年份'), fieldValue('yearDiscovered', element.yearDiscovered), '']
    ]
    const stats = statsAll.filter(([, value]) => Boolean(value))

    return (
      <div className="cst-online">
        <div className="cst-online-head">
          <span className="cst-online-title">
            {tx('元素 · {name}', { name: isZh() ? element.nameZh : element.nameEn || element.nameZh })}
            {element.nameZh && element.nameZh !== element.nameEn ? `（${element.nameEn}）` : ''}
          </span>
          <span className="cst-badge">{element.symbol}</span>
          <span className="cst-badge ghost">{tx('原子序数 {n}', { n: element.atomicNumber })}</span>
          <span className="cst-online-right">
            <span className="cst-online-source">
              {result.cached ? tx('本地缓存') : tx('联网获取')} · {result.source}
            </span>
            <button className="btn ghost icon sm" title={tx('关闭')} onClick={onClose}>
              <Icon name="close" size={13} />
            </button>
          </span>
        </div>

        <div className="cst-stats">
          {stats.map(([label, value, unit]) => (
            <button
              key={label}
              className="cst-stat"
              title={tx('点击复制')}
              onClick={() => onCopy(unit ? `${value} ${unit}` : value, ` ${element.nameZh} ${label}`)}
            >
              <span>{label}</span>
              <b>{value}</b>
              {unit ? <em>{unit}</em> : null}
            </button>
          ))}
        </div>

        <div className="cst-online-foot">
          <button className="btn sm" onClick={() => onSaveElement(element)}>
            <Icon name="pin" size={13} />{tx('存为我的常量')}</button>
          <a
            className="cst-link"
            href={`https://pubchem.ncbi.nlm.nih.gov/periodic-table/#${element.symbol}`}
            target="_blank"
            rel="noreferrer"
          >{tx('在 PubChem 查看')}</a>
        </div>
      </div>
    )
  }

  const compound = result.compound
  const statsAll: Array<[string, string, string]> = [
    [tx('分子式'), compound.formula, ''],
    [tx('摩尔质量'), compound.molecularWeight, 'g·mol⁻¹'],
    [tx('IUPAC 名称'), compound.iupacName, ''],
    ['SMILES', compound.smiles, ''],
    ['PubChem CID', String(compound.cid), '']
  ]
  const stats = statsAll.filter(([, value]) => Boolean(value) && value !== '0')

  return (
    <div className="cst-online">
      <div className="cst-online-head">
        <span className="cst-online-title">{tx('化合物 · {q}', { q: result.query })}</span>
        <span className="cst-online-right">
          <span className="cst-online-source">{tx('联网获取 · {src}', { src: result.source })}</span>
          <button className="btn ghost icon sm" title={tx('关闭')} onClick={onClose}>
            <Icon name="close" size={13} />
          </button>
        </span>
      </div>

      <div className="cst-stats">
        {stats.map(([label, value, unit]) => (
          <button
            key={label}
            className="cst-stat"
            title={tx('点击复制')}
            onClick={() => onCopy(unit ? `${value} ${unit}` : value, ` ${result.query} ${label}`)}
          >
            <span>{label}</span>
            <b>{value}</b>
            {unit ? <em>{unit}</em> : null}
          </button>
        ))}
      </div>

      <div className="cst-online-foot">
        <button
          className="btn sm"
          onClick={() =>
            onSave({
              name: result.query,
              value: compound.molecularWeight,
              unit: 'g·mol⁻¹',
              note: compound.formula ? tx('分子式 {v1}', { v1: compound.formula }) : '',
              source: `PubChem CID ${compound.cid}`
            })
          }
        >
          <Icon name="pin" size={13} />{tx('存为我的常量')}</button>
        <a
          className="cst-link"
          href={`https://pubchem.ncbi.nlm.nih.gov/compound/${compound.cid}`}
          target="_blank"
          rel="noreferrer"
        >{tx('在 PubChem 查看')}</a>
      </div>
    </div>
  )
}
