import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { ClearDataInput, ClearDataResult } from '@shared/types'
import { mutate } from '../store/database'
import { getDataDir } from '../store/paths'
import * as chatService from './chatService'

/**
 * 清空内容（不动设置）。
 *
 * 用途有两个：
 *   1) 交付前把测试留下的报告 / 对话 / 数据集清干净；
 *   2) 用户自己想「从零开始」时，设置页里有按钮。
 * 只删内容，不碰 profile、AI Key、主题这些——那些是用户的配置，不是测试数据。
 */
export function clearData(input?: ClearDataInput): ClearDataResult {
  const want = {
    reports: input?.reports ?? true,
    chats: input?.chats ?? true,
    datasets: input?.datasets ?? true,
    attachments: input?.attachments ?? false
  }

  const result: ClearDataResult = { reports: 0, chats: 0, datasets: 0 }

  if (want.chats) {
    for (const session of chatService.listChats()) {
      if (chatService.deleteChat(session.id)) result.chats += 1
    }
  }

  if (want.reports || want.datasets) {
    mutate((state) => {
      if (want.reports) {
        result.reports = state.reports.length
        state.reports = []
      }
      if (want.datasets) {
        result.datasets = state.dataSets.length
        state.dataSets = []
      }
      return null
    })
  }

  if (want.attachments) {
    // 报告删了之后图片没人引用，一并清掉；数据目录里的其它文件不动
    try {
      rmSync(join(getDataDir(), 'attachments'), { recursive: true, force: true })
    } catch {
      /* 清不掉不影响主流程 */
    }
  }

  return result
}
