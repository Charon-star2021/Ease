import { tx } from '../lib/text'
import { useEffect, useMemo, useState } from 'react'
import type { PoolDataset } from '@shared/types'
import { parseNumberCell } from '@shared/dataPool'
import {
  VERDICT_LABEL,
  applyAudit,
  applyUncertaintyLines,
  auditText,
  parseUncertaintyLines,
  type AuditReport,
  type AuditRow,
  type NumberStyle,
  type RoundMode,
  type UncertaintyLine
} from '@shared/sigfig'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { copyToClipboard } from './ui'
import type { ToolProps } from './types'

/**
 * 有效数字修约与审查。
 *
 * 三种工作模式：
 *   1. 统一有效数字位数 —— 报告里最常见的「都保留 3 位」；
 *   2. 统一小数位数 —— 仪器读数、表格对齐；
 *   3. 不确定度对齐 —— 逐个「值 ± 不确定度」，末位对齐。
 * 审查范围可以全选，也可以只审textarea中选中的一段（部分审查）。
 * 修约不改变原文的其它字符，只替换命中的数字 token。
 */

const STORAGE_KEY = 'easelab:sigfig'

type Scope = 'all' | 'selection'
type Mode = 'sf' | 'dp' | 'uncertainty'

interface SigfigState {
  mode: Mode
  target: number
  uDigits: 1 | 2
  roundMode: RoundMode
  style: NumberStyle
  scope: Scope
  pad: boolean
  onlyIssues: boolean
  text: string
}

const DEFAULT_STATE: SigfigState = {
  mode: 'sf',
  target: 3,
  uDigits: 1,
  roundMode: 'half-even',
  style: 'auto',
  scope: 'all',
  pad: false,
  onlyIssues: false,
  text: ''
}

function loadState(): SigfigState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_STATE }
    const parsed = JSON.parse(raw) as Partial<SigfigState>
    return {
      mode: parsed.mode === 'dp' || parsed.mode === 'uncertainty' ? parsed.mode : 'sf',
      target:
        typeof parsed.target === 'number' && parsed.target >= 0
          ? Math.min(15, Math.round(parsed.target))
          : DEFAULT_STATE.target,
      uDigits: parsed.uDigits === 2 ? 2 : 1,
      roundMode:
        parsed.roundMode === 'half-up' || parsed.roundMode === 'truncate'
          ? parsed.roundMode
          : 'half-even',
      style:
        parsed.style === 'plain' || parsed.style === 'scientific' ? parsed.style : 'auto',
      scope: parsed.scope === 'selection' ? 'selection' : 'all',
      pad: parsed.pad === true,
      onlyIssues: parsed.onlyIssues === true,
      text: typeof parsed.text === 'string' ? parsed.text : ''
    }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

function summaryText(report: AuditReport): string {
  return report.text
}

function uncertaintySummary(lines: UncertaintyLine[], uDigits: 1 | 2): string {
  if (lines.length === 0) return tx('没有可解析的「测量值 ± 不确定度」行。')
  const ok = lines.filter((line) => line.verdict === 'ok').length
  const round = lines.filter((line) => line.verdict === 'round').length
  const invalid = lines.filter((line) => line.verdict === 'invalid').length
  const parts = [
    tx('不确定度对齐审查（不确定度保留 {v1} 位有效数字）', { v1: uDigits }),
    [
      tx('共 {n} 行：已对齐 {ok} 行', { n: lines.length, ok }),
      round ? tx('，需修约 {n} 行', { n: round }) : '',
      invalid ? tx('，无法解析 {n} 行', { n: invalid }) : ''
    ].join(''),
    round || invalid ? tx('结论：按上表修约后再写进报告。') : tx('结论：测量值与不确定度末位一致。')
  ]
  return parts.join('\n')
}

export function SigfigTool({ notify }: ToolProps) {
  const [state, setState] = useState<SigfigState>(loadState)
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null)
  const [datasets, setDatasets] = useState<PoolDataset[]>([])
  const [importOpen, setImportOpen] = useState(false)
  const [importDatasetId, setImportDatasetId] = useState('')
  const [importKey, setImportKey] = useState('')
  const [busy, setBusy] = useState(false)

  const patch = (next: Partial<SigfigState>) => setState((prev) => ({ ...prev, ...next }))

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {
        /* 配额满时放弃持久化，界面数据仍在内存 */
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [state])

  useEffect(() => {
    window.api.pool
      .list()
      .then(setDatasets)
      .catch(() => {
        /* 没有数据池不影响手输 */
      })
  }, [])

  const importDataset = datasets.find((dataset) => dataset.id === importDatasetId) ?? null

  const report = useMemo(() => {
    if (state.mode === 'uncertainty') return null
    return auditText(state.text, {
      targetKind: state.mode,
      target: state.target,
      mode: state.roundMode,
      style: state.style,
      pad: state.pad,
      range: state.scope === 'selection' ? selection : null
    })
  }, [state.text, state.mode, state.target, state.roundMode, state.style, state.pad, state.scope, selection])

  const uncertaintyLines = useMemo(() => {
    if (state.mode !== 'uncertainty') return []
    return parseUncertaintyLines(state.text, {
      uDigits: state.uDigits,
      mode: state.roundMode
    })
  }, [state.text, state.mode, state.uDigits, state.roundMode])

  const rows = useMemo(() => {
    if (!report) return []
    return state.onlyIssues
      ? report.rows.filter((row) => row.verdict !== 'ok' && row.verdict !== 'zero')
      : report.rows
  }, [report, state.onlyIssues])

  const uStats = useMemo(() => {
    const ok = uncertaintyLines.filter((line) => line.verdict === 'ok').length
    const round = uncertaintyLines.filter((line) => line.verdict === 'round').length
    const invalid = uncertaintyLines.filter((line) => line.verdict === 'invalid').length
    return { ok, round, invalid, total: uncertaintyLines.length }
  }, [uncertaintyLines])

  const selectedCount = useMemo(() => {
    if (!selection) return 0
    if (selection.end <= selection.start) return 0
    if (!report) return 0
    return report.rows.filter((row) => row.inScope).length
  }, [selection, report])

  /* -------------------------------- 动作 -------------------------------- */

  const apply = () => {
    if (state.mode === 'uncertainty') {
      if (uncertaintyLines.length === 0) return
      const next = applyUncertaintyLines(state.text, uncertaintyLines)
      patch({ text: next })
      notify(tx('已按不确定度重新对齐末位'), 'success')
      return
    }
    if (!report) return
    if (report.scoped === 0) {
      notify(tx('审查范围内没有数值'), 'error')
      return
    }
    const next = applyAudit(state.text, report.rows, true)
    patch({ text: next })
    setSelection(null)
    notify(
      report.needsRound > 0 || report.ambiguous > 0
        ? tx('已修约 {v1} 个数值', { v1: report.rows.filter((row) => row.inScope && row.rounded !== row.raw).length })
        : tx('所有数值都已符合位数要求'),
      'success'
    )
  }

  const copyConclusion = async () => {
    const text =
      state.mode === 'uncertainty'
        ? uncertaintySummary(uncertaintyLines, state.uDigits)
        : report
          ? summaryText(report)
          : ''
    if (!text) return
    const ok = await copyToClipboard(text)
    notify(ok ? tx('审查结论已复制') : tx('复制失败，请手动选中'), ok ? 'success' : 'error')
  }

  const openImport = () => {
    if (datasets.length === 0) {
      notify(tx('数据记录库里还没有数据集'), 'error')
      return
    }
    const first = datasets[0]
    const numeric = first.columns.find((column) =>
      first.rows.some((row) => parseNumberCell(row.cells[column.key]) !== null)
    )
    setImportDatasetId(first.id)
    setImportKey(numeric?.key ?? first.columns[0]?.key ?? '')
    setImportOpen(true)
  }

  const confirmImport = () => {
    if (!importDataset || !importKey) return
    const values = importDataset.rows
      .map((row) => row.cells[importKey]?.trim() ?? '')
      .filter((value) => value !== '')
    if (values.length === 0) {
      notify(tx('这一列没有数据'), 'error')
      return
    }
    patch({
      text: values.join('\n'),
      mode: state.mode === 'uncertainty' ? 'sf' : state.mode,
      scope: 'all'
    })
    setImportOpen(false)
    notify(tx('已导入「{v1}」的 {v2} 个数值', { v1: importDataset.name, v2: values.length }), 'success')
  }

  const saveToPool = async () => {
    if (state.mode === 'uncertainty') {
      const valid = uncertaintyLines.filter((line) => line.aligned)
      if (valid.length === 0) return
      setBusy(true)
      try {
        const dataset = await window.api.pool.create({
          name: tx('不确定度对齐结果'),
          note: tx('有效数字修约工具生成'),
          columns: [
            { key: 'v', label: tx('测量值') },
            { key: 'u', label: tx('不确定度') }
          ],
          rows: valid.map((line) => ({
            v: line.aligned?.valueText ?? '',
            u: line.aligned?.uncertaintyText ?? ''
          })),
          source: 'manual'
        })
        setDatasets(await window.api.pool.list())
        notify(tx('已存入数据记录库「{v1}」', { v1: dataset.name }), 'success')
      } catch (cause) {
        notify(cause instanceof Error ? cause.message : tx('保存失败'), 'error')
      } finally {
        setBusy(false)
      }
      return
    }

    if (!report) return
    const values = report.rows
      .filter((row) => row.inScope)
      .map((row) => row.rounded)
      .filter((value) => value.trim() !== '')
    if (values.length === 0) return
    setBusy(true)
    try {
      const dataset = await window.api.pool.create({
        name: tx('修约结果（{v1}）', { v1: report.targetLabel }),
        note: tx('有效数字修约工具生成'),
        columns: [{ key: 'v', label: tx('修约值') }],
        rows: values.map((value) => ({ v: value })),
        source: 'manual'
      })
      setDatasets(await window.api.pool.list())
      notify(tx('已存入数据记录库「{v1}」', { v1: dataset.name }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('保存失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const targetMax = state.mode === 'dp' ? 6 : 8

  /* -------------------------------- 渲染 -------------------------------- */

  return (
    <div className="sig">
      <aside className="plot-side">
        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('审查标准')}</span>
            <span className="plot-tag">
              {state.mode === 'sf'
                ? tx('{v1} 位有效数字', { v1: state.target })
                : state.mode === 'dp'
                  ? tx('{v1} 位小数', { v1: state.target })
                  : tx('不确定度对齐')}
            </span>
          </div>
          <div className="plot-seg">
            <button
              className={state.mode === 'sf' ? 'active' : ''}
              onClick={() => patch({ mode: 'sf', target: 3 })}
            >{tx('有效数字')}</button>
            <button
              className={state.mode === 'dp' ? 'active' : ''}
              onClick={() => patch({ mode: 'dp', target: 2 })}
            >{tx('小数位')}</button>
            <button
              className={state.mode === 'uncertainty' ? 'active' : ''}
              onClick={() => patch({ mode: 'uncertainty' })}
            >{tx('不确定度')}</button>
          </div>

          {state.mode !== 'uncertainty' ? (
            <>
              <label className="plot-field">
                <span>{state.mode === 'sf' ? tx('保留位数') : tx('小数位数')}</span>
                <input
                  className="input"
                  type="number"
                  min={state.mode === 'sf' ? 1 : 0}
                  max={targetMax}
                  value={state.target}
                  onChange={(event) => {
                    const value = Number(event.target.value)
                    if (!Number.isFinite(value)) return
                    patch({
                      target: Math.min(targetMax, Math.max(state.mode === 'sf' ? 1 : 0, Math.round(value)))
                    })
                  }}
                />
              </label>
              <label className="plot-check">
                <input
                  type="checkbox"
                  checked={state.pad}
                  onChange={(event) => patch({ pad: event.target.checked })}
                />{tx('位数不足时补零凑位数')}</label>
              <p className="plot-hint">{tx('补零会让数据看起来更精确，非必要别开。')}</p>
            </>
          ) : (
            <>
              <div className="plot-seg">
                <button
                  className={state.uDigits === 1 ? 'active' : ''}
                  onClick={() => patch({ uDigits: 1 })}
                >{tx('不确定度 1 位')}</button>
                <button
                  className={state.uDigits === 2 ? 'active' : ''}
                  onClick={() => patch({ uDigits: 2 })}
                >{tx('2 位')}</button>
              </div>
              <p className="plot-hint">{tx('整段文本里的「值 ± 不确定度」都会被找出来（每行取第一组），不含 ± 的行会自动跳过。 不确定度首位是 1 或 2 时，保留 2 位更稳妥。')}</p>
            </>
          )}
        </div>

        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('修约规则')}</span>
          </div>
          <label className="plot-field">
            <span>{tx('进位方式')}</span>
            <select
              className="select"
              value={state.roundMode}
              onChange={(event) => patch({ roundMode: event.target.value as RoundMode })}
            >
              <option value="half-even">{tx('四舍六入五留双（推荐）')}</option>
              <option value="half-up">{tx('四舍五入')}</option>
              <option value="truncate">{tx('截断')}</option>
            </select>
          </label>
          <label className="plot-field">
            <span>{tx('科学计数法')}</span>
            <select
              className="select"
              value={state.style}
              onChange={(event) => patch({ style: event.target.value as NumberStyle })}
            >
              <option value="auto">{tx('自动（过大/过小时用）')}</option>
              <option value="plain">{tx('始终写定点数')}</option>
              <option value="scientific">{tx('始终写科学计数法')}</option>
            </select>
          </label>
        </div>

        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('审查范围')}</span>
            <span className="plot-tag">
              {state.scope === 'all' ? tx('全局') : tx('选中 {v1} 个', { v1: selectedCount })}
            </span>
          </div>
          <div className="plot-seg">
            <button
              className={state.scope === 'all' ? 'active' : ''}
              onClick={() => patch({ scope: 'all' })}
            >{tx('全局审查')}</button>
            <button
              className={state.scope === 'selection' ? 'active' : ''}
              onClick={() => {
                patch({ scope: 'selection' })
                if (!selection || selection.end <= selection.start) {
                  notify(tx('先在左边文本里选中一段，再点「部分审查」'), 'info')
                }
              }}
            >{tx('部分审查')}</button>
          </div>
          <p className="plot-hint">
            {state.scope === 'selection'
              ? selection && selection.end > selection.start
                ? tx('已选中第 {v1}～{v2} 个字符，只审查这一段里的数值。', { v1: selection.start + 1, v2: selection.end })
                : tx('还没有选中文本。用鼠标在文本框里选中一段数据。')
              : tx('审查文本框里的全部数值。')}
          </p>
        </div>

        <div className="plot-side-foot">
          <div className="sig-guide">
            <span>{tx('口径备忘')}</span>
            <ul>
              <li>{tx('修约按 GB/T 8170 四舍六入五留双（Excel ROUND 会差 1）')}</li>
              <li>{tx('不确定度取 1～2 位，结果末位与它对齐')}</li>
            </ul>
          </div>
          <div className="sig-foot">
            <button className="btn ghost sm block" onClick={openImport}>
              <Icon name="grid" size={13} />{tx('从数据记录库导入一列')}</button>
            <button className="btn ghost sm block" disabled={busy} onClick={() => void saveToPool()}>
              <Icon name="save" size={13} />{tx('修约结果存入数据记录库')}</button>
          </div>
        </div>
      </aside>

      <section className="plot-main">
        <div className="plot-toolbar">
          <div className="sig-stats">
            {state.mode === 'uncertainty' ? (
              <>
                <span className="sig-stat">{tx('共')}<b>{uStats.total}</b>{tx('行')}</span>
                <span className="sig-stat ok">{tx('已对齐')}<b>{uStats.ok}</b>
                </span>
                <span className="sig-stat warn">{tx('需修约')}<b>{uStats.round}</b>
                </span>
                {uStats.invalid > 0 ? (
                  <span className="sig-stat bad">{tx('无法解析')}<b>{uStats.invalid}</b>
                  </span>
                ) : null}
              </>
            ) : (
              <>
                <span className="sig-stat">{tx('共')}<b>{report?.total ?? 0}</b>{tx('个数值')}</span>
                <span className="sig-stat ok">{tx('合规')}<b>{report?.ok ?? 0}</b>
                </span>
                <span className="sig-stat warn">{tx('需修约')}<b>{report?.needsRound ?? 0}</b>
                </span>
                {(report?.ambiguous ?? 0) + (report?.insufficient ?? 0) > 0 ? (
                  <span className="sig-stat bad">{tx('存疑')}<b>{(report?.ambiguous ?? 0) + (report?.insufficient ?? 0)}</b>
                  </span>
                ) : null}
              </>
            )}
          </div>
          <div className="plot-actions">
            {state.mode !== 'uncertainty' ? (
              <label className="plot-check sig-filter">
                <input
                  type="checkbox"
                  checked={state.onlyIssues}
                  onChange={(event) => patch({ onlyIssues: event.target.checked })}
                />{tx('只看问题')}</label>
            ) : null}
            <button className="btn ghost sm" onClick={() => void copyConclusion()}>
              <Icon name="copy" size={13} />{tx('复制结论')}</button>
            <button className="btn primary sm" onClick={apply}>
              <Icon name="check" size={13} />{tx('应用修约')}</button>
          </div>
        </div>

        <textarea
          className="textarea sig-text"
          value={state.text}
          placeholder={tx('把实验数据或整段结果粘进来：\nR = 1.2345 kΩ，3.4567 ± 0.0234 kΩ')}
          spellCheck={false}
          onChange={(event) => patch({ text: event.target.value })}
          onSelect={(event) =>
            setSelection({
              start: event.currentTarget.selectionStart,
              end: event.currentTarget.selectionEnd
            })
          }
        />
        <div className="sig-under">
          <span className="plot-hint">{tx('只替换数字，不改单位与文字；整数末尾的零会被单独提示，避免 1500 这类写法被误判。')}</span>
        </div>

        <div className="sig-table">
          {state.mode === 'uncertainty' ? (
            uncertaintyLines.length === 0 ? (
              <div className="sig-empty">
                <Icon name="ruler" size={20} />
                <p>{tx('还没有可解析的行。按「3.4567 ± 0.0234」每行写一组。')}</p>
              </div>
            ) : (
              <>
                <div className="sig-head u">
                  <span>{tx('行')}</span>
                  <span>{tx('原始写法')}</span>
                  <span>{tx('对齐结果')}</span>
                  <span>{tx('判定')}</span>
                </div>
                {uncertaintyLines.map((line) => (
                  <div className={`sig-row u ${line.verdict}`} key={`${line.index}-${line.raw}`}>
                    <span className="sig-idx">{line.index + 1}</span>
                    <span className="sig-orig" title={line.raw}>
                      {line.raw.trim()}
                    </span>
                    <span className="sig-new">{line.aligned?.text ?? '—'}</span>
                    <span className={`sig-badge ${line.verdict}`}>
                      {line.verdict === 'ok' ? tx('已对齐') : line.verdict === 'round' ? tx('需修约') : tx('无法解析')}
                    </span>
                    {line.note ? <span className="sig-note">{line.note}</span> : null}
                  </div>
                ))}
              </>
            )
          ) : rows.length === 0 ? (
            <div className="sig-empty">
              <Icon name="ruler" size={20} />
              <p>
                {state.text.trim()
                  ? tx('没有检测到剩余数值。')
                  : tx('把数据粘到上面，或用「导入」从数据记录库取一列。')}
              </p>
            </div>
          ) : (
            <>
              <div className="sig-head">
                <span>#</span>
                <span>{tx('原值')}</span>
                <span>{state.mode === 'sf' ? tx('位数 → 目标') : tx('小数 → 目标')}</span>
                <span>{tx('修约后')}</span>
                <span>{tx('判定')}</span>
              </div>
              {rows.map((row) => (
                <AuditRowView
                  key={`${row.index}-${row.start}`}
                  row={row}
                  mode={state.mode === 'dp' ? 'dp' : 'sf'}
                  dim={!row.inScope}
                />
              ))}
            </>
          )}
        </div>

        <div className="sig-summary">
          <div className="sig-summary-head">
            <span>{tx('审查结论')}</span>
            <button
              className="btn ghost icon sm"
              title={tx('复制结论')}
              onClick={() => void copyConclusion()}
            >
              <Icon name="copy" size={13} />
            </button>
          </div>
          <pre className="sig-summary-text">
            {state.mode === 'uncertainty'
              ? uncertaintySummary(uncertaintyLines, state.uDigits)
              : report?.text}
          </pre>
        </div>
      </section>

      {importOpen ? (
        <Modal
          title={tx('从数据记录库导入一列')}
          description={tx('整列数值会替换当前文本框内容，再按所选标准审查。')}
          onClose={() => setImportOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setImportOpen(false)}>{tx('取消')}</button>
              <button className="btn primary" onClick={confirmImport}>{tx('导入')}</button>
            </>
          }
        >
          <div className="plot-insert">
            <label className="plot-field">
              <span>{tx('数据集')}</span>
              <select
                className="select"
                value={importDatasetId}
                onChange={(event) => {
                  const id = event.target.value
                  setImportDatasetId(id)
                  const dataset = datasets.find((item) => item.id === id)
                  setImportKey(dataset?.columns[0]?.key ?? '')
                }}
              >
                {datasets.map((dataset) => (
                  <option key={dataset.id} value={dataset.id}>
                    {tx('{name}（{rows} 行）', { name: dataset.name, rows: dataset.rows.length })}
                  </option>
                ))}
              </select>
            </label>
            <label className="plot-field">
              <span>{tx('列')}</span>
              <select
                className="select"
                value={importKey}
                onChange={(event) => setImportKey(event.target.value)}
              >
                {(importDataset?.columns ?? []).map((column) => (
                  <option key={column.key} value={column.key}>
                    {column.label}
                    {column.unit ? ` / ${column.unit}` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </Modal>
      ) : null}
    </div>
  )
}

function AuditRowView({
  row,
  mode,
  dim
}: {
  row: AuditRow
  mode: Exclude<Mode, 'uncertainty'>
  dim: boolean
}) {
  const changed = row.rounded !== row.raw
  return (
    <div className={`sig-row ${row.verdict}${dim ? ' dim' : ''}`}>
      <span className="sig-idx">{row.index + 1}</span>
      <span className="sig-orig" title={row.raw}>
        {row.raw}
      </span>
      <span className="sig-delta">
        {mode === 'sf'
          ? `${row.digits || '—'} → ${row.target}`
          : `${row.decimals} → ${row.target}`}
      </span>
      <span className="sig-new" title={row.rounded}>
        {changed ? row.rounded : '—'}
      </span>
      <span className={`sig-badge ${row.verdict}`}>{tx(VERDICT_LABEL[row.verdict])}</span>
      {row.note ? <span className="sig-note">{row.note}</span> : null}
    </div>
  )
}
