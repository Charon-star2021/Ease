import type { JSX, SVGProps } from 'react'

export type IconName =
  | 'plus'
  | 'search'
  | 'doc'
  | 'template'
  | 'settings'
  | 'back'
  | 'download'
  | 'trash'
  | 'copy'
  | 'check'
  | 'close'
  | 'folder'
  | 'save'
  | 'book'
  | 'info'
  | 'grid'
  | 'image'
  | 'eye'
  | 'tool'
  | 'clock'
  | 'mic'
  | 'camera'
  | 'upload'
  | 'pin'
  | 'calc'
  | 'flow'
  | 'chart'
  | 'globe'
  | 'edit'
  | 'ruler'
  | 'alert'
  | 'play'
  | 'stop'
  | 'chat'
  | 'send'
  | 'spark'
  | 'more'
  | 'lock'
  | 'expand'
  | 'shrink'
  | 'popout'
  | 'refresh'
  | 'undo'
  | 'redo'
  | 'shield'

const PATHS: Record<IconName, JSX.Element> = {
  plus: <path d="M8 3.2v9.6M3.2 8h9.6" />,
  search: (
    <>
      <circle cx="7.2" cy="7.2" r="4.3" />
      <path d="m10.6 10.6 3 3" />
    </>
  ),
  doc: (
    <>
      <path d="M4 2.4h4.8L12 5.6v8H4z" />
      <path d="M8.6 2.4v3.4h3.3M5.9 8.6h4.2M5.9 10.8h4.2" />
    </>
  ),
  template: (
    <>
      <rect x="2.4" y="2.4" width="11.2" height="11.2" rx="2" />
      <path d="M2.4 6.2h11.2M6.4 6.2v7.4" />
    </>
  ),
  settings: (
    <>
      <path d="M2.6 5h10.8M2.6 11h10.8" />
      <circle cx="6" cy="5" r="1.7" />
      <circle cx="10.4" cy="11" r="1.7" />
    </>
  ),
  back: <path d="M9.8 3.4 5.2 8l4.6 4.6" />,
  download: (
    <>
      <path d="M8 2.6v7.2M5.2 7.2 8 10l2.8-2.8" />
      <path d="M3 12.4h10" />
    </>
  ),
  trash: (
    <>
      <path d="M3.4 4.6h9.2M6.4 4.6V3.2h3.2v1.4" />
      <path d="M4.6 4.6 5.2 13h5.6l.6-8.4" />
    </>
  ),
  copy: (
    <>
      <rect x="5.2" y="5.2" width="7.4" height="7.4" rx="1.6" />
      <path d="M10.8 5.2V4.4a1.6 1.6 0 0 0-1.6-1.6H4.8a1.6 1.6 0 0 0-1.6 1.6v4.4a1.6 1.6 0 0 0 1.6 1.6h.4" />
    </>
  ),
  check: <path d="m3.4 8.4 3 3 6.2-6.8" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  folder: (
    <>
      <path d="M2.4 4.6a1.4 1.4 0 0 1 1.4-1.4h2.4l1.4 1.6h4.6a1.4 1.4 0 0 1 1.4 1.4v5.2a1.4 1.4 0 0 1-1.4 1.4H3.8a1.4 1.4 0 0 1-1.4-1.4z" />
    </>
  ),
  save: (
    <>
      <path d="M3.4 2.8h7l2.2 2.2v8.2H3.4z" />
      <path d="M5.8 2.8v3.6h4.4M5.8 13.2v-3.4h4.4v3.4" />
    </>
  ),
  book: (
    <>
      <path d="M8 4.2C6.8 3.3 5 3 2.8 3.2v9c2.2-.2 4 .1 5.2 1 1.2-.9 3-1.2 5.2-1v-9c-2.2-.2-4 .1-5.2 1z" />
      <path d="M8 4.2v9" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 7.1v4M8 5.1v.1" />
    </>
  ),
  grid: (
    <>
      <rect x="2.6" y="2.6" width="4.6" height="4.6" rx="1.2" />
      <rect x="8.8" y="2.6" width="4.6" height="4.6" rx="1.2" />
      <rect x="2.6" y="8.8" width="4.6" height="4.6" rx="1.2" />
      <rect x="8.8" y="8.8" width="4.6" height="4.6" rx="1.2" />
    </>
  ),
  tool: (
    <g transform="scale(0.667)">
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
    </g>
  ),
  image: (
    <>
      <rect x="2.4" y="3.2" width="11.2" height="9.6" rx="1.6" />
      <circle cx="6" cy="6.4" r="1.1" />
      <path d="m3.6 11.4 3-3 2.2 2.2 1.7-1.6 2 2" />
    </>
  ),
  eye: (
    <>
      <path d="M1.8 8s2.3-4 6.2-4 6.2 4 6.2 4-2.3 4-6.2 4S1.8 8 1.8 8z" />
      <circle cx="8" cy="8" r="1.7" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 4.6V8l2.4 1.6" />
    </>
  ),
  mic: (
    <>
      <rect x="6" y="2.2" width="4" height="7" rx="2" />
      <path d="M3.9 7.4a4.1 4.1 0 0 0 8.2 0M8 11.5v2.3" />
    </>
  ),
  camera: (
    <>
      <path d="M2.2 5.4h2.1l1-1.6h5.4l1 1.6h2.1v7.2H2.2z" />
      <circle cx="8" cy="8.8" r="2.2" />
    </>
  ),
  upload: (
    <>
      <path d="M8 10.4V2.8M5.2 5.6 8 2.8l2.8 2.8" />
      <path d="M2.8 10.2v2.6h10.4v-2.6" />
    </>
  ),
  pin: (
    <>
      <path d="M5 2.6h6v3.1l1.4 2.1H3.6L5 5.7z" />
      <path d="M8 7.8v5.6" />
    </>
  ),
  calc: (
    <>
      <rect x="3" y="2.2" width="10" height="11.6" rx="1.8" />
      <path d="M5.4 5.2h5.2M5.6 8.4h1.2M8.2 8.4h1.2M5.6 10.9h1.2M8.2 10.9h1.2" />
    </>
  ),
  flow: (
    <>
      <rect x="1.8" y="2.2" width="5" height="3" rx="1" />
      <rect x="9.2" y="2.2" width="5" height="3" rx="1" />
      <path d="M4.3 5.2v2.2h7.4V5.2" />
      <path d="M8 7.4v3.1" />
      <path d="m6.4 9.1 1.6 1.7 1.6-1.7" />
      <rect x="5.5" y="10.9" width="5" height="3" rx="1" />
    </>
  ),
  globe: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M2.5 8h11" />
      <path d="M8 2.4c1.7 1.7 2.6 3.6 2.6 5.6S9.7 11.9 8 13.6C6.3 11.9 5.4 10 5.4 8s.9-3.9 2.6-5.6z" />
    </>
  ),
  edit: (
    <>
      <path d="M9.7 3.1 12.9 6.3 6.5 12.7l-3.7.7.7-3.7z" />
      <path d="m8.4 4.4 3.2 3.2" />
    </>
  ),
  chart: (
    <>
      <path d="M2.8 2.4v10.8h10.4" />
      <path d="M4.8 10.4 7.2 7.2l2.4 1.9 3.1-4" />
      <circle cx="4.8" cy="10.4" r="0.95" />
      <circle cx="7.2" cy="7.2" r="0.95" />
      <circle cx="9.6" cy="9.1" r="0.95" />
      <circle cx="12.7" cy="5.1" r="0.95" />
    </>
  ),
  ruler: (
    <>
      <rect x="1.8" y="5.4" width="12.4" height="5.2" rx="1" transform="rotate(-12 8 8)" />
      <path d="M4.4 6.1v1.6M6.5 5.6v2.2M8.6 5.2v1.6M10.7 4.7v2.2M12.8 4.3v1.6" />
    </>
  ),
  alert: (
    <>
      <path d="M8 2.2 14.2 13H1.8z" />
      <path d="M8 6.2v3.4M8 11.3v.1" />
    </>
  ),
  play: <path d="M5.2 3.4 12 8l-6.8 4.6z" />,
  stop: <rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.2" />,
  chat: (
    <>
      <path d="M2.4 3.6a1.4 1.4 0 0 1 1.4-1.4h8.4a1.4 1.4 0 0 1 1.4 1.4v5.6a1.4 1.4 0 0 1-1.4 1.4H6.6L3.4 13.4V10.6a1.2 1.2 0 0 1-1-.4z" />
      <path d="M5.6 5.6h4.8M5.6 8h3.2" />
    </>
  ),
  send: <path d="M2.4 8 13.6 2.6 11 13.4 8 9.6z" />,
  spark: (
    <>
      <path d="M8 1.8 9.5 6l4.2 1.5L9.5 9 8 13.2 6.5 9 2.3 7.5 6.5 6z" />
      <path d="M12.4 11.2 13 13l1.8.6-1.8.6-.6 1.8" />
    </>
  ),
  more: (
    <>
      <circle cx="3.4" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="12.6" cy="8" r="0.9" fill="currentColor" stroke="none" />
    </>
  ),
  /** 锁：密钥遮蔽时用 */
  lock: (
    <>
      <rect x="3.2" y="7" width="9.6" height="6.4" rx="1.4" />
      <path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0V7" />
    </>
  ),
  /** 放大到全屏：四角向外 */
  expand: (
    <>
      <path d="M6.2 2.4H2.4v3.8M9.8 2.4h3.8v3.8M13.6 9.8v3.8H9.8M2.4 9.8v3.8h3.8" />
    </>
  ),
  /** 还原：四角向内 */
  shrink: (
    <>
      <path d="M2.4 6.2h3.8V2.4M13.6 6.2H9.8V2.4M9.8 13.6v-3.8h3.8M2.4 9.8h3.8v3.8" />
    </>
  ),
  /** 拎出去：方框 + 外跳箭头 */
  popout: (
    <>
      <path d="M8.6 2.4h5v5" />
      <path d="M13.4 2.6 7.4 8.6" />
      <path d="M12 9.9v2.7a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h2.9" />
    </>
  ),
  refresh: (
    <>
      <path d="M13.2 8a5.2 5.2 0 1 1-1.7-3.9" />
      <path d="M13.6 2.9v3.4h-3.4" />
    </>
  ),
  undo: (
    <>
      <path d="M3.1 6.3h6.3a3.5 3.5 0 0 1 0 7H6.2" />
      <path d="M5.6 3.3 2.7 6.3l2.9 3" />
    </>
  ),
  redo: (
    <>
      <path d="M12.9 6.3H6.6a3.5 3.5 0 0 0 0 7h3.2" />
      <path d="M10.4 3.3l2.9 3-2.9 3" />
    </>
  ),
  shield: (
    <>
      <path d="M8 2.3 3.4 4v4.1c0 2.6 1.8 4.5 4.6 5.6 2.8-1.1 4.6-3 4.6-5.6V4z" />
      <path d="m5.9 8 1.6 1.7 2.8-3" />
    </>
  )
}

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
  size?: number
}

export function Icon({ name, size = 16, ...rest }: IconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.45}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {PATHS[name]}
    </svg>
  )
}
