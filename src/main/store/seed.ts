/**
 * 首次启动的示例内容。
 *
 * 原则：**只给一份示例报告 + 一段示例对话**，够看清长什么样就行；
 * 基础工具（数据记录库、绘图、修约…）一律不给示例数据，避免用户以为那是自己的实验数据。
 * 只在新装（数据文件不存在 / 会话目录不存在）时写入，用户删掉后不会再回来。
 */

import type { ChatSession, Report } from '@shared/types'

function daysAgo(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return date.toISOString()
}

function isoDate(days: number): string {
  return daysAgo(days).slice(0, 10)
}

export const SEED_REPORT: Report = {
  id: 'rpt-example-photoelectric',
  title: '示例 · 光电效应测普朗克常量',
  status: 'draft',
  meta: {
    course: '大学物理实验',
    author: '',
    studentId: '',
    group: '',
    instructor: '',
    experimentDate: isoDate(2)
  },
  sections: [
    {
      id: 'sec-purpose',
      type: 'purpose',
      title: '实验目的',
      content:
        '1. 观察光电效应现象，理解截止电压与入射光频率的关系；\n2. 用不同波长的单色光测截止电压，作 U₀–ν 图求普朗克常量 h；\n3. 由直线的截距估算逸出功。'
    },
    {
      id: 'sec-principle',
      type: 'principle',
      title: '实验原理',
      content:
        '爱因斯坦光电方程为 hν = W + eU₀，其中 W 为阴极材料的逸出功，U₀ 为截止电压。\n' +
        '把方程改写为 U₀ = (h/e)·ν − W/e：U₀ 与 ν 成线性关系，斜率 k = h/e，\n' +
        '因此 h = e·k。电子的电荷量取 e = 1.602 176 634 × 10⁻¹⁹ C。'
    },
    {
      id: 'sec-apparatus',
      type: 'apparatus',
      title: '实验仪器',
      content: '光电效应实验仪、汞灯与滤光片（365 / 405 / 436 / 546 / 577 nm）、微电流计、暗箱。'
    },
    {
      id: 'sec-procedure',
      type: 'procedure',
      title: '实验步骤',
      content:
        '1. 预热汞灯 10 min，装入 365 nm 滤光片，遮住光路调零；\n' +
        '2. 缓慢调节反向电压，电流刚降到零（≤ 1 pA）时记录电压，即截止电压 U₀；\n' +
        '3. 换其余四片滤光片重复上一步，每种波长测三次取平均；\n' +
        '4. 用 U₀–ν 作图，线性拟合求斜率。'
    },
    {
      id: 'sec-analysis',
      type: 'analysis',
      title: '数据处理',
      content:
        '对五个波长点做最小二乘拟合，斜率 k ≈ 4.1 × 10⁻¹⁵ V·s，\n' +
        '由此 h = e·k ≈ 6.6 × 10⁻³⁴ J·s，与公认值 6.626 × 10⁻³⁴ J·s 的相对偏差在 1% 量级。\n' +
        '截距为负，对应 −W/e，可反推逸出功约 1.9 eV。'
    },
    {
      id: 'sec-conclusion',
      type: 'conclusion',
      title: '结论与讨论',
      content:
        '截止电压与入射光频率呈良好线性关系，验证了爱因斯坦光电方程。\n' +
        '主要误差来源：暗电流与阳极反向电流使「电流归零」的判断偏保守，短波一侧更明显。'
    }
  ],
  tables: [
    {
      id: 'tbl-photoelectric',
      name: '截止电压与频率',
      columns: [
        { key: 'lambda', label: '波长 λ', unit: 'nm' },
        { key: 'nu', label: '频率 ν', unit: '10¹⁴ Hz' },
        { key: 'u0', label: '截止电压 U₀', unit: 'V' }
      ],
      rows: [
        { lambda: '365', nu: '8.21', u0: '1.492' },
        { lambda: '405', nu: '7.41', u0: '1.152' },
        { lambda: '436', nu: '6.88', u0: '0.938' },
        { lambda: '546', nu: '5.49', u0: '0.372' },
        { lambda: '577', nu: '5.20', u0: '0.256' }
      ]
    }
  ],
  tags: ['光学', '示例'],
  createdAt: daysAgo(2),
  updatedAt: daysAgo(2)
}

export const SEED_CHAT: ChatSession = {
  id: 'chat-example-welcome',
  title: '示例 · 从数据到报告',
  createdAt: daysAgo(2),
  updatedAt: daysAgo(2),
  messages: [
    {
      id: 'msg-example-1',
      role: 'user',
      text: '光电效应的数据我测完了，接下来该做什么？',
      at: daysAgo(2)
    },
    {
      id: 'msg-example-2',
      role: 'assistant',
      engine: 'local',
      at: daysAgo(2),
      text:
        '按「先算、再画、后写」三步走比较稳：\n' +
        '1. 把截止电压和频率录进「数据记录库」，后面所有工具都读这份数据；\n' +
        '2. 用「绘图与数据拟合」作 U₀–ν 图并做最小二乘拟合，斜率乘电子电荷量就是 h；\n' +
        '3. 新建报告，把图表和数据表导入对应段落。\n' +
        '要现在打开数据记录库吗？',
      actions: [{ kind: 'open-tool', toolId: 'data-pool', name: '数据记录库' }],
      suggestions: ['帮我看一下有效数字怎么取', '拟合的相关系数多少算合格']
    }
  ]
}
