import { matlabHighlights } from './chatToolRun'

/**
 * 把 MATLAB / Simulink 最近一次运行的结果压成一段文字，喂给报告计划。
 *
 * 为什么需要它：用户在 MATLAB 栏目里跑完仿真，然后在对话里说「根据内容生成实验报告」。
 * 计划和聊天是两条链路，计划只拿到「这句话 + 模板 + 附件」，看不到跑出来的数，
 * 于是给出一份 0 个计算步骤的空计划——上一版就是这么坏的。
 */

/** 只取紧跟关键词的运行：跑一个无关实验时不该污染别的报告 */
const HINT = /仿真|simulink|matlab|模型|建模|曲线|拟合|数据/i

function csvBlock(header: string[], rows: string[][], limit: number): string {
  const head = header.join(',')
  const body = rows.slice(0, limit).map((row) => row.join(','))
  return [head, ...body].join('\n')
}

export interface MatlabDigestOptions {
  /** 用户这句话和上文，用来判断要不要掺进来 */
  text?: string
  /** 只认这么久以内的运行；默认 6 小时 */
  maxAgeMs?: number
}

/** 没有可用的运行记录时返回空串 */
export async function latestMatlabDigest(options: MatlabDigestOptions = {}): Promise<string> {
  try {
    const projects = await window.api.matlab.listProjects()
    const runs = projects
      .filter((project) => project.lastRun)
      .sort((a, b) => (b.lastRun?.at ?? 0) - (a.lastRun?.at ?? 0))
    if (runs.length === 0) return ''

    const maxAge = options.maxAgeMs ?? 6 * 60 * 60 * 1000
    const newest = runs[0]
    const at = newest.lastRun?.at ?? 0
    if (maxAge > 0 && Date.now() - at > maxAge) return ''

    const relevant = options.text ? HINT.test(options.text) : true
    if (!relevant) return ''

    const run = await window.api.matlab.loadRun(newest.lastRun?.runId ?? '')
    if (!run || !run.ok) return ''

    const parts: string[] = []
    parts.push(`【MATLAB 仿真结果】项目「${newest.name}」最近一次运行（${run.message || '成功'}）。`)

    const highlights = matlabHighlights(run.stdout)
    if (highlights.length > 0) {
      parts.push(`关键结果：\n${highlights.join('\n')}`)
    }

    const first = run.tables[0]
    if (first && first.header.length > 0) {
      const total = first.rows.length
      parts.push(
        `数据表${total > 40 ? `（共 ${total} 行，这里给前 40 行）` : '（全部）'}：\n${csvBlock(
          first.header,
          first.rows,
          40
        )}`
      )
    }

    parts.push(
      '说明：这些数字来自本机 MATLAB 实际运行，不是编的。写报告时按上面的数走，不要另编数据。'
    )
    return parts.join('\n\n').slice(0, 6000)
  } catch {
    // 读不到就当没有，不能让计划生成挂掉
    return ''
  }
}
