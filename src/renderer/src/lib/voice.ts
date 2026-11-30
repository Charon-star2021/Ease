/**
 * 录音。
 *
 * 只做「按下说话 → 松开拿到一段音频」这一件事，识别交给主进程
 * （`window.api.ai.transcribe`），因为 Key 不能进渲染进程。
 *
 * 格式优先 webm/opus（Chromium 稳定支持），拿不到就退回默认格式，
 * 文件扩展名由服务商按 mime 猜，主进程会做映射。
 */

import { tx } from './text'

export interface Recorder {
  /** 结束录音并拿到音频；调用后 recorder 失效 */
  stop(): Promise<Blob>
  /** 放弃这段录音 */
  cancel(): void
  mime: string
}

export function canRecord(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined'
  )
}

const CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']

function pickMime(): string {
  for (const type of CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type
    } catch {
      /* 个别环境 isTypeSupported 会抛，忽略继续试 */
    }
  }
  return ''
}

export async function startRecorder(): Promise<Recorder> {
  if (!canRecord()) throw new Error(tx('当前环境不支持录音'))

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true }
  })
  const mime = pickMime()
  const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
  const chunks: BlobPart[] = []

  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }
  recorder.start()

  const close = (): void => {
    for (const track of stream.getTracks()) track.stop()
  }

  return {
    mime: recorder.mimeType || mime || 'audio/webm',
    cancel: () => {
      try {
        if (recorder.state !== 'inactive') recorder.stop()
      } catch {
        /* 已经停了 */
      }
      close()
    },
    stop: () =>
      new Promise<Blob>((resolve, reject) => {
        const finish = (): void => {
          close()
          const blob = new Blob(chunks, { type: recorder.mimeType || mime || 'audio/webm' })
          if (blob.size === 0) reject(new Error(tx('没有录到声音')))
          else resolve(blob)
        }
        if (recorder.state === 'inactive') {
          finish()
          return
        }
        recorder.onstop = finish
        try {
          recorder.stop()
        } catch (error) {
          close()
          reject(error instanceof Error ? error : new Error(tx('录音结束失败')))
        }
      })
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error(tx('读取录音失败')))
    reader.readAsDataURL(blob)
  })
}
