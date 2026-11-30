import { tx } from '../../lib/text'
import { useState } from 'react'
import type { AppInfo, UpdateCheckResult } from '@shared/types'
import { Icon } from '../../components/Icon'
import { useI18n } from '../../lib/i18n'
import type { ToastTone } from '../../components/Toast'
import { Note, Panel, Row, Segmented, TextInput } from './Controls'
import type { PanelProps } from './BasicPanels'

interface SystemProps extends PanelProps {
  info: AppInfo | null
  notify: (text: string, tone?: ToastTone) => void
  onOpenDataDir: () => void
  onReset: () => Promise<void>
  onClearData?: () => Promise<void>
  onOpenExternal: (url: string) => void
}

/* ------------------------------- 数据与存储 ------------------------------- */

export function DataPanel({ info, notify, onOpenDataDir, onReset, onClearData, draft }: SystemProps) {
  const t = useI18n()
  const [confirming, setConfirming] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [busy, setBusy] = useState(false)

  const backup = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.api.app.backup()
      if (!result.canceled) notify(t('data.backupDone', { path: result.path ?? '' }), 'success')
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('导出失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Panel icon="folder" title={t('settings.nav.data')} desc={t('data.backupHint')}>
        <Row label={t('data.dir')} hint={tx('报告、模板、会话、MATLAB 项目都在这个目录下')} stack>
          <div className="sp-inline">
            <code className="sp-path">{info?.dataDir ?? '—'}</code>
            <button className="btn sm" onClick={onOpenDataDir}>
              <Icon name="folder" size={12} /> {t('data.open')}
            </button>
          </div>
        </Row>

        <Row label={t('data.backup')} hint={t('data.backupHint')}>
          <button className="btn sm" onClick={() => void backup()} disabled={busy}>
            <Icon name="download" size={12} /> {busy ? tx('导出中…') : t('data.backup')}
          </button>
        </Row>

        <Row label={t('data.clear')} hint={t('data.clearHint')}>
          {clearing ? (
            <div className="sp-inline">
              <button
                className="btn sm danger"
                onClick={() => {
                  setClearing(false)
                  void onClearData?.()
                }}
              >
                {t('common.confirm')}
              </button>
              <button className="btn sm" onClick={() => setClearing(false)}>
                {t('common.cancel')}
              </button>
            </div>
          ) : (
            <button className="btn sm" onClick={() => setClearing(true)}>{tx('清空…')}</button>
          )}
        </Row>

        <Row label={t('data.reset')} hint={t('data.resetHint')}>
          {confirming ? (
            <div className="sp-inline">
              <button
                className="btn sm danger"
                onClick={() => {
                  setConfirming(false)
                  void onReset().then(() => notify(t('data.resetDone'), 'success'))
                }}
              >
                {t('common.confirm')}
              </button>
              <button className="btn sm" onClick={() => setConfirming(false)}>
                {t('common.cancel')}
              </button>
            </div>
          ) : (
            <button className="btn sm" onClick={() => setConfirming(true)}>
              {t('data.reset')}
            </button>
          )}
        </Row>
      </Panel>

      <Panel icon="info" title={t('data.info')}>
        <div className="sp-kv">
          <span>{t('update.current')}</span>
          <b>v{info?.version ?? '—'}</b>
        </div>
        <div className="sp-kv">
          <span>Electron / Chromium</span>
          <b>
            {info ? `${info.electron} / ${info.chrome}` : '—'}
          </b>
        </div>
        <div className="sp-kv">
          <span>{t('data.nodePlatform')}</span>
          <b>{info ? `${info.node} · ${info.platform}` : '—'}</b>
        </div>
        <div className="sp-kv">
          <span>{tx('界面缩放')}</span>
          <b>{Math.round((draft.zoom ?? 1) * 100)}%</b>
        </div>
      </Panel>

    </>
  )
}

/* -------------------------------- 版本与更新 -------------------------------- */

export function UpdatePanel({ info, draft, patch, onOpenExternal }: SystemProps) {
  const t = useI18n()
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<UpdateCheckResult | null>(null)

  const check = async (): Promise<void> => {
    setChecking(true)
    setResult(null)
    try {
      setResult(await window.api.app.checkUpdate(draft.updateFeedUrl))
    } catch (error) {
      setResult({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        version: info?.version ?? '',
        ms: 0
      })
    } finally {
      setChecking(false)
    }
  }

  const status = (): { tone: 'ok' | 'warn' | 'error'; text: string } | null => {
    if (!result) return null
    if (!result.ok) return { tone: 'error', text: t('update.failed', { error: result.message }) }
    if (!result.latest) return { tone: 'warn', text: t('update.noFeed') }
    if (result.latest === result.version) return { tone: 'ok', text: t('update.upToDate') }
    return { tone: 'ok', text: t('update.available', { version: result.latest }) }
  }

  const state = status()

  return (
    <>
      <Panel icon="download" title={t('settings.nav.update')} desc={t('update.channelHint')}>
        <Row label={t('update.current')}>
          <div className="sp-inline">
            <b className="sp-version">v{info?.version ?? '—'}</b>
            <button className="btn sm" onClick={() => void check()} disabled={checking}>
              <Icon name="download" size={12} /> {checking ? t('update.checking') : t('update.check')}
            </button>
          </div>
        </Row>

        <Row label={t('update.channel')} hint={t('update.channelHint')}>
          <Segmented
            value={draft.updateChannel}
            onChange={(next) => patch({ updateChannel: next }, true)}
            options={[
              { value: 'stable', label: t('update.stable') },
              { value: 'beta', label: t('update.beta') }
            ]}
          />
        </Row>

        <Row label={t('update.feed')} hint={t('update.feedHint')} stack>
          <TextInput
            value={draft.updateFeedUrl}
            onChange={(next) => patch({ updateFeedUrl: next })}
            placeholder="https://example.com/easelab/latest.json"
            mono
            wide
          />
        </Row>

        <div className="sp-kv">
          <span>Electron</span>
          <b>{info?.electron ?? '—'}</b>
        </div>
        <div className="sp-kv">
          <span>Chromium</span>
          <b>{info?.chrome ?? '—'}</b>
        </div>
        <div className="sp-kv">
          <span>Node</span>
          <b>{info?.node ?? '—'}</b>
        </div>
        <div className="sp-kv">
          <span>{tx('平台')}</span>
          <b>{info?.platform ?? '—'}</b>
        </div>
      </Panel>

      {state ? (
        <Note tone={state.tone}>
          {state.text}
          {result?.url ? (
            <button className="sp-link" onClick={() => onOpenExternal(result.url as string)}>{tx('打开下载页')}</button>
          ) : null}
        </Note>
      ) : null}

      <Note>{tx('这个版本是本地打包：更新检查只比对版本号，不会自动覆盖安装。需要新版本时重新运行安装包即可， 报告与设置都在数据目录里，不会被覆盖。')}</Note>
    </>
  )
}
