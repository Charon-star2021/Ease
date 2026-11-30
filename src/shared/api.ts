import type { MenuAction, WindowAction, WindowState } from './channels'
import type { AgentPlanInput, AgentPlanResult } from './agent'
import type {
  AiChatInput,
  AiSettings,
  AiStreamDelta,
  AiStreamDone,
  AiTestResult,
  AppInfo,
  AppSettings,
  BackupResult,
  AttachmentInput,
  AttachmentResult,
  ChatSession,
  ChatSessionSummary,
  ClearDataInput,
  ClearDataResult,
  CustomConstant,
  CustomConstantInput,
  ExportOutcome,
  ExportPayload,
  ImageReadResult,
  MatlabConfig,
  MatlabDetection,
  MatlabProject,
  MatlabProjectCreateInput,
  MatlabProjectMeta,
  MatlabProjectPatch,
  MatlabFixInput,
  MatlabFixResult,
  MatlabRunInput,
  MatlabRunResult,
  MatlabTestResult,
  PickedFile,
  PoolCreateInput,
  OnlineConstantResult,
  PoolDataset,
  Report,
  ReportReviseInput,
  ReportReviseResult,
  ReportSummary,
  SaveFileInput,
  Template,
  ToolWindowState,
  TemplateDraftInput,
  TemplateDraftResult,
  TranscribeResult,
  UpdateCheckResult,
  VoiceSettings,
  VoiceSynthResult
} from './types'

/**
 * 预加载脚本通过 contextBridge 暴露到 window.api 的契约。
 * 渲染进程只依赖这个接口，不直接接触 ipcRenderer。
 */
export interface LabApi {
  report: {
    list(): Promise<ReportSummary[]>
    get(id: string): Promise<Report | null>
    create(input?: { templateId?: string; title?: string }): Promise<Report>
    save(report: Report): Promise<Report>
    remove(id: string): Promise<boolean>
    duplicate(id: string): Promise<Report>
    export(payload: ExportPayload): Promise<ExportOutcome>
  }
  template: {
    list(): Promise<Template[]>
    create(input: {
      name: string
      description?: string
      baseTemplateId?: string
      /** 整份结构：从图片/文件识别或手动编辑出来的模板 */
      sections?: Template['sections']
      tables?: Template['tables']
    }): Promise<Template>
    remove(id: string): Promise<boolean>
    /** 把删掉的内置模板恢复回来，返回恢复数量 */
    restoreBuiltin(): Promise<number>
    /** 当前有几个被删掉的内置模板（决定要不要显示「恢复」入口） */
    removedBuiltin(): Promise<number>
  }
  settings: {
    get(): Promise<AppSettings>
    update(patch: Partial<AppSettings>): Promise<AppSettings>
    /** 只重置设置，不动报告与数据 */
    reset(): Promise<AppSettings>
  }
  /**
   * 模型对话：发起后立即返回，正文通过 onDelta 增量推送，
   * onDone 表示这一轮结束（成功或失败）。
   */
  ai: {
    chat(input: AiChatInput): Promise<{ started: boolean }>
    cancel(requestId: string): Promise<boolean>
    /** 用当前设置（可临时覆盖）发一句「正常」验证连通性 */
    test(patch?: Partial<AiSettings>): Promise<AiTestResult>
    /** 云端 TTS（千问 CosyVoice）；系统语音在渲染进程用 speechSynthesis 直接播 */
    voice(text: string, patch?: Partial<VoiceSettings>): Promise<VoiceSynthResult>
    /** 说话转文字：dataUrl 是录音的 base64，复用模型 Key 走 /audio/transcriptions */
    transcribe(dataUrl: string, mime?: string): Promise<TranscribeResult>
    /** 图片转表格文本（拍照录入用），走多模态对话 */
    readImage(dataUrl: string, prompt?: string): Promise<ImageReadResult>
    /**
     * 多页图片一次读完：逐页完整转写。
     * 与 readImage 的区别是「不丢内容」——段落、填空、手写数字、思考题都要抄下来。
     */
    readImages(dataUrls: string[], prompt?: string): Promise<ImageReadResult>
    /** 报告智能体：让模型把一句话要求编成可执行计划（返回原始 JSON 文本） */
    planReport(input: AgentPlanInput): Promise<AgentPlanResult>
    /** 模板识别：从图片 / 文字里抽出报告结构（段落 + 空表格），返回草稿 */
    draftTemplate(input: TemplateDraftInput): Promise<TemplateDraftResult>
    /** 审核不通过：按用户意见把报告改一遍，只返回改动过的段落 */
    reviseReport(input: ReportReviseInput): Promise<ReportReviseResult>
    /**
     * MATLAB 脚本跑挂了，把报错交回模型改一遍。
     * 只返回改好的脚本，不写文件、不运行——重跑由渲染层决定。
     */
    fixMatlab(input: MatlabFixInput): Promise<MatlabFixResult>
    onDelta(callback: (payload: AiStreamDelta) => void): () => void
    onDone(callback: (payload: AiStreamDone) => void): () => void
  }
  attachment: {
    /** 把剪贴板/拖拽的图片写入报告附件目录，返回可用于正文的 lab-asset 地址 */
    save(input: AttachmentInput): Promise<AttachmentResult>
  }
  /**
   * 数据记录库：跨工具共享的数据池。
   * 计算器、误差分析、作图等都通过它读写同一批数据。
   */
  pool: {
    list(): Promise<PoolDataset[]>
    create(input: PoolCreateInput): Promise<PoolDataset>
    /** 整体覆盖保存（按 id upsert），返回归一化后的数据集 */
    save(dataset: PoolDataset): Promise<PoolDataset>
    remove(id: string): Promise<boolean>
    /** 导出 CSV；不传路径则弹出保存对话框 */
    exportCsv(input: { id: string; targetPath?: string }): Promise<ExportOutcome>
    /** 从 CSV 文件导入为一个新数据集；不传路径则弹出打开对话框 */
    importCsv(targetPath?: string): Promise<PoolDataset>
  }
  /** 通用文件写出：工具导出（如流程图 SVG）用，弹出系统保存对话框 */
  file: {
    save(input: SaveFileInput): Promise<ExportOutcome>
  }
  /**
   * 常量库：内置数据在 shared/constantsLibrary.ts（离线可用），
   * 这里只管「用户自建常量」与「联网查询」两件事。
   */
  constants: {
    listCustom(): Promise<CustomConstant[]>
    /** 按 id upsert，返回落库后的条目 */
    saveCustom(input: CustomConstantInput): Promise<CustomConstant>
    removeCustom(id: string): Promise<boolean>
    /** 联网查询元素 / 化合物；查不到返回 kind: 'miss' 而不是抛错 */
    lookup(query: string): Promise<OnlineConstantResult>
  }
  /**
   * 主界面对话。会话存在 <数据目录>/chats/<id>.json，
   * 消息结构对本地指令引擎与之后的 AI 是同一套。
   */
  chat: {
    /** 按最近更新时间倒序，只含摘要 */
    list(): Promise<ChatSessionSummary[]>
    get(id: string): Promise<ChatSession | null>
    create(input?: { title?: string }): Promise<ChatSession>
    /** 整体覆盖保存（消息只追加），返回更新后的摘要 */
    save(session: ChatSession): Promise<ChatSessionSummary>
    rename(id: string, title: string): Promise<ChatSessionSummary>
    remove(id: string): Promise<boolean>
  }
  /**
   * 本地 MATLAB：检测安装 -> 连接测试 -> 运行脚本。
   * 运行走 `matlab -batch`，脚本把图与 CSV 写到输出目录，主进程负责回收。
   */
  matlab: {
    detect(): Promise<MatlabDetection>
    getConfig(): Promise<MatlabConfig>
    saveConfig(patch: Partial<MatlabConfig>): Promise<MatlabConfig>
    /** 弹出系统文件选择框，取消返回 null */
    browse(): Promise<string | null>
    /** 不传 path 则用配置或自动检测到的第一个安装 */
    test(path?: string): Promise<MatlabTestResult>
    run(input: MatlabRunInput): Promise<MatlabRunResult>
    /** 终止当前运行，返回是否真的有进程在跑 */
    cancel(): Promise<boolean>
    openRunDir(dir: string): Promise<void>
    /** 项目列表（按最近修改排序） */
    listProjects(): Promise<MatlabProjectMeta[]>
    getProject(id: string): Promise<MatlabProject>
    createProject(input?: MatlabProjectCreateInput): Promise<MatlabProjectMeta>
    /** 保存脚本/改名/数据绑定；脚本写入项目目录的 main.m */
    saveProject(patch: MatlabProjectPatch): Promise<MatlabProjectMeta>
    duplicateProject(id: string, name?: string): Promise<MatlabProjectMeta>
    /** 删除项目目录（优先移入回收站） */
    deleteProject(id: string): Promise<boolean>
    openProjectDir(id: string): Promise<void>
    /** 打开项目时回读上次运行结果，没有返回 null */
    loadRun(runId: string): Promise<MatlabRunResult | null>
  }
  /**
   * 悬浮工具窗：把一个工具拎到独立的置顶小窗里，主窗口可以继续干别的。
   * 尺寸、吸边都由主进程裁决，渲染进程只发意图。
   */
  tool: {
    /** 打开（或切换）悬浮窗里的工具；已经开着就直接切过去 */
    open(toolId: string): Promise<ToolWindowState>
    close(): Promise<void>
    getState(): Promise<ToolWindowState>
    setTool(toolId: string): Promise<ToolWindowState>
    /** 按像素设置宽高，主进程会夹在允许区间内 */
    setSize(width: number, height: number): Promise<ToolWindowState>
    togglePin(): Promise<ToolWindowState>
    /** 不传侧边则按窗口当前位置就近吸附 */
    dock(side?: 'left' | 'right'): Promise<ToolWindowState>
    undock(): Promise<ToolWindowState>
    onState(callback: (state: ToolWindowState) => void): () => void
    /** 主窗口又点开了另一个工具时触发 */
    onLoadTool(callback: (toolId: string) => void): () => void
  }
  app: {
    info(): Promise<AppInfo>
    openDataDir(): Promise<void>
    /** 写系统剪贴板，返回是否成功 */
    copyText(text: string): Promise<boolean>
    /** 用系统浏览器打开 http(s) 链接（服务商控制台等） */
    openExternal(url: string): Promise<boolean>
    /** 把数据文件导出成 JSON 备份 */
    backup(): Promise<BackupResult>
    /** 按配置的更新源检查版本；feedUrl 可临时覆盖已保存的值 */
    checkUpdate(feedUrl?: string): Promise<UpdateCheckResult>
    /** 界面缩放，1 为原始大小 */
    setZoom(factor: number): Promise<number>
    /** 自绘窗口按钮：最小化 / 最大化（含还原）/ 关闭；返回最新状态 */
    windowAction(action: WindowAction): Promise<WindowState>
    /** 订阅最大化状态变化，返回取消订阅函数 */
    onWindowState(callback: (state: WindowState) => void): () => void
    /** 弹系统文件选择框；kind='image' 只让选图片。取消返回 [] */
    pickFiles(kind?: 'any' | 'image'): Promise<PickedFile[]>
    /** 清空报告 / 对话 / 数据集（设置不动）；返回各删了多少条 */
    clearData(input?: ClearDataInput): Promise<ClearDataResult>
    /** 订阅应用菜单动作，返回取消订阅函数 */
    onMenuAction(callback: (action: MenuAction) => void): () => void
  }
}
