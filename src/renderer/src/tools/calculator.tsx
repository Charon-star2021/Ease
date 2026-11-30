import { tx } from '../lib/text'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatNumber, tryEvaluate, type AngleMode } from '@shared/mathEval'
import {
  CALC_DATASET_NAME,
  calculatorColumns,
  createDataset,
  newId,
  parseNumberCell
} from '@shared/dataPool'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { copyToClipboard } from './ui'
import type { ToolProps } from './types'

/**
 * 科学计算器。
 *
 * 两种模式：
 *   - 标准：只留四则、括号、百分号、Ans，够日常算账；
 *   - 科学：追加一整套函数（三角/反三角/对数/幂/阶乘/组合数），
 *           并显示角度模式切换（DEG / RAD）。
 *
 * 记忆分两层：
 *   - M：计算器寄存器（MC/MR/M+/M-/MS），随窗口生命周期；
 *   - 历史：自动记录每次求值，可收藏、搜索、整理，并能一键存进数据记录库。
 */

type CalcMode = 'standard' | 'scientific'

interface HistoryEntry {
  id: string
  expr: string
  result: string
  at: string
  pinned: boolean
  /** 存入数据记录库时使用的名称与单位（可选） */
  label?: string
  unit?: string
}

const HISTORY_KEY = 'easelab:calculator-history'
const HISTORY_LIMIT = 200

function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is HistoryEntry =>
          !!item &&
          typeof (item as HistoryEntry).expr === 'string' &&
          typeof (item as HistoryEntry).result === 'string'
      )
      .slice(0, HISTORY_LIMIT)
  } catch {
    return []
  }
}

interface KeyDef {
  label: string
  insert?: string
  action?: 'clear' | 'backspace' | 'equal' | 'sign'
  variant?: 'fn' | 'op' | 'equal'
  span?: number
}

/** 4 列键位：最后一行 % / Ans / =（占两格） */
const STANDARD_KEYS: KeyDef[] = [
  { label: 'C', action: 'clear', variant: 'fn' },
  { label: '⌫', action: 'backspace', variant: 'fn' },
  { label: '(', insert: '(', variant: 'fn' },
  { label: ')', insert: ')', variant: 'fn' },

  { label: '7', insert: '7' },
  { label: '8', insert: '8' },
  { label: '9', insert: '9' },
  { label: '÷', insert: '/', variant: 'op' },

  { label: '4', insert: '4' },
  { label: '5', insert: '5' },
  { label: '6', insert: '6' },
  { label: '×', insert: '*', variant: 'op' },

  { label: '1', insert: '1' },
  { label: '2', insert: '2' },
  { label: '3', insert: '3' },
  { label: '−', insert: '-', variant: 'op' },

  { label: '±', action: 'sign', variant: 'fn' },
  { label: '0', insert: '0' },
  { label: '.', insert: '.' },
  { label: '+', insert: '+', variant: 'op' },

  { label: '%', insert: '%', variant: 'fn' },
  { label: 'Ans', insert: 'ans', variant: 'fn' },
  { label: '=', action: 'equal', variant: 'equal', span: 2 }
]

const SCIENTIFIC_KEYS: Array<{ label: string; insert: string }> = [
  { label: 'sin', insert: 'sin(' },
  { label: 'cos', insert: 'cos(' },
  { label: 'tan', insert: 'tan(' },
  { label: 'sin⁻¹', insert: 'asin(' },
  { label: 'cos⁻¹', insert: 'acos(' },
  { label: 'tan⁻¹', insert: 'atan(' },
  { label: 'ln', insert: 'ln(' },
  { label: 'lg', insert: 'lg(' },
  { label: 'log₂', insert: 'log2(' },
  { label: 'eˣ', insert: 'exp(' },
  { label: '10ˣ', insert: '10^' },
  { label: '√', insert: '√(' },
  { label: '∛', insert: 'cbrt(' },
  { label: 'x²', insert: '^2' },
  { label: 'xʸ', insert: '^' },
  { label: 'x!', insert: '!' },
  { label: '1/x', insert: '1/(' },
  { label: 'π', insert: 'π' },
  { label: 'e', insert: 'e' },
  { label: 'nCr', insert: 'ncr(' },
  { label: 'nPr', insert: 'npr(' },
  { label: 'mod', insert: 'mod(' },
  { label: 'abs', insert: 'abs(' },
  { label: 'floor', insert: 'floor(' },
  { label: 'ceil', insert: 'ceil(' },
  { label: 'round', insert: 'round(' },
  { label: 'hypot', insert: 'hypot(' }
]

/** 这些字符开头表示「接着算」，其余表示「开始一个新数」 */
const CONTINUATION = /^[+\-*/^%!,)]/

export function CalculatorTool({ notify }: ToolProps) {
  const [mode, setMode] = useState<CalcMode>('standard')
  const [angle, setAngle] = useState<AngleMode>('deg')
  const [expr, setExpr] = useState('')
  const [ans, setAns] = useState(0)
  const [memory, setMemory] = useState(0)
  const [history, setHistory] = useState<HistoryEntry[]>(loadHistory)
  const [error, setError] = useState('')
  const [justEvaluated, setJustEvaluated] = useState(false)
  const [query, setQuery] = useState('')
  const [pinnedOnly, setPinnedOnly] = useState(false)
  const [storeTarget, setStoreTarget] = useState<{ expr: string; result: string } | null>(null)
  const [storeName, setStoreName] = useState('')
  const [storeUnit, setStoreUnit] = useState('')

  const inputRef = useRef<HTMLInputElement>(null)

  const options = useMemo(
    () => ({ angleMode: angle, variables: { ans, m: memory } }),
    [angle, ans, memory]
  )

  const preview = useMemo(() => tryEvaluate(expr, options), [expr, options])

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, HISTORY_LIMIT)))
    } catch {
      // 隐私模式/配额受限时静默失败，历史退化为本次会话内有效
    }
  }, [history])

  const caretTo = useCallback((position: number) => {
    requestAnimationFrame(() => {
      const target = inputRef.current
      if (!target) return
      target.focus()
      target.setSelectionRange(position, position)
    })
  }, [])

  const insert = useCallback(
    (text: string) => {
      const element = inputRef.current
      const startFresh = justEvaluated && !CONTINUATION.test(text)
      const base = startFresh ? '' : expr
      const rawStart = element?.selectionStart ?? base.length
      const rawEnd = element?.selectionEnd ?? base.length
      const start = Math.min(rawStart, base.length)
      const end = Math.min(Math.max(rawEnd, start), base.length)
      const next = base.slice(0, start) + text + base.slice(end)
      setExpr(next)
      setJustEvaluated(false)
      setError('')
      caretTo(start + text.length)
    },
    [expr, justEvaluated, caretTo]
  )

  const backspace = useCallback(() => {
    if (!expr) return
    const element = inputRef.current
    const start = Math.min(element?.selectionStart ?? expr.length, expr.length)
    const end = Math.min(element?.selectionEnd ?? expr.length, expr.length)
    const from = start === end ? Math.max(0, start - 1) : start
    setExpr(expr.slice(0, from) + expr.slice(end))
    setJustEvaluated(false)
    setError('')
    caretTo(from)
  }, [expr, caretTo])

  const toggleSign = useCallback(() => {
    const base = expr.trim()
    if (!base) {
      insert('-')
      return
    }
    const wrapped = /^-\(([\s\S]*)\)$/.exec(base)
    setExpr(wrapped ? wrapped[1] : `-(${base})`)
    setJustEvaluated(false)
    setError('')
  }, [expr, insert])

  const commit = useCallback(() => {
    const outcome = tryEvaluate(expr, options)
    if (!outcome.ok) {
      setError(outcome.error || tx('算式不完整'))
      return
    }
    const text = formatNumber(outcome.value)
    setAns(outcome.value)
    setError('')
    setExpr(text)
    setJustEvaluated(true)
    setHistory((previous) => {
      const entry: HistoryEntry = {
        id: newId('h'),
        expr: expr.trim(),
        result: text,
        at: new Date().toISOString(),
        pinned: false
      }
      if (
        previous[0] &&
        previous[0].expr === entry.expr &&
        previous[0].result === entry.result
      ) {
        return [{ ...previous[0], at: entry.at }, ...previous.slice(1)]
      }
      return [entry, ...previous].slice(0, HISTORY_LIMIT)
    })
    caretTo(text.length)
  }, [expr, options, caretTo])

  const press = (key: KeyDef) => {
    if (key.action === 'clear') {
      setExpr('')
      setError('')
      setJustEvaluated(false)
      caretTo(0)
      return
    }
    if (key.action === 'backspace') return backspace()
    if (key.action === 'sign') return toggleSign()
    if (key.action === 'equal') return commit()
    if (key.insert) insert(key.insert)
  }

  /** 当前算式的结果（用于记忆键与存库） */
  const currentValue = (): number | null => {
    if (preview.ok) return preview.value
    const parsed = parseNumberCell(expr)
    return parsed
  }

  const applyMemory = (action: 'clear' | 'recall' | 'add' | 'sub' | 'store') => {
    if (action === 'clear') {
      setMemory(0)
      notify(tx('记忆已清零'), 'info')
      return
    }
    if (action === 'recall') {
      insert(formatNumber(memory))
      return
    }
    const value = currentValue()
    if (value === null) {
      notify(tx('当前算式还不可计算，无法记忆'), 'error')
      return
    }
    if (action === 'store') {
      setMemory(value)
      notify(tx('已存入记忆：{v1}', { v1: formatNumber(value) }), 'success')
      return
    }
    const next = action === 'add' ? memory + value : memory - value
    setMemory(next)
    notify(tx('记忆值 {v1}', { v1: formatNumber(next) }), 'success')
  }

  const updateEntry = (id: string, patch: Partial<HistoryEntry>) => {
    setHistory((previous) =>
      previous.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry))
    )
  }

  const removeEntry = (id: string) => {
    setHistory((previous) => previous.filter((entry) => entry.id !== id))
  }

  const clearUnpinned = () => {
    setHistory((previous) => previous.filter((entry) => entry.pinned))
  }

  const storeEntries = async (
    items: Array<{ label: string; value: string; unit: string; entryId?: string }>
  ) => {
    if (items.length === 0) return
    try {
      const list = await window.api.pool.list()
      const existing = list.find((dataset) => dataset.source === 'calculator')
      const base =
        existing ??
        createDataset({
          name: CALC_DATASET_NAME,
          note: tx('计算器保存的结果，所有工具共享'),
          columns: calculatorColumns(),
          source: 'calculator'
        })
      const rows = [
        ...base.rows,
        ...items.map((item) => ({
          id: newId('row'),
          cells: { label: item.label, value: item.value, unit: item.unit }
        }))
      ]
      await window.api.pool.save({ ...base, rows, source: 'calculator' })
      if (items.length === 1 && items[0].entryId) {
        const entryId = items[0].entryId
        updateEntry(entryId, { label: items[0].label, unit: items[0].unit })
      }
      notify(
        items.length === 1
          ? tx('已存入「{v1}」', { v1: CALC_DATASET_NAME })
          : tx('已存入 {v1} 条到「{v2}」', { v1: items.length, v2: CALC_DATASET_NAME }),
        'success'
      )
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('存入失败'), 'error')
    }
  }

  const openStore = (exprText: string, resultText: string) => {
    setStoreTarget({ expr: exprText, result: resultText })
    setStoreName(exprText.slice(0, 30) || tx('计算结果'))
    setStoreUnit('')
  }

  const visibleHistory = history.filter((entry) => {
    if (pinnedOnly && !entry.pinned) return false
    const keyword = query.trim()
    if (!keyword) return true
    return (entry.expr + entry.result).toLowerCase().includes(keyword.toLowerCase())
  })

  const display = expr.trim() ? (preview.ok ? formatNumber(preview.value) : '') : '0'

  const copyResult = async (text: string) => {
    const ok = await copyToClipboard(text)
    notify(ok ? tx('已复制') : tx('复制失败'), ok ? 'success' : 'error')
  }

  return (
    <div className="calc">
      <div className="calc-main">
        <div className="calc-screen">
          <div className="calc-screen-top">
            <div className="calc-segment">
              <button
                className={mode === 'standard' ? 'active' : ''}
                onClick={() => setMode('standard')}
              >{tx('标准')}</button>
              <button
                className={mode === 'scientific' ? 'active' : ''}
                onClick={() => setMode('scientific')}
              >{tx('科学')}</button>
            </div>

            <button
              className="calc-angle"
              title={tx('切换角度单位（三角函数与反三角函数生效）')}
              onClick={() => setAngle(angle === 'deg' ? 'rad' : 'deg')}
            >
              {angle === 'deg' ? tx('DEG 角度') : tx('RAD 弧度')}
            </button>

            {memory !== 0 ? (
              <span className="calc-memory-flag" title={tx('记忆中有值')}>
                M {formatNumber(memory)}
              </span>
            ) : null}
          </div>

          <input
            className="calc-input"
            ref={inputRef}
            value={expr}
            spellCheck={false}
            placeholder={tx('输入算式，例如 2π^2 或 sin(30)+lg(100)')}
            onChange={(event) => {
              setExpr(event.target.value)
              setJustEvaluated(false)
              setError('')
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commit()
                return
              }
              if (
                justEvaluated &&
                /^[0-9.]$/.test(event.key) &&
                !event.ctrlKey &&
                !event.metaKey
              ) {
                event.preventDefault()
                setExpr(event.key)
                setJustEvaluated(false)
                setError('')
              }
            }}
          />

          <div className={error ? 'calc-result error' : 'calc-result'}>
            <span className="calc-result-value">{error ? '—' : display}</span>
            <button
              className="btn ghost icon sm"
              title={tx('复制结果')}
              onClick={() => void copyResult(error ? '' : display)}
              disabled={!!error}
            >
              <Icon name="copy" size={13} />
            </button>
          </div>

          <div className="calc-hint">
            {error ? (
              <span className="calc-error">{error}</span>
            ) : (
              <span>{tx('回车求值 · 支持 2π、3(4+5)、sin(30)、5!、50%')}</span>
            )}
          </div>
        </div>

        <div className="calc-membar">
          {(
            [
              ['clear', 'MC'],
              ['recall', 'MR'],
              ['add', 'M+'],
              ['sub', 'M−'],
              ['store', 'MS']
            ] as const
          ).map(([action, label]) => (
            <button
              key={action}
              className="calc-mem-btn"
              onClick={() => applyMemory(action)}
              title={
                action === 'clear'
                  ? tx('清除记忆')
                  : action === 'recall'
                    ? tx('读取记忆')
                    : action === 'add'
                      ? tx('累加到记忆')
                      : action === 'sub'
                        ? tx('从记忆中减去')
                        : tx('存入记忆')
              }
            >
              {label}
            </button>
          ))}
        </div>

        {mode === 'scientific' ? (
          <div className="calc-funcs">
            {SCIENTIFIC_KEYS.map((key) => (
              <button
                key={key.label}
                className="calc-func"
                onClick={() => insert(key.insert)}
                title={tx('插入 {v1}', { v1: key.insert })}
              >
                {key.label}
              </button>
            ))}
          </div>
        ) : null}

        <div className="calc-keys">
          {STANDARD_KEYS.map((key) => (
            <button
              key={key.label}
              className={`calc-key${key.variant ? ` ${key.variant}` : ''}`}
              style={key.span ? { gridColumn: `span ${key.span}` } : undefined}
              onClick={() => press(key)}
            >
              {key.label}
            </button>
          ))}
        </div>
      </div>

      <aside className="calc-side">
        <div className="calc-side-head">
          <span className="calc-side-title">
            <Icon name="clock" size={14} />{tx('历史')}<em>{history.length}</em>
          </span>
          <div className="calc-tabs">
            <button className={pinnedOnly ? '' : 'active'} onClick={() => setPinnedOnly(false)}>{tx('全部')}</button>
            <button className={pinnedOnly ? 'active' : ''} onClick={() => setPinnedOnly(true)}>{tx('已收藏')}</button>
          </div>
        </div>

        <div className="tools-search calc-search">
          <Icon name="search" size={13} />
          <input
            value={query}
            placeholder={tx('搜索算式或结果')}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button className="tools-search-clear" onClick={() => setQuery('')} title={tx('清空')}>
              <Icon name="close" size={11} />
            </button>
          ) : null}
        </div>

        <div className="calc-hist">
          {visibleHistory.length === 0 ? (
            <div className="calc-hist-empty">
              {history.length === 0 ? tx('还没有计算记录') : tx('没有匹配的记录')}
            </div>
          ) : (
            visibleHistory.map((entry) => (
              <div className="calc-hist-item" key={entry.id}>
                <button
                  className="calc-hist-main"
                  title={tx('点击回填算式')}
                  onClick={() => {
                    setExpr(entry.expr)
                    setJustEvaluated(false)
                    setError('')
                    caretTo(entry.expr.length)
                  }}
                >
                  <span className="calc-hist-expr">{entry.expr}</span>
                  <span className="calc-hist-result">= {entry.result}</span>
                </button>
                <div className="calc-hist-actions">
                  <button
                    className={entry.pinned ? 'btn ghost icon sm pinned' : 'btn ghost icon sm'}
                    title={entry.pinned ? tx('取消收藏') : tx('收藏')}
                    onClick={() => updateEntry(entry.id, { pinned: !entry.pinned })}
                  >
                    <Icon name="pin" size={12} />
                  </button>
                  <button
                    className="btn ghost icon sm"
                    title={tx('存入数据记录库')}
                    onClick={() => openStore(entry.label ?? entry.expr, entry.result)}
                  >
                    <Icon name="grid" size={12} />
                  </button>
                  <button
                    className="btn ghost icon sm"
                    title={tx('复制结果')}
                    onClick={() => void copyResult(entry.result)}
                  >
                    <Icon name="copy" size={12} />
                  </button>
                  <button
                    className="btn ghost icon sm"
                    title={tx('删除')}
                    onClick={() => removeEntry(entry.id)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="calc-side-foot">
          <button
            className="btn ghost sm"
            disabled={history.filter((entry) => entry.pinned).length === 0}
            onClick={() =>
              void storeEntries(
                history
                  .filter((entry) => entry.pinned)
                  .map((entry) => ({
                    label: entry.label ?? entry.expr,
                    value: entry.result,
                    unit: entry.unit ?? ''
                  }))
              )
            }
          >{tx('收藏项存入数据记录库')}</button>
          <button className="btn ghost sm" disabled={history.length === 0} onClick={clearUnpinned}>{tx('清空未收藏')}</button>
        </div>
      </aside>

      {storeTarget ? (
        <Modal
          title={tx('存入数据记录库')}
          description={tx('将写入「{v1}」，所有基础工具都能读取这张表。', { v1: CALC_DATASET_NAME })}
          onClose={() => setStoreTarget(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setStoreTarget(null)}>{tx('取消')}</button>
              <button
                className="btn primary"
                onClick={() => {
                  const target = storeTarget
                  const name = storeName.trim() || target.expr
                  void storeEntries([
                    { label: name, value: target.result, unit: storeUnit.trim() }
                  ]).then(() => setStoreTarget(null))
                }}
              >{tx('存入')}</button>
            </>
          }
        >
          <div className="calc-store">
            <div className="calc-store-value">
              <span>{tx('数值')}</span>
              <strong>{storeTarget.result}</strong>
            </div>
            <label className="tool-field">
              <span className="tool-field-label">{tx('名称')}</span>
              <span className="tool-field-input">
                <input
                  value={storeName}
                  placeholder={tx('例如：霍尔电压平均值')}
                  onChange={(event) => setStoreName(event.target.value)}
                />
              </span>
            </label>
            <label className="tool-field">
              <span className="tool-field-label">{tx('单位（可留空）')}</span>
              <span className="tool-field-input">
                <input
                  value={storeUnit}
                  placeholder={tx('例如：mV')}
                  onChange={(event) => setStoreUnit(event.target.value)}
                />
              </span>
            </label>
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
