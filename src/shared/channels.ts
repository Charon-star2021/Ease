/**
 * IPC 通道名集中声明。
 * 新增一个能力时：这里加常量 -> preload 暴露方法 -> main/ipc 注册 handler。
 */
export const CH = {
  report: {
    list: 'report:list',
    get: 'report:get',
    create: 'report:create',
    save: 'report:save',
    remove: 'report:remove',
    duplicate: 'report:duplicate',
    export: 'report:export'
  },
  template: {
    list: 'template:list',
    create: 'template:create',
    remove: 'template:remove',
    restoreBuiltin: 'template:restore-builtin',
    removedBuiltin: 'template:removed-builtin'
  },
  attachment: {
    save: 'attachment:save'
  },
  pool: {
    list: 'pool:list',
    create: 'pool:create',
    save: 'pool:save',
    remove: 'pool:remove',
    exportCsv: 'pool:export-csv',
    importCsv: 'pool:import-csv'
  },
  /** 通用文件写出：工具导出（流程图 SVG 等）走这里，避免各工具各加一个通道 */
  file: {
    save: 'file:save'
  },
  /** 常量库：自定义常量持久化 + 联网查询 */
  constants: {
    listCustom: 'constants:list-custom',
    saveCustom: 'constants:save-custom',
    removeCustom: 'constants:remove-custom',
    lookup: 'constants:lookup'
  },
  /** MATLAB：安装检测、连接测试、脚本运行与结果回收 */
  matlab: {
    detect: 'matlab:detect',
    getConfig: 'matlab:get-config',
    saveConfig: 'matlab:save-config',
    browse: 'matlab:browse',
    test: 'matlab:test',
    run: 'matlab:run',
    cancel: 'matlab:cancel',
    openRunDir: 'matlab:open-run-dir',
    /** 项目（脚本落盘在数据目录，供界面与后续 AI 接入共用） */
    listProjects: 'matlab:list-projects',
    getProject: 'matlab:get-project',
    createProject: 'matlab:create-project',
    saveProject: 'matlab:save-project',
    duplicateProject: 'matlab:duplicate-project',
    deleteProject: 'matlab:delete-project',
    openProjectDir: 'matlab:open-project-dir',
    /** 回读历史运行（run.json + out/ 里的图与表） */
    loadRun: 'matlab:load-run'
  },
  /** 主界面对话：会话按文件落盘，界面与之后的 AI 共用同一份消息结构 */
  chat: {
    list: 'chat:list',
    get: 'chat:get',
    create: 'chat:create',
    save: 'chat:save',
    rename: 'chat:rename',
    remove: 'chat:remove'
  },
  /** 悬浮工具窗：无边框置顶小窗，可调尺寸、贴边收起 */
  tool: {
    open: 'tool:open',
    close: 'tool:close',
    state: 'tool:state:get',
    setTool: 'tool:set-tool',
    setSize: 'tool:set-size',
    togglePin: 'tool:toggle-pin',
    dock: 'tool:dock',
    undock: 'tool:undock'
  },
  settings: {
    get: 'settings:get',
    update: 'settings:update',
    reset: 'settings:reset'
  },
  /** AI：对话走「发起 + 事件推送」，避免一次请求把 IPC 挂住几十秒 */
  ai: {
    chat: 'ai:chat',
    cancel: 'ai:cancel',
    test: 'ai:test',
    voice: 'ai:voice',
    /** 说话转文字（录音上传） */
    transcribe: 'ai:transcribe',
    /** 图片转表格文本（拍照录入） */
    readImage: 'ai:read-image',
    /** 多页图片一次读全：逐页完整转写（段落 + 表格 + 手写 + 思考题） */
    readImages: 'ai:read-images',
    /** 把一句话要求编排成报告计划（模板 + 段落文字 + 计算 DAG） */
    planReport: 'ai:plan-report',
    draftTemplate: 'ai:draft-template',
    /** MATLAB 脚本报错后让模型改一遍（自修复，只修不解释） */
    fixMatlab: 'ai:fix-matlab',
    /** 审核不通过：按用户意见把报告改一遍（只回改动过的段落） */
    reviseReport: 'ai:revise-report'
  },
  app: {
    info: 'app:info',
    openDataDir: 'app:open-data-dir',
    /** 走主进程剪贴板：比渲染进程的 navigator.clipboard 稳（不依赖窗口焦点与权限） */
    copyText: 'app:copy-text',
    /** 打开外部链接（服务商申请 Key 的页面） */
    openExternal: 'app:open-external',
    /** 导出备份 / 检查更新 / 界面缩放 */
    backup: 'app:backup',
    checkUpdate: 'app:check-update',
    setZoom: 'app:set-zoom',
    /** 自绘窗口按钮：最小化 / 最大化 / 关闭 */
    windowAction: 'app:window-action',
    /** 选附件：返回图片 dataURL / 文本正文 / 其它文件的元信息 */
    pickFiles: 'app:pick-files',
    /** 清空报告 / 对话 / 数据（恢复成干净状态） */
    clearData: 'app:clear-data'
  }
} as const

/** 主进程主动推送给渲染进程的事件 */
export const EVT = {
  menu: 'app:menu-action',
  reportsChanged: 'app:reports-changed',
  /** 悬浮窗状态变化（吸边 / 置顶 / 尺寸） */
  toolState: 'tool:state-changed',
  /** 已经开着悬浮窗时，又从主窗口打开了另一个工具 */
  toolLoad: 'tool:load-tool',
  /** AI 流式片段 / 结束 */
  aiDelta: 'ai:delta',
  aiDone: 'ai:done',
  /** 最大化 / 还原，自绘窗口按钮据此换图标 */
  windowState: 'app:window-state'
} as const

export type MenuAction = 'new-report' | 'new-chat' | 'save' | 'export-pdf' | 'settings' | 'about'

/** 自绘窗口按钮的动作；'state' 只读当前状态，不做任何改变 */
export type WindowAction = 'minimize' | 'toggle-maximize' | 'close' | 'state'

/** 窗口状态：最大化时按钮显示「还原」图标 */
export interface WindowState {
  maximized: boolean
  fullScreen: boolean
}