import type {
  DataColumn,
  SectionType,
  Template,
  TemplateDraft,
  TemplateDraftSection,
  TemplateDraftTable
} from './types'

/**
 * 「模板草稿」：从图片 / 文件 / 对话里识别出来的报告结构。
 *
 * 和 Template 的区别：草稿没有 id、也不带正文，只有「有哪些段落、哪些表、表里有哪些列」。
 * 用户确认之后再落成 Template 存进模板库——也就是那句「是否记忆该模板」。
 */

export const SECTION_TYPES: SectionType[] = [
  'purpose',
  'principle',
  'apparatus',
  'procedure',
  'data',
  'analysis',
  'conclusion',
  'custom'
]

/**
 * 段落标题 → 类型的匹配规则，顺序即优先级。
 *
 * 为什么顺序要紧：
 *   · 「结论与讨论」里有「讨论」，必须先判结论，否则会被吃成分析段；
 *   · 「实验数据处理」里既有「数据」又有「处理」，必须先判分析，否则整段会被当成数据段；
 *   · 这里只看标题，不猜内容——真正决定内容落到哪一段的是模型给的段落编号。
 */
const TYPE_RULES: Array<{ type: SectionType; hints: string[] }> = [
  { type: 'conclusion', hints: ['结论', '小结', '总结', '心得', '体会'] },
  { type: 'purpose', hints: ['目的', '要求', '目标', '任务'] },
  { type: 'apparatus', hints: ['仪器', '器材', '用具', '设备', '装置', '试剂', '元件', '材料'] },
  { type: 'principle', hints: ['原理', '公式', '理论', '依据'] },
  {
    type: 'analysis',
    hints: ['数据处理', '处理', '计算', '分析', '误差', '不确定度', '讨论', '思考题', '结果']
  },
  { type: 'data', hints: ['数据', '记录', '原始', '表格'] },
  { type: 'procedure', hints: ['步骤', '操作', '方法', '过程', '流程'] }
]

/**
 * 从段落标题猜类型：猜不准就归到 custom，模型给的类型优先。
 *
 * 「预习内容」这类标题故意不归任何类型：它既不是仪器清单也不是原理，
 * 归成 custom 才不会把别处的内容吸过去（1.0.4 里「设备清单写进预习内容」就是这么来的）。
 */
export function guessSectionType(title: string): SectionType {
  const text = title.trim()
  if (!text) return 'custom'
  for (const rule of TYPE_RULES) {
    if (rule.hints.some((hint) => text.includes(hint))) return rule.type
  }
  return 'custom'
}

export const TEMPLATE_DRAFT_PROMPT = `你在帮用户把他手里的「实验报告」数字化。用户可能给的是一张空白模板纸，也可能是一份已经写了一半的报告——两种情况都要处理。
看图（或读文本）后，只输出一个 JSON 对象，不要解释、不要 Markdown 代码块：
{
  "name": "实验名（照抄图片上的实验名；看不清就用「未命名实验模板」）",
  "description": "一句话说明这套模板的用途（不超过 40 字）",
  "sections": [{"title": "实验目的", "type": "purpose", "content": "这一栏里已经写好的正文（照抄；空白就留空）"}, ...],
  "tables": [{"name": "数据记录表", "columns": [{"label": "摆长 s", "unit": "mm"}, {"label": "周期 T", "unit": "s"}]}]
}

规则：
1. sections 按图片上的实际顺序抄下来，用图片上的标题原文（如「二、实验原理」「五、数据处理」）；
   标题里的一二三四序号可以保留，也可以去掉，但要保持顺序。
2. type 只能取这 8 个值之一：
   purpose（目的/要求）、principle（原理/公式）、apparatus（仪器/器材/设备）、procedure（步骤/操作/方法）、
   data（原始数据/记录）、analysis（数据处理/计算/误差）、conclusion（结论/小结）、custom（其它，如「预习内容」「讨论题」）。
3. **content 是这一栏里已经存在的正文，必须一字不改地照抄**：
   - 手写体、印刷体都照抄，按阅读顺序连成一段，段落之间用 \\n 分隔；
   - 不要总结、不要改写、不要补全、不要翻译、不要纠正错别字；
   - 认不出的字用「□」占位，不要凭上下文猜；
   - 这一栏是空白的（只印了标题）就写空字符串，绝对不要自己编内容；
   - 表格里的数据不要往 content 里抄，交给 tables。
4. tables 只收图片里真实画出来的空表格：表头文字照抄，能看出的单位填进 unit，不要自己编列；
   表格里已经有手写数字的，在 columns 之外再加 "rows": [["0.50", "1.42"], ...]，一行一条、按列顺序；
5. 段落少于 3 个就按常规实验报告补齐到 6~9 段（目的、原理、仪器、步骤、数据、处理、结论）；
   补齐的段落 content 一律留空。`

/** 模型吐的 JSON 是否像个模板草稿：宁可判错也不要落一份空模板 */
export function normalizeTemplateDraft(raw: unknown): TemplateDraft | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Record<string, unknown>

  const rawSections = Array.isArray(input.sections) ? input.sections : []
  const sections: TemplateDraftSection[] = []
  for (const item of rawSections.slice(0, 24)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const title = typeof record.title === 'string' ? record.title.trim() : ''
    if (!title) continue
    const declared = typeof record.type === 'string' ? (record.type as SectionType) : null
    const type = declared && SECTION_TYPES.includes(declared) ? declared : guessSectionType(title)
    // 图上已写好的正文：照抄进报告用，留一点长度余量但不吃掉整份上下文
    const content = typeof record.content === 'string' ? record.content.trim() : ''
    sections.push({
      title: title.slice(0, 60),
      type,
      ...(content ? { content: content.slice(0, 6000) } : {})
    })
  }
  if (sections.length === 0) return null

  const rawTables = Array.isArray(input.tables) ? input.tables : []
  const tables: TemplateDraftTable[] = []
  for (const item of rawTables.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    const rawColumns = Array.isArray(record.columns) ? record.columns : []
    const columns: Array<{ label: string; unit?: string }> = []
    for (const column of rawColumns.slice(0, 16)) {
      if (typeof column === 'string') {
        if (column.trim()) columns.push({ label: column.trim().slice(0, 40) })
        continue
      }
      if (!column || typeof column !== 'object') continue
      const cell = column as Record<string, unknown>
      const label = typeof cell.label === 'string' ? cell.label.trim() : ''
      if (!label) continue
      const unit = typeof cell.unit === 'string' ? cell.unit.trim() : ''
      columns.push({ label: label.slice(0, 40), ...(unit ? { unit } : {}) })
    }
    if (!name || columns.length === 0) continue

    // 表格里已有的数字：列数对不上的行直接丢，别把数据串到别的列里
    const rows: string[][] = []
    for (const raw of Array.isArray(record.rows) ? record.rows.slice(0, 300) : []) {
      if (!Array.isArray(raw)) continue
      const cells = raw.map((cell) => (typeof cell === 'string' ? cell.trim() : String(cell ?? '')))
      if (cells.every((cell) => !cell)) continue
      while (cells.length < columns.length) cells.push('')
      if (cells.length !== columns.length) cells.length = columns.length
      rows.push(cells)
    }

    tables.push({ name: name.slice(0, 40), columns, ...(rows.length > 0 ? { rows } : {}) })
  }

  return {
    name: (typeof input.name === 'string' && input.name.trim()) || '未命名实验模板',
    description:
      (typeof input.description === 'string' && input.description.trim()) ||
      '从图片 / 文件识别出来的模板',
    sections,
    tables
  }
}

/**
 * 草稿里「图上已经写好」的东西。
 *
 * 模板本身只存结构（下次复用时不带别人的答案），这些正文只在该次生成报告时
 * 预填进去——用户拿写了一半的报告来要求补全，要的就是这个。
 */
export interface DraftPresets {
  sections: Array<{
    title: string
    content: string
    /**
     * 这一段只有题目、没有答案（卷面上就没人作答）。
     *
     * 题目要照抄，但答案必须让模型补——所以这一段仍然算「已抄录」，
     * 只是要额外提示模型「只补答案，别重复题目」。
     */
    needsAnswer?: boolean
  }>
  tables: Array<{ name: string; rows: string[][] }>
}

/**
 * 转写里的占位符不是内容。
 *
 * 读图提示词要求「空栏写（空白）、没作答写（未作答）」——那是给下游看的信号，
 * 用来判断哪里需要补写；直接抄进报告就会出现「（空白）」「（未作答）」这种字。
 * 页码（单独一个 7）、纯符号行、空行一并清掉。
 */
const PLACEHOLDER_LINE =
  /^(?:[（(【\[「]?\s*(?:空白|未作答|未答|未填写|无内容|略|待填|略去)\s*[）)】\]」]?|□+|—+|-{2,}|\d{1,3})$/

/** 夹在句子里的「（未作答）」「（空白）」也要抹掉，别把整行丢掉 */
const PLACEHOLDER_INLINE = /[（(【\[]\s*(?:空白|未作答|未答|未填写|无内容|待填)\s*[）)】\]]/g
/** 同上，但不带 /g：用于 test()，避免 lastIndex 干扰 */
const PLACEHOLDER_INLINE_TEST = /[（(【\[]\s*(?:空白|未作答|未答|未填写|无内容|待填)\s*[）)】\]]/

/** 清掉占位符与页码，返回真正属于正文的文字（可能为空） */
export function stripPlaceholders(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(PLACEHOLDER_INLINE, '').trim())
    .filter((line) => line !== '' && !PLACEHOLDER_LINE.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 表格单元格专用的清理。
 *
 * 和正文不一样：单元格里「1」「2」「3」是滴定次数，不能当页码删掉，
 * 只认「空白 / 未作答 / 空 / □ / —」这几种真正的空值写法。
 */
const PLACEHOLDER_CELL =
  /^(?:[（(【\[「]?\s*(?:空白|未作答|未答|未填写|无内容|待填|略|略去|空)\s*[）)】\]」]?|□+|—+|-{2,})$/

export function stripPlaceholderCell(value: string): string {
  const text = value.replace(PLACEHOLDER_INLINE, '').trim()
  return PLACEHOLDER_CELL.test(text) ? '' : text
}

export function draftToPresets(draft: TemplateDraft): DraftPresets {
  return {
    sections: draft.sections
      .map((section) => ({ title: section.title, content: stripPlaceholders(section.content ?? '') }))
      .filter((section) => section.content !== ''),
    tables: draft.tables
      .filter((table) => (table.rows ?? []).length > 0)
      .map((table) => ({ name: table.name, rows: table.rows ?? [] }))
  }
}

/* ---------------------- 从逐页转写里按标题抠原文 ---------------------- */

/**
 * 为什么不让模型把正文再打一遍：
 *
 * 转写是「照片 → 文字」，已经可能丢细节；再让它塞进 JSON 打第二遍，
 * 「hν − W」就会变成「h v　　W」、「10⁻¹⁹」变成「10 ¹」——公式和上下标全军覆没。
 * 所以正文与表格数据一律从转写原文里按标题/表名**本地切**，模型只负责给结构。
 */
const MARKER_LINE = /^\s*(?:表格|思考题|标题|核对|##\s*第\s*\d+\s*页)/

/** 「一、实验目的」这种是分栏标题；「1. 掌握…；」是列表项，不能当标题 */
function isHeadingLine(line: string): boolean {
  const text = line.trim()
  if (!text || text.length > 26) return false
  if (/^[一二三四五六七八九十]{1,3}\s*[、.．]/.test(text)) return true
  // 阿拉伯数字编号：短、且不像一句话（不带句读收尾）才认
  if (/^\d{1,2}\s*[、.．]/.test(text) && !/[，。；：,;:]$/.test(text)) return true
  return false
}

/** 标题比对用：去空格、去掉「一、」这类序号、全半角统一 */
function normLabel(value: string): string {
  return value
    .replace(/[\s\u3000]+/g, '')
    .replace(/^[一二三四五六七八九十]{1,3}[、.．]/, '')
    .replace(/^\d{1,2}[、.．]/, '')
    .toLowerCase()
}

/** 在逐页转写里找到某一段的正文（从标题下一行到下一个标题为止），原样返回 */
export function pickSectionBody(ocr: string, title: string): string {
  const wanted = normLabel(title)
  if (!wanted) return ''
  const lines = ocr.split(/\r?\n/)

  /*
   * 思考题/讨论题：转写里是「思考题：第 1 问……」，答案与后续问题跟在后面几行，
   * 一直到这一页结束。所以从「思考题：」开始整段收，不能只收那一行。
   */
  if (/思考题|讨论题|问答题|课后题/.test(title)) {
    const blocks: string[] = []
    for (let i = 0; i < lines.length; i += 1) {
      if (!/^\s*思考题[：:]/.test(lines[i])) continue
      const chunk: string[] = []
      for (let j = i; j < lines.length; j += 1) {
        const text = lines[j].trim()
        if (j > i && /^(正文|表格|标题)[：:]/.test(text)) break
        if (j > i && /^#{0,3}\s*(?:第\s*\d+\s*页|核对)/.test(text)) break
        chunk.push(
          text
            .replace(/^\s*思考题[：:]\s*/, '')
            .replace(/^[一二三四五六七八九十]{1,3}\s*[、.．]\s*(?:思考题|讨论题|问答题)\s*/, '')
        )
      }
      const block = chunk.join('\n').trim()
      if (block) blocks.push(block)
      i += chunk.length
    }
    if (blocks.length > 0) return blocks.join('\n\n')
  }
  const start = lines.findIndex((line) => {
    const raw = line.replace(/^[^：:]*[：:]/, '').trim()
    if (!raw || raw.length > 40) return false
    const norm = normLabel(raw)
    return norm === wanted || (norm.length >= 3 && (norm.startsWith(wanted) || wanted.startsWith(norm)))
  })
  if (start < 0) return ''

  const body: string[] = []
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) {
      if (body.length > 0) body.push('')
      continue
    }
    if (MARKER_LINE.test(trimmed)) {
      // 「表格：」后面的第 N 行属于表，不属于正文；但表后面往往还有「计算结果…」，
      // 所以这里只是跳过表格相关的行，不结束整段
      if (/^表格[：:]/.test(trimmed) || /^第\s*\d+\s*行\s*[：:]/.test(trimmed)) continue
      break
    }
    if (/^第\s*\d+\s*行\s*[：:]/.test(trimmed)) continue
    if (/^表头[：:]/.test(trimmed)) continue
    if (isHeadingLine(trimmed)) break
    // 下一页的「标题：」也意味着这一段结束了
    if (/^标题[：:]/.test(trimmed)) break
    body.push(trimmed)
  }
  return stripPlaceholders(body.join('\n'))
}

/**
 * 这一段里有没有「留着没写」的地方。
 *
 * 有的话就不能整段照抄——照抄的结果是「1. NaOH 溶液的配制：」后面什么都没有。
 * 这种段落交给模型整段补写，比把半截原文塞进去更像一份报告。
 */
export function sectionHasGaps(ocr: string, title: string): boolean {
  const lines = ocr.split(/\r?\n/)
  const wanted = normLabel(title)
  if (!wanted) return false
  const start = lines.findIndex((line) => {
    const raw = line.replace(/^[^：:]*[：:]/, '').trim()
    if (!raw || raw.length > 40) return false
    const norm = normLabel(raw)
    return norm === wanted || (norm.length >= 3 && (norm.startsWith(wanted) || wanted.startsWith(norm)))
  })
  if (start < 0) return false
  for (let i = start + 1; i < lines.length; i += 1) {
    const text = lines[i].trim()
    if (!text) continue
    if (isHeadingLine(text) || /^(标题|正文|表格|思考题)[：:]/.test(text)) break
    if (PLACEHOLDER_LINE.test(text) || PLACEHOLDER_INLINE_TEST.test(text)) return true
  }
  return false
}

/** 思考题类标题 */
const isThinkingTitle = (title: string): boolean => /思考题|讨论题|问答题|课后题/.test(title)

/** 一页的思考题：题目（已清掉占位符）+ 卷面上有没有人作答 */
export interface ThinkingBlock {
  text: string
  /** 卷面上没有答案 —— 报告里必须由模型补上 */
  needsAnswer: boolean
}

/**
 * 卷面上有没有作答。
 *
 * 三种情况都算「没答」：① 明确标着（未作答）；② 只有空括号；③ 通篇是题目
 * （有问号或（1）（2）编号）却找不到一个「答」字。
 */
function looksUnanswered(raw: string): boolean {
  if (/未作答|未答|（\s*）|\(\s*\)/.test(raw)) return true
  const hasQuestion = /[？?]|（\s*\d+\s*）|\(\s*\d+\s*\)/.test(raw)
  return hasQuestion && !/答\s*[：:]|答\s*[:：]|回答|解答/.test(raw)
}

/**
 * 逐页转写里的思考题块（每页一块，含题目与答案）。
 * 供 presetsFromDraft 按顺序分给「思考题」「思考题（续）」这些段落。
 */
export function thinkingBlocks(ocr: string): ThinkingBlock[] {
  const lines = ocr.split(/\r?\n/)
  const blocks: ThinkingBlock[] = []
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*思考题[：:]/.test(lines[i])) continue
    const chunk: string[] = []
    for (let j = i; j < lines.length; j += 1) {
      const text = lines[j].trim()
      if (j > i && /^(正文|表格|标题)[：:]/.test(text)) break
      if (j > i && /^#{0,3}\s*(?:第\s*\d+\s*页|核对)/.test(text)) break
      chunk.push(
        text
          .replace(/^\s*思考题[：:]\s*/, '')
          .replace(/^[一二三四五六七八九十]{1,3}\s*[、.．]\s*(?:思考题|讨论题|问答题)\s*/, '')
      )
    }
    const raw = chunk.join('\n').trim()
    const text = stripPlaceholders(raw)
    if (text) blocks.push({ text, needsAnswer: looksUnanswered(raw) })
    i += chunk.length
  }
  return blocks
}

/** 只要文字（测试与旧调用用） */
export function pickThinkingBlocks(ocr: string): string[] {
  return thinkingBlocks(ocr).map((block) => block.text)
}

/**
 * 表名比对用：去掉括号注释与引号，只留前 8 个字。
 * 「表 1 NaOH 溶液标定（邻苯…）」与转写里的「表 1「NaOH 溶液标定」」要能对上，
 * 所以「」（）这些括号本身不算内容。
 */
function tableKey(name: string): string {
  return normLabel(name)
    .replace(/[「」『』“”"'']/g, '')
    .replace(/[（(【\[].*$/, '')
    .slice(0, 8)
}

/** 表名比对时把行也做同样处理：去空格、去括号、去冒号，小写 */
function looseText(value: string): string {
  return value
    .replace(/[\s\u3000「」『』（）()【】\[\]《》“”"'':：]/g, '')
    .toLowerCase()
}

/** 从一段文字里抠出所有「第 N 行：a | b | c」（模型可能挤成一行，也可能一行一条） */
function rowsFromText(text: string, columnCount: number): string[][] {
  const rows: string[][] = []
  for (const segment of text.split(/[｜\n]/)) {
    const match = segment.match(/第\s*\d+\s*行\s*[：:]\s*(.*)$/)
    if (!match) continue
    const cells = match[1]
      .split('|')
      .map((cell) => stripPlaceholderCell(cell))
    if (cells.length === columnCount) rows.push(cells)
  }
  return rows
}

/** 在逐页转写里找到某张表的数据行，列数对不上的行丢掉 */
export function pickTableRows(ocr: string, name: string, columnCount: number): string[][] {
  if (columnCount <= 0) return []
  const key = tableKey(name)
  if (!key) return []
  const lines = ocr.split(/\r?\n/)
  const anchor = lines.findIndex(
    (line) => /^\s*表格[：:]/.test(line) && looseText(line).includes(looseText(key))
  )
  if (anchor < 0) return []
  return rowsFromText(blockFrom(lines, anchor), columnCount)
}

/** 从「表格：」那一行开始，取到下一个标记（表格/思考题/正文/标题/下一页）为止 */
function blockFrom(lines: string[], anchor: number): string {
  let end = lines.length
  for (let i = anchor + 1; i < lines.length; i += 1) {
    const text = lines[i].trim()
    if (/^(表格|思考题|正文|标题)[：:]/.test(text) || /^#{0,3}\s*第\s*\d+\s*页/.test(text)) {
      end = i
      break
    }
  }
  return lines.slice(anchor, end).join('\n')
}

/**
 * 草稿 + 逐页转写 → 预填内容。
 *
 * 转写里能按标题切到的一律用切出来的原文（不丢公式、不丢上下标），
 * 切不到才退回模型在草稿里写的那份。
 */
export function presetsFromDraft(draft: TemplateDraft, ocr?: string): DraftPresets {
  const source = (ocr ?? '').trim()
  if (!source) return draftToPresets(draft)

  const sections: DraftPresets['sections'] = []
  /*
   * 思考题单独分：模板里可能有「六、思考题」和「六、思考题（续）」两段，
   * 直接按标题切会把所有答案塞给每一段，报告里就出现两份一模一样的内容。
   * 这里按出现顺序一块对一段，块比段多时全部给第一段。
   */
  const thinking = thinkingBlocks(source)
  const thinkingSections = draft.sections.filter((section) => isThinkingTitle(section.title))
  const thinkingByTitle = new Map<string, { text: string; needsAnswer: boolean }>()
  thinkingSections.forEach((section, order) => {
    if (thinkingSections.length >= thinking.length) {
      const block = thinking[order]
      if (block) thinkingByTitle.set(section.title, block)
      return
    }
    if (order === 0) {
      thinkingByTitle.set(section.title, {
        text: thinking.map((block) => block.text).join('\n\n'),
        needsAnswer: thinking.some((block) => block.needsAnswer)
      })
    }
  })

  for (const section of draft.sections) {
    const thinkingBlock = isThinkingTitle(section.title)
      ? thinkingByTitle.get(section.title)
      : undefined
    const verbatim =
      (isThinkingTitle(section.title) ? thinkingBlock?.text : pickSectionBody(source, section.title)) ?? ''
    /*
     * 非思考题段落里如果留着「（空白）」这种没写的地方，就整段不预填。
     *
     * 预填的话会剩下「1. NaOH 溶液的配制：」后面空着——比不填更难看；
     * 这类段落交给模型按本实验整段写，已有的文字它在材料里看得到，会照抄。
     */
    if (!isThinkingTitle(section.title) && sectionHasGaps(source, section.title)) continue
    // 模型在草稿里写的那份也可能带「（空白）」，同样要清
    const content = stripPlaceholders(verbatim || (section.content ?? '').trim())
    // 两段拿到同一份内容（模型把「（续）」当成独立段落却给了同样的正文）：只留前一份
    if (content && sections.some((item) => item.content === content)) continue
    if (!content) continue
    sections.push({
      title: section.title,
      content,
      ...(thinkingBlock?.needsAnswer ? { needsAnswer: true } : {})
    })
  }

  // 表名大多不是「表格：」行里的原文，名字匹配不上时按出现顺序兜底
  const lines = source.split(/\r?\n/)
  const anchors = lines
    .map((line, index) => ({ line, index }))
    .filter((item) => /^\s*表格[：:]/.test(item.line))
  const tables: DraftPresets['tables'] = []
  draft.tables.forEach((table, order) => {
    const byName = pickTableRows(source, table.name, table.columns.length)
    if (byName.length > 0) {
      tables.push({ name: table.name, rows: byName })
      return
    }
    const group = anchors[order]
    if (!group) return
    // 退而求其次：第 order 组「表格：」往后那段，用同一套解析（行可能挤在同一行里）
    const rows = rowsFromText(blockFrom(lines, group.index), table.columns.length)
    if (rows.length > 0) tables.push({ name: table.name, rows })
  })

  return { sections, tables }
}

/** 草稿 → 可直接保存的模板结构（段落与表格都补上 key/id） */
export function draftToTemplateParts(draft: TemplateDraft): {
  sections: Template['sections']
  tables: Template['tables']
} {
  return {
    sections: draft.sections.map((section) => ({
      type: section.type,
      title: section.title,
      content: ''
    })),
    tables: draft.tables.map((table) => ({
      name: table.name,
      columns: table.columns.map(
        (column, index): DataColumn => ({
          key: `c${index + 1}`,
          label: column.label,
          ...(column.unit ? { unit: column.unit } : {})
        })
      )
    }))
  }
}
