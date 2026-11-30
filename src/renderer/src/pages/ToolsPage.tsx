import { tx } from '../lib/text'
import { useEffect, useMemo, useState } from 'react'
import { TOOLS, TOOL_GROUPS, type ToolMeta } from '@shared/tools'
import { PageHeader } from '../components/PageHeader'
import { Icon } from '../components/Icon'
import type { ToastTone } from '../components/Toast'
import { getToolComponent } from '../tools'
import { useI18n } from '../lib/i18n'

interface Props {
  notify: (text: string, tone?: ToastTone) => void
  /** 从对话里的动作跳进来时要打开的工具；nonce 让重复点击同一个工具也能生效 */
  openTool?: { id: string; nonce: number } | null
  /** 工具区是否已放大到整窗（隐藏侧栏与工具列表） */
  maximized: boolean
  onToggleMax: (next: boolean) => void
}

/**
 * 基础工具栏目：左侧按分组检索，右侧渲染当前工具。
 * 工具本身是独立组件（renderer/src/tools/<id>.tsx），页面不掺业务逻辑，
 * 新增工具不需要改这个文件。
 */
export function ToolsPage({ notify, openTool, maximized, onToggleMax }: Props) {
  const t = useI18n()
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string>(TOOLS[0]?.id ?? '')

  useEffect(() => {
    if (!openTool) return
    if (TOOLS.some((tool) => tool.id === openTool.id)) setActiveId(openTool.id)
  }, [openTool?.id, openTool?.nonce])

  // 放大状态下按 Esc 还原，和全屏阅读的习惯一致
  useEffect(() => {
    if (!maximized) return
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') onToggleMax(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [maximized, onToggleMax])

  /** 把当前工具拎到悬浮窗：主窗口保持原样，用户可以继续看别的页面 */
  const openFloating = async (toolId: string): Promise<void> => {
    try {
      await window.api.tool.open(toolId)
      notify(tx('已在悬浮窗打开，可拖动标题栏或拖到屏幕边缘收起'), 'success')
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('打开悬浮窗失败'), 'error')
    }
  }

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return TOOLS
    return TOOLS.filter((tool) =>
      [tool.name, tool.description, ...(tool.keywords ?? [])].some((text) =>
        text.toLowerCase().includes(keyword)
      )
    )
  }, [query])

  const grouped = useMemo(
    () =>
      TOOL_GROUPS.map((group) => ({
        group,
        items: filtered.filter((tool) => tool.group === group)
      })).filter((entry) => entry.items.length > 0),
    [filtered]
  )

  const active: ToolMeta | undefined = TOOLS.find((tool) => tool.id === activeId) ?? TOOLS[0]
  const ActiveTool = active ? getToolComponent(active.id) : null

  return (
    <>
      <PageHeader
        title={maximized && active ? tx(active.name) : t('tools.title')}
        subtitle={maximized ? tx(active?.description ?? '') : t('tools.subtitle')}
      />

      <div className="page-body">
        {TOOLS.length === 0 ? (
          <div className="empty">
            <div className="empty-icon">
              <Icon name="tool" size={22} />
            </div>
            <h3>{tx('暂无工具')}</h3>
            <p>{tx('接入工具后会按分组出现在这里，支持关键字搜索。')}</p>
          </div>
        ) : (
          <div className="tools-layout">
            <aside className="tools-nav">
              <div className="tools-search">
                <Icon name="search" size={14} />
                <input
                  value={query}
                  placeholder={tx('搜索工具')}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {query ? (
                  <button className="tools-search-clear" title={tx('清空')} onClick={() => setQuery('')}>
                    <Icon name="close" size={12} />
                  </button>
                ) : null}
              </div>

              <div className="tools-groups">
                {grouped.map((entry) => (
                  <div key={entry.group} className="tools-group">
                    <div className="tools-group-name">{tx(entry.group)}</div>
                    {entry.items.map((tool) => (
                      <button
                        key={tool.id}
                        className={tool.id === active?.id ? 'tools-item active' : 'tools-item'}
                        onClick={() => setActiveId(tool.id)}
                      >
                        <span className="tools-item-name">{tx(tool.name)}</span>
                        <span className="tools-item-desc">{tx(tool.description)}</span>
                      </button>
                    ))}
                  </div>
                ))}

                {grouped.length === 0 ? (
                  <div className="tools-no-hit">{tx('没有匹配「{q}」的工具', { q: query })}</div>
                ) : null}
              </div>
            </aside>

            <section className="tools-stage">
              {active ? (
                <>
                  <div className="tool-panel-head">
                    <div>
                      <div className="tool-panel-title">{tx(active.name)}</div>
                      <div className="tool-panel-desc">{tx(active.description)}</div>
                    </div>
                    <div className="tool-panel-actions">
                      <span className="tool-panel-group">{tx(active.group)}</span>
                      <button
                        className="tool-panel-btn"
                        title={tx('在悬浮窗中打开')}
                        onClick={() => void openFloating(active.id)}
                      >
                        <Icon name="popout" size={14} />
                      </button>
                      <button
                        className="tool-panel-btn"
                        title={maximized ? tx('还原（Esc）') : tx('放大到全屏')}
                        onClick={() => onToggleMax(!maximized)}
                      >
                        <Icon name={maximized ? 'shrink' : 'expand'} size={14} />
                      </button>
                    </div>
                  </div>

                  {ActiveTool ? (
                    <ActiveTool notify={notify} />
                  ) : (
                    <div className="tools-missing">
                      <Icon name="info" size={16} />{tx('该工具尚未接入组件（在 tools/index.ts 中登记后可用）')}</div>
                  )}
                </>
              ) : null}
            </section>
          </div>
        )}
      </div>
    </>
  )
}
