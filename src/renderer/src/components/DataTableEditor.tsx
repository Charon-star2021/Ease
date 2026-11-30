import { tx } from '../lib/text'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DataColumn, DataTable } from '@shared/types'
import { Icon } from './Icon'
import { CellText, ScriptText } from './RichText'

interface Props {
  table: DataTable
  onChange: (next: DataTable) => void
  /** 删掉这张表（空壳表也要能删） */
  onRemove?: () => void
}

/**
 * 数据记录表编辑器：表头可改（标签 + 单位），行内直接录入，
 * 所有变更通过 onChange 交回上层，上层再走统一的自动保存流程。
 */
export function DataTableEditor({ table, onChange, onRemove }: Props) {
  /**
   * 正在编辑的格子：不编辑时把 1.31E-4 显示成 1.31×10⁻⁴、把 s_i 显示成 sᵢ，
   * 一聚焦就换回原始文本，输入与粘贴行为完全不变。
   */
  const [focusKey, setFocusKey] = useState<string | null>(null)
  /** 列多到装不下时要提示「可以左右滚」——否则用户只看到表在右边被切断 */
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [overflowing, setOverflowing] = useState(false)

  useEffect(() => {
    const sync = (): void => {
      const element = wrapRef.current
      if (!element) return
      setOverflowing(element.scrollWidth > element.clientWidth + 1)
    }
    sync()
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [table.columns.length, table.rows.length])

  const maxKeyIndex = useMemo(() => {
    return table.columns.reduce((max, column) => {
      const match = /^c(\d+)$/.exec(column.key)
      return match ? Math.max(max, Number(match[1])) : max
    }, 0)
  }, [table.columns])

  const patchColumn = (key: string, patch: Partial<DataColumn>) => {
    onChange({
      ...table,
      columns: table.columns.map((column) => (column.key === key ? { ...column, ...patch } : column))
    })
  }

  const patchCell = (rowIndex: number, key: string, value: string) => {
    const rows = table.rows.map((row, index) =>
      index === rowIndex ? { ...row, [key]: value } : row
    )
    onChange({ ...table, rows })
  }

  const addRow = () => {
    const blank = Object.fromEntries(table.columns.map((column) => [column.key, '']))
    onChange({ ...table, rows: [...table.rows, blank] })
  }

  const removeRow = (rowIndex: number) => {
    onChange({ ...table, rows: table.rows.filter((_, index) => index !== rowIndex) })
  }

  const addColumn = () => {
    const key = `c${maxKeyIndex + 1}`
    onChange({
      ...table,
      columns: [...table.columns, { key, label: tx('列 {v1}', { v1: table.columns.length + 1 }), unit: '' }],
      rows: table.rows.map((row) => ({ ...row, [key]: '' }))
    })
  }

  const removeColumn = () => {
    if (table.columns.length <= 1) return
    const removed = table.columns[table.columns.length - 1]
    onChange({
      ...table,
      columns: table.columns.slice(0, -1),
      rows: table.rows.map((row) => {
        const next = { ...row }
        delete next[removed.key]
        return next
      })
    })
  }

  return (
    <div className="table-wrap" ref={wrapRef}>
      <div className="table-head">
        <Icon name="grid" size={14} style={{ color: 'var(--text-3)' }} />
        <input
          className="input"
          value={table.name}
          placeholder={tx('表格名称')}
          onChange={(event) => onChange({ ...table, name: event.target.value })}
        />
        <span className="muted" style={{ fontSize: 11.5, marginLeft: 'auto' }}>
          {tx('{rows} 行 · {cols} 列', { rows: table.rows.length, cols: table.columns.length })}
        </span>
        {onRemove ? (
          <button className="btn ghost icon sm" title={tx('删除这张表')} onClick={onRemove}>
            <Icon name="trash" size={13} />
          </button>
        ) : null}
      </div>

      <table className="data-table">
        <thead>
          <tr>
            {table.columns.map((column) => (
              <th key={column.key}>
                {/*
                 * 用一段不可见、但在正常流里的文字把列宽撑到「标题真的放得下」。
                 *
                 * 表头显示的字是绝对定位的 ghost，不参与表格宽度计算，
                 * 于是 7 列被强行等分，长标题（「邻苯二甲酸氢钾质量 m/g」）
                 * 就被切在 m/ζ 这种地方。这段量尺高度为 0，不占行高。
                 */}
                <span className="cell-measure" aria-hidden>
                  <span className="m-label">{column.label || tx('列名')}</span>
                  <span className="m-unit">{column.unit || tx('单位')}</span>
                </span>
                <div className="cell-rich">
                  {focusKey !== `h-${column.key}` && column.label ? (
                    <span className="cell-rich-ghost" aria-hidden>
                      <ScriptText text={column.label} />
                    </span>
                  ) : null}
                  <input
                    className={focusKey === `h-${column.key}` ? '' : 'is-ghost'}
                    value={column.label}
                    size={1}
                    placeholder={tx('列名')}
                    onFocus={() => setFocusKey(`h-${column.key}`)}
                    onBlur={() => setFocusKey(null)}
                    onChange={(event) => patchColumn(column.key, { label: event.target.value })}
                  />
                </div>
                <input
                  className="unit"
                  value={column.unit ?? ''}
                  size={1}
                  placeholder={tx('单位')}
                  onChange={(event) => patchColumn(column.key, { unit: event.target.value })}
                />
              </th>
            ))}
            <th className="row-del" aria-label={tx('操作')} />
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {table.columns.map((column) => {
                const cellKey = `${rowIndex}-${column.key}`
                const value = row[column.key] ?? ''
                return (
                  <td key={column.key} className="cell-rich">
                    {/*
                     * 格子里的字往往是整行说明（「HCl 标准溶液初读数（mL）」），
                     * 只按表头算列宽会被切成两半；这里同样放一段量尺，
                     * 列宽取「表头」与「最长的单元格」里较大的那个。
                     */}
                    {value ? (
                      <span className="cell-measure" aria-hidden>
                        <span className="m-value">{value}</span>
                      </span>
                    ) : null}
                    {focusKey !== cellKey && value ? (
                      <span className="cell-rich-ghost" aria-hidden>
                        <CellText raw={value} />
                      </span>
                    ) : null}
                    <input
                      className={focusKey === cellKey ? '' : 'is-ghost'}
                      value={value}
                      size={1}
                      onFocus={() => setFocusKey(cellKey)}
                      onBlur={() => setFocusKey(null)}
                      onChange={(event) => patchCell(rowIndex, column.key, event.target.value)}
                    />
                  </td>
                )
              })}
              <td className="row-del">
                <button onClick={() => removeRow(rowIndex)} title={tx('删除本行')}>
                  <Icon name="close" size={13} />
                </button>
              </td>
            </tr>
          ))}
          {table.rows.length === 0 ? (
            <tr>
              <td colSpan={table.columns.length + 1} className="muted" style={{ padding: 12 }}>{tx('暂无数据行')}</td>
            </tr>
          ) : null}
        </tbody>
      </table>

      <div className="table-actions">
        <button className="btn sm ghost" onClick={addRow}>
          <Icon name="plus" size={13} />{tx('添加行')}</button>
        <button className="btn sm ghost" onClick={addColumn}>
          <Icon name="plus" size={13} />{tx('添加列')}</button>
        <button
          className="btn sm ghost"
          onClick={removeColumn}
          disabled={table.columns.length <= 1}
        >{tx('删除末列')}</button>
        {overflowing ? (
          <span className="table-scroll-hint">
            {tx('表格较宽，左右滚动可看全 {v1} 列', { v1: table.columns.length })}
          </span>
        ) : null}
      </div>
    </div>
  )
}
