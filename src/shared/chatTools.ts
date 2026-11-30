import type { ChatToolCall, ChatToolId } from './types'

/**
 * 对话里可即时执行的工具（「工具调用」协议）。
 *
 * 和 tools.ts 里的基础工具是同一批能力，区别在**谁动手**：
 *   · tools.ts 描述的是「有个工具页，用户去点」；
 *   · 这里描述的是「模型可以直接调用，结果贴在对话里」。
 *
 * 三件事写在一起，改一处就不会跑偏：
 *   1. CHAT_TOOLS —— 干什么、参数怎么给（渲染层与提示词共用）；
 *   2. CHAT_TOOL_SPEC —— 压成提示词的那一段；
 *   3. normalizeChatToolCalls —— 把模型吐的 JSON 校验成合法的调用。
 */

export const CHAT_TOOL_IDS: ChatToolId[] = [
  'pool.save',
  'plot.line',
  'stats.summary',
  'fit.line',
  'sigfig.round',
  'calc.eval',
  'outlier.check',
  'constant.lookup',
  'matlab.run',
  'matlab.result'
]

const ID_SET = new Set<string>(CHAT_TOOL_IDS)

export interface ChatToolMeta {
  id: ChatToolId
  /** 界面上的短名（执行结果卡片的标题兜底） */
  label: string
  /** 一句话说明，进提示词 */
  summary: string
}

export const CHAT_TOOLS: ChatToolMeta[] = [
  {
    id: 'pool.save',
    label: '录入数据记录库',
    summary: '建表并把数据写进数据记录库（一步到位，用户不用再粘贴）'
  },
  {
    id: 'plot.line',
    label: '直接作图',
    summary: '就地画散点/折线图，可叠加线性拟合，图直接显示在对话里'
  },
  {
    id: 'stats.summary',
    label: '统计',
    summary: '一组数的 n / 均值 / 标准差 / A 类不确定度 / 极值'
  },
  { id: 'fit.line', label: '拟合', summary: '给出斜率、截距、R² 等拟合参数（不出图）' },
  { id: 'sigfig.round', label: '修约', summary: '按有效数字或小数位修约' },
  { id: 'calc.eval', label: '算式求值', summary: '算一个表达式（支持函数、常量、科学计数法）' },
  { id: 'outlier.check', label: '异常值检测', summary: '按多种判据找可疑数据点' },
  { id: 'constant.lookup', label: '查常量', summary: '查物理/化学常量与元素数据（离线库）' },
  {
    id: 'matlab.run',
    label: '跑 MATLAB / Simulink',
    summary: '把脚本交给本机 MATLAB 执行（可建 Simulink 模型并仿真），出图、出表、出数字'
  },
  {
    id: 'matlab.result',
    label: '读仿真结果',
    summary: '读取 MATLAB 栏目里最近一次运行的结果（表与关键数字），不用用户复述'
  }
]

export function chatToolLabel(id: ChatToolId): string {
  return CHAT_TOOLS.find((tool) => tool.id === id)?.label ?? id
}

/**
 * 提示词里的工具清单。
 *
 * 写法上刻意「示例优先」：模型照着示例抄参数最不容易出错，
 * 只描述字段名它经常把 rows 写成对象、把 points 写成 {x:[],y:[]}。
 */
export const CHAT_TOOL_SPEC = `很多事你可以直接做完，不用给做法、更不要让用户自己去点。需要动手时在 easyactions 里加一个
{"kind":"tool-call","toolId":"…","args":{…}}，它会被立即执行，结果直接显示在对话里（图、表、数字都会回显）。
一次最多 3 个；先调用工具，再用一两句话解释结果。

· pool.save —— 建表并把数据写进「数据记录库」（建表 + 录入一步完成）
  {"kind":"tool-call","toolId":"pool.save","args":{"name":"三线摆 T²—J","note":"可空","columns":[{"label":"摆长 s","unit":"mm"},{"label":"周期 T","unit":"s"},{"label":"T²","unit":"s²"}],"rows":[["80","1.639","2.6863"],["60","1.324","1.7530"]]}}
  · 用户说「录入 / 存进 / 记到数据记录库」「建一张表」「做成表格」时用它；
  · rows 每行按 columns 的顺序、全部用字符串，数字后面不要带单位；
  · 绝不要输出 CSV 让用户自己去粘贴，也不要用 open-tool 打发用户。
· plot.line —— 直接在对话里画图（可带线性拟合，图会显示出来）
  {"kind":"tool-call","toolId":"plot.line","args":{"title":"T²—J 关系","xLabel":"J","yLabel":"T²","xUnit":"kg·m²","yUnit":"s²","points":[[13.124,2.6863],[7.524,1.7530]],"fit":true}}
  · 用户说「画图 / 作图 / 画条曲线 / 拟合一下看看 / 看看趋势」时用它；
  · points 是 [[x,y],…] 的数组，x 在前；要拟合就带 "fit":true。
· stats.summary —— 统计一组数
  {"kind":"tool-call","toolId":"stats.summary","args":{"label":"摆长","values":[80,60,50,40,30]}}
· fit.line —— 只要拟合参数，不要图
  {"kind":"tool-call","toolId":"fit.line","args":{"x":[1,2,3],"y":[2.1,3.9,6.2],"model":"linear"}}
· sigfig.round —— 修约
  {"kind":"tool-call","toolId":"sigfig.round","args":{"value":"6.50804e-34","digits":4}}
· calc.eval —— 算式求值
  {"kind":"tool-call","toolId":"calc.eval","args":{"expression":"6.626e-34*3e8/(5.461e-7)"}}
· outlier.check —— 找异常值
  {"kind":"tool-call","toolId":"outlier.check","args":{"values":[1.02,1.03,1.01,1.55,1.02]}}
· constant.lookup —— 查常量 / 元素
  {"kind":"tool-call","toolId":"constant.lookup","args":{"name":"普朗克常量"}}
· matlab.run —— 让本机 MATLAB 真的跑一遍（可以建 Simulink 模型并仿真）——**这是唯一真能跑起来的路径**
  {"kind":"tool-call","toolId":"matlab.run","args":{"name":"曲柄滑块运动仿真","code":"% MATLAB 脚本，原样交给 matlab -batch"}}
  · 用户说「用 Simulink 做仿真」「用 MATLAB 算一下」「跑个仿真」「建个模型」时用它；
  · 脚本里可以直接用这三个变量：easyDataFile（外部数据 csv 的路径）、easyOutDir（结果目录）、easyRunDir；
  · 要出表：把 csv 写进 easyOutDir，例如 T = table(...); writetable(T, fullfile(easyOutDir,'result.csv'));（最多收 3 张）
  · 要出图：直接 plot / figure，运行结束会自动导出当前打开的图（最多 8 张），不需要 saveas
  · 关键结果用 fprintf('k = %.6g\\n', k) 打出来，会回显在对话里，也方便接着写报告
  · Simulink 用 new_system / add_block / set_param / sim 即可；仿真完把输出整理成 csv 写进 easyOutDir
  · Simulink 取结果：先 set_param(mdl,'SaveFormat','Array','SaveOutput','on') 再 out = sim(mdl)，
    此后 out.yout 每列一个输出口、out.tout 是时间列；不要对 SimulationOutput 直接索引（这一步最容易猜错）
  · 脚本是无人值守跑的：不要 open_system（没有界面）、不要 input/pause、不要死循环
· matlab.result —— 读 MATLAB 栏目里最近一次运行的结果
  {"kind":"tool-call","toolId":"matlab.result","args":{"project":"曲柄滑块"}}
  · 用户说「结果在 MATLAB 栏目里」「按刚才跑出来的结果」时用它，不要反问用户要数据；project 留空就取最近一次运行

判断顺序：能从用户这句话里直接拿到数，就直接调工具把活干完；
只有真正缺数据（比如用户只说「录一下」却没说数据是什么）时才反问。`

/** 只保留白名单内、参数是对象的调用；最多 3 个，避免一次刷屏 */
export function normalizeChatToolCalls(value: unknown): ChatToolCall[] {
  if (!Array.isArray(value)) return []
  const calls: ChatToolCall[] = []

  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const toolId = typeof item.toolId === 'string' ? item.toolId : ''
    if (!ID_SET.has(toolId)) continue
    const args = item.args
    if (!args || typeof args !== 'object' || Array.isArray(args)) continue

    // 参数是模型自由发挥的，这里只防「整段原文塞进来撑爆会话」
    let size = 0
    try {
      size = JSON.stringify(args).length
    } catch {
      continue
    }
    if (size > 24_000) continue

    calls.push({
      toolId: toolId as ChatToolId,
      args: args as Record<string, unknown>,
      title: typeof item.title === 'string' ? item.title.slice(0, 40) : undefined
    })
    if (calls.length >= 3) break
  }

  return calls
}
