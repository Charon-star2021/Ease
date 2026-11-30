import type { AppSettings, DataColumn, SectionType, Template } from './types'
import { AI_DEFAULT_SETTINGS, VOICE_DEFAULT_SETTINGS } from './ai'

/** 数据文件版本：1 → 2 把「最大输出 = 2048」迁到「不限」（见 store/database.ts） */
export const DATA_VERSION = 2

export const DEFAULT_SETTINGS: AppSettings = {
  author: '',
  studentId: '',
  school: '',
  department: '',
  instructor: '',
  email: '',
  course: '',
  autoSave: true,
  startView: 'chat',
  defaultTemplateId: 'tpl-general',
  showRecentChats: true,
  showStarters: true,
  theme: 'light',
  accent: 'classic',
  zoom: 1,
  motion: true,
  language: 'zh-CN',
  updateChannel: 'stable',
  updateFeedUrl: '',
  ai: { ...AI_DEFAULT_SETTINGS },
  voice: { ...VOICE_DEFAULT_SETTINGS }
}

const col = (key: string, label: string, unit?: string): DataColumn => ({ key, label, unit })

/** 内置模板：首次启动写入本地数据，之后可通过「基于模板新建」派生自定义模板 */
export const BUILTIN_TEMPLATES: Template[] = [
  {
    id: 'tpl-general',
    name: '通用实验报告',
    description: '适用于大多数理工科课程实验，含目的、原理、器材、步骤、数据、分析与结论。',
    builtin: true,
    sections: [
      { type: 'purpose', title: '实验目的', content: '' },
      { type: 'principle', title: '实验原理', content: '' },
      { type: 'apparatus', title: '实验器材', content: '' },
      { type: 'procedure', title: '实验步骤', content: '' },
      { type: 'data', title: '数据记录', content: '' },
      { type: 'analysis', title: '数据处理与分析', content: '' },
      { type: 'custom', title: '误差分析', content: '' },
      { type: 'conclusion', title: '实验结论', content: '' }
    ],
    tables: [
      {
        name: '原始数据记录',
        columns: [col('c1', '测量序号'), col('c2', '测量值', ''), col('c3', '不确定度', '')]
      }
    ]
  },
  {
    id: 'tpl-physics',
    name: '大学物理实验',
    description: '面向大学物理实验课程，突出原始数据、逐差法处理与不确定度评定。',
    builtin: true,
    sections: [
      { type: 'purpose', title: '实验目的', content: '' },
      { type: 'principle', title: '实验原理与公式', content: '' },
      { type: 'apparatus', title: '仪器与用具', content: '' },
      { type: 'procedure', title: '实验内容与步骤', content: '' },
      { type: 'data', title: '原始数据', content: '' },
      { type: 'analysis', title: '数据处理', content: '' },
      { type: 'custom', title: '不确定度评定', content: '' },
      { type: 'custom', title: '误差来源分析', content: '' },
      { type: 'conclusion', title: '结论与讨论', content: '' }
    ],
    tables: [
      {
        name: '测量数据表',
        columns: [col('c1', '次数 n'), col('c2', 'x₁'), col('c3', 'x₂'), col('c4', '平均值')]
      },
      {
        name: '不确定度计算',
        columns: [col('c1', '分量'), col('c2', '类型'), col('c3', '数值'), col('c4', '备注')]
      }
    ]
  },
  {
    id: 'tpl-chemistry',
    name: '化学 / 生物实验',
    description: '包含试剂清单、实验现象记录与安全注意事项，适合湿实验课程。',
    builtin: true,
    sections: [
      { type: 'purpose', title: '实验目的', content: '' },
      { type: 'principle', title: '实验原理', content: '' },
      { type: 'apparatus', title: '试剂与仪器', content: '' },
      { type: 'procedure', title: '实验步骤', content: '' },
      { type: 'data', title: '实验现象与数据记录', content: '' },
      { type: 'analysis', title: '结果分析', content: '' },
      { type: 'custom', title: '安全与环保注意事项', content: '' },
      { type: 'conclusion', title: '实验结论', content: '' }
    ],
    tables: [
      {
        name: '试剂清单',
        columns: [col('c1', '试剂名称'), col('c2', '浓度'), col('c3', '用量'), col('c4', '备注')]
      },
      {
        name: '现象记录',
        columns: [col('c1', '时间'), col('c2', '操作'), col('c3', '现象'), col('c4', '结论')]
      }
    ]
  },
  {
    id: 'tpl-circuit',
    name: '电路与电子实验',
    description: '含元件清单、仪器设置与波形/参数记录表，适合模电、数电与电路实验。',
    builtin: true,
    sections: [
      { type: 'purpose', title: '实验目的', content: '' },
      { type: 'principle', title: '实验原理与电路图', content: '' },
      { type: 'apparatus', title: '元件与仪器', content: '' },
      { type: 'procedure', title: '实验步骤', content: '' },
      { type: 'data', title: '参数测量记录', content: '' },
      { type: 'analysis', title: '波形与数据分析', content: '' },
      { type: 'conclusion', title: '实验结论', content: '' }
    ],
    tables: [
      {
        name: '元件清单',
        columns: [col('c1', '元件'), col('c2', '型号/参数'), col('c3', '数量')]
      },
      {
        name: '测量记录',
        columns: [col('c1', '测试点'), col('c2', '理论值'), col('c3', '实测值'), col('c4', '相对误差')]
      }
    ]
  }
]

/** 段落类型的中文名：新建段落时当下拉选项，也用作默认标题 */
export const SECTION_LABEL: Record<SectionType, string> = {
  purpose: '实验目的',
  principle: '实验原理与公式',
  apparatus: '仪器与用具',
  procedure: '实验内容与步骤',
  data: '原始数据',
  analysis: '数据处理',
  conclusion: '结论与讨论',
  custom: '自定义段落'
}

/** 编辑器中的段落占位提示 */
export const SECTION_PLACEHOLDER: Record<string, string> = {
  purpose: '说明本次实验希望验证什么、掌握什么方法……',
  principle: '写出关键公式与推导思路，可标注符号含义……',
  apparatus: '列出仪器名称、型号、量程与精度……',
  procedure: '按步骤编号描述操作过程，便于他人复现……',
  data: '粘贴或录入实验原始数据，并注明单位与条件……',
  analysis: '说明数据处理方法（如作图法、逐差法）及结果……',
  conclusion: '总结结论，回答实验目的是否达成，讨论异常现象……',
  custom: '在此填写本段落内容……'
}
