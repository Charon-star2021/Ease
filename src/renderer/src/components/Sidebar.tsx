import { tx } from '../lib/text'
import { Icon, type IconName } from './Icon'
import { cx } from '../lib/format'
import { useI18n } from '../lib/i18n'

import type { ChatSessionSummary } from '@shared/types'
import type { I18nKey } from '@shared/i18n'
import { APP_NAME } from '@shared/constants'
import { BrandMark } from './BrandMark'

export type NavKey = 'chat' | 'reports' | 'tools' | 'templates' | 'settings'

interface Props {
  active: NavKey
  reportCount: number
  templateCount: number
  version: string
  chats: ChatSessionSummary[]
  activeChatId: string | null
  showRecent: boolean
  aiReady: boolean
  /** 当前模型名：连上时显示在左下角，和版本号同一行 */
  aiModel: string
  onNavigate: (key: NavKey) => void
  onNewChat: () => void
  onSelectChat: (id: string) => void
  onDeleteChat: (id: string) => void
}

const NAV: Array<{ key: NavKey; label: I18nKey; icon: IconName }> = [
  { key: 'chat', label: 'nav.chat', icon: 'chat' },
  { key: 'reports', label: 'nav.reports', icon: 'doc' },
  { key: 'tools', label: 'nav.tools', icon: 'tool' },
  { key: 'templates', label: 'nav.templates', icon: 'template' }
]

/**
 * 左侧栏：品牌 + 新建对话 + 模块导航 + 最近对话 + 设置。
 * 最近对话可以整块关掉（设置 → 通用），给只想当工具用的人一个干净入口。
 */
export function Sidebar({
  active,
  reportCount,
  templateCount,
  version,
  chats,
  activeChatId,
  showRecent,
  aiReady,
  aiModel,
  onNavigate,
  onNewChat,
  onSelectChat,
  onDeleteChat
}: Props) {
  const t = useI18n()

  return (
    <aside className="sidebar">
      <div className="brand drag">
        <BrandMark size={28} className="brand-mark" />
        <div className="brand-text">
          <div className="brand-name">{APP_NAME}</div>
          <div className="brand-sub">{t('nav.tagline')}</div>
        </div>
      </div>

      <div className="sidebar-new">
        <button
          className="btn primary block"
          onClick={() => {
            onNavigate('chat')
            onNewChat()
          }}
        >
          <Icon name="plus" size={15} /> {t('nav.newChat')}
        </button>
      </div>

      <nav className="nav">
        {NAV.map((item) => (
          <button
            key={item.key}
            className={cx('nav-item', active === item.key && 'active')}
            onClick={() => onNavigate(item.key)}
          >
            <Icon name={item.icon} size={15} />
            <span>{t(item.label)}</span>
            {item.key === 'reports' && reportCount > 0 ? (
              <span className="count">{reportCount}</span>
            ) : null}
            {item.key === 'templates' && templateCount > 0 ? (
              <span className="count">{templateCount}</span>
            ) : null}
          </button>
        ))}
      </nav>

      {showRecent ? (
        <div className="threads">
          <div className="threads-head">
            <span>{t('nav.recent')}</span>
            {chats.length > 0 ? <span className="threads-count">{chats.length}</span> : null}
          </div>

          <div className="threads-list">
            {chats.length === 0 ? (
              <div className="threads-empty">{t('nav.recentEmpty')}</div>
            ) : (
              chats.map((chat) => (
                <div
                  key={chat.id}
                  className={cx('thread', active === 'chat' && activeChatId === chat.id && 'active')}
                >
                  <button className="thread-main" onClick={() => onSelectChat(chat.id)}>
                    <span className="thread-title">{chat.title}</span>
                    <span className="thread-preview">{chat.preview || '—'}</span>
                  </button>
                  <button
                    className="thread-del"
                    title={t('nav.deleteChat')}
                    onClick={() => onDeleteChat(chat.id)}
                  >
                    <Icon name="close" size={11} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="sidebar-spacer" />
      )}

      <div className="sidebar-footer">
        <button
          className={cx('nav-item', active === 'settings' && 'active')}
          onClick={() => onNavigate('settings')}
        >
          <Icon name="settings" size={15} />
          <span>{t('nav.settings')}</span>
        </button>
        <div className="sidebar-note">
          <span
            className={cx('sidebar-status', aiReady && 'on')}
            title={aiReady ? tx('AI 已连接') : tx('AI 未配置')}
          />
          {aiReady && aiModel ? (
            <span className="sidebar-model" title={aiModel}>
              {aiModel}
            </span>
          ) : null}
          <span className="sidebar-version">v{version}</span>
        </div>
      </div>
    </aside>
  )
}
