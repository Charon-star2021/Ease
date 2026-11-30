import { execFile, spawn, type ChildProcess } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { dialog, shell } from 'electron'
import { mt } from '../lib/i18n'
import { parseCsv } from '@shared/dataPool'
import type {
  MatlabConfig,
  MatlabDetection,
  MatlabFigure,
  MatlabInstall,
  MatlabProject,
  MatlabRunInput,
  MatlabRunResult,
  MatlabTable,
  MatlabTestResult
} from '@shared/types'
import { getDataDir } from '../store/paths'
import { getProject, listProjects, noteRun } from './matlabProjects'

/**
 * 本地 MATLAB 连接服务。
 *
 * 为什么走 `matlab -batch` 而不是 Engine API：
 *   Engine API 需要匹配版本的 Python/C++ 运行库，学生机器上装不齐；
 *   `-batch` 只要 MATLAB 本身在，任何版本都能跑，退出码/标准输出也足够做结果回收。
 * 代价是每次运行冷启动一次 MATLAB（首次 10～30 秒），界面上会明确提示。
 *
 * 结果回收约定（与 shared/matlab.ts 的模板一致）：
 *   <run>/out/*.png   -> 图形，转成 data URL 给渲染进程
 *   <run>/out/*.csv   -> 结果表，解析后可直接存入数据记录库
 */

const CONFIG_FILE = 'matlab-config.json'
const RUNS_DIR = 'matlab-runs'
const MAX_RUNS = 20
const MAX_CODE = 200_000
const DEFAULT_TIMEOUT = 300

let activeRun: ChildProcess | null = null
let activeCanceled = false
let detectCache: { at: number; value: MatlabDetection } | null = null

/* -------------------------------- 基础工具 -------------------------------- */

function runsDir(): string {
  const dir = join(getDataDir(), RUNS_DIR)
  mkdirSync(dir, { recursive: true })
  return dir
}

function runCommand(
  command: string,
  args: string[],
  timeout = 8000
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolvePromise) => {
    try {
      execFile(
        command,
        args,
        { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
        (error, stdout, stderr) => {
          const code =
            error && typeof (error as NodeJS.ErrnoException & { code?: number }).code === 'number'
              ? Number((error as NodeJS.ErrnoException & { code?: number }).code)
              : error
                ? -1
                : 0
          resolvePromise({ stdout: stdout ?? '', stderr: stderr ?? '', code })
        }
      )
    } catch (error) {
      // 沙箱/安全软件可能直接拒绝 spawn（EPERM），不能让整个检测流程挂掉
      resolvePromise({
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        code: -1
      })
    }
  })
}

function decodeOutput(buffer: Buffer): string {
  if (buffer.length === 0) return ''
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      // 中文 Windows 上 MATLAB 的 stdout 常是 GBK；Electron 自带完整 ICU
      return new TextDecoder('gbk').decode(buffer)
    } catch {
      return buffer.toString('utf8')
    }
  }
}

/* --------------------------------- 配置 --------------------------------- */

const DEFAULT_CONFIG: MatlabConfig = { matlabPath: '', timeoutSec: DEFAULT_TIMEOUT }

export function getMatlabConfig(): MatlabConfig {
  try {
    const raw = readFileSync(join(getDataDir(), CONFIG_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<MatlabConfig>
    const timeout = Number(parsed.timeoutSec)
    return {
      matlabPath: typeof parsed.matlabPath === 'string' ? parsed.matlabPath : '',
      timeoutSec:
        Number.isFinite(timeout) && timeout >= 30 && timeout <= 1800 ? timeout : DEFAULT_TIMEOUT
    }
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

export function saveMatlabConfig(patch: Partial<MatlabConfig>): MatlabConfig {
  const current = getMatlabConfig()
  const next: MatlabConfig = { ...current }

  if (typeof patch.matlabPath === 'string') {
    const path = patch.matlabPath.trim()
    if (path && !existsSync(path)) throw new Error(`路径不存在：${path}`)
    next.matlabPath = path
  }
  if (patch.timeoutSec !== undefined) {
    const timeout = Math.round(Number(patch.timeoutSec))
    if (!Number.isFinite(timeout)) throw new Error('超时时间必须是数字')
    next.timeoutSec = Math.min(1800, Math.max(30, timeout))
  }

  writeFileSync(join(getDataDir(), CONFIG_FILE), JSON.stringify(next, null, 2), 'utf8')
  detectCache = null
  return next
}

/* -------------------------------- 安装检测 -------------------------------- */

function matlabExecutable(root: string): string {
  return process.platform === 'win32' ? join(root, 'bin', 'matlab.exe') : join(root, 'bin', 'matlab')
}

function readVersion(root: string): string {
  try {
    const xml = readFileSync(join(root, 'VersionInfo.xml'), 'utf8')
    const release = /<release>\s*([^<]+?)\s*<\/release>/i.exec(xml)?.[1]
    if (release) return release
  } catch {
    /* 旧版本没有 VersionInfo.xml，退回目录名 */
  }
  const match = /R\d{4}[ab]/i.exec(basename(root))
  return match ? match[0].toUpperCase() : ''
}

function installFromPath(path: string, source: string, installs: MatlabInstall[]): void {
  const absolute = resolve(path)
  if (!existsSync(absolute)) return
  const root = dirname(dirname(absolute))
  if (installs.some((item) => item.path.toLowerCase() === absolute.toLowerCase())) return
  installs.push({ path: absolute, root, version: readVersion(root), source })
}

function scanRoot(parent: string, installs: MatlabInstall[]): void {
  try {
    if (!existsSync(parent)) return
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const exe = matlabExecutable(join(parent, entry.name))
      if (existsSync(exe)) installFromPath(exe, '目录扫描', installs)
    }
  } catch {
    /* 权限不足的目录直接跳过 */
  }
}

export async function detectMatlab(): Promise<MatlabDetection> {
  if (detectCache && Date.now() - detectCache.at < 20_000) {
    return detectCache.value
  }

  const installs: MatlabInstall[] = []
  const notes: string[] = []

  if (process.platform === 'win32') {
    for (const hive of ['HKLM', 'HKCU']) {
      const { stdout } = await runCommand('reg', [
        'query',
        `${hive}\\SOFTWARE\\MathWorks\\MATLAB`,
        '/s',
        '/v',
        'MATLABROOT'
      ])
      const regex = /MATLABROOT\s+REG_SZ\s+(.+)/g
      let match: RegExpExecArray | null
      while ((match = regex.exec(stdout)) !== null) {
        const root = match[1].trim()
        const exe = matlabExecutable(root)
        if (existsSync(exe)) installFromPath(exe, '注册表', installs)
        else if (existsSync(root)) notes.push(`注册表里有 ${root}，但没有找到 bin\\matlab.exe`)
      }
    }

    const where = await runCommand('where', ['matlab'])
    for (const line of where.stdout.split(/\r?\n/)) {
      const path = line.trim()
      if (path && /matlab\.exe$/i.test(path)) installFromPath(path, 'PATH', installs)
    }

    // 有些环境不允许 spawn where（或 PATH 里是 launcher），直接扫 PATH 目录
    for (const dir of (process.env.PATH ?? '').split(';')) {
      const trimmed = dir.trim().replace(/^"|"$/g, '')
      if (!trimmed) continue
      installFromPath(join(trimmed, 'matlab.exe'), 'PATH', installs)
    }

    for (const root of [process.env.MATLAB_ROOT, process.env.MATLABROOT]) {
      if (root) installFromPath(matlabExecutable(root), '环境变量', installs)
    }

    const programDirs = [
      process.env['ProgramW6432'],
      process.env['ProgramFiles'],
      process.env['ProgramFiles(x86)']
    ].filter((value): value is string => Boolean(value))
    for (const dir of new Set(programDirs)) scanRoot(join(dir, 'MATLAB'), installs)
    scanRoot('C:\\MATLAB', installs)
    scanRoot('D:\\MATLAB', installs)
  } else {
    const which = await runCommand('sh', ['-lc', 'command -v matlab'])
    const path = which.stdout.trim().split(/\r?\n/)[0]
    if (path) installFromPath(path, 'PATH', installs)

    if (process.platform === 'darwin') {
      scanRoot('/Applications', installs)
      scanRoot(join(process.env.HOME ?? '', 'Applications'), installs)
    } else {
      scanRoot('/usr/local/MATLAB', installs)
      scanRoot('/opt/MATLAB', installs)
      scanRoot('/opt', installs)
    }
  }

  installs.sort((a, b) => (b.version || '').localeCompare(a.version || ''))
  if (installs.length === 0) {
    notes.push('没有在注册表、PATH 或默认安装目录里找到 MATLAB，可在「更换路径」里手动指定 matlab 可执行文件。')
  }

  const config = getMatlabConfig()
  if (config.matlabPath && !installs.some((item) => item.path === config.matlabPath)) {
    notes.push('当前手动指定的 MATLAB 路径不在自动检测结果里。')
  }

  const value: MatlabDetection = {
    platform: `${process.platform} ${process.arch}`,
    installs,
    config,
    notes
  }
  detectCache = { at: Date.now(), value }
  return value
}

export async function browseMatlabPath(): Promise<string | null> {
  const isWindows = process.platform === 'win32'
  const result = await dialog.showOpenDialog({
    title: '选择 MATLAB 可执行文件',
    properties: ['openFile', 'showHiddenFiles'],
    ...(isWindows ? { filters: [{ name: 'MATLAB', extensions: ['exe'] }] } : {})
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

/* -------------------------------- 连接测试 -------------------------------- */

async function resolveMatlabPath(explicit?: string): Promise<{ path: string; install?: MatlabInstall }> {
  const configured = explicit?.trim() || getMatlabConfig().matlabPath
  if (configured && existsSync(configured)) return { path: configured }

  const detection = await detectMatlab()
  const first = detection.installs.find((item) => existsSync(item.path))
  if (first) return { path: first.path, install: first }

  // 配置路径失效且没检测到别的安装：把原路径带回去，让界面能给出「路径不存在」而不是「未安装」
  return { path: configured }
}

const TEST_CODE =
  "try, s = double(license('test','Simulink')); catch, s = 0; end; " +
  "fprintf('EASYREPORT|%s|%d\\n', version, s);"

export async function testMatlab(path?: string): Promise<MatlabTestResult> {
  const started = Date.now()
  const { path: matlabPath, install } = await resolveMatlabPath(path)

  if (!matlabPath) {
    return {
      ok: false,
      version: '',
      simulink: false,
      durationMs: 0,
      message: '没有找到 MATLAB。请先安装，或在「更换路径」里指定 matlab 可执行文件。',
      raw: ''
    }
  }
  if (!existsSync(matlabPath)) {
    return {
      ok: false,
      version: '',
      simulink: false,
      durationMs: 0,
      message: `路径不存在：${matlabPath}`,
      raw: ''
    }
  }

  const result = await runCommand(matlabPath, ['-batch', TEST_CODE], 180_000)
  const durationMs = Date.now() - started
  const raw = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}`.trim()
  const match = /EASYREPORT\|([^|\r\n]+)\|([01])/.exec(result.stdout)

  if (result.code === 0 && match) {
    return {
      ok: true,
      version: match[1].trim(),
      simulink: match[2] === '1',
      durationMs,
      message: `已连接 MATLAB ${match[1].trim()}`,
      raw
    }
  }

  return {
    ok: false,
    version: install?.version ?? '',
    simulink: false,
    durationMs,
    message:
      result.code === 0
        ? 'MATLAB 已启动，但没有读到版本号，请检查选择的文件是否为 matlab 可执行程序。'
        : `启动失败（退出码 ${result.code}）：${(result.stderr || result.stdout).trim().slice(0, 300) || '没有输出'}`,
    raw
  }
}

/* --------------------------------- 运行 --------------------------------- */

function matlabString(text: string): string {
  return `'${text.replace(/'/g, "''")}'`
}

function writeDataFile(dir: string, data: NonNullable<MatlabRunInput['data']>): void {
  const rows = data.rows
    .map((row) =>
      row
        .map((cell) =>
          String(cell ?? '')
            .replace(/,/g, '')
            .replace(/[\r\n]/g, ' ')
            .trim()
        )
        .join(',')
    )
    .join('\n')
  writeFileSync(join(dir, 'data.csv'), rows, 'utf8')
}

/**
 * 绘图保存助手单独写成函数文件（原来拼在脚本尾部）。
 * 拆开后用户脚本可以原样存成 main.m，报错行号与编辑器里看到的一致。
 */
const SAVE_FIG_HELPER = `function easyreport_save_fig(figHandle, baseName, outDir)
% 先把图统一成白底黑字再导出，避免深色主题的 MATLAB 导出黑底图片
% 打个标记：脚本结束时只补导出「没调过本函数」的图，免得同一张图出两份
    try
        setappdata(figHandle, 'easyreportSaved', 1);
    catch
    end
    target = fullfile(outDir, [baseName '.png']);
    try
        set(figHandle, 'Color', 'w');
    catch
    end
    axesList = findall(figHandle, 'type', 'axes');
    for k = 1:numel(axesList)
        try
            set(axesList(k), 'Color', 'w', 'XColor', 'k', 'YColor', 'k', 'ZColor', 'k');
            set(axesList(k).Title, 'Color', 'k');
            set(axesList(k).XLabel, 'Color', 'k');
            set(axesList(k).YLabel, 'Color', 'k');
        catch
        end
    end
    legendList = findall(figHandle, 'type', 'Legend');
    for k = 1:numel(legendList)
        try
            set(legendList(k), 'Color', 'w', 'TextColor', 'k');
        catch
        end
    end
    try
        exportgraphics(figHandle, target, 'Resolution', 150, 'BackgroundColor', 'white');
    catch
        print(figHandle, target, '-dpng', '-r150');
    end
end
`

/**
 * 兜底导出：脚本里可能用普通 figure/savefig 画图（AI 生成的、或用户自己写的），
 * 那样结果面板什么都看不到。运行结束时把「没交给 easyreport_save_fig」的图补导一遍。
 */
const EXPORT_HELPER = `function easyreport_export_open_figures(outDir)
    try
        figs = findall(0, 'type', 'figure');
    catch
        return
    end
    index = 0;
    for k = 1:numel(figs)
        fig = figs(k);
        try
            saved = isappdata(fig, 'easyreportSaved');
        catch
            saved = true;
        end
        if saved, continue; end
        index = index + 1;
        try
            easyreport_save_fig(fig, sprintf('figure-%d', index), outDir);
        catch
        end
    end
end
`

/** 项目目录里用户自己加的 .m（函数文件）复制进运行目录，脚本里可直接调用 */
function copyProjectFunctions(projectDir: string, runDir: string): void {
  try {
    for (const entry of readdirSync(projectDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.m$/i.test(entry.name)) continue
      if (entry.name === 'main.m' || entry.name === 'easyreport_save_fig.m') continue
      if (entry.name === 'easyreport_export_open_figures.m') continue
      try {
        copyFileSync(join(projectDir, entry.name), join(runDir, entry.name))
      } catch {
        /* 单个文件复制失败不阻断运行 */
      }
    }
  } catch {
    /* 项目目录读不到就只用 main.m */
  }
}

function buildScript(
  input: MatlabRunInput,
  runDir: string,
  outDir: string,
  projectDir?: string
): string {
  const workspaceFile = resolve(join(getDataDir(), 'matlab-workspace.mat'))

  // 用户代码原样落成 main.m：MATLAB 报的行号就是编辑器里的行号
  writeFileSync(join(runDir, 'main.m'), input.code, 'utf8')
  writeFileSync(join(runDir, 'easyreport_save_fig.m'), SAVE_FIG_HELPER, 'utf8')
  writeFileSync(join(runDir, 'easyreport_export_open_figures.m'), EXPORT_HELPER, 'utf8')
  if (projectDir) copyProjectFunctions(projectDir, runDir)

  const lines: string[] = [
    '% EaseLab 自动生成：每次运行重新生成，不要在这里改代码',
    `easyRunDir = ${matlabString(runDir)};`,
    `easyDataFile = ${matlabString(join(runDir, 'data.csv'))};`,
    `easyOutDir = ${matlabString(outDir)};`,
    'if exist(easyOutDir, \'dir\') ~= 7, mkdir(easyOutDir); end',
    'addpath(easyRunDir);',
    `easyWsFile = ${matlabString(workspaceFile)};`,
    'if exist(easyWsFile, \'file\') == 2',
    '    try, load(easyWsFile); catch, fprintf(\'Workspace not loaded.\\n\'); end',
    'end',
    'run(fullfile(easyRunDir, \'main.m\'));',
    // 注意：用户脚本常常以 clear 开头，会把 easyOutDir 清掉，
    // 所以这里用字面量路径；出错也要先把已画的图交上去，再把错误抛出来。
    'try',
    `    easyreport_export_open_figures(${matlabString(outDir)});`,
    'catch easyRunErr',
    `    try, easyreport_export_open_figures(${matlabString(outDir)}); catch, end`,
    '    rethrow(easyRunErr);',
    'end',
    ''
  ]

  if (input.keepWorkspace) {
    lines.push(
      '% 保存工作区，方便下一次运行接着算（路径变量先清掉，避免下次运行指到旧目录）',
      'try',
      '    clear easyDataFile easyOutDir easyWsFile easyRunDir',
      '    save(easyWsFile);',
      'catch',
      '    fprintf(\'Workspace not saved.\\n\');',
      'end',
      ''
    )
  }

  // 不能叫 run.m：工作目录里一旦有 run.m，`run('...')` 会先解析到它自己，MATLAB 报「不支持将脚本 run 作为函数执行」
  const file = join(runDir, 'easyreport_job.m')
  writeFileSync(file, lines.join('\n'), 'utf8')
  return file
}

function collectFigures(outDir: string): MatlabFigure[] {
  const mime: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml'
  }
  try {
    return readdirSync(outDir)
      .filter((name) => /\.(png|jpe?g|svg)$/i.test(name))
      .sort()
      .slice(0, 8)
      .flatMap((name) => {
        const path = join(outDir, name)
        try {
          const size = statSync(path).size
          if (size === 0 || size > 12 * 1024 * 1024) return []
          const ext = name.slice(name.lastIndexOf('.')).toLowerCase()
          const base64 = readFileSync(path).toString('base64')
          return [
            {
              name,
              dataUrl: `data:${mime[ext] ?? 'image/png'};base64,${base64}`,
              path,
              size
            }
          ]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

function collectTables(outDir: string): MatlabTable[] {
  try {
    return readdirSync(outDir)
      .filter((name) => /\.csv$/i.test(name))
      .sort()
      .slice(0, 3)
      .flatMap((name) => {
        const path = join(outDir, name)
        try {
          if (statSync(path).size > 2 * 1024 * 1024) return []
          const matrix = parseCsv(readFileSync(path, 'utf8'))
          if (matrix.length === 0) return []
          const width = matrix.reduce((max, row) => Math.max(max, row.length), 0)
          const firstIsHeader = matrix[0].some(
            (cell) => cell.trim() !== '' && !/^[-+]?[\d.]/.test(cell.trim())
          )
          const header = firstIsHeader
            ? matrix[0].map((cell, index) => cell.trim() || `第 ${index + 1} 列`)
            : Array.from({ length: width }, (_, index) => `第 ${index + 1} 列`)
          const rows = (firstIsHeader ? matrix.slice(1) : matrix).slice(0, 500)
          return [{ name, header, rows }]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

function pruneRuns(current: string, keep: Set<string>): void {
  try {
    const dirs = readdirSync(runsDir())
      .filter((name) => name !== basename(current) && !keep.has(name))
      .sort()
    const excess = dirs.length - (MAX_RUNS - 1)
    for (let index = 0; index < excess; index += 1) {
      try {
        rmSync(join(runsDir(), dirs[index]), { recursive: true, force: true })
      } catch {
        /* 有文件被占用就下次再清 */
      }
    }
  } catch {
    /* 清理失败不影响本次运行 */
  }
}

function killTree(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      windowsHide: true
    })
    killer.on('error', () => {
      try {
        child.kill()
      } catch {
        /* 已经退出 */
      }
    })
  } else {
    try {
      child.kill('SIGKILL')
    } catch {
      /* 已经退出 */
    }
  }
}

export async function runMatlab(input: MatlabRunInput): Promise<MatlabRunResult> {
  const code = typeof input.code === 'string' ? input.code : ''
  if (!code.trim()) throw new Error('脚本是空的')
  if (code.length > MAX_CODE) throw new Error('脚本过长（超过 20 万字符）')
  if (activeRun) throw new Error('已有一次 MATLAB 运行正在进行，请先等待或取消。')

  const { path: matlabPath } = await resolveMatlabPath()
  if (!matlabPath) throw new Error('没有找到 MATLAB，请先在连接设置里指定 matlab 可执行文件。')
  if (!existsSync(matlabPath)) throw new Error(`MATLAB 路径不存在：${matlabPath}`)

  // 项目可能刚好被删掉：运行本身不该因此失败，只是少了函数文件的复制
  let project: MatlabProject | null = null
  if (input.projectId) {
    try {
      project = getProject(input.projectId)
    } catch {
      project = null
    }
  }

  const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  // 一定要绝对路径：MATLAB 的 run() 内部会 cd 到脚本所在目录，
  // 相对路径 cd 一次之后就再也找不到了（EASELAB_DATA_DIR 指向相对目录时必踩）
  const runDir = resolve(join(runsDir(), runId))
  const outDir = resolve(join(runDir, 'out'))
  mkdirSync(outDir, { recursive: true })

  if (input.data) writeDataFile(runDir, input.data)
  const scriptPath = buildScript(input, runDir, outDir, project?.dir)

  const config = getMatlabConfig()
  const timeoutSec = Math.min(
    1800,
    Math.max(30, Math.round(input.timeoutSec ?? config.timeoutSec ?? DEFAULT_TIMEOUT))
  )

  const started = Date.now()
  const stdoutChunks: Buffer[] = []
  const stderrChunks: Buffer[] = []
  let timedOut = false
  activeCanceled = false

  const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(matlabPath)
  const command = `run('${scriptPath.replace(/'/g, "''")}')`

  const result = await new Promise<{ code: number | null; error?: string }>((resolvePromise) => {
    const child = spawn(matlabPath, ['-batch', command], {
      cwd: runDir,
      windowsHide: true,
      shell: useShell
    })
    activeRun = child

    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, timeoutSec * 1000)

    child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk))
    child.on('error', (error) => {
      clearTimeout(timer)
      activeRun = null
      resolvePromise({ code: null, error: error.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      activeRun = null
      resolvePromise({ code })
    })
  })

  const durationMs = Date.now() - started
  const stdout = decodeOutput(Buffer.concat(stdoutChunks))
  const stderr = decodeOutput(Buffer.concat(stderrChunks))
  const canceled = activeCanceled
  const figures = collectFigures(outDir)
  const tables = collectTables(outDir)
  const at = Date.now()

  const ok = result.code === 0 && !timedOut && !canceled
  let message: string
  if (canceled) message = mt('已取消运行')
  else if (timedOut) message = mt('运行超时（{v1} 秒），已终止 MATLAB 进程', { v1: timeoutSec })
  else if (result.error) message = mt('无法启动 MATLAB：{v1}', { v1: result.error })
  else if (ok) {
    const extras = [
      figures.length > 0 ? mt('{v1} 张图', { v1: figures.length }) : '',
      tables.length > 0 ? mt('{v1} 个结果表', { v1: tables.length }) : ''
    ]
      .filter(Boolean)
      .join(mt('、'))
    message = extras
      ? mt('运行完成，用时 {v1} 秒，回收 {v2}', { v1: (durationMs / 1000).toFixed(1), v2: extras })
      : mt('运行完成，用时 {v1} 秒', { v1: (durationMs / 1000).toFixed(1) })
  } else message = mt('MATLAB 运行失败（退出码 {v1}）', { v1: result.code ?? mt('未知') })

  // run.json 让「重新打开项目还能看到上次的图与输出」，也是以后 AI 复盘实验的数据来源
  try {
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify(
        {
          version: 1,
          runId,
          projectId: project?.id ?? '',
          projectName: project?.name ?? '',
          at,
          ok,
          exitCode: result.code,
          stdout,
          stderr,
          durationMs,
          timedOut,
          canceled,
          message
        },
        null,
        2
      ),
      'utf8'
    )
  } catch {
    /* 结果已经回收，写不回元信息不影响本次展示 */
  }

  if (project) noteRun(project.id, { runId, at, ok, durationMs })
  pruneRuns(runDir, keepRunIds())

  return {
    runId,
    ...(project ? { projectId: project.id } : {}),
    at,
    ok,
    exitCode: result.code,
    stdout,
    stderr,
    durationMs,
    dir: runDir,
    timedOut,
    canceled,
    figures,
    tables,
    message
  }
}

/** 每个项目最后一次运行的目录要留住，否则重开项目就看不到结果了 */
function keepRunIds(): Set<string> {
  const keep = new Set<string>()
  try {
    for (const project of listProjects()) {
      if (project.lastRun?.runId) keep.add(project.lastRun.runId)
    }
  } catch {
    /* 项目列表读不到就只按时间清理 */
  }
  return keep
}

/** 回读历史运行：run.json + out/ 里的图片与表格 */
export async function loadMatlabRun(runId: string): Promise<MatlabRunResult | null> {
  if (!/^run-[A-Za-z0-9_-]{1,64}$/.test(runId)) return null
  const dir = join(runsDir(), runId)
  if (!existsSync(dir)) return null

  let saved: Record<string, unknown>
  try {
    saved = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as Record<string, unknown>
  } catch {
    return null
  }

  const outDir = join(dir, 'out')
  const text = (key: string): string => (typeof saved[key] === 'string' ? (saved[key] as string) : '')
  return {
    runId,
    ...(text('projectId') ? { projectId: text('projectId') } : {}),
    at: Number(saved.at) || Date.now(),
    ok: saved.ok === true,
    exitCode: typeof saved.exitCode === 'number' ? saved.exitCode : null,
    stdout: text('stdout'),
    stderr: text('stderr'),
    durationMs: Number(saved.durationMs) || 0,
    dir,
    timedOut: saved.timedOut === true,
    canceled: saved.canceled === true,
    figures: collectFigures(outDir),
    tables: collectTables(outDir),
    message: text('message') || '历史运行记录'
  }
}

export function cancelMatlab(): boolean {
  if (!activeRun) return false
  activeCanceled = true
  killTree(activeRun)
  return true
}

export async function openMatlabRunDir(dir: string): Promise<void> {
  const target = resolve(dir)
  const root = resolve(runsDir())
  if (!target.startsWith(`${root}${sep}`)) throw new Error('只能打开 MATLAB 运行目录')
  const error = await shell.openPath(target)
  if (error) throw new Error(error)
}