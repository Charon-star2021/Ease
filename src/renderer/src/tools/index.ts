import type { ToolComponent } from './types'
import { CalculatorTool } from './calculator'
import { DataPoolTool } from './data-pool'
import { FlowPlannerTool } from './flow-planner'
import { PlotterTool } from './plotter'
import { ConstantsTool } from './constants'
import { SigfigTool } from './sigfig'
import { ValidatorTool } from './validator'
import { MatlabTool } from './matlab'

/**
 * 工具组件登记表：key 必须与 src/shared/tools.ts 里的 ToolMeta.id 一致。
 * 未登记的工具会在界面上提示「尚未接入」，不会白屏。
 */
export const TOOL_COMPONENTS: Record<string, ToolComponent> = {
  calculator: CalculatorTool,
  'data-pool': DataPoolTool,
  'flow-planner': FlowPlannerTool,
  plotter: PlotterTool,
  constants: ConstantsTool,
  sigfig: SigfigTool,
  validator: ValidatorTool,
  matlab: MatlabTool
}

export function getToolComponent(id: string): ToolComponent | null {
  return TOOL_COMPONENTS[id] ?? null
}
