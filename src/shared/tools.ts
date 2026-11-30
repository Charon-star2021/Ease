/**
 * 基础工具注册表（三端共享）。
 *
 * 加一个新工具只需三步：
 *   1. 这里往 TOOLS 里加一条元数据；
 *   2. src/renderer/src/tools/<id>.tsx 写工具组件；
 *   3. src/renderer/src/tools/index.ts 的 TOOL_COMPONENTS 里登记一次。
 *
 * 元数据放在 shared 是为了让主进程也能读到这份清单
 * （例如将来做全局搜索、命令面板、工具结果写入报告）。
 */

export type ToolGroup = '实验规划' | '数据处理' | '单位换算' | '误差分析' | '建模与仿真' | '常用查询'

/** 分组展示顺序，未列出的分组会被忽略 */
export const TOOL_GROUPS: ToolGroup[] = [
  '实验规划',
  '数据处理',
  '单位换算',
  '误差分析',
  '建模与仿真',
  '常用查询'
]

export interface ToolMeta {
  /** 全局唯一，同时用作组件 key 与登记名，建议 kebab-case */
  id: string
  name: string
  /** 一句话说明，显示在列表项与工具面板头部 */
  description: string
  group: ToolGroup
  /** 检索关键词，建议带上中英文别名与符号 */
  keywords?: string[]
}

export const TOOLS: ToolMeta[] = [
  {
    id: 'calculator',
    name: '科学计算器',
    description: '标准与科学双模式，支持函数、常数、记忆与历史整理',
    group: '数据处理',
    keywords: [
      '计算器',
      'calculator',
      '科学计算',
      '三角函数',
      'sin',
      '对数',
      'log',
      '阶乘',
      '幂',
      '开方',
      '百分比',
      '排列组合',
      '记忆'
    ]
  },
  {
    id: 'data-pool',
    name: '数据记录库',
    description: '实验数据集中录入、统计与导出，所有工具共享同一份数据',
    group: '数据处理',
    keywords: [
      '数据',
      '记录',
      '录入',
      '统计',
      '平均值',
      '标准差',
      '不确定度',
      'csv',
      'excel',
      '语音',
      '拍照',
      '识别',
      '导入',
      '导出',
      '数据池'
    ]
  },
  {
    id: 'plotter',
    name: '绘图与数据拟合',
    description: '散点 / 折线作图，线性、多项式与非线性拟合，支持自定义公式与误差棒',
    group: '数据处理',
    keywords: [
      '绘图',
      '作图',
      '曲线',
      '图表',
      '拟合',
      '线性拟合',
      '最小二乘',
      '多项式',
      '指数',
      '对数',
      '高斯',
      '自定义拟合',
      '斜率',
      '截距',
      'r2',
      'r²',
      '残差',
      '误差棒',
      'plot',
      'fit',
      'curve'
    ]
  },
  {
    id: 'constants',
    name: '常量库',
    description: '物理化学常量与元素相对原子质量，支持联网查询与自定义常量',
    group: '常用查询',
    keywords: [
      '常量',
      '常数',
      '物理常量',
      '化学常量',
      '阿伏伽德罗',
      '气体常量',
      '普朗克',
      '光速',
      '元电荷',
      '玻尔兹曼',
      '法拉第',
      '原子量',
      '相对原子质量',
      '分子量',
      '摩尔质量',
      '元素',
      '周期表',
      '圆周率',
      'constants',
      'element',
      'atomic weight'
    ]
  },
  {
    id: 'sigfig',
    name: '有效数字修约',
    description: '全局或选中片段的位数审查，支持四舍六入五留双与不确定度末位对齐',
    group: '误差分析',
    keywords: [
      '有效数字',
      '修约',
      '位数',
      '四舍五入',
      '四舍六入五留双',
      '小数位',
      '不确定度',
      '对齐',
      '数值审查',
      '数据审查',
      '科学计数法',
      'significant',
      'round',
      'sigfig'
    ]
  },
  {
    id: 'validator',
    name: '数据校检',
    description: '格拉布斯、狄克逊、3σ、四分位与 MAD 多方法查坏点，可手动剔除',
    group: '误差分析',
    keywords: [
      '异常',
      '异常数据',
      '异常点',
      '坏点',
      '坏点检测',
      '离群',
      '异常值',
      '粗差',
      '数据校检',
      '数据检测',
      '校检',
      '格拉布斯',
      'grubbs',
      '狄克逊',
      'dixon',
      '3sigma',
      '3σ',
      '拉依达',
      '四分位',
      'iqr',
      'mad',
      '剔除',
      '清洗'
    ]
  },
  {
    id: 'matlab',
    name: 'MATLAB 建模与仿真',
    description: '连接本机 MATLAB，项目化管理建模脚本，跑 Simulink 仿真，图形与结果回插报告',
    group: '建模与仿真',
    keywords: [
      'matlab',
      'simulink',
      '建模',
      '仿真',
      '数学建模',
      '物理仿真',
      '项目',
      '新建项目',
      '脚本',
      'main.m',
      '微分方程',
      'ode45',
      '拟合',
      '插值',
      '矩阵',
      '电路',
      '单摆',
      '弹簧',
      '脚本',
      'm 文件',
      'plot'
    ]
  },
  {
    id: 'flow-planner',
    name: '实验流程规划',
    description: '上传题目、要求或课本照片，生成可编辑的实验流程图（AI 生成待接入）',
    group: '实验规划',
    keywords: [
      '流程',
      '流程图',
      '实验步骤',
      '规划',
      '设计',
      '思路',
      '课本',
      '拍照',
      '识别',
      'ai',
      'flowchart',
      'outline',
      '大纲'
    ]
  }
]

export function getTool(id: string): ToolMeta | undefined {
  return TOOLS.find((tool) => tool.id === id)
}
