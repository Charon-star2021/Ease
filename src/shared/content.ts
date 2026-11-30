/**
 * 正文内容的轻量标记解析。
 *
 * 支持的语法（刻意保持极小，避免引入 Markdown 全量解析器）：
 *   $行内公式$ / \(公式\)        -> 行内公式（不跨行）
 *   $$块级公式$$ / \[公式\]      -> 块级公式（可跨行，\begin{align} 等环境也认）
 *   `行内代码`                     -> 等宽小底纹
 *   **加粗**                       -> 加粗
 *   ![说明](图片地址)              -> 图片，地址可以是 lab-asset://<reportId>/<fileName>
 *   ``` 围栏                        -> 代码块（见 splitContentBlocks）
 *   其余文本                        -> 原样保留，换行由样式负责（white-space: pre-wrap）
 *
 * 主进程（导出）与渲染进程（实时预览）共用同一份解析结果，保证「看到什么就导出什么」。
 */

export type ContentToken =
  | { type: 'text'; value: string }
  | { type: 'inlineMath'; value: string }
  | { type: 'blockMath'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; value: string }
  | { type: 'sub'; base: string; value: string }
  | { type: 'sup'; base: string; value: string }
  | { type: 'image'; url: string; alt: string }

/**
 * 把模型爱用的几种公式写法统一成 `$` / `$$`。
 *
 * DeepSeek、GPT 默认输出 `\(...\)`、`\[...\]`，还有 `\begin{align}` 环境；
 * 只认 `$` 的话这些会在正文里原样露出反斜杠，看着就是一堆乱码。
 * 归一化放在解析入口，预览、导出、摘要三处自动一致。
 */
export function normalizeMathMarkup(raw: string): string {
  if (!raw || (!raw.includes('\\(') && !raw.includes('\\[') && !raw.includes('\\begin'))) {
    return raw ?? ''
  }

  let text = raw

  // 带对齐的块级环境：align / aligned / eqnarray 里的 & 与 \ 要靠 aligned 才排得开
  text = text.replace(
    /\\begin\{(align\*?|aligned|eqnarray\*?|split)\}([\s\S]+?)\\end\{\1\}/g,
    (_all, _env, body: string) => `$$\\begin{aligned}${body}\\end{aligned}$$`
  )
  // 其余块级环境直接当公式
  text = text.replace(
    /\\begin\{(equation\*?|gather\*?|multline\*?|displaymath|math)\}([\s\S]+?)\\end\{\1\}/g,
    (_all, _env, body: string) => `$$${body}$$`
  )
  // \[ ... \] → $$ ... $$
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_all, body: string) => `$$${body}$$`)
  // \( ... \) → $ ... $
  text = text.replace(/\\\(([\s\S]+?)\\\)/g, (_all, body: string) => `$${body}$`)
  // 公式外裸写的 \text{mm} / \unit{mm} / \mathrm{T} 只取花括号里的内容
  text = text.replace(/\\(?:text|mathrm|textrm|operatorname|unit)\{([^{}]*)\}/g, '$1')
  return text
}

/**
 * 图片语法 `![alt](url)`，容忍括号内侧多余空格（手敲时常见）。
 * 顺序有讲究：块级公式 > 行内公式 > 行内代码 > 加粗 > 图片，长的先匹配。
 */
const TOKEN_RE =
  /(\$\$[\s\S]+?\$\$)|(\$[^$\n]+?\$)|(`[^`\n]+?`)|(\*\*[^*\n]+?\*\*)|(!\[[^\]]*\]\(\s*[^)\s]+\s*\))|((?<![A-Za-z0-9])[A-Za-zΑ-Ωα-ω]{1,3}_(?:\{[^{}\n]{1,8}\}|[A-Za-z0-9]{1,4})(?![A-Za-z0-9]))|((?<![A-Za-z0-9])[A-Za-zΑ-Ωα-ω]{1,3}\^(?:\{[^{}\n]{1,8}\}|[A-Za-z0-9+\-]{1,4})(?![A-Za-z0-9]))/g
const IMAGE_RE = /^!\[([^\]]*)\]\(\s*([^)\s]+)\s*\)$/
/** 裸下标：J_c / U_0 / J_{th}（模型没写成 $J_{c}$ 时的兜底） */
const SUB_RE = /^[A-Za-zΑ-Ωα-ω]{1,3}_(\{[^{}\n]{1,8}\}|[A-Za-z0-9]{1,4})$/

export function parseContent(raw: string): ContentToken[] {
  const source = normalizeMathMarkup(raw ?? '')
  const tokens: ContentToken[] = []
  let cursor = 0
  TOKEN_RE.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = TOKEN_RE.exec(source)) !== null) {
    if (match.index > cursor) {
      tokens.push({ type: 'text', value: source.slice(cursor, match.index) })
    }

    const [full, block, inline, code, strong, image, sub, sup] = match
    if (block) {
      tokens.push({ type: 'blockMath', value: block.slice(2, -2).trim() })
    } else if (inline) {
      tokens.push({ type: 'inlineMath', value: inline.slice(1, -1).trim() })
    } else if (code) {
      tokens.push({ type: 'code', value: code.slice(1, -1) })
    } else if (strong) {
      tokens.push({ type: 'strong', value: strong.slice(2, -2) })
    } else if (image) {
      const parsed = IMAGE_RE.exec(image)
      if (parsed) {
        tokens.push({ type: 'image', alt: parsed[1], url: parsed[2] })
      } else {
        tokens.push({ type: 'text', value: full })
      }
    } else if (sup) {
      const cut = sup.indexOf('^')
      tokens.push({
        type: 'sup',
        base: sup.slice(0, cut),
        value: sup.slice(cut + 1).replace(/^\{|\}$/g, '')
      })
    } else if (sub) {
      const parsed = SUB_RE.exec(sub)
      if (parsed) {
        const cut = sub.indexOf('_')
        tokens.push({
          type: 'sub',
          base: sub.slice(0, cut),
          value: sub.slice(cut + 1).replace(/^\{|\}$/g, '')
        })
      } else {
        tokens.push({ type: 'text', value: full })
      }
    }

    cursor = match.index + full.length
  }

  if (cursor < source.length) {
    tokens.push({ type: 'text', value: source.slice(cursor) })
  }
  return tokens
}

/** 是否包含需要渲染的富内容（公式或图片） */
export function hasRichContent(raw: string): boolean {
  return parseContent(raw).some((token) => token.type !== 'text')
}

const LIST_MARKER = /^(?:\d+[.、)）]|[-*•·]|\(\d+\)|（\d+）)/

/** 列表行（1. / - / （1））不做首行缩进，其余段落首行缩进两字 */
export function isListLine(line: string): boolean {
  return LIST_MARKER.test(line.trim())
}

/**
 * 按行切分正文，块级公式 $$...$$ 内部即使跨行也不会被拆开。
 * 导出与预览都按行排版：列表行顶格、普通段落首行缩进，接近中文报告排版习惯。
 */
export function splitContentLines(raw: string): string[] {
  const source = normalizeMathMarkup(raw ?? '')
  if (!source) return []

  const lines = source.split(/\r?\n/)
  const result: string[] = []
  let buffer = ''
  let inBlock = false

  for (const line of lines) {
    const marks = (line.match(/\$\$/g) ?? []).length
    if (inBlock) {
      buffer += `\n${line}`
      if (marks % 2 === 1) {
        inBlock = false
        result.push(buffer)
        buffer = ''
      }
      continue
    }
    if (marks % 2 === 1) {
      inBlock = true
      buffer = line
      continue
    }
    result.push(line)
  }

  if (buffer) result.push(buffer)
  return result
}

/** 正文块：普通行、一段代码（```lang ... ```），或一张 markdown 表格 */
export type ContentBlock =
  | { type: 'line'; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'table'; head: string[]; rows: string[][] }

const FENCE_LINE = /^```([\w+#.-]*)\s*$/

/**
 * 按块切正文：代码围栏要当成整块，否则每行都会加首行缩进、反引号还会露出来。
 * 没闭合的围栏（流式输出到一半）按代码块收尾，正好能边生成边看。
 */
/** 一行 markdown 表格：`| a | b |`（首尾竖线可省） */
function tableCells(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return null
  const cells = trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim())
  return cells.length >= 2 ? cells : null
}

/** `|---|:--:|` 这种分隔行，用来确认上一行是表头 */
function isTableDivider(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.includes('|') && /^[\s|:-]+$/.test(trimmed) && trimmed.includes('-')
}

/**
 * 按块切正文：代码围栏与表格都要当成整块。
 * 代码块不拆行，否则每行都会加首行缩进、反引号还会露出来；
 * 表格不拆行，否则 `| a | b |` 与 `|---|---|` 会原样显示成一堆竖线（看着像乱码）。
 */
export function splitContentBlocks(raw: string): ContentBlock[] {
  const blocks: ContentBlock[] = []
  let code: string[] | null = null
  let lang = ''
  const lines = splitContentLines(raw)

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const trimmed = line.trim()

    if (code === null) {
      const fence = FENCE_LINE.exec(trimmed)
      if (fence) {
        code = []
        lang = fence[1] ?? ''
        continue
      }

      // 表格：表头行 + 分隔行 + 若干数据行
      const head = tableCells(trimmed)
      if (head && index + 1 < lines.length && isTableDivider(lines[index + 1])) {
        const rows: string[][] = []
        let cursor = index + 2
        while (cursor < lines.length) {
          const cells = tableCells(lines[cursor])
          if (!cells) break
          rows.push(cells)
          cursor += 1
        }
        blocks.push({ type: 'table', head, rows })
        index = cursor - 1
        continue
      }

      blocks.push({ type: 'line', text: line })
      continue
    }

    if (trimmed.startsWith('```')) {
      blocks.push({ type: 'code', lang, code: code.join('\n') })
      code = null
      lang = ''
      continue
    }
    code.push(line)
  }

  if (code !== null) blocks.push({ type: 'code', lang, code: code.join('\n').replace(/\n+$/, '') })
  return blocks
}

/** 纯文本版本：去掉公式标记与图片，用于列表摘要、字数统计 */
export function toPlainText(raw: string): string {
  return parseContent(raw)
    .map((token) => {
      if (token.type === 'text') return token.value
      if (token.type === 'code' || token.type === 'strong') return token.value
      if (token.type === 'sub') return `${token.base}_${token.value}`
      if (token.type === 'sup') return `${token.base}^${token.value}`
      if (token.type === 'image') return `[图片${token.alt ? `：${token.alt}` : ''}]`
      return ''
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export interface AssetRef {
  reportId: string
  fileName: string
}

/** 从 lab-asset://<reportId>/<fileName> 解析出归属信息；非本协议返回 null */
export function parseAssetUrl(url: string): AssetRef | null {
  const prefix = 'lab-asset://'
  if (!url.startsWith(prefix)) return null
  const rest = url.slice(prefix.length)
  const slash = rest.indexOf('/')
  if (slash <= 0) return null
  const reportId = rest.slice(0, slash)
  const fileName = decodeURIComponent(rest.slice(slash + 1))
  if (!reportId || !fileName) return null
  return { reportId, fileName }
}

export function buildAssetUrl(reportId: string, fileName: string): string {
  return `lab-asset://${reportId}/${encodeURIComponent(fileName)}`
}

/** 复制报告时把正文里的附件引用指向新报告，避免副本图片全部失效 */
export function retargetAssetUrls(content: string, fromReportId: string, toReportId: string): string {
  if (!content) return content
  return content.split(`lab-asset://${fromReportId}/`).join(`lab-asset://${toReportId}/`)
}
