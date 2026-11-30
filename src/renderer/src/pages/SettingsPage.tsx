import { tx } from '../lib/text'
import { WindowControls } from '../components/WindowControls'
import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import type { AppInfo, AppSettings, Template } from '@shared/types'
import type { I18nKey } from '@shared/i18n'
import { Icon, type IconName } from '../components/Icon'
import { cx } from '../lib/format'
import { useI18n } from '../lib/i18n'
import type { ToastTone } from '../components/Toast'
import {
  AppearancePanel,
  GeneralPanel,
  GuidePanel,
  LanguagePanel,
  ProfilePanel,
  ShortcutPanel
} from './settings/BasicPanels'
import { ModelPanel, VoicePanel } from './settings/AiPanels'
import { DataPanel, UpdatePanel } from './settings/SystemPanels'

type SectionId =
  | 'general'
  | 'appearance'
  | 'model'
  | 'voice'
  | 'profile'
  | 'language'
  | 'guide'
  | 'data'
  | 'update'
  | 'shortcut'

interface Props {
  settings: AppSettings
  info: AppInfo | null
  templates: Template[]
  /** 从哪里跳进来的：对话页的「去配置」直接落在模型设置 */
  initialSection?: SectionId
  notify: (text: string, tone?: ToastTone) => void
  onSave: (patch: Partial<AppSettings>) => Promise<void>
  onReset: () => Promise<void>
  onClearData: () => Promise<void>
  onOpenDataDir: () => void
  onOpenExternal: (url: string) => void
}

const SECTIONS: Array<{
  id: SectionId
  label: I18nKey
  hint: I18nKey
  icon: IconName
  group: 'pref' | 'content' | 'system'
}> = [
  { id: 'general', label: 'settings.nav.general', hint: 'settings.nav.generalHint', icon: 'settings', group: 'pref' },
  { id: 'appearance', label: 'settings.nav.appearance', hint: 'settings.nav.appearanceHint', icon: 'grid', group: 'pref' },
  { id: 'model', label: 'settings.nav.model', hint: 'settings.nav.modelHint', icon: 'spark', group: 'pref' },
  { id: 'voice', label: 'settings.nav.voice', hint: 'settings.nav.voiceHint', icon: 'mic', group: 'pref' },
  { id: 'profile', label: 'settings.nav.profile', hint: 'settings.nav.profileHint', icon: 'book', group: 'content' },
  { id: 'language', label: 'settings.nav.language', hint: 'settings.nav.languageHint', icon: 'globe', group: 'content' },
  { id: 'guide', label: 'settings.nav.guide', hint: 'settings.nav.guideHint', icon: 'flow', group: 'content' },
  { id: 'data', label: 'settings.nav.data', hint: 'settings.nav.dataHint', icon: 'folder', group: 'system' },
  { id: 'update', label: 'settings.nav.update', hint: 'settings.nav.updateHint', icon: 'download', group: 'system' },
  { id: 'shortcut', label: 'settings.nav.shortcut', hint: 'settings.nav.shortcutHint', icon: 'calc', group: 'system' }
]

const GROUPS: Array<{ id: 'pref' | 'content' | 'system'; label: I18nKey }> = [
  { id: 'pref', label: 'settings.group.pref' },
  { id: 'content', label: 'settings.group.content' },
  { id: 'system', label: 'settings.group.system' }
]

/**
 * 设置中心。
 *
 * 结构是「大目录 → 小目录 → 分组卡片」：
 * 左边十条一级入口，右边是当前入口下的若干卡片。
 * 每张卡片只放同一主题的设置行，行高与控件宽度统一，扫一眼就知道改哪。
 *
 * 保存策略：开关类立刻落盘，输入类防抖 320ms。
 * 这样打字不会每个字符写一次 app-data.json，松手后又能马上看到位置。
 */
export function SettingsPage({
  settings,
  info,
  templates,
  initialSection,
  notify,
  onSave,
  onReset,
  onClearData,
  onOpenDataDir,
  onOpenExternal
}: Props) {
  const t = useI18n()
  const [active, setActive] = useState<SectionId>(initialSection ?? 'general')
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<AppSettings>(settings)
  const [saved, setSaved] = useState(false)

  // 从别处跳进来（例如对话页的「去配置」）时切到指定小节
  useEffect(() => {
    if (initialSection) {
      setActive(initialSection)
      setQuery('')
    }
  }, [initialSection])

  const draftRef = useRef(draft)
  draftRef.current = draft
  const timerRef = useRef<number | null>(null)
  const savedTimerRef = useRef<number | null>(null)

  // 外部（另一个窗口 / 重置）改了设置时同步回来
  useEffect(() => {
    draftRef.current = settings
    setDraft(settings)
  }, [settings])

  const flush = useCallback(async () => {
    try {
      await onSave(draftRef.current)
      setSaved(true)
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current)
      savedTimerRef.current = window.setTimeout(() => setSaved(false), 1600)
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('保存设置失败'), 'error')
    }
  }, [notify, onSave])

  const patch = useCallback(
    (next: Partial<AppSettings>, immediate = false) => {
      const merged: AppSettings = { ...draftRef.current, ...next }
      draftRef.current = merged
      setDraft(merged)

      if (timerRef.current) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      if (immediate) {
        void flush()
        return
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        void flush()
      }, 320)
    },
    [flush]
  )

  // 离开设置页前把还没落盘的改动补上
  useEffect(
    () => () => {
      if (timerRef.current) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
        void onSave(draftRef.current)
      }
    },
    [onSave]
  )

  const keyword = query.trim().toLowerCase()
  const visible = SECTIONS.filter(
    (section) =>
      !keyword ||
      t(section.label).toLowerCase().includes(keyword) ||
      t(section.hint).toLowerCase().includes(keyword)
  )

  const renderPanel = (): JSX.Element => {
    const shared = { draft, patch, templates }
    if (active === 'general') return <GeneralPanel {...shared} />
    if (active === 'appearance') return <AppearancePanel {...shared} />
    if (active === 'model')
      return <ModelPanel {...shared} notify={notify} onOpenExternal={onOpenExternal} />
    if (active === 'voice')
      return <VoicePanel {...shared} notify={notify} onOpenExternal={onOpenExternal} />
    if (active === 'profile') return <ProfilePanel {...shared} />
    if (active === 'language') return <LanguagePanel {...shared} />
    if (active === 'guide') return <GuidePanel {...shared} />
    if (active === 'data')
      return (
        <DataPanel
          {...shared}
          info={info}
          notify={notify}
          onOpenDataDir={onOpenDataDir}
          onReset={onReset}
          onClearData={onClearData}
          onOpenExternal={onOpenExternal}
        />
      )
    if (active === 'update')
      return (
        <UpdatePanel
          {...shared}
          info={info}
          notify={notify}
          onOpenDataDir={onOpenDataDir}
          onReset={onReset}
          onOpenExternal={onOpenExternal}
        />
      )
    return <ShortcutPanel />
  }

  return (
    <div className="settings">
      <header className="settings-head drag">
        <div className="settings-heading">
          <h1>{t('settings.title')}</h1>
          <p>{t('settings.subtitle')}</p>
        </div>

        <div className="settings-tools no-drag">
          {saved ? (
            <span className="settings-saved">
              <Icon name="check" size={12} /> {t('common.saved')}
            </span>
          ) : null}
          <div className="settings-search">
            <Icon name="search" size={13} />
            <input
              value={query}
              placeholder={t('settings.search')}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query ? (
              <button className="settings-search-clear" onClick={() => setQuery('')} title={tx('清空')}>
                <Icon name="close" size={11} />
              </button>
            ) : null}
          </div>
        </div>

        <WindowControls />
      </header>

      <div className="settings-body">
        <nav className="settings-menu">
          {GROUPS.map((group) => {
            const items = visible.filter((section) => section.group === group.id)
            if (items.length === 0) return null
            return (
              <div className="settings-group" key={group.id}>
                <div className="settings-group-title">{t(group.label)}</div>
                {items.map((section) => (
                  <button
                    key={section.id}
                    className={cx('settings-nav', active === section.id && 'active')}
                    onClick={() => setActive(section.id)}
                  >
                    <span className="settings-nav-icon">
                      <Icon name={section.icon} size={14} />
                    </span>
                    <span className="settings-nav-text">
                      <b>{t(section.label)}</b>
                      <em>{t(section.hint)}</em>
                    </span>
                  </button>
                ))}
              </div>
            )
          })}

          {visible.length === 0 ? (
            <div className="settings-menu-empty">{t('settings.searchEmpty')}</div>
          ) : null}
        </nav>

        <div className="settings-panel">
          <div className="settings-panel-inner">{renderPanel()}</div>
        </div>
      </div>
    </div>
  )
}
