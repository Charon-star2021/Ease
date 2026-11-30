import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { WindowAction } from '@shared/channels'
import { useI18n } from '../lib/i18n'

/**
 * 右上角那三个按钮。
 *
 * 以前用系统的 titleBarOverlay：底色只能由主进程刷，跟页面主题一错位就露一块白，
 * 而且高度必须和页头严丝合缝，很难对齐。现在改成自绘——颜色全用主题变量，
 * 高度就贴着 56px 的页头居中，再也不会出现「多出来一块」。
 *
 * 一定是页头的子元素：no-drag 的「挖洞」只对 drag 元素的后代生效。
 * 之前把这一条做成 absolute 浮层，看着在页头里，实际盖在拖拽区之上却没被算进去，
 * 结果点下去被系统当成拖标题栏 —— 三个按钮全都没反应。
 */
export function WindowControls(): ReactElement {
  const t = useI18n()
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    const off = window.api.app.onWindowState((state) => setMaximized(state.maximized))
    // 首帧也要对一次：窗口可能是从最大化状态启动的
    void window.api.app
      .windowAction('state')
      .then((state) => setMaximized(state.maximized))
      .catch(() => undefined)
    return off
  }, [])

  const act = (action: WindowAction): void => {
    void window.api.app
      .windowAction(action)
      .then((state) => setMaximized(state.maximized))
      .catch(() => undefined)
  }

  return (
    <div className="winbar no-drag">
      <button
        className="winbar-btn"
        title={t('win.minimize')}
        aria-label={t('win.minimize')}
        onClick={() => act('minimize')}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0.5 5h9" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>

      <button
        className="winbar-btn"
        title={maximized ? t('win.restore') : t('win.maximize')}
        aria-label={maximized ? t('win.restore') : t('win.maximize')}
        onClick={() => act('toggle-maximize')}
      >
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none">
            <path
              d="M2.6 2.6V0.9h6.5v6.5H7.4"
              stroke="currentColor"
              strokeWidth="1"
              strokeLinejoin="round"
            />
            <rect x="0.9" y="2.6" width="6.5" height="6.5" stroke="currentColor" strokeWidth="1" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="none">
            <rect x="0.9" y="0.9" width="8.2" height="8.2" stroke="currentColor" strokeWidth="1" />
          </svg>
        )}
      </button>

      <button
        className="winbar-btn close"
        title={t('win.close')}
        aria-label={t('win.close')}
        onClick={() => act('close')}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0.6 0.6l8.8 8.8M9.4 0.6l-8.8 8.8" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  )
}
