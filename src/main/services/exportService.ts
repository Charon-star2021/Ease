import { app, BrowserWindow, dialog } from 'electron'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import katex from 'katex'
import { isListLine, parseAssetUrl, parseContent, splitContentBlocks } from '@shared/content'
import { APP_NAME } from '@shared/constants'
import type {
  DataTable,
  ExportFormat,
  ExportOutcome,
  ExportPayload,
  Report,
  ReportSection
} from '@shared/types'
import { getReport } from './reportService'
import { getSettings } from './settingsService'
import { readAttachmentDataUrl, resolveAttachmentPath } from './attachmentService'
import { getTempDir } from '../store/paths'

/**
 * 导出服务：HTML / Markdown 由主进程直出模板，PDF 走隐藏窗口 printToPDF。
 * 三者共用同一份 HTML 版式，保证「打印稿」与「PDF」外观一致。
 *
 * 富内容策略：
 * - 公式用 KaTeX 的 MathML 输出，不依赖任何字体文件，导出的单文件 HTML 可直接分发；
 * - 图片在 HTML/PDF 中内联为 data URL（自包含），在 Markdown 中复制到 <报告名>_assets/ 并使用相对路径。
 */

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

function ordinal(index: number): string {
  return CN_NUM[index] ?? String(index + 1)
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 公式渲染：MathML 输出不依赖字体文件，导出的 HTML 单文件可直接分发 */
function mathHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      output: 'mathml',
      throwOnError: false,
      strict: false
    })
  } catch {
    return `<code>${escapeHtml(tex)}</code>`
  }
}

/** 单行内容 -> HTML */
function renderLine(line: string): string {
  return parseContent(line)
    .map((token) => {
      if (token.type === 'text') return escapeHtml(token.value)
      if (token.type === 'inlineMath') {
        return `<span class="math-inline">${mathHtml(token.value, false)}</span>`
      }
      if (token.type === 'blockMath') {
        return `<span class="math-block-inline">${mathHtml(token.value, true)}</span>`
      }
      if (token.type === 'code') return `<code class="inline-code">${escapeHtml(token.value)}</code>`
      if (token.type === 'strong') return `<strong>${escapeHtml(token.value)}</strong>`
      if (token.type === 'sub') {
        return `${escapeHtml(token.base)}<sub>${escapeHtml(token.value)}</sub>`
      }
      if (token.type === 'sup') {
        return `${escapeHtml(token.base)}<sup>${escapeHtml(token.value)}</sup>`
      }
      const ref = parseAssetUrl(token.url)
      const dataUrl = ref ? readAttachmentDataUrl(ref.reportId, ref.fileName) : null
      if (!dataUrl) {
        return `<span class="img-missing">［图片缺失${token.alt ? `：${escapeHtml(token.alt)}` : ''}］</span>`
      }
      return `<img class="doc-img" src="${dataUrl}" alt="${escapeHtml(token.alt)}"/>`
    })
    .join('')
}

/**
 * 正文 -> HTML 段落序列；图片就地内联为 data URL，保证 HTML / PDF 自包含。
 * 按行排版：列表行顶格，普通段落首行缩进两字。
 */
function renderRichHtml(raw: string): string {
  return splitContentBlocks(raw)
    .map((block) => {
      // 代码块整块输出，别按行拆——拆了每行都会加首行缩进，反引号也会露出来
      if (block.type === 'code') {
        return `<pre class="code-block"><code>${escapeHtml(block.code)}</code></pre>`
      }

      // markdown 表格整块输出；单元格仍走 renderLine，公式与单位下标都保得住
      if (block.type === 'table') {
        const head = block.head.map((cell) => `<th>${renderLine(cell)}</th>`).join('')
        const body = block.rows
          .map(
            (row) =>
              `<tr>${block.head
                .map((_, index) => `<td>${renderLine(row[index] ?? '')}</td>`)
                .join('')}</tr>`
          )
          .join('')
        return `<table class="doc-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
      }

      const trimmed = block.text.trim()
      if (!trimmed) return '<div class="ln-gap"></div>'

      // 整行就是一个块级公式
      if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
        return `<div class="math-block">${mathHtml(trimmed.slice(2, -2).trim(), true)}</div>`
      }

      // markdown 标题：去掉井号、加粗整行
      const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed)
      if (heading) {
        return `<p class="ln flush heading">${renderLine(heading[2])}</p>`
      }

      const className = isListLine(trimmed) ? 'ln flush' : 'ln indent'
      return `<p class="${className}">${renderLine(trimmed)}</p>`
    })
    .join('')
}

/** 正文 token -> Markdown，图片路径由调用方决定（复制到同名 _assets 目录） */
function renderMarkdownContent(
  raw: string,
  resolveImage: (url: string, alt: string) => string
): string {
  return parseContent(raw)
    .map((token) => {
      if (token.type === 'text') return token.value
      if (token.type === 'inlineMath') return `$${token.value}$`
      if (token.type === 'blockMath') return `\n$$\n${token.value}\n$$\n`
      if (token.type === 'code') return `\`${token.value}\``
      if (token.type === 'strong') return `**${token.value}**`
      if (token.type === 'sub') return `${token.base}_${token.value}`
      if (token.type === 'sup') return `${token.base}^${token.value}`
      return resolveImage(token.url, token.alt)
    })
    .join('')
}

function formatDate(iso: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
}

function metaEntries(report: Report): Array<[string, string]> {
  const { meta } = report
  return [
    ['课程名称', meta.course],
    ['实验人', meta.author],
    ['学号', meta.studentId],
    ['实验组别', meta.group],
    ['指导教师', meta.instructor],
    ['实验日期', formatDate(meta.experimentDate)]
  ].filter(([, value]) => Boolean(value && value.trim())) as Array<[string, string]>
}

function renderTable(table: DataTable): string {
  const head = table.columns
    .map((column) => `<th>${escapeHtml(column.label)}${column.unit ? ` (${escapeHtml(column.unit)})` : ''}</th>`)
    .join('')
  const body = table.rows
    .map(
      (row) =>
        `<tr>${table.columns
          .map((column) => `<td>${escapeHtml(row[column.key] ?? '')}</td>`)
          .join('')}</tr>`
    )
    .join('')

  return `<div class="table-block">
    <div class="table-name">${escapeHtml(table.name)}</div>
    <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
  </div>`
}

function renderSection(section: ReportSection, index: number): string {
  const body = section.content?.trim()
    ? `<div class="content">${renderRichHtml(section.content)}</div>`
    : '<div class="content empty">（本段暂未填写）</div>'
  return `<section>
    <h2>${ordinal(index)}、${escapeHtml(section.title)}</h2>
    ${body}
  </section>`
}

/** 生成完整、可独立打开的 HTML（内联样式，便于直接打印） */
export function buildHtml(report: Report): string {
  const settings = getSettings()
  const metas = metaEntries(report)
  const dataIndex = report.sections.findIndex((section) => section.type === 'data')

  const sectionsHtml = report.sections
    .map((section, index) => {
      const html = renderSection(section, index)
      const withTables =
        index === dataIndex && report.tables.length > 0
          ? report.tables.map(renderTable).join('')
          : ''
      return html + withTables
    })
    .join('')

  const trailingTables =
    dataIndex < 0 && report.tables.length > 0
      ? `<section><h2>数据附表</h2>${report.tables.map(renderTable).join('')}</section>`
      : ''

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(report.title)}</title>
<style>
  @page { size: A4; margin: 20mm 18mm; }
  * { box-sizing: border-box; }
  body {
    font-family: "Source Han Serif SC", "Songti SC", "SimSun", "Noto Serif CJK SC", serif;
    font-size: 11.5pt; line-height: 1.75; color: #1f2329; margin: 0;
    padding: 34px 46px 40px;
  }
  /* 打印/导出 PDF 时由 @page 控制页边距，避免双重留白 */
  @media print { body { padding: 0 } }
  .school { text-align: center; font-size: 11pt; letter-spacing: .1em; color: #4e5969; }
  h1 { text-align: center; font-size: 19pt; letter-spacing: .06em; margin: 8px 0 18px; }
  .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px 18px;
    border-top: 1.5px solid #1f2329; border-bottom: 1.5px solid #1f2329;
    padding: 10px 2px; margin-bottom: 22px; font-size: 10.5pt; }
  .meta .label { color: #646a73; margin-right: 6px; }
  .meta .value { border-bottom: 1px dotted #c9cdd4; padding-bottom: 1px; }
  h2 { font-size: 12.5pt; margin: 20px 0 8px; padding-left: 8px; border-left: 3px solid #1f2329; }
  .content { white-space: normal; }
  .content.empty { color: #a8abb2; }
  .ln { margin: 0 0 6px; text-align: justify; }
  .ln.indent { text-indent: 2em; }
  .ln.flush { text-indent: 0; }
  .ln-gap { height: 8px; }
  .ln .doc-img { margin: 6px auto; }
  .math-block { text-indent: 0; text-align: center; margin: 14px 0; }
  .math-inline { white-space: nowrap; }
  .doc-img { display: block; max-width: 76%; margin: 14px auto; text-indent: 0;
    border: 1px solid #dcdfe6; break-inside: avoid; }
  .img-missing { color: #c9302c; text-decoration: line-through; }
  .table-block { margin: 12px 0 18px; }
  .table-name { text-align: center; font-size: 10.5pt; color: #4e5969; margin-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 10pt; }
  th, td { border: 1px solid #41464e; padding: 5px 8px; text-align: center; }
  th { background: #f2f3f5; font-weight: 600; }
  .doc-table { margin: 12px 0 16px; break-inside: avoid; }
  .ln.heading { font-weight: 600; text-indent: 0; margin: 16px 0 6px; }
  .code-block { margin: 12px 0; padding: 10px 12px; background: #f7f8fa;
    border: 1px solid #dcdfe6; border-radius: 4px; text-indent: 0;
    font-family: Consolas, "Cascadia Mono", monospace; font-size: 9.5pt; line-height: 1.6;
    white-space: pre-wrap; word-break: break-word; page-break-inside: avoid; }
  .inline-code { padding: 1px 4px; background: #f2f3f5; border-radius: 3px; text-indent: 0;
    font-family: Consolas, monospace; font-size: 9.5pt; }
  .footer { margin-top: 26px; padding-top: 8px; border-top: 1px solid #e5e6eb;
    font-size: 9pt; color: #86909c; text-align: right; }
</style>
</head>
<body>
  ${settings.school ? `<div class="school">${escapeHtml(settings.school)}</div>` : ''}
  <h1>${escapeHtml(report.title)}</h1>
  ${metas.length ? `<div class="meta">${metas
    .map(([label, value]) => `<div><span class="label">${label}</span><span class="value">${escapeHtml(value)}</span></div>`)
    .join('')}</div>` : ''}
  ${sectionsHtml}
  ${trailingTables}
  <div class="footer">由「${APP_NAME}」生成 · 最后更新 ${new Date(report.updatedAt).toLocaleString('zh-CN')}</div>
</body>
</html>`
}

/**
 * Markdown 导出。
 * 图片默认按原 lab-asset 地址输出；调用方传入 resolveImage 时
 * 可把图片复制到导出目录旁并使用相对路径。
 */
export function buildMarkdown(
  report: Report,
  resolveImage?: (url: string, alt: string) => string
): string {
  const lines: string[] = [`# ${report.title}`, '']
  const metas = metaEntries(report)
  if (metas.length) {
    lines.push('| 项目 | 内容 |', '| --- | --- |')
    metas.forEach(([label, value]) => lines.push(`| ${label} | ${value} |`))
    lines.push('')
  }

  const imageResolver =
    resolveImage ?? ((url: string, alt: string) => `![${alt}](${url})`)

  report.sections.forEach((section, index) => {
    lines.push(`## ${ordinal(index)}、${section.title}`, '')
    lines.push(
      section.content?.trim()
        ? renderMarkdownContent(section.content.trim(), imageResolver)
        : '_（本段暂未填写）_',
      ''
    )

    if (section.type === 'data') {
      report.tables.forEach((table) => {
        lines.push(`**${table.name}**`, '')
        lines.push(
          `| ${table.columns.map((c) => (c.unit ? `${c.label}(${c.unit})` : c.label)).join(' | ')} |`
        )
        lines.push(`| ${table.columns.map(() => '---').join(' | ')} |`)
        table.rows.forEach((row) =>
          lines.push(`| ${table.columns.map((c) => row[c.key] ?? '').join(' | ')} |`)
        )
        lines.push('')
      })
    }
  })

  return lines.join('\n')
}

function safeFileName(input: string): string {
  const cleaned = input.replace(/[\\/:*?"<>|]/g, '_').trim()
  return cleaned || '实验报告'
}

async function renderPdf(html: string): Promise<Buffer> {
  const tempPath = join(getTempDir(), `easelab-${randomUUID()}.html`)
  await writeFile(tempPath, html, 'utf-8')

  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: { sandbox: true, javascript: true }
  })

  try {
    await win.loadFile(tempPath)
    return await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      preferCSSPageSize: true
    })
  } finally {
    win.destroy()
    await unlink(tempPath).catch(() => undefined)
  }
}

export async function exportReport(payload: ExportPayload): Promise<ExportOutcome> {
  const report = getReport(payload.id)
  if (!report) throw new Error('报告不存在或已被删除')

  const format: ExportFormat = payload.format
  const extension = format === 'markdown' ? 'md' : format
  let targetPath = payload.targetPath

  if (!targetPath) {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: '导出实验报告',
      defaultPath: join(app.getPath('documents'), `${safeFileName(report.title)}.${extension}`),
      filters: [
        format === 'pdf'
          ? { name: 'PDF 文档', extensions: ['pdf'] }
          : format === 'markdown'
            ? { name: 'Markdown', extensions: ['md'] }
            : { name: '网页', extensions: ['html'] }
      ]
    })
    if (canceled || !filePath) return { canceled: true }
    targetPath = filePath
  }

  if (format === 'pdf') {
    const buffer = await renderPdf(buildHtml(report))
    await writeFile(targetPath, buffer)
  } else if (format === 'markdown') {
    const markdown = buildMarkdown(report, createMarkdownImageResolver(targetPath))
    await writeFile(targetPath, markdown, 'utf-8')
  } else {
    await writeFile(targetPath, buildHtml(report), 'utf-8')
  }

  return { canceled: false, path: targetPath }
}

/**
 * Markdown 的图片解析器：把附件复制到导出文件同级的 `<文件名>_assets/` 目录，
 * 正文里改写为相对路径，整个文件夹拷走就能正常显示。
 */
function createMarkdownImageResolver(targetPath: string): (url: string, alt: string) => string {
  const assetDirName = `${basename(targetPath).replace(/\.[^.]+$/, '')}_assets`
  const assetDir = join(dirname(targetPath), assetDirName)
  let prepared = false

  return (url, alt) => {
    const ref = parseAssetUrl(url)
    const source = ref ? resolveAttachmentPath(ref.reportId, ref.fileName) : null
    if (!source) return `![${alt}](${url})`

    try {
      if (!prepared) {
        mkdirSync(assetDir, { recursive: true })
        prepared = true
      }
      const fileName = basename(source)
      const target = join(assetDir, fileName)
      if (!existsSync(target)) copyFileSync(source, target)
      return `![${alt}](${encodeURI(`${assetDirName}/${fileName}`)})`
    } catch (error) {
      console.error('[export] 复制图片失败:', error)
      return `![${alt}](${url})`
    }
  }
}
