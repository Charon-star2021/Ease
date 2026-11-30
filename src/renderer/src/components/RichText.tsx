import type { ReactNode } from 'react'
import { sciParts, scriptParts } from '@shared/formatDisplay'

/**
 * 表格/聊天里的小渲染器。
 *
 * 数据本身存的是纯文本（`s_i`、`1.31E-4`），这里只负责「显示得像个公式」：
 *   · 列名里的 `_x` / `^2` → <sub> / <sup>；
 *   · 数值的科学计数法 → 1.31×10⁻⁴（指数用真正的上标，不再出现 E-4）。
 *
 * 之所以不在数据里直接存上标字符：CSV 导出给 Excel 会变成乱码，
 * 而且上标字符没法再被解析回数字。
 */

/** 列名 / 标签：s_i → s<sub>i</sub>，T^2 → T<sup>2</sup> */
export function ScriptText({ text }: { text: string }): ReactNode {
  return (
    <>
      {scriptParts(text).map((part, index) =>
        part.script === 'sub' ? (
          <sub key={index}>{part.text}</sub>
        ) : part.script === 'sup' ? (
          <sup key={index}>{part.text}</sup>
        ) : (
          <span key={index}>{part.text}</span>
        )
      )}
    </>
  )
}

/** 数值：能用科学计数法就用，用不了原样显示 */
export function SciText({ raw }: { raw: string }): ReactNode {
  const parts = sciParts(raw)
  if (!parts) return <>{raw}</>
  const exponent = parts.exponent < 0 ? `−${Math.abs(parts.exponent)}` : String(parts.exponent)
  return (
    <>
      {parts.mantissa}×10<sup>{exponent}</sup>
    </>
  )
}

/** 一个单元格：数字走科学计数法，其它文本里的 `_x` 也照样拆下标 */
export function CellText({ raw }: { raw: string }): ReactNode {
  if (sciParts(raw)) return <SciText raw={raw} />
  return <ScriptText text={raw} />
}
