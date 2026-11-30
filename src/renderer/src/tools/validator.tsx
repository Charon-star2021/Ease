import { tx } from '../lib/text'
import { useEffect, useMemo, useState } from 'react'
import type { PoolDataset, PoolRow } from '@shared/types'
import { parseNumberCell } from '@shared/dataPool'
import {
  DEFAULT_OUTLIER_OPTIONS,
  computeStats,
  detectOutliers,
  formatNumber,
  parseOutlierValues,
  type OutlierOptions,
  type OutlierPoint,
  type OutlierReport,
  type OutlierStats
} from '@shared/outliers'
import { Icon } from '../components/Icon'
import { copyToClipboard } from './ui'
import type { ToolProps } from './types'

/**
 * 数据校检：坏点与异常数据点检测。
 *
 * 界面不做统计计算，全部交给 shared/outliers.ts；
 * 这里只负责「数据从哪来」「各个方法开不开」「剔除哪些点」与结果表达。
 * 手动勾选剔除优先于算法判定，方便「算法提示、人来决定」。
 */

const STORAGE_KEY = 'easelab:validator'

type Source = 'pool' | 'manual'

interface ValidatorState {
  source: Source
  datasetId: string
  valueKey: string
  labelKey: string
  manualText: string
  options: OutlierOptions
}

const DEFAULT_STATE: ValidatorState = {
  source: 'manual',
  datasetId: '',
  valueKey: '',
  labelKey: '',
  manualText: '',
  options: { ...DEFAULT_OUTLIER_OPTIONS }
}

const METHOD_ITEMS: Array<{ key: keyof OutlierOptions['methods']; label: string; hint: string }> = [
  { key: 'grubbs', label: '格拉布斯', hint: '单点离群，n≥3' },
  { key: 'dixon', label: '狄克逊', hint: '端点离群，n=3～30' },
  { key: 'sigma', label: '3σ 准则', hint: '大样本直观' },
  { key: 'iqr', label: '四分位', hint: '不依赖正态分布' },
  { key: 'mad', label: 'MAD', hint: '抗污染的中位数法' },
  { key: 'jump', label: '相邻跳变', hint: '按时间/次序记录' },
  { key: 'range', label: '量程/物理范围', hint: '低于下限或高于上限' }
]

function loadState(): ValidatorState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_STATE }
    const parsed = JSON.parse(raw) as Partial<ValidatorState> & {
      options?: Partial<OutlierOptions>
    }
    const options: OutlierOptions = {
      ...DEFAULT_OUTLIER_OPTIONS,
      ...parsed.options,
      consensus: Math.max(2, Math.round(Number(parsed.options?.consensus) || 2)),
      methods: { ...DEFAULT_OUTLIER_OPTIONS.methods, ...(parsed.options?.methods ?? {}) }
    }
    return {
      source: parsed.source === 'pool' ? 'pool' : 'manual',
      datasetId: typeof parsed.datasetId === 'string' ? parsed.datasetId : '',
      valueKey: typeof parsed.valueKey === 'string' ? parsed.valueKey : '',
      labelKey: typeof parsed.labelKey === 'string' ? parsed.labelKey : '',
      manualText: typeof parsed.manualText === 'string' ? parsed.manualText : '',
      options
    }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

function numericColumns(dataset: PoolDataset | null) {
  if (!dataset) return []
  return dataset.columns.filter((column) =>
    dataset.rows.some((row) => parseNumberCell(row.cells[column.key]) !== null)
  )
}

function pointLabel(row: PoolRow, index: number, dataset: PoolDataset | null, labelKey: string): string {
  if (dataset && labelKey) {
    const text = row.cells[labelKey]?.trim()
    if (text) return text
  }
  return tx('第 {v1} 行', { v1: index + 1 })
}

function buildReportText(input: {
  report: OutlierReport
  excluded: Set<number>
  keptStats: OutlierStats
  alpha: number
  options: OutlierOptions
}): string {
  const { report, excluded, keptStats, alpha, options } = input
  const lines: string[] = []
  const badPoints = report.points.filter((point) => excluded.has(point.index))

  lines.push(tx('异常数据检测（n = {v1}）', { v1: report.stats.n }))
  lines.push(
    tx('原始数据：平均值 {v1}，标准差 {v2}，中位数 {v3}，极差 {v4}', {
      v1: formatNumber(report.stats.mean),
      v2: formatNumber(report.stats.sd),
      v3: formatNumber(report.stats.median),
      v4: formatNumber(report.stats.range)
    })
  )

  const enabled = METHOD_ITEMS.filter((item) => options.methods[item.key]).map((item) => tx(item.label))
  lines.push(
    tx('检验方法：{v1}（α = {v2}，≥{v3} 个方法命中才判坏点）', { v1: enabled.join('/'), v2: alpha, v3: Math.max(2, options.consensus) })
  )

  if (badPoints.length === 0) {
    lines.push(tx('结论：未发现坏点，全部数据参与后续计算。'))
  } else {
    lines.push(
      tx('判定为坏点 {n} 个：{list}', {
        n: badPoints.length,
        list: badPoints
          .map((point) =>
            tx('{v1}（{v2}；{v3}）', {
              v1: point.label,
              v2: formatNumber(point.value),
              v3: point.hits.map((hit) => tx(hit.label)).join('/') || tx('手动剔除')
            })
          )
          .join(tx('；'))
      })
    )
    lines.push(
      tx('剔除后：平均值 {v1}，标准差 {v2}，n = {v3}', { v1: formatNumber(keptStats.mean), v2: formatNumber(keptStats.sd), v3: keptStats.n })
    )
    lines.push(tx('建议：核对原始记录与仪器状态，确认是记录错误再剔除，报告里写明依据。'))
  }

  for (const note of report.notes) lines.push(tx('注：{v1}', { v1: note }))
  return lines.join('\n')
}

export function ValidatorTool({ notify }: ToolProps) {
  const [state, setState] = useState<ValidatorState>(loadState)
  const [datasets, setDatasets] = useState<PoolDataset[]>([])
  const [overrides, setOverrides] = useState<Record<number, boolean>>({})
  const [advanced, setAdvanced] = useState(false)
  const [busy, setBusy] = useState(false)

  const patch = (next: Partial<ValidatorState>) => setState((prev) => ({ ...prev, ...next }))
  const patchOptions = (next: Partial<OutlierOptions>) =>
    setState((prev) => ({ ...prev, options: { ...prev.options, ...next } }))
  const toggleMethod = (key: keyof OutlierOptions['methods'], value: boolean) =>
    setState((prev) => ({
      ...prev,
      options: { ...prev.options, methods: { ...prev.options.methods, [key]: value } }
    }))

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {
        /* 配额满时放弃持久化 */
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [state])

  useEffect(() => {
    window.api.pool
      .list()
      .then(setDatasets)
      .catch(() => {
        /* 读不到数据池仍可手输 */
      })
  }, [])

  const dataset = datasets.find((item) => item.id === state.datasetId) ?? null
  const columns = dataset?.columns ?? []
  const values = numericColumns(dataset)

  // 切换数据集时自动挑一列数值，并清掉上一次的手动剔除
  useEffect(() => {
    if (state.source !== 'pool' || !dataset) return
    if (values.some((column) => column.key === state.valueKey)) return
    const first = values[0]
    patch({
      valueKey: first?.key ?? '',
      labelKey: dataset.columns.find((column) => column.key !== first?.key)?.key ?? ''
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.source, dataset, state.valueKey])

  useEffect(() => {
    setOverrides({})
  }, [state.source, state.datasetId, state.valueKey, state.manualText])

  /* -------------------------------- 数据 -------------------------------- */

  const inputPoints = useMemo(() => {
    if (state.source === 'pool') {
      if (!dataset || !state.valueKey) return []
      return dataset.rows.flatMap((row, index) => {
        const value = parseNumberCell(row.cells[state.valueKey])
        return value === null
          ? []
          : [{ value, label: pointLabel(row, index, dataset, state.labelKey) }]
      })
    }
    return parseOutlierValues(state.manualText).points
  }, [state.source, dataset, state.valueKey, state.labelKey, state.manualText])

  const skipped = useMemo(() => {
    if (state.source === 'pool') {
      if (!dataset || !state.valueKey) return 0
      return dataset.rows.filter((row) => parseNumberCell(row.cells[state.valueKey]) === null).length
    }
    return parseOutlierValues(state.manualText).skipped
  }, [state.source, dataset, state.valueKey, state.manualText])

  const report = useMemo(
    () => detectOutliers(inputPoints, state.options),
    [inputPoints, state.options]
  )

  const excluded = useMemo(() => {
    const set = new Set<number>()
    report.points.forEach((point) => {
      const manual = overrides[point.index]
      if (manual ?? point.severity === 'bad') set.add(point.index)
    })
    return set
  }, [report, overrides])

  const keptStats = useMemo(
    () =>
      computeStats(
        report.points.filter((point) => !excluded.has(point.index)).map((point) => point.value)
      ),
    [report, excluded]
  )

  const reportText = useMemo(
    () =>
      buildReportText({
        report,
        excluded,
        keptStats,
        alpha: state.options.alpha,
        options: state.options
      }),
    [report, excluded, keptStats, state.options]
  )

  const manualCount = useMemo(
    () =>
      report.points.filter((point) => {
        const manual = overrides[point.index]
        return manual !== undefined && manual !== (point.severity === 'bad')
      }).length,
    [report, overrides]
  )

  /* -------------------------------- 动作 -------------------------------- */

  const togglePoint = (point: OutlierPoint) => {
    const isExcluded = excluded.has(point.index)
    setOverrides((prev) => ({ ...prev, [point.index]: !isExcluded }))
  }

  const copyConclusion = async () => {
    const ok = await copyToClipboard(reportText)
    notify(ok ? tx('检测结论已复制，可直接粘进报告') : tx('复制失败，请手动选中'), ok ? 'success' : 'error')
  }


  const saveCleaned = async () => {
    const kept = report.points.filter((point) => !excluded.has(point.index))
    if (kept.length === 0) {
      notify(tx('没有可保存的数据'), 'error')
      return
    }
    setBusy(true)
    try {
      const created = await window.api.pool.create({
        name: tx('{v1} · 清洗后', { v1: dataset?.name ?? tx('实验数据') }),
        note: tx('数据校检剔除 {v1} 个点后保留 {v2} 个', { v1: excluded.size, v2: kept.length }),
        columns: [
          { key: 'label', label: tx('来源') },
          { key: 'value', label: tx('数值') }
        ],
        rows: kept.map((point) => ({ label: point.label, value: String(point.value) })),
        source: 'manual'
      })
      setDatasets(await window.api.pool.list())
      notify(tx('已存入数据记录库「{v1}」', { v1: created.name }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('保存失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const exportCsv = async () => {
    const lines = [tx('序号,数值,判定,依据')]
    report.points.forEach((point) => {
      const verdict = excluded.has(point.index) ? tx('剔除') : point.severity === 'suspect' ? tx('可疑') : tx('保留')
      lines.push(
        [
          point.index + 1,
          point.value,
          verdict,
          point.hits.map((hit) => tx(hit.label)).join('/')
        ].join(',')
      )
    })
    try {
      const outcome = await window.api.file.save({
        name: tx('数据校检结果'),
        extension: 'csv',
        content: `\ufeff${lines.join('\r\n')}`,
        filters: [{ name: tx('CSV 表格'), extensions: ['csv'] }]
      })
      if (!outcome.canceled) notify(tx('已导出到 {v1}', { v1: outcome.path ?? '' }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('导出失败'), 'error')
    }
  }

  const stats = report.stats
  const hasData = report.points.length > 0

  /* -------------------------------- 渲染 -------------------------------- */

  return (
    <div className="val">
      <aside className="plot-side">
        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('数据来源')}</span>
            <span className="plot-tag">{tx('{n} 个点', { n: report.points.length })}</span>
          </div>
          <div className="plot-seg">
            <button
              className={state.source === 'pool' ? 'active' : ''}
              onClick={() => patch({ source: 'pool' })}
            >{tx('数据记录库')}</button>
            <button
              className={state.source === 'manual' ? 'active' : ''}
              onClick={() => patch({ source: 'manual' })}
            >{tx('手动输入')}</button>
          </div>

          {state.source === 'pool' ? (
            datasets.length === 0 ? (
              <p className="plot-hint">{tx('数据记录库里还没有数据集。先新建一张，或切到手动输入。')}</p>
            ) : (
              <>
                <label className="plot-field">
                  <span>{tx('数据集')}</span>
                  <select
                    className="select"
                    value={state.datasetId}
                    onChange={(event) =>
                      patch({ datasetId: event.target.value, valueKey: '', labelKey: '' })
                    }
                  >
                    <option value="">{tx('请选择')}</option>
                    {datasets.map((item) => (
                      <option key={item.id} value={item.id}>
                        {tx('{name}（{rows} 行）', { name: item.name, rows: item.rows.length })}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="plot-field">
                  <span>{tx('被检列（数值）')}</span>
                  <select
                    className="select"
                    value={state.valueKey}
                    onChange={(event) => patch({ valueKey: event.target.value })}
                  >
                    <option value="">—</option>
                    {columns.map((column) => (
                      <option key={column.key} value={column.key}>
                        {column.label}
                        {column.unit ? ` / ${column.unit}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="plot-field">
                  <span>{tx('行标签列（可选）')}</span>
                  <select
                    className="select"
                    value={state.labelKey}
                    onChange={(event) => patch({ labelKey: event.target.value })}
                  >
                    <option value="">{tx('用行号')}</option>
                    {columns.map((column) => (
                      <option key={column.key} value={column.key}>
                        {column.label}
                      </option>
                    ))}
                  </select>
                </label>
                {skipped > 0 ? (
                  <p className="plot-hint warn">{tx('有 {n} 行不是数字，已跳过', { n: skipped })}</p>
                ) : null}
              </>
            )
          ) : (
            <>
              <textarea
                className="textarea plot-data-text"
                value={state.manualText}
                placeholder={tx('一行一个数，也支持逗号/空格分隔\n10.02\n10.05\n15.20')}
                spellCheck={false}
                onChange={(event) => patch({ manualText: event.target.value })}
              />
              <div className="plot-inline">
                <span className="plot-hint">{tx('按记录顺序粘贴，跳变检测才有意义')}</span>
              </div>
              {skipped > 0 ? (
                <p className="plot-hint warn">{tx('有 {n} 个内容不是数字，已跳过', { n: skipped })}</p>
              ) : null}
            </>
          )}
        </div>

        <div className="plot-section">
          <div className="plot-section-head">
            <span>{tx('检验方法')}</span>
          </div>
          <div className="val-methods">
            {METHOD_ITEMS.map((item) => (
              <label className="val-method" key={item.key} title={tx(item.hint)}>
                <input
                  type="checkbox"
                  checked={state.options.methods[item.key]}
                  onChange={(event) => toggleMethod(item.key, event.target.checked)}
                />
                <span>{tx(item.label)}</span>
                <em>{tx(item.hint)}</em>
              </label>
            ))}
          </div>
        </div>

        <div className="plot-section">
          <button
            className={advanced ? 'plot-fold open' : 'plot-fold'}
            onClick={() => setAdvanced((prev) => !prev)}
            aria-expanded={advanced}
          >
            <span>{tx('判定参数')}</span>
            <span className="plot-fold-sum">
              {tx('α {a} · 至少 {n} 个方法 · σ×{k}', {
                a: state.options.alpha,
                n: Math.max(2, state.options.consensus),
                k: state.options.sigmaK
              })}
            </span>
            <span className="plot-fold-op">{advanced ? tx('收起') : tx('调整')}</span>
          </button>
          {advanced ? (
            <>
              <div className="plot-fields">
                <label className="plot-field">
                  <span>{tx('显著性 α')}</span>
                  <select
                    className="select"
                    value={state.options.alpha}
                    onChange={(event) =>
                      patchOptions({ alpha: Number(event.target.value) === 0.01 ? 0.01 : 0.05 })
                    }
                  >
                    <option value={0.05}>0.05</option>
                    <option value={0.01}>0.01</option>
                  </select>
                </label>
                <label className="plot-field">
                  <span>{tx('判定阈值')}</span>
                  <select
                    className="select"
                    value={state.options.consensus}
                    onChange={(event) => patchOptions({ consensus: Number(event.target.value) })}
                  >
                    <option value={2}>{tx('2 个方法')}</option>
                    <option value={3}>{tx('3 个方法')}</option>
                  </select>
                </label>
              </div>
              <div className="plot-fields">
                <label className="plot-field">
                  <span>{tx('σ 倍数')}</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={6}
                    step={0.5}
                    value={state.options.sigmaK}
                    onChange={(event) => patchOptions({ sigmaK: Number(event.target.value) || 3 })}
                  />
                </label>
                <label className="plot-field">
                  <span>{tx('IQR 倍数')}</span>
                  <input
                    className="input"
                    type="number"
                    min={0.5}
                    max={5}
                    step={0.5}
                    value={state.options.iqrK}
                    onChange={(event) => patchOptions({ iqrK: Number(event.target.value) || 1.5 })}
                  />
                </label>
              </div>
              <div className="plot-fields">
                <label className="plot-field">
                  <span>{tx('MAD 阈值')}</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={10}
                    step={0.5}
                    value={state.options.madZ}
                    onChange={(event) => patchOptions({ madZ: Number(event.target.value) || 3.5 })}
                  />
                </label>
                <label className="plot-field">
                  <span>{tx('跳变倍数')}</span>
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={20}
                    step={1}
                    value={state.options.jumpK}
                    onChange={(event) => patchOptions({ jumpK: Number(event.target.value) || 5 })}
                  />
                </label>
              </div>
              <div className="plot-fields">
                <label className="plot-field">
                  <span>{tx('物理下限（可选）')}</span>
                  <input
                    className="input"
                    type="number"
                    value={state.options.min ?? ''}
                    placeholder={tx('不限')}
                    onChange={(event) =>
                      patchOptions({
                        min: event.target.value.trim() === '' ? null : Number(event.target.value)
                      })
                    }
                  />
                </label>
                <label className="plot-field">
                  <span>{tx('物理上限（可选）')}</span>
                  <input
                    className="input"
                    type="number"
                    value={state.options.max ?? ''}
                    placeholder={tx('不限')}
                    onChange={(event) =>
                      patchOptions({
                        max: event.target.value.trim() === '' ? null : Number(event.target.value)
                      })
                    }
                  />
                </label>
              </div>
              <label className="plot-check">
                <input
                  type="checkbox"
                  checked={state.options.iterativeGrubbs}
                  onChange={(event) => patchOptions({ iterativeGrubbs: event.target.checked })}
                />{tx('格拉布斯迭代剔除多个坏点')}</label>
            </>
          ) : (
            <p className="plot-hint">{tx('默认值适用于绝大多数实验数据，需要改显著性水平或阈值时再展开。')}</p>
          )}
        </div>

        <div className="plot-side-foot">
          <div className="sig-foot row">
            <button className="btn ghost sm" disabled={!hasData || busy} onClick={() => void saveCleaned()}>
              <Icon name="save" size={13} />{tx('存入记录库')}</button>
            <button className="btn ghost sm" disabled={!hasData} onClick={() => void exportCsv()}>
              <Icon name="download" size={13} />{tx('导出 CSV')}</button>
          </div>
        </div>
      </aside>

      <section className="plot-main">
        <div className="plot-toolbar">
          <span className="plot-meta">
            {hasData ? tx('{v1} 个点 · 疑似/坏点 {v2} 个', { v1: stats.n, v2: report.suspected.length }) : tx('等待数据')}
            {manualCount > 0 ? tx(' · 手动调整 {v1} 处', { v1: manualCount }) : ''}
          </span>
          <div className="plot-actions">
            <button className="btn ghost sm" disabled={!hasData} onClick={() => void copyConclusion()}>
              <Icon name="copy" size={13} />{tx('复制结论')}</button>
            <button
              className="btn ghost sm"
              disabled={!hasData || manualCount === 0}
              onClick={() => setOverrides({})}
            >
              <Icon name="back" size={13} />{tx('恢复自动判定')}</button>
          </div>
        </div>

        {hasData ? (
          <>
            <div className="val-stats">
              <StatChip label="n" value={String(stats.n)} />
              <StatChip label={tx('平均值')} value={formatNumber(stats.mean)} />
              <StatChip label={tx('标准差')} value={formatNumber(stats.sd)} />
              <StatChip label={tx('极差')} value={formatNumber(stats.range)} />
              <StatChip
                label={tx('剔除 {v1} 个后', { v1: excluded.size })}
                value={`${formatNumber(keptStats.mean)} ± ${formatNumber(keptStats.sd)}`}
                tone="accent"
              />            </div>

            <SeriesChart
              points={report.points}
              excluded={excluded}
              stats={stats}
            />

            <div className="val-table">
              <div className="val-head">
                <span />
                <span>#</span>
                <span>{tx('数值')}</span>
                <span>z</span>
                <span>{tx('判定')}</span>
                <span>{tx('依据')}</span>
              </div>
              {report.points.map((point) => {
                const isExcluded = excluded.has(point.index)
                const auto = point.severity === 'bad'
                return (
                  <div
                    className={`val-row ${point.severity}${isExcluded ? ' excluded' : ''}`}
                    key={point.index}
                  >
                    <span className="val-check">
                      <input
                        type="checkbox"
                        checked={isExcluded}
                        title={isExcluded ? tx('已剔除') : tx('保留')}
                        onChange={() => togglePoint(point)}
                      />
                    </span>
                    <span className="val-idx">{point.index + 1}</span>
                    <span className="val-value" title={point.label}>
                      {formatNumber(point.value, 6)}
                      <em>{point.label}</em>
                    </span>
                    <span className="val-z">{formatNumber(point.z, 2)}</span>
                    <span className={`sig-badge ${isExcluded ? 'bad' : point.severity}`}>
                      {isExcluded ? tx('剔除') : auto ? tx('坏点') : point.severity === 'suspect' ? tx('可疑') : tx('正常')}
                    </span>
                    <span className="val-hits">
                      {point.hits.length > 0
                        ? point.hits.map((hit) => (
                            <em key={hit.method} title={hit.detail}>
                              {tx(hit.label)}
                            </em>
                          ))
                        : '—'}
                    </span>
                  </div>
                )
              })}
            </div>

            <div className="sig-summary val-summary">
              <div className="sig-summary-head">
                <span>{tx('检测结论')}</span>
                <button
                  className="btn ghost icon sm"
                  title={tx('复制结论')}
                  onClick={() => void copyConclusion()}
                >
                  <Icon name="copy" size={13} />
                </button>
              </div>
              <pre className="sig-summary-text">{reportText}</pre>
            </div>
          </>
        ) : (
          <div className="plot-empty">
            <div className="plot-empty-icon">
              <Icon name="alert" size={22} />
            </div>
            <h3>{tx('还没有数据')}</h3>
            <p>{tx('左边选一列数据记录库里的数值，或直接把测量值粘进来。')}<br />{tx('多个方法同时命中才会判为坏点，避免误删正常数据。')}</p>
          </div>
        )}
      </section>
    </div>
  )
}

function StatChip({
  label,
  value,
  tone = 'default'
}: {
  label: string
  value: string
  tone?: 'default' | 'accent'
}) {
  return (
    <span className={`val-stat ${tone}`}>
      <em>{label}</em>
      <b>{value}</b>
    </span>
  )
}

/** 序列条带图：按记录顺序画点，一眼看出坏点在哪 */
function SeriesChart({
  points,
  excluded,
  stats
}: {
  points: OutlierPoint[]
  excluded: Set<number>
  stats: OutlierStats
}) {
  const width = 640
  const height = 132
  const padding = { left: 44, right: 14, top: 16, bottom: 22 }

  const min = Math.min(stats.min, stats.mean - 3 * stats.sd)
  const max = Math.max(stats.max, stats.mean + 3 * stats.sd)
  const span = max - min || 1
  const innerW = width - padding.left - padding.right
  const innerH = height - padding.top - padding.bottom

  const x = (index: number) =>
    padding.left + (points.length <= 1 ? innerW / 2 : (index / (points.length - 1)) * innerW)
  const y = (value: number) => padding.top + ((max - value) / span) * innerH

  const band = (k: number) => {
    const upper = y(stats.mean + k * stats.sd)
    const lower = y(stats.mean - k * stats.sd)
    return { top: Math.max(padding.top, upper), bottom: Math.min(padding.top + innerH, lower) }
  }
  const band3 = band(3)
  const band2 = band(2)

  return (
    <div className="val-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={tx('按顺序排列的数据点')}>
        <rect
          x={padding.left}
          y={band3.top}
          width={innerW}
          height={Math.max(0, band3.bottom - band3.top)}
          className="val-band3"
        />
        <rect
          x={padding.left}
          y={band2.top}
          width={innerW}
          height={Math.max(0, band2.bottom - band2.top)}
          className="val-band2"
        />
        <line
          x1={padding.left}
          x2={padding.left + innerW}
          y1={y(stats.mean)}
          y2={y(stats.mean)}
          className="val-mean"
        />
        <text x={padding.left - 6} y={y(max) + 3} className="val-axis" textAnchor="end">
          {formatNumber(max, 3)}
        </text>
        <text x={padding.left - 6} y={y(min) + 3} className="val-axis" textAnchor="end">
          {formatNumber(min, 3)}
        </text>
        <text x={padding.left} y={height - 6} className="val-axis">
          1
        </text>
        <text x={padding.left + innerW} y={height - 6} className="val-axis" textAnchor="end">
          {points.length}
        </text>

        {points.map((point) => {
          const isExcluded = excluded.has(point.index)
          return (
            <g key={point.index}>
              <circle
                cx={x(point.index)}
                cy={y(point.value)}
                r={isExcluded ? 4.6 : 3.6}
                className={`val-dot ${isExcluded ? 'bad' : point.severity}`}
              >
                <title>
                  {`${point.label}: ${formatNumber(point.value, 6)}${
                    point.hits.length
                      ? ` (${point.hits.map((hit) => tx(hit.label)).join('/')})`
                      : ''
                  }`}
                </title>
              </circle>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
