/**
 * 工作台助手的「本地指令引擎」。
 *
 * 现在的职责：在没有 AI 的情况下，也能把用户真正会说的话落成动作——
 * 新建报告、打开报告、打开某个基础工具、直接算数、看工作台概览。
 *
 * 设计上刻意把它做成**纯函数**：输入一句话 + 当前工作台上下文，输出
 * `AssistantReply`（文本 + 动作按钮 + 追问建议）。之后接 AI 时：
 *   - 若走云端模型，把 `interpretCommand` 换成「先问模型、拿不到结构化结果
 *     再回退到本地引擎」，界面与 chats/ 里的消息格式完全不用动；
 *   - 若模型要调工具，`ChatAction` 就是现成的工具调用意图描述。
 *
 * 解析策略：先归一化（去标点空格、转小写），再按「意图强度」从强到弱匹配，
 * 避免「打开报告」被「打开工具」抢走。宁可答不上来，也不瞎猜——
 * 猜错让用户点到一个错误的页面，比说「没听懂」更烦。
 */

import { TOOLS, type ToolMeta } from './tools'
import { ASSISTANT_NAME } from './constants'
import { formatNumber, tryEvaluate } from './mathEval'
import type { ChatAction } from './types'

/** 工作台上下文：指令解析只看这些数据，不直接碰 IPC */
export interface AssistantContext {
  reports: Array<{ id: string; title: string }>
  templates: Array<{ id: string; name: string }>
  datasets?: Array<{ id: string; name: string }>
}

/** 一条助手回复。界面渲染它，不需要知道内容从哪来 */
export interface AssistantReply {
  text: string
  actions?: ChatAction[]
  suggestions?: string[]
  /**
   * 强意图指令（「打开 MATLAB」「新建报告」）：
   * 界面可直接执行，不必等用户再点一次按钮。
   */
  autoRun?: boolean
  tone?: 'normal' | 'error'
}

/** 斜杠菜单里的指令条目 */
export interface AssistantCommand {
  command: string
  label: string
  hint: string
  sample: string
}

export const ASSISTANT_COMMANDS: AssistantCommand[] = [
  {
    command: '/new',
    label: '新建报告',
    hint: '可带模板关键词，如「/new 示波器」',
    sample: '/new 实验报告'
  },
  { command: '/open', label: '打开报告', hint: '按标题关键词找', sample: '/open 迈克尔逊' },
  { command: '/tool', label: '打开工具', hint: '进入基础工具里的某个工具', sample: '/tool MATLAB' },
  { command: '/calc', label: '直接计算', hint: '四则运算、函数、常数', sample: '/calc 3.6*2.5+1' },
  { command: '/stat', label: '工作台概览', hint: '报告 / 模板 / 数据表数量', sample: '/stat' },
  { command: '/help', label: '指令说明', hint: '列出全部本地指令', sample: '/help' }
]

/** 空态文案：明确告诉用户现在是本地引擎，AI 还没接 */
export const ASSISTANT_INTRO =
  `我是${ASSISTANT_NAME}。当前运行的是**本地指令引擎**——还没接 AI，但常用的跳转和计算已经能直接做。`

/* ------------------------------------------------------------------ */
/* 归一化                                                              */
/* ------------------------------------------------------------------ */

const PUNCT = /[\s，。！？、；：""''（）()《》〈〉【】!?,.;:'"`~]/g

/** 归一化：去标点与空白、转小写。用于意图匹配，不用于表达式求值 */
function normalize(text: string): string {
  return text.toLowerCase().replace(PUNCT, '')
}

/* ------------------------------------------------------------------ */
/* 各分支回复                                                          */
/* ------------------------------------------------------------------ */

function helpReply(): AssistantReply {
  return {
    text: [
      '现在能听懂这些（也可以直接点下面的按钮）：',
      '',
      '**新建报告** —— 「新建一份实验报告」「用示波器模板新建报告」',
      '**打开报告** —— 「打开迈克尔逊实验」「继续写上次的报告」',
      '**打开工具** —— 「打开 MATLAB」「去做有效数字修约」「异常数据检测」',
      '**直接计算** —— 「算一下 3.6*2.5」「/calc sqrt(2)*10」',
      '**工作台概览** —— 「有多少份报告」',
      '',
      '语义理解（比如「帮我把这组数据画成图并写进报告」）要等 AI 接入之后。'
    ].join('\n'),
    suggestions: ['新建实验报告', '打开 MATLAB', '工作台概览']
  }
}

function greetingReply(context: AssistantContext): AssistantReply {
  const count = context.reports.length
  const tail = count > 0 ? `现在有 ${count} 份报告在手，要从哪份继续？` : '还没有报告，可以从新建一份开始。'
  return {
    text: `${ASSISTANT_INTRO}\n\n${tail}`,
    suggestions: count > 0 ? ['打开最近修改的报告', '新建实验报告'] : ['新建实验报告', '打开 MATLAB']
  }
}

function statsReply(context: AssistantContext): AssistantReply {
  const lines = [
    `**报告** ${context.reports.length} 份 · **模板** ${context.templates.length} 套 · **基础工具** ${TOOLS.length} 个`,
    context.datasets && context.datasets.length > 0 ? `**数据记录库** ${context.datasets.length} 张表` : ''
  ].filter(Boolean)

  if (context.reports.length > 0) {
    lines.push('', '最近的在手边：')
    for (const report of context.reports.slice(0, 3)) lines.push(`· ${report.title}`)
  }

  return {
    text: lines.join('\n'),
    actions: [{ kind: 'navigate', view: 'reports' }],
    suggestions: context.reports.length > 0 ? ['打开最近修改的报告', '新建实验报告'] : ['新建实验报告']
  }
}

function calcReply(expression: string): AssistantReply | null {
  const trimmed = expression.trim()
  if (!trimmed) return null

  const outcome = tryEvaluate(trimmed, { angleMode: 'rad' })
  if (!outcome.ok) {
    return {
      text: `这个式子我没算出来：${outcome.error || '写法不认识'}`,
      tone: 'error',
      suggestions: ['/calc 3.6*2.5', '打开科学计算器']
    }
  }

  return {
    text: `= **${formatNumber(outcome.value)}**`,
    actions: [{ kind: 'open-tool', toolId: 'calculator', name: '科学计算器' }]
  }
}

/** 判断是不是「在要求计算」。返回表达式，不像计算则返回 null */
function pickExpression(raw: string, text: string): string | null {
  if (text.startsWith('/calc')) return raw.replace(/^\/?\s*calc/i, '').trim()

  const explicit = raw.match(/^(?:帮我|请|麻烦)?\s*(?:计算|算一下|算算|求|解)\s*(.+)$/)
  if (explicit) return explicit[1].trim()

  // 纯算式：只含数字与运算符，且至少一个运算符，避免把「2026」当计算
  if (/^[\d\s+\-*/^%().,×÷πeE]+$/.test(raw) && /[+\-*/^%×÷]/.test(raw)) return raw.trim()
  return null
}

function newReportReply(raw: string, context: AssistantContext): AssistantReply {
  // 去掉动词、量词与「模板/报告」等词，剩下的才是模板关键词。
  // 例：「用示波器模板新建报告」->「示波器」；「新建一份实验报告」->「」
  const keyword = raw
    .replace(
      /(实验报告|报告|实验|模板|新建|创建|新开|生成|来一份|写一份|做一个|一份|一个|用|按|套|的|吧|吗|呢)/g,
      ''
    )
    .trim()

  const matched = keyword
    ? context.templates.find((template) => template.name.includes(keyword) || keyword.includes(template.name))
    : null

  if (matched) {
    return {
      text: `好的，用「${matched.name}」建一份新报告，创建后直接进编辑器。`,
      actions: [{ kind: 'new-report', templateId: matched.id, templateName: matched.name }],
      autoRun: true
    }
  }

  if (keyword) {
    // 说了关键词但没对上模板：别硬套默认模板，让用户确认
    return {
      text: `没有叫「${keyword}」的模板。下面是现有的 ${context.templates.length} 套，点一个就建：`,
      actions: context.templates.slice(0, 6).map((template) => ({
        kind: 'new-report' as const,
        templateId: template.id,
        templateName: template.name
      })),
      suggestions: ['打开模板库']
    }
  }

  const actions = context.templates.slice(0, 6).map((template) => ({
    kind: 'new-report' as const,
    templateId: template.id,
    templateName: template.name
  }))

  return {
    text:
      actions.length > 0
        ? '选一套模板作为报告结构（创建后还能增删段落与数据表）：'
        : '模板库是空的。去模板库建一套，或直接新建空白报告。',
    actions:
      actions.length > 0
        ? actions
        : [{ kind: 'new-report', templateName: '空白报告' }],
    suggestions: ['打开模板库']
  }
}

/** 从「打开 xx 报告」里抠出标题关键词（开头动词可能叠着来：「继续写」「去看」） */
function reportKeyword(raw: string): string {
  let rest = raw.trim()
  const verb = /^(?:\/open|打开|继续写|继续|接着写|接着|编辑|找一下|找|搜索|查看|看一下|看|写)/i
  let guard = 0
  while (verb.test(rest) && guard < 5) {
    rest = rest.replace(verb, '')
    guard += 1
  }
  return rest.replace(/(实验报告|报告|实验|的|一下|上次|最近)/g, '').trim()
}

/**
 * 找出标题命中的报告。
 * 没有关键词时返回最近几份（「打开报告」等于让用户从最近的里挑）。
 */
function findReportHits(
  raw: string,
  context: AssistantContext
): { keyword: string; hits: AssistantContext['reports'] } {
  const keyword = reportKeyword(raw)
  const hits = keyword
    ? context.reports.filter((report) => report.title.toLowerCase().includes(keyword.toLowerCase()))
    : context.reports.slice(0, 4)
  return { keyword, hits }
}

function openReportReply(raw: string, context: AssistantContext): AssistantReply {
  const { keyword, hits } = findReportHits(raw, context)

  if (hits.length === 1) {
    return {
      text: `打开「${hits[0].title}」。`,
      actions: [{ kind: 'open-report', reportId: hits[0].id, title: hits[0].title }],
      autoRun: true
    }
  }

  if (hits.length > 1) {
    return {
      text: keyword ? `找到 ${hits.length} 份相关报告：` : '手上这几份，点一个打开：',
      actions: hits.slice(0, 5).map((report) => ({
        kind: 'open-report' as const,
        reportId: report.id,
        title: report.title
      })),
      suggestions: ['工作台概览']
    }
  }

  return {
    text:
      context.reports.length === 0
        ? '还没有报告。要现在建一份吗？'
        : `没找到标题含「${keyword}」的报告。要不要先从最近的几份里挑？`,
    actions:
      context.reports.length === 0
        ? [{ kind: 'new-report', templateName: '空白报告' }]
        : context.reports.slice(0, 4).map((report) => ({
            kind: 'open-report' as const,
            reportId: report.id,
            title: report.title
          })),
    suggestions: context.reports.length === 0 ? ['新建实验报告'] : []
  }
}

/** 泛词：单独命中说明不了用户想开哪个工具（「数据」几乎每个工具都沾边） */
const GENERIC_WORDS = new Set(['数据', '实验', '报告', '工具', '计算', '分析', '记录', '处理', '查看'])

/** 工具匹配：名称命中优先于关键词命中，长词优先于短词 */
function matchTool(raw: string): ToolMeta | null {
  const text = normalize(raw)
  let best: ToolMeta | null = null
  let bestScore = 0

  for (const tool of TOOLS) {
    const candidates: Array<[string, number]> = [[tool.name, 8]]
    for (const keyword of tool.keywords ?? []) candidates.push([keyword, 0])

    for (const [word, bonus] of candidates) {
      const key = normalize(word)
      if (key.length < 2 || !text.includes(key)) continue
      if (GENERIC_WORDS.has(key)) continue
      const score = key.length * 2 + bonus
      if (score > bestScore) {
        bestScore = score
        best = tool
      }
    }
  }
  return best
}

function openToolReply(raw: string, tool: ToolMeta): AssistantReply {
  return {
    text: `打开「${tool.name}」——${tool.description}。`,
    actions: [{ kind: 'open-tool', toolId: tool.id, name: tool.name }],
    autoRun: true,
    suggestions: ['工作台概览']
  }
}

function settingsReply(): AssistantReply {
  return {
    text: '设置里能改主题（浅色 / 深色）、自动保存、导出默认项，以及查看数据目录。',
    actions: [{ kind: 'navigate', view: 'settings' }],
    autoRun: true
  }
}

function fallbackReply(input: string): AssistantReply {
  const short = input.length > 24 ? `${input.slice(0, 24)}…` : input
  return {
    text: [
      `「${short}」这句我还接不住——本地指令引擎只认固定说法，语义理解要等 AI 接入。`,
      '',
      '现在可以让我：新建报告、打开报告、打开基础工具、直接算数、看工作台概览。',
      '输入 `/` 能看到全部指令。'
    ].join('\n'),
    suggestions: ['/help', '打开 MATLAB', '异常数据检测']
  }
}

/* ------------------------------------------------------------------ */
/* 主入口                                                              */
/* ------------------------------------------------------------------ */

export function interpretCommand(input: string, context: AssistantContext): AssistantReply {
  const raw = input.trim()
  if (!raw) return { text: '说点什么吧，比如「新建实验报告」。' }

  const text = normalize(raw)

  // 1. 帮助 / 问候：最高优先级，否则「你好」会被工具关键词抢走
  if (/^(\/help|help|帮助|指令|命令|能做什么|可以做什么|会做什么|怎么用|使用说明)/.test(text)) {
    return helpReply()
  }
  if (/^(你好|您好|hi|hello|嗨|在吗|hey|早上好|晚上好)/.test(text)) {
    return greetingReply(context)
  }

  // 2. 计算
  const expression = pickExpression(raw, text)
  if (expression) {
    const calculated = calcReply(expression)
    if (calculated) return calculated
  }

  // 3. 概览
  if (/^(\/stat|统计|概览|概况|汇总|工作台|多少份|多少个|有几)/.test(text)) {
    return statsReply(context)
  }

  // 4. 新建报告（动词 + 报告，缺一不可，避免「新建项目」误判）
  if (/(新建|创建|新开|生成|来一份|写一份|做一个)/.test(text) && /(报告|实验)/.test(text)) {
    return newReportReply(raw, context)
  }

  // 5. 打开报告：先说「打开/继续/编辑/找」，能对上标题就直接开；
  //    对不上再让工具分支接手——「打开绘图与数据拟合」是工具，不是报告
  if (/(\/open|打开|继续|接着|编辑|找|搜索|查看)/.test(text)) {
    if (findReportHits(raw, context).hits.length > 0 || /(报告|实验)/.test(text)) {
      return openReportReply(raw, context)
    }
  }

  // 6. 设置
  if (/(\/settings|设置|偏好|主题|深色|浅色|暗色)/.test(text)) {
    return settingsReply()
  }

  // 7. 工具：有动词就找；没有动词但正好是工具名也认
  const wantsOpen =
    /(打开|进入|去|切到|切换到|启动|用一下|用下|做一下|跑一下|检测|检查|校检|审查|分析|查询|查一下|看看)/.test(
      text
    )
  const tool = matchTool(raw)
  if (tool && (wantsOpen || normalize(raw) === normalize(tool.name))) {
    return openToolReply(raw, tool)
  }

  // 8. 只有「数据表」相关但没动词，给个指向
  if (/(数据表|数据集|记录库)/.test(text)) {
    const datasets = context.datasets ?? []
    return {
      text:
        datasets.length > 0
          ? `数据记录库里有 ${datasets.length} 张表：${datasets.map((item) => item.name).join('、')}。`
          : '数据记录库里还没有表，可以从实验数据粘贴或导入 CSV。',
      actions: [{ kind: 'open-tool', toolId: 'data-pool', name: '数据记录库' }],
      suggestions: ['打开数据记录库']
    }
  }

  return fallbackReply(raw)
}
