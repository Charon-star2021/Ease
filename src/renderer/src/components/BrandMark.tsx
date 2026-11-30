import logo from '../assets/logo.png'

/**
 * 软件标识（新 logo）。
 *
 * 之前是一块渐变方块里放一个字母「e」，现在统一用图形标：紫色线条在透明底上，
 * 深浅主题都能直接用，所以不需要再给背景色或投影。
 * 四个地方共用：侧栏头部、会话空状态、悬浮工具窗、设置里的外观预览。
 */
export function BrandMark({
  size = 28,
  className
}: {
  size?: number
  className?: string
}): React.JSX.Element {
  return (
    <img
      className={className ? `brand-logo ${className}` : 'brand-logo'}
      src={logo}
      width={size}
      height={size}
      alt="EaseLab"
      draggable={false}
    />
  )
}
