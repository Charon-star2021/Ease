/**
 * 全局共享的领域模型定义。
 * main / preload / renderer 三端共用，保证 IPC 两侧类型一致。
 */

import type { AgentPlanCard } from './agent'

/** 报告正文的段落类型，决定编辑器中的占位提示与导出时的默认排版 */
export type SectionType =
  | 'purpose'
  | 'principle'
  | 'apparatus'
  | 'procedure'
  | 'data'
  | 'analysis'
  | 'conclusion'
  | 'custom'

/** 报告中的一个正文段落 */
export interface ReportSection {
  id: string
  type: SectionType
  title: string
  /** 纯文本 / 轻量 Markdown，保持骨架阶段零依赖 */
  content: string
}

export interface DataColumn {
  /** 列标识，行数据以该 key 取值 */
  key: string
  label: string
  unit?: string
}

/** 数据记录表（实验原始数据 / 计算表） */
export interface DataTable {
  id: string
  name: string
  columns: DataColumn[]
  rows: Record<string, string>[]
}

/* ------------------------------ 数据记录库 ------------------------------ */
/**
 * 全局共享的数据池：所有基础工具（计算器、误差分析、作图……）都读写同一份，
 * 数据记录库工具就是它的管理界面。报告表格也能从这里一键导入。
 */

/** 数据来源，用于在界面上标注「这条数据怎么来的」 */
export type PoolSource = 'manual' | 'paste' | 'import' | 'calculator' | 'speech' | 'ocr'

/** 一行记录：cells 的 key 对应 PoolDataset.columns[].key */
export interface PoolRow {
  id: string
  cells: Record<string, string>
}

/** 一张数据表（一个实验的一组数据） */
export interface PoolDataset {
  id: string
  name: string
  note: string
  columns: DataColumn[]
  rows: PoolRow[]
  source: PoolSource
  createdAt: string
  updatedAt: string
}

/** 新建数据集的入参 */
export interface PoolCreateInput {
  name: string
  note?: string
  columns?: DataColumn[]
  rows?: Array<Record<string, string>>
  source?: PoolSource
}

/** 报告抬头信息 */
export interface ReportMeta {
  course: string
  author: string
  studentId: string
  group: string
  instructor: string
  /** ISO 日期，形如 2026-11-27 */
  experimentDate: string
}

export type ReportStatus = 'draft' | 'completed'

/**
 * 人工审核状态。
 *
 * 模型生成的报告不直接算定稿：先挂在「等待人工审核」，
 * 用户看过之后点通过才落成 completed、才允许导出；
 * 点退回则留下一句修改意见，交回模型改一遍再重新排队。
 */
export interface ReportReview {
  state: 'pending' | 'approved' | 'rejected'
  at: string
  /** 退回时用户写的修改意见 */
  comment?: string
  /** 被退回过几次：界面上提醒「已经改过 N 遍」 */
  rounds?: number
}

/** 一份完整的实验报告 */
export interface Report {
  id: string
  title: string
  status: ReportStatus
  meta: ReportMeta
  sections: ReportSection[]
  tables: DataTable[]
  tags: string[]
  /** 只有 AI 生成的报告才有；手写报告为 undefined，表示无需审核 */
  review?: ReportReview
  createdAt: string
  updatedAt: string
}

/** 列表页使用的轻量投影，避免一次读取全部正文 */
export interface ReportSummary {
  id: string
  title: string
  course: string
  status: ReportStatus
  tags: string[]
  sectionCount: number
  tableCount: number
  /** 审核状态；不需要审核的报告为 undefined */
  review?: ReportReview['state']
  updatedAt: string
}

/** 报告模板：新建报告时用于生成初始段落与数据表结构 */
export interface Template {
  id: string
  name: string
  description: string
  /** 内置模板不可删除，只能基于它派生自定义模板 */
  builtin: boolean
  sections: Array<Pick<ReportSection, 'type' | 'title' | 'content'>>
  tables: Array<Pick<DataTable, 'name' | 'columns'>>
}

/** 从图片 / 文件 / 对话识别出来的模板草稿（还没存进模板库） */
export interface TemplateDraftSection {
  title: string
  type: SectionType
  /**
   * 图上这一段里已经写好的正文（照抄，不改写）。
   *
   * 用户常常拿一张「写了一半的报告」来要求补全，这时候最需要的是
   * 把手上已经有的字原样搬进报告，而不是重新编一遍——所以识别阶段就把
   * 每段正文抄下来存在这里，生成报告时直接预填进对应段落。
   * 空白模板（只印了标题）这一段就是 undefined。
   */
  content?: string
}

export interface TemplateDraftTable {
  name: string
  columns: Array<{ label: string; unit?: string }>
  /** 表格里已经填好的数据（一行一条、按列顺序）；空白模板没有这一项 */
  rows?: string[][]
}

export interface TemplateDraft {
  name: string
  description: string
  sections: TemplateDraftSection[]
  tables: TemplateDraftTable[]
}

/** 模板识别入参：给文字、给图，或两者都给 */
export interface TemplateDraftInput {
  text?: string
  /** data URL 数组（截图 / 拍照） */
  images?: string[]
}

export interface TemplateDraftResult {
  ok: boolean
  draft?: TemplateDraft
  /** 模型原始输出，出错时给用户看 */
  raw: string
  error?: string
}

/** 明暗模式；follow 表示跟随系统 */
export type ThemeMode = 'light' | 'dark' | 'follow'

/** 主题色系：经典蓝 + 一组莫兰迪低饱和色 */
export type AccentId = 'classic' | 'mist' | 'sage' | 'clay' | 'oat' | 'mauve' | 'rose' | 'graphite'

/** 界面语言。骨架四语：中文 / 英文 / 日语 / 俄语 */
export type LanguageId = 'zh-CN' | 'en-US' | 'ja-JP' | 'ru-RU'

/** 主流大模型服务商；custom 表示自填 baseURL */
export type AiProviderId =
  | 'deepseek'
  | 'qwen'
  | 'kimi'
  | 'zhipu'
  | 'openai'
  | 'siliconflow'
  | 'ollama'
  | 'custom'

/**
 * 模型设置。
 * 只支持 OpenAI 兼容的 /chat/completions，这样 DeepSeek、通义、Kimi、智谱、
 * 硅基流动、Ollama 都能用同一套代码，不必为每家写适配。
 */
export interface AiSettings {
  enabled: boolean
  providerId: AiProviderId
  baseUrl: string
  apiKey: string
  model: string
  /** 0 ~ 1.5，越低越稳定 */
  temperature: number
  /**
   * 单次回复的输出上限（token）。
   * 0 表示不设上限——思考型模型会把推理也算进这个额度，
   * 卡得太死会出现「只思考、不写正文」，所以默认放开。
   */
  maxTokens: number
  timeoutSec: number
  /** 流式输出：边生成边显示 */
  streaming: boolean
  /** 把报告 / 模板 / 工具清单一起发给模型，生成的跳转才点得动 */
  sendContext: boolean
  /** 追加在系统提示词之后的自定义要求 */
  systemPrompt: string
  /**
   * 语音识别（说话转文字）。走 OpenAI 兼容的 /audio/transcriptions（multipart）。
   * 地址与 Key 留空时依次沿用到「语音朗读」的千问那套，再退到对话模型的地址与 Key；
   * 不同服务商名字不一样（qwen-audio-3.0-asr-flash / whisper-1 …），所以模型名可改。
   */
  asrModel: string
  asrBaseUrl: string
  asrApiKey: string
}

/** 语音引擎：system 用系统自带的语音合成，cloud 走千问 CosyVoice 接口 */
export type VoiceEngine = 'system' | 'cloud'

export interface VoiceSettings {
  /** 回复生成后自动朗读 */
  autoRead: boolean
  engine: VoiceEngine
  /** 千问地址：留空用默认的 MaaS 网关 */
  baseUrl: string
  /** 单独一份 key：朗读往往和对话用不同账号/额度 */
  apiKey: string
  /** 千问语音模型，如 cosyvoice-v3.5-flash */
  model: string
  /** 音色：cloud 填 voice_id（复刻/设计出来的那一串编号），system 为浏览器语音 URI */
  voice: string
  /** 0.5 ~ 2.0 */
  speed: number
  /** 0 ~ 1 */
  volume: number
}

export interface AppSettings {
  // ---- 用户信息（新建报告的默认值） ----
  author: string
  studentId: string
  school: string
  department: string
  instructor: string
  email: string
  course: string
  // ---- 通用 ----
  autoSave: boolean
  startView: 'chat' | 'reports' | 'tools'
  defaultTemplateId: string
  showRecentChats: boolean
  showStarters: boolean
  // ---- 外观 ----
  theme: ThemeMode
  accent: AccentId
  /** 界面缩放：0.9 / 1 / 1.1 / 1.25 */
  zoom: number
  /** 界面动效；关闭后所有过渡与动画停用 */
  motion: boolean
  language: LanguageId
  // ---- 更新 ----
  updateChannel: 'stable' | 'beta'
  updateFeedUrl: string
  // ---- 子模块 ----
  ai: AiSettings
  voice: VoiceSettings
}

export type ExportFormat = 'html' | 'markdown' | 'pdf'

export interface ExportPayload {
  id: string
  format: ExportFormat
  /** 不传则弹出系统保存对话框 */
  targetPath?: string
}

export interface ExportOutcome {
  canceled: boolean
  path?: string
}

/** 基础工具导出用：把一段文本/二进制写到用户选定的位置 */
export interface SaveFileInput {
  /** 建议文件名，不含扩展名 */
  name: string
  /** 扩展名，如 svg / txt / png */
  extension: string
  content: string
  /** base64 时 content 是二进制内容的 base64，不传按 utf-8 写 */
  encoding?: 'utf-8' | 'base64'
  filters?: Array<{ name: string; extensions: string[] }>
  /** 不传则弹出系统保存对话框；自动化验证时可直接指定路径 */
  targetPath?: string
}

/* -------------------------------- 常量库 -------------------------------- */
/**
 * 用户自建的常量。value 刻意存字符串：
 * 常量讲究「原样记录」，写成 6.02e23 或 1/3 都应保持用户输入的样子，
 * 转成 number 再转回来会悄悄改变有效位数。
 */
export interface CustomConstant {
  id: string
  name: string
  symbol: string
  value: string
  unit: string
  note: string
  /** 出处，例如「课本 P112」 */
  source: string
  createdAt: string
  updatedAt: string
}

export interface CustomConstantInput {
  /** 传了就更新，不传新建 */
  id?: string
  name: string
  symbol?: string
  value: string
  unit?: string
  note?: string
  source?: string
}

/** 联网查到的元素资料（PubChem 元素表 + 本地中文名） */
export interface ElementDetail {
  atomicNumber: number
  symbol: string
  nameZh: string
  nameEn: string
  atomicWeight: string
  electronConfiguration: string
  electronegativity: string
  atomicRadius: string
  ionizationEnergy: string
  meltingPoint: string
  boilingPoint: string
  density: string
  oxidationStates: string
  standardState: string
  yearDiscovered: string
  groupBlock: string
}

/** 联网查到的化合物资料 */
export interface CompoundDetail {
  formula: string
  /** g·mol⁻¹ */
  molecularWeight: string
  iupacName: string
  smiles: string
  cid: number
}

/**
 * 联网查询结果。
 * miss 也会返回而不是抛异常：查不到是正常结果，界面要能给出「换英文名试试」这类提示。
 */
export type OnlineConstantResult =
  | {
      kind: 'element'
      query: string
      element: ElementDetail
      source: string
      /** true 表示用的是本地缓存，没有发出网络请求 */
      cached: boolean
      fetchedAt: string
    }
  | {
      kind: 'compound'
      query: string
      compound: CompoundDetail
      source: string
      cached: boolean
      fetchedAt: string
    }
  | { kind: 'miss'; query: string; message: string }

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  dataDir: string
}

/* --------------------------------- MATLAB -------------------------------- */
/**
 * 本地 MATLAB 连接。
 * 采用 `matlab -batch` 子进程方式：不依赖 MATLAB Engine API 与 Python，
 * 装好 MATLAB 就能用；代价是每次运行都要冷启动一次（首次 10～30 秒）。
 */

export interface MatlabInstall {
  /** matlab 可执行文件路径 */
  path: string
  /** 安装根目录 */
  root: string
  /** 例如 R2023b；识别不到时为空 */
  version: string
  /** 来源说明：注册表 / PATH / 目录扫描 / 用户手动指定 */
  source: string
}

export interface MatlabConfig {
  matlabPath: string
  /** 单次运行超时（秒） */
  timeoutSec: number
}

export interface MatlabDetection {
  platform: string
  installs: MatlabInstall[]
  config: MatlabConfig
  notes: string[]
}

export interface MatlabTestResult {
  ok: boolean
  /** version 的输出，例如 23.2.0.2365128 (R2023b) */
  version: string
  simulink: boolean
  durationMs: number
  message: string
  raw: string
}

export interface MatlabFigure {
  name: string
  /** data:image/png;base64,... 可直接放进 <img> */
  dataUrl: string
  path: string
  size: number
}

export interface MatlabTable {
  name: string
  header: string[]
  rows: string[][]
}

export interface MatlabRunInput {
  code: string
  /** 注入给脚本的数据：写成 data.csv，脚本里用 easyDataFile 读取 */
  data?: { header: string[]; rows: string[][] }
  /** 不传用配置里的超时 */
  timeoutSec?: number
  /** 运行前后保存/载入工作区变量，便于多次迭代 */
  keepWorkspace?: boolean
  /** 归属项目：运行时项目目录里的其它 .m 会一起复制进运行目录 */
  projectId?: string
}

/** 脚本报错后交给模型改一遍：只带脚本、报错和目的，不带整段对话 */
export interface MatlabFixInput {
  code: string
  error: string
  /** 用户想做的是什么，修的时候别把实验主题改掉 */
  goal?: string
  /** 上一次的 stdout，有些错误只在打印里看得到 */
  stdout?: string
}

export interface MatlabFixResult {
  ok: boolean
  code: string
  /** 一句话说明改了什么 */
  note?: string
  error?: string
}

export interface MatlabRunResult {
  runId: string  /** 归属项目；从磁盘回读旧结果时也能知道是谁跑的 */
  projectId?: string
  /** 运行完成时间戳 */
  at?: number
  ok: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  dir: string
  timedOut: boolean
  canceled: boolean
  figures: MatlabFigure[]
  tables: MatlabTable[]
  message: string
}

/* ------------------------------ MATLAB 项目 ------------------------------ */
/**
 * 一个项目 = 数据目录下 matlab-projects/<id>/ 里的 main.m 与 project.json。
 * 脚本以文件形式落盘（而不是塞在 localStorage 里），是为了：
 *   1) 用户可以用任意编辑器改，也可以交给版本管理；
 *   2) 以后接入 AI 时，AI 直接读写 main.m / project.json 就能完成建模与实验。
 */

export interface MatlabBindings {
  datasetId: string
  xKey: string
  yKey: string
  keepWorkspace: boolean
}

export interface MatlabProjectRunRef {
  runId: string
  at: number
  ok: boolean
  durationMs: number
}

export interface MatlabProjectMeta {
  id: string
  name: string
  /** 创建时选的模板；自定义项目为 blank */
  templateId: string
  note: string
  createdAt: number
  updatedAt: number
  runCount: number
  lastRun?: MatlabProjectRunRef
  /** 项目目录里除 main.m 之外的 .m 文件（会被一起复制到运行目录） */
  extraFiles: string[]
}

export interface MatlabProject extends MatlabProjectMeta {
  /** main.m 的内容 */
  code: string
  /** 项目目录，界面展示与外部工具/AI 读取用 */
  dir: string
  bindings: MatlabBindings
}

export interface MatlabProjectCreateInput {
  name?: string
  templateId?: string
  /** 起始代码；不传用模板代码 */
  code?: string
  note?: string
  bindings?: Partial<MatlabBindings>
}

export interface MatlabProjectPatch {
  id: string
  name?: string
  note?: string
  code?: string
  templateId?: string
  bindings?: Partial<MatlabBindings>
}

/** 附件保存入参：图片以 base64 传输，避免跨进程传二进制时的兼容问题 */
export interface AttachmentInput {
  reportId: string
  /** 纯 base64（不含 data: 前缀） */
  base64: string
  mimeType: string
  /** 原始文件名，仅用于推断扩展名 */
  name?: string
}

export interface AttachmentResult {
  fileName: string
  /** lab-asset://<reportId>/<fileName>，可直接用于 <img src> 与正文标记 */
  url: string
  size: number
}

/* ------------------------------ 对话工作台 ------------------------------ */
/**
 * 主界面右侧的对话 / 指令区。
 *
 * 消息结构对「本地指令引擎」和「之后的 AI 引擎」是同一套：
 * 引擎只负责产出 text / actions / suggestions，界面不关心是谁生成的，
 * 所以接入 AI 时只换引擎，不改存储与渲染。
 */

export type ChatRole = 'user' | 'assistant'

/** 回复里的动作按钮，点击后由渲染层执行 */
export type ChatAction =
  | { kind: 'new-report'; templateId?: string; templateName?: string }
  /**
   * 「用这套模板写一份报告」：不建空白报告，也不跳页，
   * 而是在对话里接着问清实验与数据，再由报告智能体自动生成。
   */
  | { kind: 'report-agent'; templateId?: string; templateName?: string }
  | { kind: 'open-report'; reportId: string; title: string }
  | { kind: 'open-tool'; toolId: string; name: string }
  | { kind: 'navigate'; view: 'reports' | 'tools' | 'templates' | 'settings' }
  /**
   * AI 直接建一个 MATLAB 项目并写入脚本（只写文件，不自动运行）。
   * 运行仍然要用户点「运行」，避免模型一句话把机器跑满。
   */
  | { kind: 'create-matlab-project'; name: string; code: string; note?: string }
  /**
   * 就地调用一个工具并把结果贴在对话里（入库 / 作图 / 统计 / 拟合 / 修约…）。
   * 这类动作默认**自动执行**：用户的诉求就是「你直接做」，不该再让他点一下。
   */
  | { kind: 'tool-call'; toolId: ChatToolId; args: Record<string, unknown>; title?: string }
  /**
   * 从图片 / 文件里认出了一套报告模板：点一下就用它生成报告。
   * remember=false 时这份模板只在本次使用，生成完就从模板库里撤掉。
   */
  | { kind: 'draft-template'; draft: TemplateDraft; remember: boolean }
/** 这条回复由谁生成，界面据此显示「本地指令」或模型名 */
export type ChatEngine = 'local' | 'ai'

/**
 * 对话里可以直接执行的工具。
 *
 * 和「打开某个工具页」是两件事：这些动作是**在对话里就地干完**，
 * 结果（表格 / 图 / 数字）直接贴在回复下面，用户不用跳到工具页再手点一遍。
 */
export type ChatToolId =
  | 'pool.save' // 建表 + 把数据写进数据记录库
  | 'plot.line' // 直接出图（可带线性拟合）
  | 'stats.summary' // n / 均值 / 标准差 / A 类不确定度
  | 'fit.line' // 只要拟合参数，不要图
  | 'sigfig.round' // 修约
  | 'calc.eval' // 算式求值
  | 'outlier.check' // 异常值检测
  | 'constant.lookup' // 查物理 / 化学常量
  | 'matlab.run' // 跑 MATLAB / Simulink 脚本，表与图回显
  | 'matlab.result' // 读取 MATLAB 栏目里最近一次运行结果

/** 工具结果的表格（简单二维，够聊天里展示） */
export interface ChatToolTable {
  columns: string[]
  rows: string[][]
}

/** 一次工具调用的「请求」部分：模型给什么，执行器就按这个跑 */
export interface ChatToolCall {
  toolId: ChatToolId
  args: Record<string, unknown>
  title?: string
}

/** 一次工具调用的执行结果，直接挂在消息上回显 */
export interface ChatToolResult {
  toolId: ChatToolId
  ok: boolean
  title: string
  /** 结果正文，每项一行，支持 **加粗** 与 `code` */
  lines?: string[]
  table?: ChatToolTable
  /** data URL 的 PNG，画图用 */
  image?: string
  /** 结果后面的补充入口（打开数据记录库 / 打开绘图工具等） */
  actions?: ChatAction[]
  /** 一句话结论或错误原因 */
  note?: string
}

export interface ChatMessage {
  id: string
  role: ChatRole
  text: string
  at: string
  actions?: ChatAction[]
  /** 追问建议，点一下即发送 */
  suggestions?: string[]
  engine?: ChatEngine
  /** AI 回复使用的模型名，显示在元信息里 */
  model?: string
  tone?: 'normal' | 'error'
  /** 随消息发出的附件（图片 / 文本 / 其它文件） */
  attachments?: ChatAttachment[]
  /**
   * 这一轮图片的完整转写（多页逐页 OCR）。
   *
   * 为什么存在消息上：图片只在本轮发给模型，下一轮就只剩文件名了，
   * 用户再问「这两页没完成」时模型根本看不到图——上下文就断了。
   * 把转写跟着消息存下来，后续轮次把这段文字带进历史，等于「图还在」。
   */
  ocr?: string
  /**
   * 「一句话生成报告」的计划卡片：模型编排的模板 + 计算 DAG。
   * 与 actions 并存——卡片是主操作，actions 留作补充入口。
   */
  plan?: AgentPlanCard
  /** 这一轮就地执行的工具结果（入库 / 作图 / 统计…），按执行顺序排列 */
  tools?: ChatToolResult[]
}

/* ------------------------------ 对话附件 ------------------------------ */

export type AttachmentKind = 'image' | 'text' | 'file'

/**
 * 对话里带的一个附件。
 * 图片存 data URL（既能直接显示，也能原样发给多模态模型）；
 * 文本文件存抽出来的正文（限长），发给模型时拼进上下文；
 * 其余文件只留名字与大小，避免把二进制塞进会话文件。
 */
export interface ChatAttachment {
  id: string
  name: string
  kind: AttachmentKind
  mime?: string
  size?: number
  dataUrl?: string
  text?: string
  /** 源文件路径，仅作记录（重装后可能失效） */
  path?: string
  /** 文本被截断时标记，界面提示「只读了前 N 字」 */
  truncated?: boolean
}

/** 系统文件选择框选回来的东西（主进程已经读好内容，渲染进程直接用） */
export interface PickedFile {
  name: string
  path: string
  size: number
  mime: string
  kind: AttachmentKind
  dataUrl?: string
  text?: string
  truncated?: boolean
}

/** 语音识别（说话转文字）的结果 */
export interface TranscribeResult {
  text: string
  ms: number
  model: string
}

/** 图片识别（拍照转表格）的结果 */
export interface ImageReadResult {
  text: string
  model: string
  ms: number
  /** 多页转写时读到的页数：少于图片张数就说明有页没读出来，要提醒用户 */
  pages?: number
}

/**
 * 「审核不通过，按意见改一遍」的入参。
 *
 * 段落按顺序编号传给模型（index 从 0 开始），回来的也只有编号 + 新正文，
 * 这样它没法把内容挪到别的段落去——上一版正是因为让模型自己认段落标题，
 * 才出现「实验设备」被写进「预习内容」的情况。
 */
export interface ReportReviseInput {
  title: string
  sections: Array<{ title: string; content: string }>
  /** 用户的修改意见（审核时填的） */
  comment: string
}

export interface ReportReviseResult {
  ok: boolean
  /** 只回改动过的段落 */
  sections?: Array<{ index: number; content: string }>
  /** 一句话说明改了什么，直接告诉用户 */
  note?: string
  error?: string
}

/** 清空数据时的范围：只清内容还是连设置一起 */
export interface ClearDataInput {
  reports?: boolean
  chats?: boolean
  datasets?: boolean
  attachments?: boolean
}

export interface ClearDataResult {
  reports: number
  chats: number
  datasets: number
}

export interface ChatSession {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messages: ChatMessage[]
  /**
   * 用户点了「用 X 生成报告」之后，这一轮就等他把实验与数据补齐。
   * 存在会话里而不是组件状态里，切页面、重启应用都不会丢。
   */
  pending?: PendingReport
}

export interface PendingReport {
  templateId: string
  templateName: string
  /** 用户点模板前提出的原始要求，后面和新消息拼在一起交给模型 */
  request: string
}

/** 侧栏只需摘要，避免一次把全部会话正文读进内存 */
export interface ChatSessionSummary {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messageCount: number
  /** 最后一条消息的摘要 */
  preview: string
}

/** 主进程统一返回结构：错误不抛到渲染进程，避免栈信息泄露 */
export type Result<T> = { ok: true; data: T } | { ok: false; error: string }

/**
 * 悬浮工具窗的状态（主进程是唯一权威）。
 * 渲染进程只读它来决定「显示完整窗还是贴边窄条」，拖拽/吸边/改尺寸都回主进程算。
 */
export interface ToolWindowState {
  toolId: string
  /** 贴在屏幕哪一侧；null 表示正常悬浮 */
  docked: 'left' | 'right' | null
  /** 是否置顶 */
  pinned: boolean
  width: number
  height: number
}

/* --------------------------------- AI ---------------------------------- */
/**
 * 模型调用全部在主进程完成：API Key 不进入渲染进程，
 * 也不出现在 devtools 的 Network 面板里。
 */

/** 多模态消息内容：纯文本，或「文字 + 图片」 */
export type AiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | AiContentPart[]
}

export interface AiChatInput {
  /** 一次请求一个 id：流式片段按它归并，取消也按它 */
  requestId: string
  messages: AiChatMessage[]
}

export interface AiStreamDelta {
  requestId: string
  delta: string
  /** 重试时先清空已显示的内容，避免两遍回答叠在一起 */
  reset?: boolean
}

export interface AiStreamDone {
  requestId: string
  ok: boolean
  text: string
  model: string
  ms: number
  error?: string
}

export interface AiTestResult {
  ok: boolean
  message: string
  model: string
  ms: number
  /** 模型回的第一句话，用于确认通道真的通了 */
  sample?: string
}

export interface VoiceSynthResult {
  /** data:audio/mpeg;base64,... 直接丢给 <audio> */
  audioUrl: string
  mime: string
  bytes: number
  ms: number
}

export interface UpdateCheckResult {
  ok: boolean
  message: string
  version: string
  latest?: string
  url?: string
  ms: number
}

export interface BackupResult {
  canceled: boolean
  path?: string
}

/** 主进程持久化的整体数据结构 */
export interface PersistedState {
  version: number
  reports: Report[]
  templates: Template[]
  settings: AppSettings
  /** 数据记录库：跨工具共享 */
  dataSets: PoolDataset[]
  /** 常量库里用户自建的常量 */
  customConstants: CustomConstant[]
  /**
   * 被用户删掉的内置模板 id。
   * 内置模板是「代码里定义的」，不记下来每次启动又会长回来，所以单独存一份黑名单。
   */
  removedTemplates?: string[]
}
