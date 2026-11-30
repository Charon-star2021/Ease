import { useState } from 'react'
import type { AgentPlanCard } from '@shared/agent'
import { Icon } from './Icon'
import { cx } from '../lib/format'
import { tx } from '../lib/text'

/**
 * 对话里的「报告计划」卡片。
 *
 * 交互刻意只有一次点击：模型给了一份计划和几个可替换的模板，
 * 用户点某个模板 = 同意开工，紧接着自动跑完 DAG、填好报告、打开编辑器。
 * 期间不需要再确认任何东西——这是这个功能存在的意义。
 */
export function PlanCard({
  card,
  onRun,
  onOpen
}: {
  card: AgentPlanCard
  onRun: (templateId: string) => void
  onOpen: (reportId: string) => void
}) {
  const [picked, setPicked] = useState(card.plan.templateId)
  const running = card.status === 'running'
  const done = card.status === 'done'
  const failed = card.status === 'failed'
  const locked = running || done

  const total = card.total || card.plan.steps.length + card.plan.texts.length
  const percent = total > 0 ? Math.min(100, Math.round((card.done / total) * 100)) : 0

  return (
    <div className={cx('plan-card', running && 'running', done && 'done', failed && 'failed')}>
      <div className="plan-head">
        <Icon name="flow" size={14} />
        <span className="plan-head-title">{tx('报告计划')}</span>
        <span className="plan-badge">
          {running
            ? tx('执行中 {v1}/{v2}', { v1: card.done, v2: total })
            : done
              ? tx('已完成')
              : failed
                ? tx('中断')
                : tx('待开始')}
        </span>
      </div>

      <div className="plan-title">{card.plan.title}</div>
      {card.plan.reason ? <p className="plan-reason">{card.plan.reason}</p> : null}

      <div className="plan-block">
        <span className="plan-block-label">{tx('用哪个模板')}</span>
        <div className="plan-templates">
          {card.options.map((option) => (
            <button
              key={option.id}
              type="button"
              className={cx('plan-template', picked === option.id && 'on')}
              disabled={locked}
              title={option.description}
              onClick={() => setPicked(option.id)}
            >
              <b>{tx(option.name)}</b>
              <em>{tx(option.description)}</em>
            </button>
          ))}
        </div>
      </div>

      {card.plan.steps.length > 0 ? (
        <div className="plan-block">
          <span className="plan-block-label">{tx('自动化步骤')}</span>
          <ol className="plan-steps">
            {card.plan.steps.map((step, index) => {
              const state =
                done || (running && index < card.done)
                  ? 'ok'
                  : running && index === card.done
                    ? 'now'
                    : 'wait'
              return (
                <li key={step.id} className={cx('plan-step', state)}>
                  <i />
                  <span>{step.title}</span>
                </li>
              )
            })}
          </ol>
        </div>
      ) : null}

      {running ? (
        <div className="plan-progress">
          <div className="plan-progress-bar">
            <span style={{ width: `${percent}%` }} />
          </div>
          <span className="plan-progress-text">
            {card.log && card.log.length > 0 ? card.log[card.log.length - 1] : tx('准备中…')}
          </span>
        </div>
      ) : null}

      {done && card.reportId ? (
        <div className="plan-foot">
          <span className="plan-done-hint">{tx('报告已生成，段落与数据表都已填好。')}</span>
          <button
            type="button"
            className="plan-run"
            onClick={() => onOpen(card.reportId as string)}
          >
            <Icon name="doc" size={13} />
            {tx('打开报告')}
          </button>
        </div>
      ) : failed ? (
        <div className="plan-foot">
          <span className="plan-error">{card.error ?? tx('执行中断')}</span>
          <button type="button" className="plan-run ghost" onClick={() => onRun(picked)}>
            <Icon name="play" size={13} />
            {tx('重试一次')}
          </button>
        </div>
      ) : (
        <div className="plan-foot">
          <span className="plan-done-hint">{tx('点模板即开工，之后全自动，不用再确认。')}</span>
          <button
            type="button"
            className="plan-run"
            disabled={running}
            onClick={() => onRun(picked)}
          >
            <Icon name="spark" size={13} />
            {running ? tx('生成中…') : tx('生成报告')}
          </button>
        </div>
      )}
    </div>
  )
}
