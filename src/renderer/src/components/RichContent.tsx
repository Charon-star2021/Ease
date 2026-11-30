import { useMemo } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { isListLine, parseContent, splitContentBlocks } from '@shared/content'
import type { ContentToken } from '@shared/content'
import { cx } from '../lib/format'

/**
 * 正文渲染：把 $公式$ / $$公式$$ / 代码块 / ![](图片) 渲染成可视结果。
 * 与导出（主进程）共用同一份解析与分行规则，保证预览与 PDF 排版一致。
 *
 * 模型输出的 `\(...\)`、`\[...\]`、`\begin{align}` 在解析入口就归一化成 `$`/`$$`
 * （见 shared/content.ts 的 normalizeMathMarkup），所以这里只认一种写法。
 */

function mathHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: false
    })
  } catch {
    return tex.replace(/[<>&"]/g, '')
  }
}

function renderToken(token: ContentToken, key: string) {
  if (token.type === 'text') return <span key={key}>{token.value}</span>
  if (token.type === 'inlineMath') {
    return (
      <span
        key={key}
        className="rich-math"
        dangerouslySetInnerHTML={{ __html: mathHtml(token.value, false) }}
      />
    )
  }
  if (token.type === 'blockMath') {
    return (
      <span
        key={key}
        className="rich-math"
        dangerouslySetInnerHTML={{ __html: mathHtml(token.value, false) }}
      />
    )
  }
  if (token.type === 'code') {
    return (
      <code key={key} className="rich-inline-code">
        {token.value}
      </code>
    )
  }
  if (token.type === 'strong') return <strong key={key}>{token.value}</strong>
  if (token.type === 'sup') {
    return (
      <span key={key}>
        {token.base}
        <sup className="rich-sup">{token.value}</sup>
      </span>
    )
  }
  if (token.type === 'sub') {
    return (
      <span key={key}>
        {token.base}
        <sub className="rich-sub">{token.value}</sub>
      </span>
    )
  }
  return <img key={key} className="rich-img" src={token.url} alt={token.alt} loading="lazy" />
}

/** `## 小标题` 这类 markdown 标题：去掉井号、整行加粗，别把 # 露给用户 */
const HEADING_RE = /^(#{1,6})\s+(.*)$/

function Line({ line }: { line: string }) {
  const trimmed = line.trim()
  if (!trimmed) return <div className="rich-gap" />

  if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
    return (
      <div
        className="rich-math-block"
        dangerouslySetInnerHTML={{ __html: mathHtml(trimmed.slice(2, -2).trim(), true) }}
      />
    )
  }

  const heading = HEADING_RE.exec(trimmed)
  if (heading) {
    return (
      <p className={cx('rich-line flush rich-heading', heading[1].length <= 2 && 'major')}>
        {parseContent(heading[2]).map((token, index) => renderToken(token, `${token.type}-${index}`))}
      </p>
    )
  }

  return (
    <p className={isListLine(trimmed) ? 'rich-line flush' : 'rich-line indent'}>
      {parseContent(trimmed).map((token, index) => renderToken(token, `${token.type}-${index}`))}
    </p>
  )
}

/** 表格单元格也走同一套解析，`**粗**`、`$公式$`、单位下标都能用 */
function Cell({ text }: { text: string }) {
  return (
    <>
      {parseContent(text).map((token, index) => renderToken(token, `${token.type}-${index}`))}
    </>
  )
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="rich-table-wrap">
      <table className="rich-table">
        <thead>
          <tr>
            {head.map((cell, index) => (
              <th key={index}>
                <Cell text={cell} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {head.map((_, cellIndex) => (
                <td key={cellIndex}>
                  <Cell text={row[cellIndex] ?? ''} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

interface Props {
  content: string
  className?: string
}

export function RichContent({ content, className }: Props) {
  const blocks = useMemo(() => splitContentBlocks(content), [content])

  return (
    <div className={cx('rich', className)}>
      {blocks.map((block, index) => {
        if (block.type === 'code') {
          return (
            <pre key={index} className="rich-code" data-lang={block.lang || undefined}>
              <code>{block.code}</code>
            </pre>
          )
        }
        if (block.type === 'table') {
          return <Table key={index} head={block.head} rows={block.rows} />
        }
        return <Line key={index} line={block.text} />
      })}
    </div>
  )
}
