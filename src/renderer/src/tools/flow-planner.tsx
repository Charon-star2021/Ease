import { tx } from '../lib/text'
import { useEffect, useMemo, useRef, useState } from 'react'
import { TOOLBOX_ASSET_SCOPE } from '@shared/constants'
import { newId } from '@shared/dataPool'
import {
  FLOW_PALETTES,
  buildFlowSvg,
  createStage,
  createStep,
  draftPlanFromText,
  emptyPlan,
  flowSummary,
  outlineText,
  type FlowPlan,
  type FlowStage
} from '@shared/flowPlan'
import { Icon } from '../components/Icon'
import { useIsDark } from '../hooks/useIsDark'
import { Modal } from '../components/Modal'
import { copyToClipboard } from './ui'
import type { ToolProps } from './types'

/**
 * 实验流程规划。
 *
 * 目的：把「实验内容 / 要求 / 课本照片」变成一张能直接抄进报告的流程图。
 * 现状：真正的语义理解要靠 AI，尚未接入；当前用规则拆分（按标题关键词与编号断行）
 * 生成可编辑草稿，界面上明确标注，不假装是 AI 结果。
 *
 * 三层数据流：
 *   素材（图片 + 文字） -> FlowPlan（阶段 -> 步骤） -> 流程图 SVG / Markdown 大纲。
 * AI 接入时只要让模型产出同样的 FlowPlan，预览、编辑、导出全部复用。
 */

const STORAGE_KEY = 'easelab:flow-planner'
const MAX_IMAGES = 12
const MAX_TEXT = 20000

interface FlowImage {
  id: string
  name: string
  /** lab-asset://toolbox/<fileName>，图片落在数据目录，不在 localStorage 里塞 base64 */
  url: string
  size: number
}

interface PlannerState {
  plan: FlowPlan
  sourceText: string
  images: FlowImage[]
  /** rule = 规则拆分草稿；manual = 手动编辑 */
  origin: 'rule' | 'manual'
}

function normalizeStage(raw: unknown): FlowStage | null {
  if (!raw || typeof raw !== 'object') return null
  const stage = raw as Partial<FlowStage>
  return {
    id: typeof stage.id === 'string' && stage.id ? stage.id : newId('stage'),
    name: typeof stage.name === 'string' ? stage.name : tx('未命名阶段'),
    steps: Array.isArray(stage.steps)
      ? stage.steps.map((step) => ({
          id: typeof step?.id === 'string' && step.id ? step.id : newId('step'),
          text: typeof step?.text === 'string' ? step.text : ''
        }))
      : []
  }
}

function loadState(): PlannerState {
  const fallback: PlannerState = {
    plan: emptyPlan(),
    sourceText: '',
    images: [],
    origin: 'manual'
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<PlannerState> & { plan?: Partial<FlowPlan> }
    const plan = parsed.plan
    return {
      plan: {
        title: typeof plan?.title === 'string' ? plan.title : '',
        aim: typeof plan?.aim === 'string' ? plan.aim : '',
        stages: Array.isArray(plan?.stages)
          ? (plan.stages.map(normalizeStage).filter(Boolean) as FlowStage[])
          : [],
        updatedAt: typeof plan?.updatedAt === 'string' ? plan.updatedAt : new Date().toISOString()
      },
      sourceText: typeof parsed.sourceText === 'string' ? parsed.sourceText : '',
      images: Array.isArray(parsed.images)
        ? parsed.images.filter(
            (image): image is FlowImage =>
              Boolean(image) && typeof image.url === 'string' && typeof image.id === 'string'
          )
        : [],
      origin: parsed.origin === 'rule' ? 'rule' : 'manual'
    }
  } catch {
    return fallback
  }
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error(tx('读取「{v1}」失败', { v1: file.name })))
    reader.readAsDataURL(file)
  })
}

function swap<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || to < 0 || from >= list.length || to >= list.length) return list
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

export function FlowPlannerTool({ notify }: ToolProps) {
  const [state, setState] = useState<PlannerState>(loadState)
  const [tab, setTab] = useState<'canvas' | 'edit'>('canvas')
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dark = useIsDark()

  const { plan, sourceText, images, origin } = state

  // 停止改动 400ms 后落 localStorage：文字体积小，够用且不需要走 IPC
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {
        /* 配额写满时静默放弃，界面数据仍在内存里 */
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [state])

  const patchPlan = (updater: (plan: FlowPlan) => FlowPlan) => {
    setState((prev) => ({
      ...prev,
      plan: { ...updater(prev.plan), updatedAt: new Date().toISOString() }
    }))
  }

  /* -------------------------------- 素材 -------------------------------- */

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return
    setBusy(true)
    try {
      const addedImages: FlowImage[] = []
      let addedText = ''

      for (const file of files) {
        if (file.type.startsWith('image/')) {
          if (images.length + addedImages.length >= MAX_IMAGES) {
            notify(tx('最多保留 {v1} 张图片，先删掉一些再加', { v1: MAX_IMAGES }), 'error')
            continue
          }
          const dataUrl = await readAsDataUrl(file)
          const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
          const saved = await window.api.attachment.save({
            reportId: TOOLBOX_ASSET_SCOPE,
            base64,
            mimeType: file.type,
            name: file.name
          })
          addedImages.push({
            id: newId('img'),
            name: file.name,
            url: saved.url,
            size: saved.size
          })
        } else if (/\.(txt|md|markdown|csv)$/i.test(file.name) || file.type.startsWith('text/')) {
          const text = await file.text()
          addedText += `${addedText ? '\n\n' : ''}${text}`
        } else {
          notify(tx('「{v1}」暂不支持，图片或 txt / md 文本可以直接放进来', { v1: file.name }), 'error')
        }
      }

      if (addedImages.length > 0 || addedText.trim()) {
        setState((prev) => {
          const joined = prev.sourceText + (prev.sourceText && addedText ? '\n\n' : '') + addedText
          return {
            ...prev,
            images: [...prev.images, ...addedImages],
            sourceText: joined.length > MAX_TEXT ? joined.slice(0, MAX_TEXT) : joined
          }
        })
        const pieces: string[] = []
        if (addedImages.length > 0) pieces.push(tx('{n} 张图片', { n: addedImages.length }))
        if (addedText.trim()) pieces.push(tx('文本素材'))
        notify(tx('已添加 {list}', { list: pieces.join(tx('、')) }), 'success')
      }
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('素材导入失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const removeImage = (id: string) => {
    setState((prev) => ({ ...prev, images: prev.images.filter((image) => image.id !== id) }))
  }

  /* -------------------------------- 生成 -------------------------------- */

  /**
   * 生成流程草稿。
   * force=false 且已有流程时先确认，避免覆盖手改的内容。
   */
  const generate = (force = false) => {
    const text = sourceText.trim()
    if (!text) {
      notify(
        images.length > 0
          ? tx('图片需要 AI 识别（尚未接入），请先把课本文字或实验要求贴进文本框')
          : tx('先上传或粘贴实验内容、要求'),
        'error'
      )
      return
    }

    const draft = draftPlanFromText(text, { title: plan.title })
    if (draft.stages.length === 0) {
      notify(tx('没能从文字里拆出步骤，试着一行写一步，或用「步骤」「数据记录」分段'), 'error')
      return
    }
    if (!force && plan.stages.length > 0) {
      setConfirmOpen(true)
      return
    }

    setState((prev) => ({ ...prev, plan: { ...draft, aim: prev.plan.aim }, origin: 'rule' }))
    setTab('canvas')
    notify(tx('已生成草稿：{v1}（规则拆分，AI 未接入）', { v1: flowSummary(draft) }), 'success')
  }

  /* ------------------------------ 流程编辑 ------------------------------ */

  const updateStage = (id: string, patch: Partial<FlowStage>) => {
    patchPlan((current) => ({
      ...current,
      stages: current.stages.map((stage) => (stage.id === id ? { ...stage, ...patch } : stage))
    }))
  }

  const addStage = () => {
    patchPlan((current) => ({ ...current, stages: [...current.stages, createStage(tx('新阶段'))] }))
    setTab('edit')
  }

  const removeStage = (id: string) => {
    patchPlan((current) => ({
      ...current,
      stages: current.stages.filter((stage) => stage.id !== id)
    }))
  }

  const moveStage = (id: string, delta: number) => {
    patchPlan((current) => {
      const index = current.stages.findIndex((stage) => stage.id === id)
      return { ...current, stages: swap(current.stages, index, index + delta) }
    })
  }

  const addStep = (stageId: string) => {
    patchPlan((current) => ({
      ...current,
      stages: current.stages.map((stage) =>
        stage.id === stageId ? { ...stage, steps: [...stage.steps, createStep('')] } : stage
      )
    }))
  }

  const updateStep = (stageId: string, stepId: string, text: string) => {
    patchPlan((current) => ({
      ...current,
      stages: current.stages.map((stage) =>
        stage.id === stageId
          ? {
              ...stage,
              steps: stage.steps.map((step) => (step.id === stepId ? { ...step, text } : step))
            }
          : stage
      )
    }))
  }

  const removeStep = (stageId: string, stepId: string) => {
    patchPlan((current) => ({
      ...current,
      stages: current.stages.map((stage) =>
        stage.id === stageId
          ? { ...stage, steps: stage.steps.filter((step) => step.id !== stepId) }
          : stage
      )
    }))
  }

  const moveStep = (stageId: string, stepId: string, delta: number) => {
    patchPlan((current) => ({
      ...current,
      stages: current.stages.map((stage) => {
        if (stage.id !== stageId) return stage
        const index = stage.steps.findIndex((step) => step.id === stepId)
        return { ...stage, steps: swap(stage.steps, index, index + delta) }
      })
    }))
  }

  /* -------------------------------- 导出 -------------------------------- */

  const copyOutline = async () => {
    const ok = await copyToClipboard(outlineText(plan))
    notify(ok ? tx('大纲已复制，可直接粘进报告') : tx('复制失败，请手动选中文本'), ok ? 'success' : 'error')
  }

  const exportSvg = async () => {
    try {
      const outcome = await window.api.file.save({
        name: plan.title.trim() || tx('实验流程'),
        extension: 'svg',
        content: buildFlowSvg(plan, FLOW_PALETTES.light),
        filters: [{ name: tx('SVG 矢量图'), extensions: ['svg'] }]
      })
      if (!outcome.canceled) notify(tx('已导出到 {v1}', { v1: outcome.path ?? '' }), 'success')
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : tx('导出失败'), 'error')
    }
  }

  const svg = useMemo(
    () =>
      plan.stages.length > 0
        ? buildFlowSvg(plan, dark ? FLOW_PALETTES.dark : FLOW_PALETTES.light)
        : '',
    [plan, dark]
  )

  /* -------------------------------- 渲染 -------------------------------- */

  return (
    <div className="flow">
      <aside className="flow-side">
        <div className="flow-side-head">
          <span>{tx('素材')}</span>
          <span className="flow-tag">{tx('AI 待接入')}</span>
        </div>

        <div
          className={dragging ? 'flow-drop dragging' : 'flow-drop'}
          onDragOver={(event) => {
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            void addFiles(Array.from(event.dataTransfer.files))
          }}
          onClick={() => fileInputRef.current?.click()}
        >
          <Icon name="upload" size={16} />
          <strong>{busy ? tx('正在导入…') : tx('拖入课本照片 / 题目文件')}</strong>
          <span>{tx('图片 PNG、JPG；文本 TXT、MD；也可以点这里选择')}</span>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          accept="image/png,image/jpeg,image/webp,image/bmp,image/gif,.txt,.md,.markdown"
          onChange={(event) => {
            void addFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }}
        />

        {images.length > 0 ? (
          <div className="flow-thumbs">
            {images.map((image) => (
              <div className="flow-thumb" key={image.id} title={image.name}>
                <img src={image.url} alt={image.name} />
                <button
                  className="flow-thumb-del"
                  title={tx('移除')}
                  onClick={() => removeImage(image.id)}
                >
                  <Icon name="close" size={10} />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <label className="flow-text">
          <span>{tx('实验内容 / 要求')}</span>
          <textarea
            value={sourceText}
            placeholder={
              tx('把实验讲义、题目要求、课本段落贴进来，一行一步最好拆。\n例如：\n1. 检查霍尔元件与接线\n2. 调零后逐次改变励磁电流\n3. 记录对应的霍尔电压')
            }
            onChange={(event) =>
              setState((prev) => ({ ...prev, sourceText: event.target.value }))
            }
          />
        </label>

        <div className="flow-side-foot">
          <button className="btn primary block" disabled={busy} onClick={() => generate()}>
            <Icon name="flow" size={14} />{tx('生成流程图')}</button>
          <p className="flow-hint">{tx('现在按标题与编号做规则拆分；接入 AI 后会读取图片与文字，自动给出阶段与步骤。')}</p>
        </div>
      </aside>

      <section className="flow-main">
        <div className="flow-toolbar">
          <input
            className="flow-title"
            value={plan.title}
            placeholder={tx('实验名称')}
            onChange={(event) =>
              setState((prev) => ({ ...prev, plan: { ...prev.plan, title: event.target.value } }))
            }
          />
          <span className="flow-meta">
            {flowSummary(plan)}
            {origin === 'rule' ? tx(' · 规则草稿') : ''}
          </span>

          <div className="flow-tabs">
            <button
              className={tab === 'canvas' ? 'active' : ''}
              onClick={() => setTab('canvas')}
            >{tx('流程图')}</button>
            <button className={tab === 'edit' ? 'active' : ''} onClick={() => setTab('edit')}>{tx('步骤编辑')}</button>
          </div>

          <div className="flow-actions">
            <button className="btn ghost sm" onClick={() => void copyOutline()}>
              <Icon name="copy" size={13} />{tx('复制大纲')}</button>
            <button
              className="btn ghost sm"
              disabled={plan.stages.length === 0}
              onClick={() => void exportSvg()}
            >
              <Icon name="download" size={13} />{tx('导出 SVG')}</button>
          </div>
        </div>

        {tab === 'canvas' ? (
          svg ? (
            <div className="flow-canvas">
              <div className="flow-canvas-inner" dangerouslySetInnerHTML={{ __html: svg }} />
            </div>
          ) : (
            <div className="flow-empty">
              <div className="flow-empty-icon">
                <Icon name="flow" size={22} />
              </div>
              <h3>{tx('还没有流程')}</h3>
              <p>{tx('把实验内容贴到左侧，点「生成流程图」得到草稿；')}<br />{tx('也可以直接手动搭一个阶段与步骤。')}</p>
              <button className="btn ghost" onClick={addStage}>
                <Icon name="plus" size={14} />{tx('手动添加阶段')}</button>
            </div>
          )
        ) : (
          <div className="flow-edit">
            <label className="flow-aim">
              <span>{tx('实验目的 / 原理（可选，显示在标题下方）')}</span>
              <textarea
                rows={2}
                value={plan.aim}
                placeholder={tx('例如：用霍尔元件测量螺线管轴向磁场分布，验证 B 与 I 的线性关系')}
                onChange={(event) =>
                  setState((prev) => ({
                    ...prev,
                    plan: { ...prev.plan, aim: event.target.value }
                  }))
                }
              />
            </label>

            {plan.stages.map((stage, stageIndex) => (
              <div className="flow-stage" key={stage.id}>
                <div className="flow-stage-head">
                  <span className="flow-stage-idx">{stageIndex + 1}</span>
                  <input
                    className="flow-stage-name"
                    value={stage.name}
                    placeholder={tx('阶段名，如「数据记录」')}
                    onChange={(event) => updateStage(stage.id, { name: event.target.value })}
                  />
                  <span className="flow-stage-count">{tx('{n} 步', { n: stage.steps.length })}</span>
                  <div className="flow-stage-ops">
                    <button
                      className="flow-mini"
                      title={tx('上移阶段')}
                      disabled={stageIndex === 0}
                      onClick={() => moveStage(stage.id, -1)}
                    >
                      ↑
                    </button>
                    <button
                      className="flow-mini"
                      title={tx('下移阶段')}
                      disabled={stageIndex === plan.stages.length - 1}
                      onClick={() => moveStage(stage.id, 1)}
                    >
                      ↓
                    </button>
                    <button
                      className="flow-mini"
                      title={tx('删除阶段')}
                      onClick={() => removeStage(stage.id)}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </div>
                </div>

                <div className="flow-steps">
                  {stage.steps.map((step, stepIndex) => (
                    <div className="flow-step" key={step.id}>
                      <span className="flow-step-idx">{stepIndex + 1}</span>
                      <textarea
                        rows={2}
                        value={step.text}
                        placeholder={tx('一步一件事，例如「调零后逐次改变励磁电流」')}
                        onChange={(event) => updateStep(stage.id, step.id, event.target.value)}
                      />
                      <div className="flow-step-ops">
                        <button
                          className="flow-mini"
                          title={tx('上移')}
                          disabled={stepIndex === 0}
                          onClick={() => moveStep(stage.id, step.id, -1)}
                        >
                          ↑
                        </button>
                        <button
                          className="flow-mini"
                          title={tx('下移')}
                          disabled={stepIndex === stage.steps.length - 1}
                          onClick={() => moveStep(stage.id, step.id, 1)}
                        >
                          ↓
                        </button>
                        <button
                          className="flow-mini"
                          title={tx('删除')}
                          onClick={() => removeStep(stage.id, step.id)}
                        >
                          <Icon name="close" size={11} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <button className="btn ghost sm flow-add-step" onClick={() => addStep(stage.id)}>
                  <Icon name="plus" size={13} />{tx('添加步骤')}</button>
              </div>
            ))}

            <button className="btn ghost flow-add-stage" onClick={addStage}>
              <Icon name="plus" size={14} />{tx('添加阶段')}</button>
          </div>
        )}
      </section>

      {confirmOpen ? (
        <Modal
          title={tx('覆盖现有流程')}
          description={tx('按当前文字重新拆分，会替换掉现有阶段与步骤。')}
          onClose={() => setConfirmOpen(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setConfirmOpen(false)}>{tx('取消')}</button>
              <button
                className="btn primary"
                onClick={() => {
                  setConfirmOpen(false)
                  generate(true)
                }}
              >{tx('覆盖')}</button>
            </>
          }
        >
          <p className="flow-hint">{tx('已经手改过的步骤无法恢复；想留一份的话先点「复制大纲」存到报告里。')}</p>
        </Modal>
      ) : null}
    </div>
  )
}
