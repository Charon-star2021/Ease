import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { ToolWindowState } from '@shared/types'
import { TOOLS } from '@shared/tools'
import { ASSISTANT_MARK } from '@shared/constants'
import { Icon } from './components/Icon'
import { ToastLayer, type ToastItem, type ToastTone } from './components/Toast'
import { getToolComponent } from './tools'
import { cx } from './lib/format'
import { setTextLanguage, tx } from './lib/text'
import { BrandMark } from './components/BrandMark'

/** 三档常用尺寸，点一下依次切换（拖右下角可以任意尺寸） */
const SIZE_STEPS = [
  { label: '紧凑', width: 420, height: 600 },
  { label: '标准', width: 520, height: 760 },
  { label: '宽屏', width: 720, height: 860 }
] as const

interface Props {
  /** 由主进程加载时带的 hash 决定：同一份渲染包，换一个入口 */
  toolId: string
}

/**
 * 悬浮工具窗的界面。
 * 与主窗口共用同一套工具组件，只是外壳换成窄标题栏 + 贴边窄条两种形态。
 */
export function ToolWindow({ toolId: initialToolId }: Props) {
  const [toolId, setToolId] = useState(initialToolId)
  const [state, setState] = useState<ToolWindowState | null>(null)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [docking, setDocking] = useState(false)
  /** 语言读完就重渲染一次：setTextLanguage 只改模块变量，不会自己触发更新 */
  const [, setLangLoaded] = useState(false)

  const undockTimer = useRef<number | null>(null)
  const resizeStart = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  const resizeFrame = useRef(0)

  const tool = TOOLS.find((item) => item.id === toolId) ?? TOOLS[0]
  const ActiveTool = getToolComponent(toolId)

  const notify = useCallback((text: string, tone: ToastTone = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((previous) => [...previous, { id, text, tone }])
    window.setTimeout(() => {
      setToasts((previous) => previous.filter((item) => item.id !== id))
    }, 2600)
  }, [])

  // 主题跟随设置（主窗口改主题后重开悬浮窗即生效）
  useEffect(() => {
    void window.api.settings
      .get()
      .then((settings) => {
        document.documentElement.dataset.theme = settings.theme
        // 悬浮窗是独立渲染入口，没有 App 那层 Context，短语表要自己同步一次
        setTextLanguage(settings.language)
        setLangLoaded(true)
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    void window.api.tool.getState().then(setState).catch(() => undefined)
    const offState = window.api.tool.onState(setState)
    const offLoad = window.api.tool.onLoadTool((id) => setToolId(id))
    return () => {
      offState()
      offLoad()
    }
  }, [])

  // 卸载时清掉挂起的定时器，避免对已关闭的窗口发 IPC
  useEffect(() => {
    return () => {
      if (undockTimer.current) window.clearTimeout(undockTimer.current)
      if (resizeFrame.current) window.cancelAnimationFrame(resizeFrame.current)
    }
  }, [])

  const docked = state?.docked ?? null

  /** 鼠标移到窄条上稍等一下再展开，避免误触 */
  const onDockEnter = useCallback(() => {
    if (!docked || undockTimer.current) return
    undockTimer.current = window.setTimeout(() => {
      undockTimer.current = null
      void window.api.tool.undock().then(setState)
    }, 260)
  }, [docked])

  const onDockLeave = useCallback(() => {
    if (!undockTimer.current) return
    window.clearTimeout(undockTimer.current)
    undockTimer.current = null
  }, [])

  const undockNow = useCallback(() => {
    if (!docked) return
    if (undockTimer.current) {
      window.clearTimeout(undockTimer.current)
      undockTimer.current = null
    }
    void window.api.tool.undock().then(setState)
  }, [docked])

  const cycleSize = useCallback(async () => {
    if (!state) return
    const index = SIZE_STEPS.findIndex(
      (step) => step.width === state.width && step.height === state.height
    )
    const next = SIZE_STEPS[(index + 1) % SIZE_STEPS.length]
    try {
      setState(await window.api.tool.setSize(next.width, next.height))
      notify(tx('已切换到{label}尺寸', { label: tx(next.label) }), 'info')
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('调整尺寸失败'), 'error')
    }
  }, [notify, state])

  /* ------------------------- 右下角手动改大小 ------------------------- */

  const onGripDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!state || docked) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      resizeStart.current = {
        x: event.screenX,
        y: event.screenY,
        width: state.width,
        height: state.height
      }
    },
    [docked, state]
  )

  const onGripMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const start = resizeStart.current
    if (!start) return
    const width = start.width + (event.screenX - start.x)
    const height = start.height + (event.screenY - start.y)
    if (resizeFrame.current) return
    // 每帧最多发一次，主进程会把尺寸夹回允许区间
    resizeFrame.current = window.requestAnimationFrame(() => {
      resizeFrame.current = 0
      void window.api.tool.setSize(width, height).then(setState)
    })
  }, [])

  const onGripUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    resizeStart.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  /* ------------------------------ 贴边窄条 ------------------------------ */

  if (docked) {
    return (
      <div
        className={cx('toolwin-dock', docked === 'left' ? 'is-left' : 'is-right')}
        onMouseEnter={onDockEnter}
        onMouseLeave={onDockLeave}
        onClick={undockNow}
        title={tx('点击展开悬浮窗')}
      >
        <span className="toolwin-dock-mark">{ASSISTANT_MARK}</span>
        <span className="toolwin-dock-name">{tx(tool?.name ?? '工具')}</span>
        <span className="toolwin-dock-hint">{tx('展开')}</span>
      </div>
    )
  }

  return (
    <div className="toolwin">
      <header className="toolwin-bar drag">
        <BrandMark size={20} className="toolwin-mark" />
        <div className="toolwin-title">
          <span className="toolwin-name">{tx(tool?.name ?? '工具')}</span>
          <span className="toolwin-size">
            {state ? `${state.width}×${state.height}` : tx('悬浮窗')}
          </span>
        </div>

        <div className="toolwin-actions no-drag">
          <button
            className={cx('toolwin-btn', state?.pinned && 'active')}
            title={state?.pinned ? tx('取消置顶') : tx('置顶显示')}
            onClick={() => void window.api.tool.togglePin().then(setState)}
          >
            <Icon name="pin" size={13} />
          </button>
          <button className="toolwin-btn" title={tx('切换尺寸档位')} onClick={() => void cycleSize()}>
            <Icon name="expand" size={13} />
          </button>
          <button
            className="toolwin-btn"
            title={tx('贴边收起')}
            disabled={docking}
            onClick={() => {
              setDocking(true)
              void window.api.tool
                .dock()
                .then(setState)
                .finally(() => setDocking(false))
            }}
          >
            <Icon name="back" size={13} />
          </button>
          <button
            className="toolwin-btn close"
            title={tx('关闭悬浮窗')}
            onClick={() => {
              // 关窗会先销毁渲染帧，IPC 回包可能到不了，这里静默吞掉
              void window.api.tool.close().catch(() => undefined)
            }}
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      </header>

      <div className="toolwin-body">
        <div className="tools-stage toolwin-stage">
          {ActiveTool ? (
            <ActiveTool notify={notify} />
          ) : (
            <div className="tools-missing">
              <Icon name="info" size={16} />
              {tx('该工具还没有对应组件')}
            </div>
          )}
        </div>
      </div>

      <div
        className="toolwin-grip"
        title={tx('拖动调整大小')}
        onPointerDown={onGripDown}
        onPointerMove={onGripMove}
        onPointerUp={onGripUp}
        onPointerCancel={onGripUp}
      />

      <ToastLayer items={toasts} />
    </div>
  )
}
