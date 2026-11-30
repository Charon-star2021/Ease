/**
 * 实验流程规划（基础工具 · flow-planner）的共享逻辑层。
 *
 * 三块内容：
 *   1. 数据结构：FlowPlan / FlowStage / FlowStep，扁平两层，够表达「阶段内的步骤」；
 *   2. 草稿生成：不依赖 AI 的规则拆分（按标题关键词与编号断行），
 *      将来接 AI 时只要产出同样的 FlowPlan，界面与导出无需改动；
 *   3. 流程图 SVG：纯字符串拼装，渲染进程用于预览、也直接作为导出文件。
 *
 * 这里不碰 node / electron / DOM，主进程将来做 AI 请求时可以直接复用。
 */
import { t } from './i18nPhrases'
import { newId } from './dataPool'

export interface FlowStep {
  id: string
  text: string
}

export interface FlowStage {
  id: string
  /** 阶段名，如「器材准备」「数据记录」 */
  name: string
  steps: FlowStep[]
}

export interface FlowPlan {
  title: string
  /** 实验目的 / 原理，显示在流程图标题下方 */
  aim: string
  stages: FlowStage[]
  updatedAt: string
}

export function createStage(name = '新阶段', steps: string[] = []): FlowStage {
  return {
    id: newId('stage'),
    name,
    steps: steps.map((text) => ({ id: newId('step'), text }))
  }
}

export function createStep(text = ''): FlowStep {
  return { id: newId('step'), text }
}

export function emptyPlan(title = ''): FlowPlan {
  return { title, aim: '', stages: [], updatedAt: new Date().toISOString() }
}

export function countSteps(plan: FlowPlan): number {
  return plan.stages.reduce((total, stage) => total + stage.steps.length, 0)
}

export function flowSummary(plan: FlowPlan): string {
  return t('{v1} 个阶段 · {v2} 个步骤', { v1: plan.stages.length, v2: countSteps(plan) })
}

/* ------------------------------ 规则拆分草稿 ------------------------------ */

interface StageRule {
  pattern: RegExp
  name: string
}

/**
 * 关键词 -> 阶段名。顺序有意义：先匹配更具体的词。
 * 例如「数据处理」必须落到数据处理，而不是被「数据」抢到数据记录。
 */
const STAGE_RULES: StageRule[] = [
  { pattern: /目的|原理|背景|任务|要求/, name: '实验目的与原理' },
  { pattern: /器材|仪器|装置|试剂|材料|用具/, name: '器材准备' },
  { pattern: /步骤|过程|方法|操作|流程|内容/, name: '操作步骤' },
  { pattern: /误差|不确定度/, name: '误差分析' },
  { pattern: /处理|计算|作图|绘图|拟合|分析/, name: '数据处理' },
  { pattern: /数据|记录|测量|读数|观测|表格/, name: '数据记录' },
  { pattern: /结论|讨论|总结|反思|思考/, name: '结论与讨论' }
]

/** 小标题关键词 */
const HEADING_KEYWORDS =
  '目的|原理|背景|任务|要求|器材|仪器|装置|试剂|材料|用具|步骤|过程|方法|操作|流程|内容|数据|记录|测量|读数|观测|处理|计算|作图|绘图|拟合|分析|误差|结论|讨论|总结|反思|思考'

/**
 * 整行必须是「关键词 + 少量中文」才算小标题。
 * 这样「计算 A 类不确定度」这种以关键词开头的正文不会被误判成标题。
 */
const HEADING_EXACT = new RegExp(`^(实验)?(${HEADING_KEYWORDS})(与|和|及)?[\\u4e00-\\u9fa5]{0,8}$`)

/** 去掉列表符号、编号，保留正文 */
function cleanLine(line: string): string {
  return line
    .replace(/^\s*[-*·•—]\s*/, '')
    .replace(/^\s*[（(]\s*\d+\s*[)）]\s*/, '')
    .replace(/^\s*\d+\s*[)）.、]\s*/, '')
    .replace(/^\s*[一二三四五六七八九十]+\s*[、.]\s*/, '')
    .replace(/^\s*第[一二三四五六七八九十\d]+[步章节部分]\s*[：:、.]?\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 判断一行是不是阶段小标题。
 * 只有「整行就是一个小标题」才算，避免把正文句子误判成标题。
 */
function detectStage(line: string): string | null {
  const key = line.replace(/[:：]\s*$/, '').trim()
  if (!key || key.length > 16) return null
  if (/[，,。！？!?；;]/.test(key)) return null
  if (!HEADING_EXACT.test(key)) return null
  const rule = STAGE_RULES.find((item) => item.pattern.test(key))
  return rule ? rule.name : key
}

/** 一行里可能挤了好几步（用分号隔开），拆开更符合流程图粒度 */
function splitStepLine(line: string): string[] {
  const cleaned = line.replace(/[。！!]\s*$/, '').trim()
  if (!cleaned) return []
  if (cleaned.length <= 16) return [cleaned]
  const pieces = cleaned
    .split(/[；;]/)
    .map((piece) => piece.replace(/[。！!]\s*$/, '').trim())
    .filter((piece) => piece.length >= 4)
  return pieces.length > 1 ? pieces : [cleaned]
}

function guessTitle(lines: string[]): string {
  const first = lines.find((line) => !detectStage(line))
  if (!first) return ''
  if (first.length > 24) return ''
  if (/[。！？!?]/.test(first)) return ''
  return first
}

/**
 * 把粘贴进来的实验内容/要求拆成流程草稿。
 * 纯规则，不是 AI：按关键词切阶段、按编号/分号切步骤。
 */
export function draftPlanFromText(
  text: string,
  options: { title?: string; aim?: string; maxSteps?: number } = {}
): FlowPlan {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(cleanLine)
    .filter((line) => line.length > 0)

  const maxSteps = options.maxSteps ?? 60
  const stages: FlowStage[] = []
  let current: FlowStage | null = null
  let total = 0

  const explicitTitle = options.title?.trim() ?? ''
  const derivedTitle = guessTitle(lines)
  // 被当成标题的那一行不再重复记成步骤；用户自己另起标题时保留原文首行
  const titleIndex =
    derivedTitle && (!explicitTitle || explicitTitle === derivedTitle)
      ? lines.indexOf(derivedTitle)
      : -1

  lines.forEach((line, index) => {
    if (index === titleIndex) return

    const stageName = detectStage(line)
    if (stageName) {
      const existing = stages.find((stage) => stage.name === stageName)
      if (existing) {
        current = existing
      } else {
        current = createStage(stageName)
        stages.push(current)
      }
      return
    }

    for (const piece of splitStepLine(line)) {
      if (total >= maxSteps) break
      if (!current) {
        current = createStage('操作步骤')
        stages.push(current)
      }
      current.steps.push(createStep(piece))
      total += 1
    }
  })

  return {
    title: explicitTitle || derivedTitle || t('未命名实验'),
    aim: options.aim?.trim() || '',
    stages,
    updatedAt: new Date().toISOString()
  }
}

/* -------------------------------- 大纲文本 -------------------------------- */

const CN_ORDER = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

/** Markdown 大纲：粘进报告或微信都能直接看 */
export function outlineText(plan: FlowPlan): string {
  const lines: string[] = [`# ${plan.title.trim() || t('实验流程')}`, '']
  if (plan.aim.trim()) {
    lines.push(`**实验目的**：${plan.aim.trim()}`, '')
  }
  plan.stages.forEach((stage, index) => {
    lines.push(`${CN_ORDER[index] ?? String(index + 1)}、${stage.name.trim() || t('未命名阶段')}`)
    if (stage.steps.length === 0) {
      lines.push(t('（未填写步骤）'))
    } else {
      stage.steps.forEach((step, stepIndex) => {
        lines.push(`${stepIndex + 1}. ${step.text.trim() || t('（未填写）')}`)
      })
    }
    lines.push('')
  })
  return `${lines.join('\n').trimEnd()}\n`
}

/* ------------------------------- 流程图 SVG ------------------------------- */

export interface FlowPalette {
  /** 画布底色（导出时必须是实色，避免贴到深色文档里发灰） */
  canvas: string
  /** 节点底色 */
  surface: string
  border: string
  title: string
  text: string
  sub: string
  accent: string
  arrow: string
}

/** 预览用：跟随界面主题；导出用：固定浅色，保证在 Word / 浏览器里都能看 */
export const FLOW_PALETTES: Record<'light' | 'dark', FlowPalette> = {
  light: {
    canvas: '#ffffff',
    surface: '#ffffff',
    border: '#d9dce2',
    title: '#1f2329',
    text: '#1f2329',
    sub: '#86909c',
    accent: '#3370ff',
    arrow: '#9aa0aa'
  },
  dark: {
    canvas: '#1f2026',
    surface: '#26272e',
    border: '#3a3c45',
    title: '#f2f3f5',
    text: '#e6e8ec',
    sub: '#9aa0aa',
    accent: '#4a7dff',
    arrow: '#767c88'
  }
}

const SVG_WIDTH = 560
const BOX_WIDTH = 470
const BOX_X = (SVG_WIDTH - BOX_WIDTH) / 2
const HEAD_HEIGHT = 44
const STEP_FONT = 15
const STEP_LINE = 23
const STEP_GAP = 6
const NODE_GAP = 26
const NUM_X = BOX_X + 18
const TEXT_X = BOX_X + 46
const TEXT_WIDTH = BOX_WIDTH - 68
const FONT_STACK = "'PingFang SC','Microsoft YaHei',system-ui,-apple-system,sans-serif"

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 单个字符的估算宽度：CJK 按 1em，拉丁按 0.56em */
function charWidth(char: string, fontSize: number): number {
  const code = char.codePointAt(0) ?? 0
  const wide =
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef)
  return wide ? fontSize : fontSize * 0.56
}

/** 按估算宽度折行；SVG 里没有自动换行，只能自己算 */
export function wrapText(text: string, maxWidth: number, fontSize: number): string[] {
  const out: string[] = []
  for (const paragraph of text.split('\n')) {
    const source = paragraph.trim()
    if (!source) continue
    let line = ''
    let width = 0
    for (const char of source) {
      const w = charWidth(char, fontSize)
      if (line && width + w > maxWidth) {
        out.push(line.trimEnd())
        line = ''
        width = 0
        if (char === ' ') continue
      }
      line += char
      width += w
    }
    if (line.trim()) out.push(line.trimEnd())
  }
  return out.length > 0 ? out : ['']
}

interface StageLayout {
  stage: FlowStage
  index: number
  y: number
  height: number
  steps: Array<{ number: string; lines: string[] }>
}

/**
 * 生成流程图 SVG 字符串。
 * 版式：标题 ->（实验目的）-> 纵向串联的阶段块，块内是带编号的步骤。
 */
export function buildFlowSvg(plan: FlowPlan, palette: FlowPalette): string {
  const parts: string[] = []
  let y = 34

  const title = plan.title.trim() || t('实验流程')
  parts.push(
    `<text x="${SVG_WIDTH / 2}" y="${y}" text-anchor="middle" font-size="20" font-weight="600" fill="${palette.title}">${escapeXml(title)}</text>`
  )
  y += 8

  if (plan.aim.trim()) {
    const aimLines = wrapText(plan.aim, BOX_WIDTH - 24, 13.5)
    aimLines.forEach((line) => {
      y += 20
      parts.push(
        `<text x="${SVG_WIDTH / 2}" y="${y}" text-anchor="middle" font-size="13.5" fill="${palette.sub}">${escapeXml(line)}</text>`
      )
    })
  }
  y += 20

  // 先算高度，再画：步骤折行数决定块高
  let stepNumber = 0
  const layouts: StageLayout[] = plan.stages.map((stage, index) => {
    const steps = stage.steps.map((step) => {
      stepNumber += 1
      return { number: `${stepNumber}.`, lines: wrapText(step.text, TEXT_WIDTH, STEP_FONT) }
    })
    const bodyHeight = steps.reduce((total, step) => total + step.lines.length * STEP_LINE + STEP_GAP, 0)
    const height = HEAD_HEIGHT + Math.max(bodyHeight, 26) + 10
    return { stage, index, y: 0, height, steps }
  })

  let cursor = y
  layouts.forEach((layout, index) => {
    layout.y = cursor
    cursor += layout.height
    if (index < layouts.length - 1) cursor += NODE_GAP
  })

  const totalHeight = Math.max(cursor + 26, 120)

  for (const layout of layouts) {
    const { stage, index, y: top, height, steps } = layout

    parts.push(
      `<rect x="${BOX_X}" y="${top}" width="${BOX_WIDTH}" height="${height}" rx="10" fill="${palette.surface}" stroke="${palette.border}"/>`
    )
    parts.push(
      `<circle cx="${BOX_X + 26}" cy="${top + 21}" r="11" fill="${palette.accent}"/>`
    )
    parts.push(
      `<text x="${BOX_X + 26}" y="${top + 25}" text-anchor="middle" font-size="12" font-weight="600" fill="#ffffff">${index + 1}</text>`
    )
    parts.push(
      `<text x="${BOX_X + 46}" y="${top + 26}" font-size="15.5" font-weight="600" fill="${palette.title}">${escapeXml(stage.name || '未命名阶段')}</text>`
    )
    parts.push(
      `<line x1="${BOX_X + 16}" y1="${top + HEAD_HEIGHT}" x2="${BOX_X + BOX_WIDTH - 16}" y2="${top + HEAD_HEIGHT}" stroke="${palette.border}" stroke-dasharray="4 4"/>`
    )

    if (steps.length === 0) {
      parts.push(
        `<text x="${BOX_X + 20}" y="${top + HEAD_HEIGHT + 21}" font-size="13" fill="${palette.sub}">${t('（未填写步骤）')}</text>`
      )
    } else {
      let stepTop = top + HEAD_HEIGHT + 4
      for (const step of steps) {
        parts.push(
          `<text x="${NUM_X}" y="${stepTop + 15}" font-size="13" fill="${palette.sub}">${escapeXml(step.number)}</text>`
        )
        step.lines.forEach((line, lineIndex) => {
          parts.push(
            `<text x="${TEXT_X}" y="${stepTop + 15 + lineIndex * STEP_LINE}" font-size="${STEP_FONT}" fill="${palette.text}">${escapeXml(line)}</text>`
          )
        })
        stepTop += step.lines.length * STEP_LINE + STEP_GAP
      }
    }

    // 与下一块相连的箭头
    if (index < layouts.length - 1) {
      const centerX = SVG_WIDTH / 2
      const arrowTop = top + height
      parts.push(
        `<line x1="${centerX}" y1="${arrowTop}" x2="${centerX}" y2="${arrowTop + NODE_GAP - 9}" stroke="${palette.arrow}" stroke-width="1.4"/>`
      )
      parts.push(
        `<path d="M${centerX - 4.5},${arrowTop + NODE_GAP - 11} L${centerX},${arrowTop + NODE_GAP - 3} L${centerX + 4.5},${arrowTop + NODE_GAP - 11}" fill="none" stroke="${palette.arrow}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`
      )
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${totalHeight}" viewBox="0 0 ${SVG_WIDTH} ${totalHeight}" font-family="${FONT_STACK}">
<rect x="0" y="0" width="${SVG_WIDTH}" height="${totalHeight}" fill="${palette.canvas}"/>
${parts.join('\n')}
</svg>`
}
