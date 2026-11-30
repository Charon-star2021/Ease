import { useEffect, useState } from 'react'

/**
 * 跟随界面主题。
 *
 * App 把主题写在 documentElement 的 data-theme 上（而不是给每个组件传 context），
 * 所以需要生成 SVG 的工具（流程图、数据作图）直接观察这个属性即可，
 * 这样导出的图片配色与预览、界面三处始终一致。
 */
export function useIsDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setDark(document.documentElement.dataset.theme === 'dark')
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  return dark
}
