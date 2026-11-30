import type { Entry } from './type'
import { COMMON } from './common'
import { SETTINGS } from './settings'
import { PAGES } from './pages'
import { CALCULATOR } from './calculator'
import { SIGFIG } from './sigfig'
import { VALIDATOR } from './validator'
import { CONSTANTS } from './constants'
import { DATA_POOL } from './dataPool'
import { FLOW } from './flow'
import { PLOTTER } from './plotter'
import { MATLAB } from './matlab'
import { ACCENTS } from './accents'
import { TOOLS_META } from './toolsMeta'
import { APP_SHELL } from './appShell'
import { CONSTANT_LIB } from './constantLib'
import { ENGINES } from './engines'
import { AGENT } from './agent'

/**
 * 全部短语词条。
 * 同一句中文在多处出现时只登记一次（先登记者优先），
 * 所以顺序不重要，但别在两处写不同的译文。
 */
export const ENTRIES: Entry[] = [
  ...COMMON,
  ...ACCENTS,
  ...SETTINGS,
  ...PAGES,
  ...CALCULATOR,
  ...SIGFIG,
  ...VALIDATOR,
  ...CONSTANTS,
  ...DATA_POOL,
  ...FLOW,
  ...PLOTTER,
  ...MATLAB,
  ...TOOLS_META,
  ...APP_SHELL,
  ...CONSTANT_LIB,
  ...ENGINES,
  ...AGENT
]
