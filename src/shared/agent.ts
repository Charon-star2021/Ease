import type { SectionType } from './types'
import type { DraftPresets } from './templateDraft'

/**
 * 「一句话生成实验报告」的计划结构与执行协议（三端共享，纯逻辑）。
 *
 * 分工：
 *   1. 模型负责「想」——读懂要求，选模板，把数据整理成 CSV，写文字段落，
 *      并把要用到的计算编排成一个 DAG（steps + need 依赖）；
 *   2. 本地负责「算」——统计、修约、坏点、拟合都用 shared 里的引擎跑，
 *      模型不碰数字，避免它编造结果；
 *   3. 渲染层负责「填」——把模型写的文字与本地算出的结论按段落写进报告。
 *
 * 计划里只允许出现白名单里的步骤类型，解析时逐条校验并丢弃不认识的，
 * 模型多吐字段、少给依赖都不会让执行崩掉。
 */

/** 计划里允许的计算步骤 */
export type AgentStepKind =
  | 'data'
  | 'derive'
  | 'stats'
  | 'sigfig'
  | 'outlier'
  | 'fit'
  | 'constant'
  | 'calc'
  | 'plot'

export const AGENT_STEP_KINDS: AgentStepKind[] = [
  'data',
  'derive',
  'stats',
  'sigfig',
  'outlier',
  'fit',
  'constant',
  'calc',
  'plot'
]

export interface AgentStep {
  id: string
  kind: AgentStepKind
  /** 一句话说明这一步在做什么，显示在进度条上 */
  title: string
  /**
   * 结果落到模板的第几段（0 开始）。
   *
   * 这是唯一可靠的落位方式：模板里的段落名千奇百怪（「二、实验设备和仪器」
   * 「三、预习内容」），让模型按类型猜，很容易把设备清单写进预习那一栏。
   * 有了编号就直接写进去，猜不出来也不会串段。
   */
  index?: number
  /** 结果追加到哪个段落（缺省由步骤类型决定） */
  section?: SectionType
  /** 依赖的步骤 id：DAG 的边，执行前会拓扑排序 */
  need: string[]
  params: Record<string, unknown>
}

export interface AgentText {
  section: SectionType
  /** 可选：要写进模板的第几段（0 开始），优先于 section / title */
  index?: number
  /** 可选：按段落标题定位（模板里会有多个 custom 段落，如「不确定度评定」「误差来源分析」） */
  title?: string
  text: string
}

/** 生成计划的入参：用户原话 + 可选模板 + 参考材料 + 对话上文 */
export interface AgentPlanInput {
  request: string
  templates: Array<{
    id: string
    name: string
    description: string
    /** 段落标题，按模板里的顺序；模型用下标（0 开始）指定内容落在哪一段 */
    sections: string[]
    /** 已有正文的段落下标：这些段落用户手上已经有字了，模型不要再重写 */
    filled?: number[]
    /**
     * 只抄了题目、还没人作答的段落下标。
     *
     * 这些段落算「已有内容」，但模型必须补上答案——只给答案，别再复述题目。
     */
    pending?: number[]
  }>
  material?: string
  /**
   * 最近几轮对话（「用户：…/助手：…」逐行）。
   *
   * 为什么必须有：用户常说「生成实验报告」这种只有动词、没有实验名的话，
   * 实验主题只存在于上文（刚才一直在聊转动惯量）。不给上文，模型只能编一个出来——
   * 这是 1.0.0 里「说转动惯量却生成普朗克常量报告」的直接原因。
   */
  context?: string
}

/** 模型返回的原始 JSON 文本，由 normalizePlan 校验 */
export interface AgentPlanResult {
  raw: string
  model: string
  ms: number
}

export interface ReportPlan {
  title: string
  templateId: string
  /** 为什么选这个模板，显示在计划卡片上，让用户知道依据 */
  reason: string
  steps: AgentStep[]
  /** 模型直接撰写的段落文字（目的 / 原理 / 步骤 / 结论…） */
  texts: AgentText[]
}

/**
 * 对话里那张「计划卡片」的全部状态。
 *
 * 卡片既要在聊天记录里长期存在（重新打开对话还能看到当时编排了什么），
 * 也要能中途显示进度，所以整份计划 + 执行状态都塞进消息里一起落盘。
 */
export type AgentRunStatus = 'idle' | 'running' | 'done' | 'failed'

export interface AgentPlanCard {
  /** 用户原话，重跑时原样再发一遍 */
  request: string
  plan: ReportPlan
  /** 可改选的模板：模型挑中的排在最前，用户点别的就换 */
  options: Array<{ id: string; name: string; description: string }>
  /**
   * 从图片里抄下来的段落正文与表格数据。
   *
   * 用户拿「写了一半的报告」来要求补全时，这些字必须原样进报告，
   * 所以跟着卡片一起存，执行时先预填，再让模型只补空的段落。
   */
  presets?: DraftPresets
  status: AgentRunStatus
  /** 已完成的步骤数 / 总步骤数 */
  done: number
  total: number
  /** 每步执行结果，一行一条，卡片展开可见 */
  log?: string[]
  reportId?: string
  error?: string
}

/**
 * 这句话是不是在「要一份报告」。
 *
 * 判据刻意保守：必须同时出现「报告」和写作类动词，
 * 「打开报告」「报告有多少份」这类查询不能被抢走。
 */
export function looksLikeReportRequest(text: string): boolean {
  const raw = text.trim()
  if (!raw || raw.startsWith('/')) return false
  if (!/报告/.test(raw)) return false
  if (/(打开|查看|删除|删除报告|找一下|搜索|多少份|有几份|统计)/.test(raw)) return false
  // 「补全 / 续写 / 新建 / 填写 / 照着图」都算：拿一摞报告纸要求「照图新建并填好」是最常见的用法
  return /(写|生成|做|来|整|弄|帮我|出|编写|起草|完成|补全|补齐|续写|完善|新建|填写|照着|按图|对照)/.test(
    raw
  )
}

const SECTION_TYPES: SectionType[] = [
  'purpose',
  'principle',
  'apparatus',
  'procedure',
  'data',
  'analysis',
  'conclusion',
  'custom'
]

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback
}

/**
 * 段落编号：模型有时给 0 起的 index，有时手滑给 1 起的，这里只做「非负整数」校验。
 * 越界的下标留给执行期按标题 / 类型兜底，不要在这里把整条内容丢掉。
 */
function asIndex(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number.parseInt(value, 10) : NaN
  if (!Number.isFinite(parsed)) return undefined
  const index = Math.trunc(parsed)
  return index >= 0 && index <= 40 ? index : undefined
}

/**
 * 把模型返回的 JSON 归一化成计划。
 * 任何字段不合规就整条丢弃或退回默认值——宁少一步，也不要执行到一半报错。
 */
export function normalizePlan(raw: unknown, fallbacks: {
  title: string
  templateIds: string[]
}): ReportPlan | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>

  const stepsRaw = Array.isArray(source.steps) ? source.steps : []
  const steps: AgentStep[] = []
  stepsRaw.forEach((item, index) => {
    if (!item || typeof item !== 'object') return
    const step = item as Record<string, unknown>
    const kind = asString(step.kind) as AgentStepKind
    if (!AGENT_STEP_KINDS.includes(kind)) return
    const id = asString(step.id) || `s${index + 1}`
    const section = SECTION_TYPES.includes(asString(step.section) as SectionType)
      ? (asString(step.section) as SectionType)
      : undefined
    const at = asIndex(step.index)
    steps.push({
      id,
      kind,
      title: asString(step.title) || defaultStepTitle(kind),
      ...(at === undefined ? {} : { index: at }),
      ...(section ? { section } : {}),
      need: Array.isArray(step.need) ? step.need.map((dep) => asString(dep)).filter(Boolean) : [],
      params: (step.params && typeof step.params === 'object' ? step.params : {}) as Record<
        string,
        unknown
      >
    })
  })

  const texts: AgentText[] = []
  const textsRaw = Array.isArray(source.texts) ? source.texts : []
  textsRaw.forEach((item) => {
    if (!item || typeof item !== 'object') return
    const row = item as Record<string, unknown>
    const declared = asString(row.section) as SectionType
    const section = SECTION_TYPES.includes(declared) ? declared : null
    const at = asIndex(row.index)
    const text = asString(row.text)
    // 有编号就能落位（模板段落类型是猜出来的，不可靠）；
    // 既没编号又没合法类型才丢
    if (!text || (!section && at === undefined)) return
    const title = asString(row.title)
    texts.push({
      section: section ?? 'custom',
      ...(at === undefined ? {} : { index: at }),
      ...(title ? { title } : {}),
      text
    })
  })

  if (steps.length === 0 && texts.length === 0) return null

  // 模板必须落在真实存在的模板里，否则报告建不出来
  const wanted = asString(source.templateId)
  const templateId = fallbacks.templateIds.includes(wanted) ? wanted : fallbacks.templateIds[0] ?? ''

  return {
    title: asString(source.title, fallbacks.title) || fallbacks.title,
    templateId,
    reason: asString(source.reason),
    steps,
    texts
  }
}

export function defaultStepTitle(kind: AgentStepKind): string {
  switch (kind) {
    case 'data':
      return '录入原始数据'
    case 'derive':
      return '按公式生成新列'
    case 'stats':
      return '计算统计量'
    case 'sigfig':
      return '有效数字审查'
    case 'outlier':
      return '坏点检测'
    case 'fit':
      return '拟合与作图数据'
    case 'constant':
      return '查物理常量'
    case 'calc':
      return '由结果算待测量'
    case 'plot':
      return '作图'
    default:
      return '计算'
  }
}

/** 步骤结果默认落到哪个段落 */
export function defaultStepSection(kind: AgentStepKind): SectionType {
  switch (kind) {
    case 'data':
      return 'data'
    case 'derive':
    case 'stats':
    case 'sigfig':
    case 'outlier':
    case 'fit':
    case 'calc':
    case 'plot':
      return 'analysis'
    case 'constant':
      return 'principle'
    default:
      return 'analysis'
  }
}

/**
 * 依赖排序：按 need 做拓扑排序，检测到环就把剩下的按原顺序接上。
 * 依赖项不存在时直接忽略，避免模型写错 id 导致整份计划卡死。
 */
export function sortSteps(steps: AgentStep[]): AgentStep[] {
  const byId = new Map(steps.map((step) => [step.id, step]))
  const done = new Set<string>()
  const ordered: AgentStep[] = []
  let guard = 0
  while (ordered.length < steps.length && guard < steps.length * steps.length + 10) {
    guard += 1
    let progressed = false
    for (const step of steps) {
      if (done.has(step.id)) continue
      const ready = step.need.every((dep) => !byId.has(dep) || done.has(dep))
      if (!ready) continue
      ordered.push(step)
      done.add(step.id)
      progressed = true
    }
    if (!progressed) break
  }
  for (const step of steps) if (!done.has(step.id)) ordered.push(step)
  return ordered
}

/** 计划里所有会用到的方法清单，用于「能力说明」与提示词 */
export const AGENT_CAPABILITY_TEXT = `可用步骤（kind）固定为以下几种，不许自创：
- data：录入数据。params { name, csv }，csv 首行是列名（量纲写进列名，如 电压/V），一行一条记录
- derive：按公式算出一列新数据（线性化、换算单位、算导出量都用它）。
  params { name: "新列名", expr: "公式", vars: { 变量名: "已有列名" } }；
  vars 里的列名必须是 data 步骤里已有的列，或是本计划前面 derive 生成的新列名（一字不差），
  引用了不存在的列这一步就会失败——需要中间量时先用一个 derive 把它算出来；
  expr 里用 vars 定义的变量名，支持 + - * / ^、括号、sqrt/log/ln/exp/abs/sin/cos 等，
  例：把波长换成频率 { name: "频率 f/Hz", expr: "3e8/(x*1e-9)", vars: { x: "波长/nm" } }
- stats：对上游数据求均值、标准差、中位数、样本数
- sigfig：有效数字审查。params { target, kind: "sf" | "dec" }，target 是目标位数
- outlier：坏点检测（格拉布斯 / 狄克逊 / 3σ / 四分位 / MAD 投票）
- fit：拟合。params { x, y, model: "linear" | "poly", degree }，x/y 是 data 步骤里的列名
- constant：查内置物理化学常量。params { name }，如 元电荷、普朗克常量
- plot：把两列数据画成图插进报告（实验报告必须有图）。
  params { x, y, title, xlabel, ylabel, fit: true|false }，
  x/y 是 data 步骤里的列名（含 derive 生成的新列），fit 为 true 时叠加线性拟合直线
- calc：用前面算出的量再算一次（求待测物理量、求相对误差都用它）。
  params { name: "量名", expr: "公式", unit: "单位", vars: { 变量名: "引用" }, ref: "参考值" }，
  引用写法：fit:步骤id.slope / fit:步骤id.intercept / fit:步骤id.r2 / stats:步骤id.mean /
  stats:步骤id.sd / const:常量名，也可以直接写数字。
  例：由拟合斜率求普朗克常量
  { "name": "普朗克常量 h", "expr": "k*e", "unit": "J·s", "vars": { "k": "fit:s3.slope", "e": "const:元电荷" }, "ref": "6.62607015e-34" }`

/** 输出格式要求，拼在系统提示词后面 */
export const AGENT_OUTPUT_TEXT = `只输出一个 JSON 对象，不要 Markdown 代码块、不要解释。

【最要紧的一条】下面这份 JSON 只是「字段长什么样」的示意，里面写的「光电效应 / 普朗克常量」
是占位例子，不是用户要做的实验。**禁止把示例的实验主题、段落文字、csv 数据搬进结果。**
实验主题只能来自这四处：①用户这句话 ②对话上文 ③参考材料 ④数据记录库里已有的表名。

字段：
{
  "title": "报告标题（简洁，含实验对象）",
  "templateId": "从给定模板 id 里选一个最合适的",
  "reason": "一句话说明为什么选它",
  "texts": [{ "index": 0, "section": "purpose|principle|procedure|conclusion|analysis|custom", "text": "段落正文" }],
  "steps": [
    { "id": "s1", "kind": "data", "title": "录入原始数据", "index": 5, "need": [], "params": { "name": "原始数据", "csv": "..." } },
    { "id": "s2", "kind": "derive", "title": "波长换算成频率", "need": ["s1"], "params": { "name": "频率 ν/Hz", "expr": "2.998e8/(x*1e-9)", "vars": { "x": "波长/nm" } } },
    { "id": "s3", "kind": "fit", "title": "U0-ν 线性拟合", "need": ["s2"], "params": { "x": "频率 ν/Hz", "y": "截止电压/V", "model": "linear" } },
    { "id": "s4", "kind": "plot", "title": "作 U0-ν 图", "need": ["s2"], "params": { "x": "频率 ν/Hz", "y": "截止电压/V", "title": "截止电压与入射光频率的关系", "xlabel": "ν / Hz", "ylabel": "U0 / V", "fit": true } },
    { "id": "s5", "kind": "calc", "title": "由斜率求 h", "need": ["s3"], "params": { "name": "普朗克常量 h", "expr": "k*e", "unit": "J·s", "vars": { "k": "fit:s3.slope", "e": "const:元电荷" }, "ref": "6.62607015e-34" } }
  ]
}
要求：
- **先认实验**：上文里出现过的实验名或被测物理量（例如「转动惯量」「单摆周期」「伏安特性」）就是本次主题，
  title、texts、steps、csv 的列名都要围绕它写，一步都不许漂到别的实验上去；
- 上文与材料都没说做哪个实验时，不要猜、不要拿示例顶上：title 给空字符串，texts 与 steps 都给空数组，
  reason 写「还缺实验名称」，其余交给界面去追问用户；
- texts 只写你真正知道的文字（实验目的、原理、步骤、结论），不要编造测量数据；
- texts 的第一段开头要点明实验名称，让人一眼看出这是哪份报告；
- 数字一律交给 steps 去算，不要在 texts 里写具体计算结果；
- 实验的核心待测量（重力加速度、转动惯量、电阻率、荷质比…）必须用 calc 算出来并写进 analysis，否则报告不完整；
- 参考材料里已经给了数据（表格、仿真结果、MATLAB / Simulink 输出）时，**必须**把它原样写成第一步 data（params.csv），后面接着 derive / fit / plot / calc；这种情况 steps 绝不能是空的；
- 参考材料是「图片逐页转写」时，当成用户自己写好的报告草稿来用：
  · 转写里已经写好的正文，**照抄**进同一个段落（原文怎么写就怎么写，不要改写、缩写、润色）；
  · 转写里的每一张表都要落成一张数据表，逐行逐格抄，空格保持空，不要用 0 顶替、不要四舍五入；
  · 「（空白）」「（未作答）」「□」只是转写时标「这里没写」的占位符号，**一个字都不能出现在报告里**。
    这些地方正是你要补写的：原理段就写原理、步骤段就写步骤、题目就作答，按本实验的实际内容写完整；
  · 标着「题目已抄好，缺答案」的段落：题目已经抄进去了，你只输出**答案**，
    按题号写成「（1）答：…」「（2）答：…」，一题一段，不要重复题目、不要再抄一遍题干；
  · 标着「已有内容，勿重写」的段落：不要复述原文，除非该段还有题目没作答（那就按上一条只给答案）；
  · 思考题必须题题有答案——只抄题目不写答案，等于这一段没写；
- 凡是做了拟合的实验，都要再加一步 plot 把数据画成图（横轴取线性化后的量，如 ν、I²），报告里没有图是不合格的；
- 需要把曲线化成直线时，先用 derive 生成新列（如 1/λ、I²），再对两列做 fit；
- 实验里给定的仪器参数（线圈常数、灵敏度等）可以原样写进 derive / calc 的 expr，它会本地计算；
- calc 的 vars 只能引用前面步骤的结果（fit:sX.slope / fit:sX.intercept / stats:sX.mean / const:名称）或数字；
- 求平均 / 标准差只能针对**测量结果列**（浓度、电阻、周期、质量…），**绝不能拿「次数 / 序号 / 编号」列去统计**：
  对 1、2、3 求平均会得到「2 mol/L」「RSD 50%」这种一眼就错的数；
- 算完自己核一下量级：浓度约 0.1 mol/L、周期约 1 s、电阻约 10³ Ω。差几个数量级就说明用错了列，
  或者体积按 mL 给了却没换成 L（V/1000）；
- 公式里的仪器常数一个都不能漏：横轴取 I² 时斜率 k = (e/m)K²r²/2，e/m = 2k/(K²r²)，漏掉 K² 会让结果差好几个数量级；
  拿不准时就先把中间量 derive 成一列（B = KI → B²），再对 B² 拟合，公式里只剩 r；
- **落位一律用 index**：模板段落按 0、1、2… 编号给出，texts 与 steps 都要带 "index": 编号，
  表示这段内容写进模板的第几段。逐条对号入座——
  · 仪器/器材/设备清单只能落在标题含「仪器、器材、设备、用具、装置」的那一段；
  · 原理与公式落在「原理」段，步骤落在「步骤/内容/方法」段，数据落在「数据/记录」段；
  · 「预习内容」是学生自己的预习笔记，不是仪器清单，也不是实验原理，别往里塞别的内容；
  · 有「讨论题 / 思考题」段时写对题目的回答（一题一段），有「小结 / 心得」段时写体会；
  · 没有合适段落的正文宁可不写，也不要塞进不相干的段落；
- section 只作为 index 认不出时的兜底；模板段落类型是识别出来的，可能不准，不要依赖它；
- 标记为「已有内容」的段落（见可用模板说明）用户手上已经有字了：**不要再写这些段落的正文**，只补空缺的段落；
- 不需要计算时可以没有 steps。`
