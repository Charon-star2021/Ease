export const APP_NAME = 'EaseLab'

/** 对话助手（小易）：名字与头像字符集中在常量里，界面各处只引用这两个值 */
export const ASSISTANT_NAME = '小易'
export const ASSISTANT_MARK = 'e'

/** 应用副标题，侧栏与设置页共用 */
export const APP_TAGLINE = '实验报告工作台'

/** 报告状态的中文标签，主进程导出与渲染进程共用 */
export const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  completed: '已完成'
}

/** 图片附件使用的自定义协议（main 注册，renderer 直接 <img src>） */
export const ASSET_SCHEME = 'lab-asset'

/** 单张图片上限 12MB，超出直接拒绝，避免把数据文件拖垮 */
export const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024

export const ALLOWED_IMAGE_MIME = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp'
] as const

/** 正文语法提示，编辑器与文档共用 */
export const SYNTAX_HINT =
  '支持 $行内公式$ 与 $$块级公式$$，图片可直接粘贴或拖入正文'

/**
 * 工具类功能（如实验流程规划里上传的课本照片）复用的附件目录标识。
 * 附件按「报告 id」分目录存放，工具没有报告，就用这个固定 id 单独占一个目录；
 * 它不参与报告删除时的级联清理。
 */
export const TOOLBOX_ASSET_SCOPE = 'toolbox'
