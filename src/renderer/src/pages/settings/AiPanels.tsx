import { tx } from '../../lib/text'
import { useState } from 'react'
import type { AiSettings, AiTestResult, VoiceSettings } from '@shared/types'
import {
  AI_PRESETS,
  VOICE_ASR_MODEL,
  VOICE_CONSOLE_URL,
  VOICE_MODEL,
  VOICE_SAMPLE,
  findAiPreset
} from '@shared/ai'
import { Icon } from '../../components/Icon'
import { cx } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { speak, stopSpeech } from '../../lib/speech'
import type { ToastTone } from '../../components/Toast'
import {
  Note,
  NumberInput,
  Panel,
  Row,
  Slider,
  TextArea,
  TextInput,
  Toggle
} from './Controls'
import type { PanelProps } from './BasicPanels'

interface AiPanelProps extends PanelProps {
  notify: (text: string, tone?: ToastTone) => void
  onOpenExternal: (url: string) => void
}

/* -------------------------------- 模型设置 -------------------------------- */

export function ModelPanel({ draft, patch, onOpenExternal }: AiPanelProps) {
  const t = useI18n()
  const ai = draft.ai
  const preset = findAiPreset(ai.providerId)
  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<AiTestResult | null>(null)

  const patchAi = (next: Partial<AiSettings>, immediate = false): void =>
    patch({ ai: { ...ai, ...next } }, immediate)

  const runTest = async (): Promise<void> => {
    setTesting(true)
    setResult(null)
    try {
      setResult(await window.api.ai.test(ai))
    } catch (error) {
      setResult({
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        model: ai.model,
        ms: 0
      })
    } finally {
      setTesting(false)
    }
  }

  return (
    <>
      <Panel icon="spark" title={t('settings.nav.model')} desc={t('model.note')}>
        <Row label={t('model.enable')} hint={t('model.enableHint')}>
          <Toggle value={ai.enabled} onChange={(next) => patchAi({ enabled: next }, true)} />
        </Row>

        <Row label={t('model.provider')} hint={preset.hint} stack>
          <div className="sp-providers">
            {AI_PRESETS.map((item) => (
              <button
                key={item.id}
                className={cx('sp-provider', ai.providerId === item.id && 'active')}
                title={item.hint}
                onClick={() => {
                  setResult(null)
                  patchAi(
                    {
                      providerId: item.id,
                      // 自定义保留用户已填的地址；其余切到预设默认值
                      baseUrl: item.baseUrl || ai.baseUrl,
                      model: item.models[0] ?? ai.model
                    },
                    true
                  )
                }}
              >
                <b>{item.label}</b>
                <span>{item.hint}</span>
              </button>
            ))}
          </div>
        </Row>

        <Row label={t('model.baseUrl')} hint={t('model.baseUrlHint')} stack>
          <div className="sp-inline">
            <TextInput
              value={ai.baseUrl}
              onChange={(next) => patchAi({ baseUrl: next })}
              placeholder="https://api.deepseek.com/v1"
              mono
              wide
            />
            {preset.keyUrl ? (
              <button className="btn sm" onClick={() => onOpenExternal(preset.keyUrl as string)}>
                <Icon name="globe" size={12} /> {t('model.keyUrl')}
              </button>
            ) : null}
          </div>
        </Row>

        <Row
          label={t('model.apiKey')}
          hint={preset.local ? t('model.localHint') : t('model.apiKeyHint')}
          stack
        >
          <div className="sp-inline">
            <div className="sp-key-wrap">
              <TextInput
                type={showKey ? 'text' : 'password'}
                value={ai.apiKey}
                onChange={(next) => patchAi({ apiKey: next })}
                placeholder={preset.local ? tx('（本地服务可留空）') : 'sk-…'}
                mono
                wide
              />
              <button
                className="sp-key-eye"
                onClick={() => setShowKey((value) => !value)}
                title={showKey ? tx('隐藏') : tx('显示')}
                type="button"
              >
                <Icon name={showKey ? 'eye' : 'lock'} size={13} />
              </button>
            </div>
            <span className={cx('sp-badge', ai.apiKey ? 'ok' : 'muted')}>
              {ai.apiKey ? tx('已填写') : t('model.notConfigured')}
            </span>
          </div>
        </Row>

        <Row label={t('model.model')} hint={t('model.modelHint')} stack>
          <div className="sp-inline">
            <TextInput
              value={ai.model}
              onChange={(next) => patchAi({ model: next })}
              placeholder="deepseek-flash"
              mono
              wide
            />
            {preset.models.length > 0 ? (
              <div className="sp-model-chips">
                {preset.models.map((model) => (
                  <button
                    key={model}
                    className={cx('chip', ai.model === model && 'active')}
                    onClick={() => patchAi({ model }, true)}
                  >
                    {model}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </Row>

        <Row label={t('model.temperature')} hint={t('model.temperatureHint')}>
          <Slider
            value={ai.temperature}
            min={0}
            max={1.5}
            step={0.1}
            onChange={(next) => patchAi({ temperature: next })}
            format={(value) => value.toFixed(1)}
          />
        </Row>

        <Row label={t('model.maxTokens')} hint={t('model.maxTokensHint')}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <NumberInput
              value={ai.maxTokens}
              min={0}
              max={32768}
              step={256}
              suffix={ai.maxTokens === 0 ? t('model.maxTokensUnlimited') : undefined}
              onChange={(next) => patchAi({ maxTokens: next })}
            />
            <Toggle
              value={ai.maxTokens === 0}
              onChange={(next) => patchAi({ maxTokens: next ? 0 : 4096 }, true)}
            />
            <span className="muted" style={{ fontSize: 12 }}>
              {t('model.maxTokensUnlimited')}
            </span>
          </div>
        </Row>

        <Row label={t('model.timeout')} hint={t('model.timeoutHint')}>
          <NumberInput
            value={ai.timeoutSec}
            min={10}
            max={300}
            step={5}
            suffix="s"
            onChange={(next) => patchAi({ timeoutSec: next })}
          />
        </Row>

        <Row label={t('model.streaming')} hint={t('model.streamingHint')}>
          <Toggle value={ai.streaming} onChange={(next) => patchAi({ streaming: next }, true)} />
        </Row>

        <Row label={t('model.context')} hint={t('model.contextHint')}>
          <Toggle value={ai.sendContext} onChange={(next) => patchAi({ sendContext: next }, true)} />
        </Row>

        <Row label={t('model.prompt')} hint={t('model.promptHint')} stack>
          <TextArea
            value={ai.systemPrompt}
            onChange={(next) => patchAi({ systemPrompt: next })}
            placeholder={tx('例如：回答尽量短；涉及数据时给出有效数字；不要用表格。')}
            rows={3}
          />
        </Row>

        <Row label={t('model.test')}>
          <div className="sp-inline">
            <button className="btn sm" onClick={() => void runTest()} disabled={testing}>
              <Icon name="spark" size={12} />
              {testing ? t('model.testing') : t('model.test')}
            </button>
            {result ? (
              <span className={cx('sp-badge', result.ok ? 'ok' : 'bad')}>
                {result.ok ? t('model.testOk', { ms: result.ms }) : result.message}
              </span>
            ) : null}
          </div>
        </Row>
      </Panel>

      {result ? (
        <Note tone={result.ok ? 'ok' : 'error'}>
          {result.ok
            ? tx('模型 {v1} 回了「{v2}」，通道可用。', { v1: result.model, v2: result.sample || '正常' })
            : tx('请求没有通过：{v1}', { v1: result.message })}
        </Note>
      ) : (
        <Note>{t('model.note')}</Note>
      )}
    </>
  )
}

/* -------------------------------- 语音朗读 -------------------------------- */

/**
 * 语音只用一套：千问（阿里百炼）。
 *
 * 模型、地址、协议全部写死，用户只填两样——API Key 和复刻出来的音色 ID。
 * 之前让用户填地址与模型，填错就是「语音用不了」，而错误信息又看不出所以然，
 * 所以这版把它们从界面上拿掉了。
 */
export function VoicePanel({ draft, patch, notify, onOpenExternal }: AiPanelProps) {
  const t = useI18n()
  const voice = draft.voice
  const [playing, setPlaying] = useState(false)

  const patchVoice = (next: Partial<VoiceSettings>, immediate = false): void =>
    patch({ voice: { ...voice, ...next } }, immediate)

  const keyReady = Boolean(voice.apiKey.trim())
  const voiceReady = Boolean(voice.voice.trim())

  const preview = async (): Promise<void> => {
    if (playing) {
      stopSpeech()
      setPlaying(false)
      return
    }
    setPlaying(true)
    try {
      await speak(VOICE_SAMPLE, voice)
    } catch (error) {
      notify(error instanceof Error ? error.message : tx('试听失败'), 'error')
    } finally {
      setPlaying(false)
    }
  }

  return (
    <>
      <Panel icon="mic" title={t('settings.nav.voice')} desc={t('voice.desc')}>
        <Row label={t('voice.autoRead')} hint={t('voice.autoReadHint')}>
          <Toggle value={voice.autoRead} onChange={(next) => patchVoice({ autoRead: next }, true)} />
        </Row>

        <Row label={t('voice.modelFixed')} hint={t('voice.modelFixedHint', { model: VOICE_MODEL })}>
          <span className="sp-badge ok">{VOICE_MODEL}</span>
        </Row>

        <Row label={t('voice.voice')} hint={t('voice.voiceHint')} stack>
          <TextInput
            value={voice.voice}
            onChange={(next) => patchVoice({ voice: next })}
            placeholder="qwen-audio-3.1-tts-flash-bailian-xxxxxxxx"
            mono
            wide
          />
        </Row>

        <Row label={t('voice.apiKey')} hint={t('voice.apiKeyHint')} stack>
          <div className="sp-inline">
            <TextInput
              type="password"
              value={voice.apiKey}
              onChange={(next) => patchVoice({ apiKey: next })}
              placeholder="sk-..."
              mono
              wide
            />
            <span className={cx('sp-badge', keyReady ? 'ok' : 'bad')}>
              {keyReady ? t('voice.keyFilled') : t('voice.keyEmpty')}
            </span>
          </div>
        </Row>

        <Row label={t('voice.speed')}>
          <Slider
            value={voice.speed}
            min={0.5}
            max={2}
            step={0.1}
            onChange={(next) => patchVoice({ speed: next })}
            format={(value) => `${value.toFixed(1)}×`}
          />
        </Row>

        <Row label={t('voice.volume')}>
          <Slider
            value={voice.volume}
            min={0}
            max={1}
            step={0.05}
            onChange={(next) => patchVoice({ volume: next })}
            format={(value) => `${Math.round(value * 100)}%`}
          />
        </Row>

        <Row label={t('voice.test')} hint={t('voice.note')}>
          <div className="sp-inline">
            <button
              className={cx('btn sm', playing && 'primary')}
              onClick={() => void preview()}
              disabled={!keyReady || !voiceReady}
            >
              <Icon name={playing ? 'stop' : 'play'} size={12} />
              {playing ? t('voice.stop') : t('voice.test')}
            </button>
            <button className="btn sm" onClick={() => onOpenExternal(VOICE_CONSOLE_URL)}>
              <Icon name="globe" size={12} />
              {t('voice.console')}
            </button>
          </div>
        </Row>
      </Panel>

      <Panel icon="mic" title={t('voice.asr')} desc={t('voice.asrHint')}>
        <Row label={t('voice.asrModelFixed')} hint={t('voice.asrModelFixedHint', { model: VOICE_ASR_MODEL })}>
          <span className="sp-badge ok">{VOICE_ASR_MODEL}</span>
        </Row>

        <Row label={t('voice.asrKey')} hint={t('voice.asrKeyHint')} stack>
          <div className="sp-inline">
            <TextInput
              type="password"
              value={draft.ai.asrApiKey}
              onChange={(next) => patch({ ai: { ...draft.ai, asrApiKey: next } })}
              placeholder={keyReady ? t('voice.asrKeySame') : 'sk-...'}
              mono
              wide
            />
            <span className={cx('sp-badge', draft.ai.asrApiKey.trim() || keyReady ? 'ok' : 'bad')}>
              {draft.ai.asrApiKey.trim()
                ? t('voice.keyOwn')
                : keyReady
                  ? t('voice.keyShared')
                  : t('voice.keyEmpty')}
            </span>
          </div>
        </Row>
      </Panel>

      {!keyReady ? <Note tone="warn">{t('voice.noKey')}</Note> : null}
      <Note>{t('voice.setupNote')}</Note>
    </>
  )
}
