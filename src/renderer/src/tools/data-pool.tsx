import { tx } from '../lib/text'
import { CellText, ScriptText } from '../components/RichText'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DataColumn, PoolDataset, PoolSource } from '@shared/types'
import {
  datasetStats,
  describeDataset,
  formatStat,
  matrixToTable,
  newId,
  nextColumnKey,
  parseLooseTable,
  parseNumberCell
} from '@shared/dataPool'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { blobToDataUrl, canRecord, startRecorder, type Recorder } from '../lib/voice'
import type { ToolProps } from './types'

/**
 * 数据记录库：全局数据池的管理界面。
 *
 * 三条录入通道共用同一个解析管线（parseLooseTable ->matrixToTable）：
 * 1. 表格里逐格敲（支持 Tab / 上下键 / 整块粘贴）；
 * 2. 快速录入：把 Excel 一列/一块直接粘进来，自动识别列与表头；
 * 3. 语音 / 拍照：录音转文字、照片转表格，结果落到同一个文本框复用第 2 条。
 *
 * 所有工具读写的都是这里的数据；报告表格也能一键从这里导入。
 */
const SOURCE_LABEL: Record<PoolSource, string> = {
  manual: '手动录入',
  paste: '粘贴录入',
  import: '文件导入',
  calculator: '计算器',
  speech: '语音输入',
  ocr: '拍照识别'
}

/** 整块粘贴时用的列分隔：优先 Tab，其次逗号 */
function splitPastedGrid(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').filter((line) => line.trim() !== '')
  if (lines.length === 0) return []
  const separator = lines.some((line) => line.includes('\t')) ? '\t' : ','
  return lines.map((line) => line.split(separator).map((cell) => cell.trim()))
}

export function DataPoolTool({ notify }: ToolProps) {
  const [datasets, setDatasets] = useState<PoolDataset[]>([])
  const [activeId, setActiveId] = useState('')
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)

  const [quickOpen, setQuickOpen] = useState(false)
  const [quickText, setQuickText] = useState('')
  const [quickMode, setQuickMode] = useState<'append' | 'replace'>('append')

  const [ingest, setIngest] = useState<'speech' | 'ocr' | null>(null)
  const [ingestText, setIngestText] = useState('')
  const [recorder, setRecorder] = useState<Recorder | null>(null)
  const [ingestBusy, setIngestBusy] = useState('')

  const [statsOpen, setStatsOpen] = useState(true)

  /**
   * 哪一格正在编辑（`行-列` 或 `h-列key`）。
   * 不用编辑时显示「公式化」的样子（1.31×10⁻⁴、sᵢ），一旦聚焦就换回原始文本，
   * 这样既能好看，又不影响输入和粘贴。
   */
  const [focusKey, setFocusKey] = useState<string | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createFromText, setCreateFromText] = useState('')

  const [deleteOpen, setDeleteOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [reports, setReports] = useState<Array<{ id: string; title: string }>>([])
  const [reportId, setReportId] = useState('')

  const tableRef = useRef<HTMLDivElement>(null)
  const datasetsRef = useRef<PoolDataset[]>([])
  const activeIdRef = useRef('')
  const versionRef = useRef(0)

  datasetsRef.current = datasets
  activeIdRef.current = activeId

  const active = datasets.find((dataset) => dataset.id === activeId) ?? null

  const refresh = useCallback(async (selectId?: string) => {
    const list = await window.api.pool.list()
    setDatasets(list)
    setActiveId((previous) => {
      if (selectId) return selectId
      if (list.some((dataset) => dataset.id === previous)) return previous
      return list[0]?.id ?? ''
    })
    setLoading(false)
  }, [])

  useEffect(() => {
    void refresh().catch((cause: unknown) => {
      notify(cause instanceof Error ? cause.message : tx('数据记录库加载失败'), 'error')
      setLoading(false)
    })
  }, [refresh, notify])

  // 自动保存：停止编辑 700ms 后落库，避免学生敲一格就往返一次
  useEffect(() => {
    if (!dirty) return
    const timer = setTimeout(() => {
      const current = datasetsRef.current.find((dataset) => dataset.id === activeIdRef.current)
      if (!current) return
      const version = versionRef.current
      setSaving(true)
      void window.api.pool
        .save(current)
        .then((saved) => {
          setDatasets((previous) =>
            previous.map((dataset) => (dataset.id === saved.id ? saved : dataset))
          )
          if (versionRef.current === version) setDirty(false)
        })
        .catch((cause: unknown) => {
          notify(cause instanceof Error ? cause.message : tx('保存失败'), 'error')
        })
        .finally(() => setSaving(false))
    }, 700)
    return () => clearTimeout(timer)
  }, [dirty, datasets, notify])

  const patchActive = (updater: (dataset: PoolDataset) => PoolDataset) => {
    if (!activeId) return
    versionRef.current += 1
    setDirty(true)
    setDatasets((previous) =>
      previous.map((dataset) => (dataset.id === activeId ? updater(dataset) : dataset))
    )
  }

  const stats = useMemo(() => (active ? datasetStats(active) : []), [active])

  /* ------------------------------- 行列编辑 ------------------------------- */

  const setCell = (rowId: string, key: string, value: string) => {
    patchActive((dataset) => ({
      ...dataset,
      rows: dataset.rows.map((row) =>
        row.id === rowId ? { ...row, cells: { ...row.cells, [key]: value } } : row
      )
    }))
  }

  const setColumn = (key: string, patch: Partial<DataColumn>) => {
    patchActive((dataset) => ({
      ...dataset,
      columns: dataset.columns.map((column) =>
        column.key === key ? { ...column, ...patch } : column
      )
    }))
  }

  const addColumn = () => {
    patchActive((dataset) => ({
      ...dataset,
      columns: [
        ...dataset.columns,
        { key: nextColumnKey(dataset.columns), label: tx('第 {v1} 列', { v1: dataset.columns.length + 1 }) }
      ]
    }))
  }

  const removeColumn = (key: string) => {
    patchActive((dataset) => ({
      ...dataset,
      columns: dataset.columns.filter((column) => column.key !== key),
      rows: dataset.rows.map((row) => {
        const cells = { ...row.cells }
        delete cells[key]
        return { ...row, cells }
      })
    }))
  }

  const addRow = (count = 1) => {
    patchActive((dataset) => ({
      ...dataset,
      rows: [
        ...dataset.rows,
        ...Array.from({ length: count }, () => ({ id: newId('row'), cells: {} }))
      ]
    }))
  }

  const removeRow = (rowId: string) => {
    patchActive((dataset) => ({
      ...dataset,
      rows: dataset.rows.filter((row) => row.id !== rowId)
    }))
  }

  /** 键盘导航：Enter / ↑ / ↓ 在列内上下移动，Tab 由浏览器原生处理 */
  const focusCell = (rowIndex: number, columnIndex: number) => {
    const selector = `input[data-cell="${rowIndex}-${columnIndex}"]`
    const target = tableRef.current?.querySelector<HTMLInputElement>(selector)
    if (!target) return
    target.focus()
    target.select()
  }

  /** 整块粘贴：从当前单元格开始铺开，不够的行列自动补齐 */
  const pasteGrid = (matrix: string[][], startRow: number, startColumn: number) => {
    if (matrix.length === 0) return
    const width = matrix.reduce((max, line) => Math.max(max, line.length), 0)
    patchActive((dataset) => {
      const columns = [...dataset.columns]
      while (columns.length < startColumn + width) {
        columns.push({
          key: nextColumnKey(columns),
          label: tx('第 {v1} 列', { v1: columns.length + 1 })
        })
      }
      const rows = dataset.rows.map((row) => ({ ...row, cells: { ...row.cells } }))
      while (rows.length < startRow + matrix.length) {
        rows.push({ id: newId('row'), cells: {} })
      }
      matrix.forEach((line, rowOffset) => {
        line.forEach((value, columnOffset) => {
          const column = columns[startColumn + columnOffset]
          const row = rows[startRow + rowOffset]
          if (column && row) row.cells[column.key] = value
        })
      })
      return { ...dataset, columns, rows, source: dataset.source === 'manual' ? 'paste' : dataset.source }
    })
  }

  /* ------------------------------ 批量录入 ------------------------------ */

  const parsedQuick = useMemo(() => {
    const matrix = parseLooseTable(quickText)
    if (matrix.length === 0) return null
    const table = matrixToTable(matrix)
    return {
      matrix,
      table,
      rows: table.rows.length,
      columns: table.columns.length
    }
  }, [quickText])

  const applyParsed = (matrix: string[][], mode: 'append' | 'replace', source: PoolSource) => {
    const table = matrixToTable(matrix)
    if (table.columns.length === 0) return
    patchActive((dataset) => {
      const replace = mode === 'replace' || dataset.columns.length === 0
      if (replace) {
        return {
          ...dataset,
          columns: table.columns,
          rows: table.rows.map((cells) => ({ id: newId('row'), cells })),
          source
        }
      }
      // 按列序对齐到已有列，多出来的列丢弃（避免误改表结构）
      const rows = table.rows.map((cells) => {
        const next: Record<string, string> = {}
        table.columns.forEach((column, index) => {
          const target = dataset.columns[index]
          if (target) next[target.key] = cells[column.key] ?? ''
        })
        return { id: newId('row'), cells: next }
      })
      return { ...dataset, rows: [...dataset.rows, ...rows], source }
    })
    notify(
      mode === 'replace' ? tx('已替换为 {v1} 行', { v1: table.rows.length }) : tx('已追加 {v1} 行', { v1: table.rows.length }),
      'success'
    )
  }

  /* ------------------------------- 数据集 ------------------------------- */

  const createDataset = async (name: string, fromText?: string) => {
    try {
      const matrix = fromText ? parseLooseTable(fromText) : []
      const table = matrix.length ? matrixToTable(matrix) : null
      const dataset = await window.api.pool.create({
        name: name.trim() || tx('未命名数据集'),
        columns: table?.columns ?? [],
        rows: table?.rows ?? [],
        source: table ? 'paste' : 'manual'
      })
      await refresh(dataset.id)
      setCreateOpen(false)
      setCreateName('')
      setCreateFromText('')
      notify(tx('已创建「{v1}」', { v1: dataset.name }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('创建失败'), 'error')
    }
  }

  const removeDataset = async () => {
    if (!active) return
    try {
      await window.api.pool.remove(active.id)
      setDeleteOpen(false)
      await refresh()
      notify(tx('数据集已删除'), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('删除失败'), 'error')
    }
  }

  const exportCsv = async () => {
    if (!active) return
    try {
      const outcome = await window.api.pool.exportCsv({ id: active.id })
      if (!outcome.canceled) notify(tx('已导出到 {v1}', { v1: outcome.path ?? '' }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('导出失败'), 'error')
    }
  }

  const importCsv = async () => {
    try {
      const dataset = await window.api.pool.importCsv()
      await refresh(dataset.id)
      notify(tx('已导入「{v1}」', { v1: dataset.name }), 'success')
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : tx('导入失败')
      if (!message.includes(tx('已取消'))) notify(message, 'error')
    }
  }

  const openReportPicker = async () => {
    try {
      const list = await window.api.report.list()
      setReports(list.map((item) => ({ id: item.id, title: item.title })))
      setReportId(list[0]?.id ?? '')
      setReportOpen(true)
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('读取报告失败'), 'error')
    }
  }

  const writeToReport = async () => {
    if (!active || !reportId) return
    try {
      const report = await window.api.report.get(reportId)
      if (!report) throw new Error(tx('报告不存在'))
      report.tables = [
        ...report.tables,
        {
          id: newId('tbl'),
          name: active.name,
          columns: active.columns.map((column) => ({ ...column })),
          rows: active.rows.map((row) => ({ ...row.cells }))
        }
      ]
      await window.api.report.save(report)
      setReportOpen(false)
      notify(tx('已写入「{v1}」的数据表', { v1: report.title }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('写入失败'), 'error')
    }
  }

  /* ------------------------------ 语音 / 拍照 ------------------------------ */

  /** 录音：第一次点开始，第二次点结束并转文字填进文本框 */
  const toggleRecord = async (): Promise<void> => {
    if (recorder) {
      const current = recorder
      setRecorder(null)
      setIngestBusy(tx('正在识别…'))
      try {
        const blob = await current.stop()
        const dataUrl = await blobToDataUrl(blob)
        const result = await window.api.ai.transcribe(dataUrl, current.mime)
        setIngestText((previous) => (previous.trim() ? `${previous.trim()}\n${result.text}` : result.text))
        notify(tx('语音已转成文字，核对后点「解析并录入」'), 'success')
      } catch (error) {
        notify(error instanceof Error ? error.message : tx('语音识别失败'), 'error')
      } finally {
        setIngestBusy('')
      }
      return
    }
    if (!canRecord()) {
      notify(tx('当前环境不支持录音'), 'error')
      return
    }
    try {
      setRecorder(await startRecorder())
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('打不开麦克风'), 'error')
    }
  }

  /**
   * 拍照识别：选一张或多张照片 → 交给多模态模型转成表格文本。
   *
   * 多张是有实际用处的：一页手写记录常常拍成两三张，或者左半边数据、右半边数据。
   * 每张单独识别，按顺序拼起来（中间空一行），交给后面的管线一起解析；
   * 已经识别过的文字不会被覆盖，而是在后面追加，方便分批录入。
   */
  const pickPhoto = async (): Promise<void> => {
    try {
      const picked = await window.api.app.pickFiles('image')
      if (picked.length === 0) return
      const photos = picked
        .filter((item) => item.kind === 'image' && item.dataUrl)
        // 一页数据表常常要拍好几张（多表、多页），上限放到 20 张
        .slice(0, 20)
      if (photos.length === 0) {
        notify(tx('这些图太大了（单张上限 8 MB），换小一点的'), 'error')
        return
      }

      const blocks: string[] = []
      let lastError = ''
      for (let index = 0; index < photos.length; index += 1) {
        setIngestBusy(
          photos.length > 1
            ? tx('正在识别第 {v1}/{v2} 张…', { v1: index + 1, v2: photos.length })
            : tx('正在识别图片…')
        )
        try {
          const result = await window.api.ai.readImage(photos[index].dataUrl as string)
          if (result.text.trim()) blocks.push(result.text.trim())
        } catch (error) {
          // 单张失败不打断整批：剩下的还可能有用
          lastError =
            error instanceof Error ? error.message : tx('第 {v1} 张没读出来', { v1: index + 1 })
          notify(lastError, 'error')
        }
      }

      if (blocks.length === 0) {
        // 全都失败时说清楚到底卡在哪（模型不支持图片？还是单纯图糊），别只丢一句「换个照片」
        notify(lastError || tx('没有从图片里读出数据，换一张清楚点的照片'), 'error')
        return
      }
      const merged = blocks.join('\n\n')
      setIngestText((previous) => (previous.trim() ? `${previous.trim()}\n\n${merged}` : merged))
      notify(
        blocks.length > 1
          ? tx('已从 {v1} 张图读出数据，核对后点「解析并录入」', { v1: blocks.length })
          : tx('已从图片读出数据，核对后点「解析并录入」'),
        'success'
      )
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('图片识别失败'), 'error')
    } finally {
      setIngestBusy('')
    }
  }

  /* -------------------------------- 渲染 -------------------------------- */

  if (loading) {
    return <div className="pool-loading">{tx('正在读取数据…')}</div>
  }

  if (datasets.length === 0) {
    return (
      <>
        <div className="pool-empty">
          <div className="pool-empty-icon">
            <Icon name="grid" size={22} />
          </div>
          <h3>{tx('还没有数据')}</h3>
          <p>{tx('新建一张数据集，或直接把 Excel / 文本里的数据粘进来。')}<br />{tx('这里的数据会被所有基础工具共享，也能一键写进实验报告。')}</p>
          <div className="pool-empty-actions">
            <button className="btn primary" onClick={() => setCreateOpen(true)}>
              <Icon name="plus" size={14} />{tx('新建数据集')}</button>
            <button className="btn ghost" onClick={() => void importCsv()}>
              <Icon name="upload" size={14} />{tx('导入 CSV')}</button>
          </div>
        </div>

        {createOpen ? renderCreateModal() : null}
      </>
    )
  }

  return (
    <div className="pool">
      <aside className="pool-list">
        <div className="pool-list-head">
          <span>{tx('数据集 {n}', { n: datasets.length })}</span>
          <button className="pool-new" title={tx('新建数据集')} onClick={() => setCreateOpen(true)}>
            <Icon name="plus" size={12} />{tx('新建')}</button>
        </div>
        <div className="pool-list-body">
          {datasets.map((dataset) => (
            <button
              key={dataset.id}
              className={dataset.id === activeId ? 'pool-item active' : 'pool-item'}
              onClick={() => setActiveId(dataset.id)}
            >
              <span className="pool-item-name">{dataset.name}</span>
              <span className="pool-item-desc">{describeDataset(dataset)}</span>
            </button>
          ))}
        </div>
        <div className="pool-list-foot">
          <button className="btn ghost sm" onClick={() => void importCsv()}>
            <Icon name="upload" size={13} />{tx('导入')}</button>
          <button className="btn ghost sm" onClick={() => void exportCsv()} disabled={!active}>
            <Icon name="download" size={13} />{tx('导出')}</button>
        </div>
      </aside>

      <section className="pool-main">
        {active ? (
          <>
            <div className="pool-toolbar">
              <input
                className="pool-name"
                value={active.name}
                onChange={(event) =>
                  patchActive((dataset) => ({ ...dataset, name: event.target.value }))
                }
              />
              <span className="pool-badge">{tx(SOURCE_LABEL[active.source])}</span>
              <span className="pool-meta">
                {tx('{rows} 行 · {cols} 列', { rows: active.rows.length, cols: active.columns.length })}
                {saving ? tx(' · 保存中…') : dirty ? tx(' · 待保存') : tx(' · 已保存')}
              </span>

              <div className="pool-actions">
                <button className="btn ghost sm" onClick={() => setQuickOpen((open) => !open)}>
                  <Icon name="plus" size={13} />{tx('快速录入')}</button>
                <button
                  className="btn ghost sm"
                  title={tx('语音输入：说一遍数据，自动转成文字')}
                  onClick={() => {
                    setIngest('speech')
                    setIngestText('')
                  }}
                >
                  <Icon name="mic" size={13} />{tx('语音')}</button>
                <button
                  className="btn ghost sm"
                  title={tx('拍照识别：拍数据表照片交给大模型读成表格，可多选几张')}
                  onClick={() => {
                    setIngest('ocr')
                    setIngestText('')
                  }}
                >
                  <Icon name="camera" size={13} />{tx('拍照')}</button>
                <button className="btn ghost sm" onClick={() => void openReportPicker()}>
                  <Icon name="doc" size={13} />{tx('写入报告')}</button>
                <button
                  className="btn ghost icon sm"
                  title={tx('删除数据集')}
                  onClick={() => setDeleteOpen(true)}
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            </div>

            {quickOpen ? (
              <div className="pool-quick">
                <div className="pool-quick-head">
                  <strong>{tx('快速录入')}</strong>
                  <span>{tx('从 Excel 复制一整块，或用空格/逗号分隔，直接粘进来')}</span>
                </div>
                <textarea
                  className="pool-quick-text"
                  rows={4}
                  value={quickText}
                  placeholder={tx('温度/℃  电压/mV\n25.0     12.35\n30.0     13.02')}
                  onChange={(event) => setQuickText(event.target.value)}
                />
                <div className="pool-quick-foot">
                  <span className="pool-quick-hint">
                    {parsedQuick
                      ? tx('识别到 {rows} 行 × {cols} 列{header}', {
                          rows: parsedQuick.rows,
                          cols: parsedQuick.columns,
                          header: parsedQuick.table.hasHeader ? tx('（首行作为列名）') : ''
                        })
                      : tx('等待数据…')}
                  </span>
                  <div className="pool-quick-modes">
                    <label>
                      <input
                        type="radio"
                        checked={quickMode === 'append'}
                        onChange={() => setQuickMode('append')}
                      />{tx('追加')}</label>
                    <label>
                      <input
                        type="radio"
                        checked={quickMode === 'replace'}
                        onChange={() => setQuickMode('replace')}
                      />{tx('替换')}</label>
                  </div>
                  <button
                    className="btn primary sm"
                    disabled={!parsedQuick}
                    onClick={() => {
                      if (!parsedQuick) return
                      applyParsed(parsedQuick.matrix, quickMode, 'paste')
                      setQuickText('')
                      setQuickOpen(false)
                    }}
                  >{tx('导入')}</button>
                </div>
              </div>
            ) : null}

            <div className="pool-grid" ref={tableRef}>
              {active.columns.length === 0 ? (
                <div className="pool-grid-empty">{tx('还没有列 —— 点「快速录入」粘一块数据，或先添加一列。')}<button className="btn ghost sm" onClick={addColumn}>
                    <Icon name="plus" size={13} />{tx('添加列')}</button>
                </div>
              ) : (
                <div className="pool-grid-wrap">
                  <table>
                  <thead>
                    <tr>
                      <th className="pool-idx" />
                      {active.columns.map((column) => (
                        <th key={column.key}>
                          <div className="pool-th">
                            <div className="pool-th-label-wrap">
                              {focusKey !== `h-${column.key}` ? (
                                <span className="pool-th-label-ghost" aria-hidden>
                                  <ScriptText text={column.label} />
                                </span>
                              ) : null}
                              <input
                                className={
                                  focusKey === `h-${column.key}`
                                    ? 'pool-th-label'
                                    : 'pool-th-label is-ghost'
                                }
                                value={column.label}
                                onFocus={() => setFocusKey(`h-${column.key}`)}
                                onBlur={() => setFocusKey(null)}
                                onChange={(event) =>
                                  setColumn(column.key, { label: event.target.value })
                                }
                              />
                            </div>
                            <input
                              className="pool-th-unit"
                              value={column.unit ?? ''}
                              placeholder={tx('单位')}
                              onChange={(event) =>
                                setColumn(column.key, { unit: event.target.value })
                              }
                            />
                            <button
                              className="pool-th-del"
                              title={tx('删除该列')}
                              onClick={() => removeColumn(column.key)}
                            >
                              <Icon name="close" size={11} />
                            </button>
                          </div>
                        </th>
                      ))}
                      <th className="pool-rowact" />
                    </tr>
                  </thead>
                  <tbody>
                    {active.rows.map((row, rowIndex) => (
                      <tr key={row.id}>
                        <td className="pool-idx">{rowIndex + 1}</td>
                        {active.columns.map((column, columnIndex) => {
                          const value = row.cells[column.key] ?? ''
                          const numeric = value !== '' && parseNumberCell(value) !== null
                          const cellKey = `${rowIndex}-${columnIndex}`
                          const editing = focusKey === cellKey
                          return (
                            <td key={column.key} className="pool-cell-wrap">
                              {!editing && value !== '' ? (
                                <span
                                  className={numeric ? 'pool-cell-ghost num' : 'pool-cell-ghost'}
                                  aria-hidden
                                >
                                  <CellText raw={value} />
                                </span>
                              ) : null}
                              <input
                                data-cell={`${rowIndex}-${columnIndex}`}
                                className={
                                  numeric && !editing ? 'pool-cell num is-ghost' : numeric ? 'pool-cell num' : 'pool-cell'
                                }
                                value={value}
                                onFocus={() => setFocusKey(cellKey)}
                                onBlur={() => setFocusKey(null)}
                                onChange={(event) =>
                                  setCell(row.id, column.key, event.target.value)
                                }
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter' || event.key === 'ArrowDown') {
                                    event.preventDefault()
                                    focusCell(rowIndex + 1, columnIndex)
                                  } else if (event.key === 'ArrowUp') {
                                    event.preventDefault()
                                    focusCell(rowIndex - 1, columnIndex)
                                  }
                                }}
                                onPaste={(event) => {
                                  const text = event.clipboardData.getData('text/plain')
                                  if (!text.includes('\n') && !text.includes('\t')) return
                                  event.preventDefault()
                                  pasteGrid(splitPastedGrid(text), rowIndex, columnIndex)
                                  notify(tx('已按粘贴内容铺开数据'), 'success')
                                }}
                              />
                            </td>
                          )
                        })}
                        <td className="pool-rowact">
                          <button
                            className="pool-rowdel"
                            title={tx('删除该行')}
                            onClick={() => removeRow(row.id)}
                          >
                            <Icon name="close" size={11} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              )}

              <div className="pool-grid-foot">
                <button className="btn ghost sm" onClick={() => addRow(1)}>
                  <Icon name="plus" size={13} />{tx('添加行')}</button>
                <button className="btn ghost sm" onClick={() => addRow(5)}>{tx('+5 行')}</button>
                <button className="btn ghost sm" onClick={addColumn}>
                  <Icon name="plus" size={13} />{tx('添加列')}</button>
              </div>
            </div>

            <div className="pool-stats">
              <button className="pool-stats-head" onClick={() => setStatsOpen((open) => !open)}>
                <Icon name="eye" size={13} />
                <span>{tx('统计（A 类不确定度 = 标准差 / √n）')}</span>
                <span className="pool-stats-count">{tx('{n} 列数值', { n: stats.length })}</span>
              </button>
              {statsOpen ? (
                stats.length === 0 ? (
                  <div className="pool-stats-empty">{tx('当前没有可统计的数值列')}</div>
                ) : (
                  <div className="pool-stats-table">
                    <table>
                      <thead>
                        <tr>
                          <th>{tx('列')}</th>
                          <th>n</th>
                          <th>{tx('均值')}</th>
                          <th>{tx('标准差')}</th>
                          <th>{tx('A 类不确定度')}</th>
                          <th>{tx('最小')}</th>
                          <th>{tx('最大')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stats.map((item) => (
                          <tr key={item.key}>
                            <td>
                              <ScriptText text={item.label} />
                              {item.unit ? <em>{item.unit}</em> : null}
                            </td>
                            <td>{item.n}</td>
                            <td className="num">
                              <CellText raw={formatStat(item.mean)} />
                            </td>
                            <td className="num">
                              <CellText raw={formatStat(item.sd)} />
                            </td>
                            <td className="num">
                              <CellText raw={formatStat(item.sem)} />
                            </td>
                            <td className="num">
                              <CellText raw={formatStat(item.min)} />
                            </td>
                            <td className="num">
                              <CellText raw={formatStat(item.max)} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              ) : null}
            </div>
          </>
        ) : null}
      </section>

      {createOpen ? renderCreateModal() : null}

      {deleteOpen && active ? (
        <Modal
          title={tx('删除数据集')}
          description={tx('「{v1}」及其 {v2} 行数据将被永久删除。', { v1: active.name, v2: active.rows.length })}
          onClose={() => setDeleteOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setDeleteOpen(false)}>{tx('取消')}</button>
              <button className="btn danger" onClick={() => void removeDataset()}>{tx('删除')}</button>
            </>
          }
        >
          <p className="pool-modal-note">{tx('如果这些数据还要用，建议先「导出」成 CSV 备份。')}</p>
        </Modal>
      ) : null}

      {ingest ? (
        <Modal
          title={ingest === 'speech' ? tx('语音输入') : tx('拍照识别')}
          description={
            ingest === 'speech'
              ? tx('按住说完一串数据，识别结果会填到下面，核对后再点「解析并录入」。')
              : tx('选一张数据表的照片，模型会把它读成「一行一条」的文本，核对后再录入。')
          }
          wide
          onClose={() => {
            recorder?.cancel()
            setRecorder(null)
            setIngest(null)
          }}
          footer={
            <>
              <button
                className="btn ghost"
                onClick={() => {
                  recorder?.cancel()
                  setRecorder(null)
                  setIngest(null)
                }}
              >{tx('取消')}</button>
              <button
                className="btn primary"
                disabled={!ingestText.trim()}
                onClick={() => {
                  const matrix = parseLooseTable(ingestText)
                  if (matrix.length === 0) {
                    notify(tx('没有识别到数据'), 'error')
                    return
                  }
                  applyParsed(matrix, quickMode, ingest === 'speech' ? 'speech' : 'ocr')
                  setIngest(null)
                }}
              >{tx('解析并录入')}</button>
            </>
          }
        >
          <div className="pool-ingest">
            <div className="pool-ingest-actions">
              {ingest === 'speech' ? (
                <button
                  className={recorder ? 'btn primary' : 'btn'}
                  onClick={() => void toggleRecord()}
                  disabled={Boolean(ingestBusy)}
                >
                  <Icon name={recorder ? 'stop' : 'mic'} size={13} />
                  {recorder ? tx('结束并识别') : tx('开始录音')}
                </button>
              ) : (
                <button className="btn" onClick={() => void pickPhoto()} disabled={Boolean(ingestBusy)}>
                  <Icon name="camera" size={13} />{tx('选择照片')}</button>
              )}
              {ingestBusy ? <span className="pool-ingest-busy">{ingestBusy}</span> : null}
              {recorder ? <span className="pool-ingest-busy">{tx('正在录音…说完点「结束并识别」')}</span> : null}
            </div>
            <textarea
              className="pool-quick-text"
              rows={6}
              value={ingestText}
              placeholder={'25.0 12.35\n30.0 13.02\n35.0 13.71'}
              onChange={(event) => setIngestText(event.target.value)}
            />
            <div className="pool-ingest-target">
              {tx('目标：{name} ·', { name: active ? `「${active.name}」` : tx('（无数据集，请先新建）') })}
              {quickMode === 'append' ? tx(' 追加到末尾') : tx(' 替换全部')}
            </div>
          </div>
        </Modal>
      ) : null}

      {reportOpen ? (
        <Modal
          title={tx('写入报告')}
          description={tx('把当前数据集作为一张数据表追加到某份报告里。')}
          onClose={() => setReportOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setReportOpen(false)}>{tx('取消')}</button>
              <button className="btn primary" disabled={!reportId} onClick={() => void writeToReport()}>{tx('写入')}</button>
            </>
          }
        >
          {reports.length === 0 ? (
            <p className="pool-modal-note">{tx('还没有实验报告，先到「实验报告」里新建一份。')}</p>
          ) : (
            <div className="pool-report-list">
              {reports.map((report) => (
                <label key={report.id} className={reportId === report.id ? 'active' : ''}>
                  <input
                    type="radio"
                    checked={reportId === report.id}
                    onChange={() => setReportId(report.id)}
                  />
                  <span>{report.title}</span>
                </label>
              ))}
            </div>
          )}
        </Modal>
      ) : null}
    </div>
  )

  function renderCreateModal() {
    return (
      <Modal
        title={tx('新建数据集')}
        description={tx('只写标题也行，建好后用「快速录入」把数据贴进来会自动生成列。')}
        wide
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <button className="btn ghost" onClick={() => setCreateOpen(false)}>{tx('取消')}</button>
            <button className="btn primary" onClick={() => void createDataset(createName, createFromText)}>{tx('创建')}</button>
          </>
        }
      >
        <label className="tool-field">
          <span className="tool-field-label">{tx('数据集名称')}</span>
          <span className="tool-field-input">
            <input
              autoFocus
              value={createName}
              placeholder={tx('例如：霍尔效应 · 磁场与电压')}
              onChange={(event) => setCreateName(event.target.value)}
            />
          </span>
        </label>
        <label className="tool-field pool-create-text">
          <span className="tool-field-label">{tx('初始数据（可留空）')}</span>
          <textarea
            className="pool-quick-text"
            rows={5}
            value={createFromText}
            placeholder={tx('温度/℃  电压/mV\n25.0     12.35\n30.0     13.02')}
            onChange={(event) => setCreateFromText(event.target.value)}
          />
        </label>
      </Modal>
    )
  }
}
