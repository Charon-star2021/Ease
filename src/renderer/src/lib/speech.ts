import type { LanguageId, VoiceSettings } from '@shared/types'
import { stripForSpeech } from '@shared/ai'
import { tx } from './text'

/**
 * 朗读。
 *
 * 两条路，按「能用的优先」选：
 *   1. 云端：主进程调千问（阿里百炼）合成 mp3，音色稳定，需要单独填 Key 与音色 id；
 *   2. 系统：浏览器/系统的 SpeechSynthesis，零配置但音色看机器。
 *
 * 1.0.0 只留了云端这一条，于是「自动朗读」对没配语音 Key 的用户等于静音——
 * 开关是开的、什么也没发生，还以为是坏了。现在云端没配或临时失败都自动落到系统语音，
 * 至少「开了就能听见」。
 *
 * 统一返回 Promise：播完 / 出错 / 被 stop 都会 resolve 或 reject，
 * 界面据此把「朗读中」的按钮状态收回去，不用自己猜时长。
 */

let audio: HTMLAudioElement | null = null
/** stop() 主动打断时不该当成错误弹提示 */
let stopping = false

export function stopSpeech(): void {
  stopping = true
  if (audio) {
    audio.pause()
    audio.removeAttribute('src')
    audio = null
  }
  try {
    window.speechSynthesis?.cancel()
  } catch {
    /* 有的环境没有 speechSynthesis，忽略 */
  }
}

/** 界面用它决定麦克风按钮能不能点：录音要靠 Web Audio */
export function canSpeak(): boolean {
  return typeof window !== 'undefined' && typeof Audio !== 'undefined'
}

/** 系统语音是否可用（Chromium 在 Windows/macOS 上都有） */
export function canSpeakSystem(): boolean {
  return typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined'
}

/** 系统语音：零配置兜底，音色取决于机器装了哪些语音包 */
function speakSystem(plain: string, voice: VoiceSettings): Promise<void> {
  if (!canSpeakSystem()) {
    throw new Error(tx('这台机器没有可用的朗读引擎，去「设置 → 语音朗读」填一个 Key 再试'))
  }
  const synth = window.speechSynthesis
  synth.cancel()

  return new Promise<void>((resolve, reject) => {
    const utter = new SpeechSynthesisUtterance(plain)
    utter.rate = Math.min(2, Math.max(0.5, voice.speed || 1))
    utter.volume = Math.min(1, Math.max(0, voice.volume ?? 1))
    utter.lang = document.documentElement.lang || 'zh-CN'
    // 用户选过系统音色（settings 的 voice 字段存 URI）就用它
    if (voice.engine === 'system' && voice.voice) {
      const picked = synth.getVoices().find((item) => item.voiceURI === voice.voice)
      if (picked) utter.voice = picked
    }
    utter.onend = () => resolve()
    utter.onerror = (event) => {
      if (stopping) {
        resolve()
        return
      }
      const reason = (event as SpeechSynthesisErrorEvent).error || 'unknown'
      reject(new Error(tx('系统语音播放失败（{v1}）', { v1: reason })))
    }
    synth.speak(utter)
  })
}

/** 云端语音：千问合成 mp3，用 <audio> 播 */
async function speakCloud(plain: string, voice: VoiceSettings): Promise<void> {
  const result = await window.api.ai.voice(plain, voice)
  if (stopping) return

  const element = new Audio(result.audioUrl)
  element.volume = Math.min(1, Math.max(0, voice.volume))
  audio = element

  await new Promise<void>((resolve, reject) => {
    element.onended = () => {
      if (audio === element) audio = null
      resolve()
    }
    element.onerror = () => {
      if (audio === element) audio = null
      reject(new Error(tx('音频播放失败：合成返回的音频不完整，重试一次看看')))
    }
    element.play().catch((error: unknown) => {
      if (stopping) {
        resolve()
        return
      }
      const name = error instanceof Error ? error.name : ''
      if (name === 'NotAllowedError') reject(new Error(tx('系统拦截了播放：检查一下是否有其他程序正在占用音频')))
      else reject(new Error(tx('无法播放音频，检查一下系统音量与音频设备')))
    })
  })
}

export async function speak(text: string, voice: VoiceSettings): Promise<void> {
  stopSpeech()
  stopping = false

  const plain = stripForSpeech(text, 1200)
  if (!plain) throw new Error(tx('没有可朗读的文字'))

  const cloudReady = voice.engine === 'cloud' && Boolean(voice.apiKey.trim() && voice.voice.trim())
  if (!cloudReady) {
    await speakSystem(plain, voice)
    return
  }

  try {
    await speakCloud(plain, voice)
  } catch (error) {
    // 云端没额度 / 网络断了 / 音色 id 失效：退回系统语音，别让开关变成摆设
    if (stopping || !canSpeakSystem()) throw error
    await speakSystem(plain, voice)
  }
}

/** 与系统语言设置无关了，保留这个映射是给识别用的语言提示 */
export function langTag(language: LanguageId): string {
  if (language === 'ja-JP') return 'ja-JP'
  if (language === 'ru-RU') return 'ru-RU'
  if (language === 'en-US') return 'en-US'
  return 'zh-CN'
}
