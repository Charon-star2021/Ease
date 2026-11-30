import { tx } from '../../lib/text'
import type { AppSettings, Template } from '@shared/types'
import { ACCENTS, LANGUAGES, ZOOM_OPTIONS } from '@shared/preferences'
import { useI18n } from '../../lib/i18n'
import { useIsDark } from '../../hooks/useIsDark'
import { cx } from '../../lib/format'
import { Panel, Row, Segmented, Toggle, TextInput, Note } from './Controls'
import { BrandMark } from '../../components/BrandMark'

export interface PanelProps {
  draft: AppSettings
  /** immediate=true 表示立刻落盘（开关、色系这类希望马上看到效果） */
  patch: (next: Partial<AppSettings>, immediate?: boolean) => void
  templates: Template[]
}

/* --------------------------------- 通用 --------------------------------- */

export function GeneralPanel({ draft, patch, templates }: PanelProps) {
  const t = useI18n()

  return (
    <>
      <Panel icon="settings" title={t('settings.nav.general')} desc={t('settings.nav.generalHint')}>
        <Row label={t('general.autoSave')} hint={t('general.autoSaveHint')}>
          <Toggle value={draft.autoSave} onChange={(next) => patch({ autoSave: next }, true)} />
        </Row>

        <Row label={t('general.template')} hint={t('general.templateHint')}>
          <select
            className="input sp-select"
            value={draft.defaultTemplateId}
            onChange={(event) => patch({ defaultTemplateId: event.target.value }, true)}
          >
            {templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
              </option>
            ))}
          </select>
        </Row>

        <Row label={t('general.motion')} hint={t('general.motionHint')}>
          <Toggle value={draft.motion} onChange={(next) => patch({ motion: next }, true)} />
        </Row>
      </Panel>

      <GuidePanel draft={draft} patch={patch} templates={templates} />
    </>
  )
}

/* ------------------------------ 导览与启动 ------------------------------ */

export function GuidePanel({ draft, patch }: PanelProps) {
  const t = useI18n()

  return (
    <Panel icon="flow" title={t('settings.nav.guide')} desc={t('guide.hint')}>
      <Row label={t('general.startView')} hint={t('general.startViewHint')}>
        <Segmented
          value={draft.startView}
          onChange={(next) => patch({ startView: next }, true)}
          options={[
            { value: 'chat', label: t('general.startView.chat') },
            { value: 'reports', label: t('general.startView.reports') },
            { value: 'tools', label: t('general.startView.tools') }
          ]}
        />
      </Row>

      <Row label={t('general.recent')} hint={t('general.recentHint')}>
        <Toggle value={draft.showRecentChats} onChange={(next) => patch({ showRecentChats: next }, true)} />
      </Row>

      <Row label={t('general.starters')} hint={t('general.startersHint')}>
        <Toggle value={draft.showStarters} onChange={(next) => patch({ showStarters: next }, true)} />
      </Row>
    </Panel>
  )
}

/* --------------------------------- 外观 --------------------------------- */

export function AppearancePanel({ draft, patch }: PanelProps) {
  const t = useI18n()
  const dark = useIsDark()

  return (
    <>
      <Panel icon="grid" title={t('settings.nav.appearance')}>
        <Row label={t('appearance.mode')}>
          <Segmented
            value={draft.theme}
            onChange={(next) => patch({ theme: next }, true)}
            options={[
              { value: 'light', label: t('appearance.mode.light') },
              { value: 'dark', label: t('appearance.mode.dark') },
              { value: 'follow', label: t('appearance.mode.follow') }
            ]}
          />
        </Row>

        <Row label={t('appearance.accent')} stack>
          <div className="sp-swatches">
            {ACCENTS.map((accent) => (
              <button
                key={accent.id}
                className={cx('sp-swatch', draft.accent === accent.id && 'active')}
                onClick={() => patch({ accent: accent.id }, true)}
                title={tx(accent.hint)}
              >
                <span
                  className="sp-swatch-dot"
                  style={{ background: dark ? accent.dark : accent.light }}
                />
                <span className="sp-swatch-label">{tx(accent.label)}</span>
              </button>
            ))}
          </div>
        </Row>

        <Row label={t('appearance.zoom')} hint={t('appearance.zoomHint')}>
          <Segmented
            value={draft.zoom}
            onChange={(next) => patch({ zoom: next }, true)}
            options={ZOOM_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
          />
        </Row>
      </Panel>

      <Panel icon="eye" title={t('appearance.preview')}>
        <div className="sp-preview">
          <BrandMark size={26} className="sp-preview-mark" />
          <div className="sp-preview-body">
            <b>{t('appearance.previewTitle')}</b>
            <p>{t('appearance.previewBody')}</p>
            <div className="sp-preview-actions">
              <span className="btn primary sm">{t('appearance.previewPrimary')}</span>
              <span className="btn sm">{t('appearance.previewGhost')}</span>
              <span className="sp-preview-chip">3.60 ± 0.05</span>
            </div>
          </div>
        </div>
      </Panel>
    </>
  )
}

/* -------------------------------- 用户信息 -------------------------------- */

export function ProfilePanel({ draft, patch }: PanelProps) {
  const t = useI18n()

  return (
    <Panel icon="book" title={t('settings.nav.profile')} desc={t('profile.hint')}>
      <div className="sp-grid-2">
        <label className="sp-field">
          <span>{t('profile.name')}</span>
          <TextInput value={draft.author} onChange={(next) => patch({ author: next })} placeholder={tx('张三')} />
        </label>
        <label className="sp-field">
          <span>{t('profile.studentId')}</span>
          <TextInput
            value={draft.studentId}
            onChange={(next) => patch({ studentId: next })}
            placeholder="20230001"
            mono
          />
        </label>
        <label className="sp-field">
          <span>{t('profile.school')}</span>
          <TextInput
            value={draft.school}
            onChange={(next) => patch({ school: next })}
            placeholder={tx('西安交通大学')}
          />
        </label>
        <label className="sp-field">
          <span>{t('profile.department')}</span>
          <TextInput
            value={draft.department}
            onChange={(next) => patch({ department: next })}
            placeholder={tx('物理学系')}
          />
        </label>
        <label className="sp-field">
          <span>{t('profile.instructor')}</span>
          <TextInput
            value={draft.instructor}
            onChange={(next) => patch({ instructor: next })}
            placeholder={tx('李老师')}
          />
        </label>
        <label className="sp-field">
          <span>{t('profile.course')}</span>
          <TextInput
            value={draft.course}
            onChange={(next) => patch({ course: next })}
            placeholder={tx('大学物理实验')}
          />
        </label>
        <label className="sp-field span-2">
          <span>{t('profile.email')}</span>
          <TextInput
            type="email"
            value={draft.email}
            onChange={(next) => patch({ email: next })}
            placeholder="you@example.com"
            mono
          />
        </label>
      </div>
    </Panel>
  )
}

/* -------------------------------- 语言 -------------------------------- */

export function LanguagePanel({ draft, patch }: PanelProps) {
  const t = useI18n()

  return (
    <Panel icon="globe" title={t('language.label')} desc={t('language.hint')}>
      <div className="sp-lang-grid">
        {LANGUAGES.map((language) => (
          <button
            key={language.id}
            className={cx('sp-lang', draft.language === language.id && 'active')}
            onClick={() => patch({ language: language.id }, true)}
          >
            <b>{language.native}</b>
            <span>{language.label}</span>
            {draft.language === language.id ? <span className="sp-lang-check">✓</span> : null}
          </button>
        ))}
      </div>
      <Note>{t('language.scope')}</Note>
    </Panel>
  )
}

/* -------------------------------- 快捷键 -------------------------------- */

export function ShortcutPanel() {
  const t = useI18n()
  const isMac = navigator.platform.toLowerCase().includes('mac')
  const mod = isMac ? '⌘' : 'Ctrl'

  const rows: Array<[string, string]> = [
    [t('shortcut.newChat'), `${mod} + Shift + N`],
    [t('shortcut.newReport'), `${mod} + N`],
    [t('shortcut.save'), `${mod} + S`],
    [t('shortcut.export'), `${mod} + Shift + E`],
    [t('shortcut.send'), 'Enter'],
    [t('shortcut.newline'), 'Shift + Enter'],
    [t('shortcut.slash'), '/'],
    [t('shortcut.escape'), 'Esc']
  ]

  return (
    <Panel icon="calc" title={t('settings.nav.shortcut')} desc={t('shortcut.hint')}>
      <div className="sp-keys">
        {rows.map(([label, keys]) => (
          <div className="sp-key-row" key={label}>
            <span>{label}</span>
            <kbd>{keys}</kbd>
          </div>
        ))}
      </div>
    </Panel>
  )
}
