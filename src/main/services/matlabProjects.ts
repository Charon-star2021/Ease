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
import { join, resolve, sep } from 'node:path'
import { shell } from 'electron'
import { findMatlabTemplate } from '@shared/matlab'
import type {
  MatlabBindings,
  MatlabProject,
  MatlabProjectCreateInput,
  MatlabProjectMeta,
  MatlabProjectPatch,
  MatlabProjectRunRef
} from '@shared/types'
import { getDataDir } from '../store/paths'

/**
 * MATLAB 项目管理。
 *
 * 一个项目就是一个目录：
 *   matlab-projects/<id>/project.json   元信息（名称、模板、数据绑定、最近运行）
 *   matlab-projects/<id>/main.m         脚本本体（唯一真源，界面读写都走它）
 *   matlab-projects/<id>/<其它>.m       可选，用户的函数文件，运行时一起进场
 *
 * 为什么不放在 localStorage / app-data.json：
 *   - 脚本是用户资产，要能用别的编辑器打开、能被 Git 管、能被以后的 AI 直接读写；
 *   - 单个脚本可能上百 KB，塞进全局状态会让每次报告保存都变慢。
 */

const ROOT = 'matlab-projects'
const META_FILE = 'project.json'
const CODE_FILE = 'main.m'
const MAX_NAME = 60
const MAX_NOTE = 4000
const MAX_CODE = 200_000
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

export const DEFAULT_BINDINGS: MatlabBindings = {
  datasetId: '',
  xKey: '',
  yKey: '',
  keepWorkspace: false
}

interface StoredProject {
  version: 1
  id: string
  name: string
  templateId: string
  note: string
  createdAt: number
  updatedAt: number
  runCount: number
  lastRun?: MatlabProjectRunRef
  bindings: MatlabBindings
}

/* -------------------------------- 路径工具 -------------------------------- */

export function projectsRoot(): string {
  const dir = join(getDataDir(), ROOT)
  mkdirSync(dir, { recursive: true })
  return dir
}

function projectDir(id: string): string {
  if (!SAFE_ID.test(id)) throw new Error('非法的项目 ID')
  return join(projectsRoot(), id)
}

function codePath(dir: string): string {
  return join(dir, CODE_FILE)
}

/* -------------------------------- 读写 -------------------------------- */

function cleanName(raw: unknown, fallback: string): string {
  const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : ''
  return (text || fallback).slice(0, MAX_NAME)
}

function cleanCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw.length > MAX_CODE) throw new Error('脚本过长（超过 20 万字符）')
  return raw.replace(/\r\n/g, '\n')
}

function cleanBindings(input?: Partial<MatlabBindings>): MatlabBindings {
  return {
    datasetId: typeof input?.datasetId === 'string' ? input.datasetId : '',
    xKey: typeof input?.xKey === 'string' ? input.xKey : '',
    yKey: typeof input?.yKey === 'string' ? input.yKey : '',
    keepWorkspace: input?.keepWorkspace === true
  }
}

function readMeta(dir: string): StoredProject | null {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, META_FILE), 'utf8')) as Partial<StoredProject>
    const id = typeof parsed.id === 'string' ? parsed.id : ''
    if (!SAFE_ID.test(id)) return null
    const templateId =
      typeof parsed.templateId === 'string' && findMatlabTemplate(parsed.templateId)
        ? parsed.templateId
        : 'blank'
    return {
      version: 1,
      id,
      name: cleanName(parsed.name, '未命名项目'),
      templateId,
      note: typeof parsed.note === 'string' ? parsed.note.slice(0, MAX_NOTE) : '',
      createdAt: Number(parsed.createdAt) || Date.now(),
      updatedAt: Number(parsed.updatedAt) || Date.now(),
      runCount: Math.max(0, Math.floor(Number(parsed.runCount) || 0)),
      lastRun: parsed.lastRun && typeof parsed.lastRun.runId === 'string' ? parsed.lastRun : undefined,
      bindings: cleanBindings(parsed.bindings)
    }
  } catch {
    return null
  }
}

function writeMeta(dir: string, meta: StoredProject): void {
  writeFileSync(join(dir, META_FILE), JSON.stringify(meta, null, 2), 'utf8')
}

function extraFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.m$/i.test(entry.name) && entry.name !== CODE_FILE)
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

function toMeta(meta: StoredProject, dir: string): MatlabProjectMeta {
  return {
    id: meta.id,
    name: meta.name,
    templateId: meta.templateId,
    note: meta.note,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    runCount: meta.runCount,
    ...(meta.lastRun ? { lastRun: meta.lastRun } : {}),
    extraFiles: extraFiles(dir)
  }
}

/** 同名项目加序号，避免列表里两行一样的名字 */
function uniqueName(name: string, exceptId?: string): string {
  const taken = new Set(
    listProjects()
      .filter((item) => item.id !== exceptId)
      .map((item) => item.name)
  )
  if (!taken.has(name)) return name
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${name} (${index})`.slice(0, MAX_NAME)
    if (!taken.has(candidate)) return candidate
  }
  return `${name}-${Date.now().toString(36)}`.slice(0, MAX_NAME)
}

/* --------------------------------- 查询 --------------------------------- */

export function listProjects(): MatlabProjectMeta[] {
  const root = projectsRoot()
  let entries: string[] = []
  try {
    entries = readdirSync(root)
  } catch {
    return []
  }

  const list: MatlabProjectMeta[] = []
  for (const name of entries) {
    const dir = join(root, name)
    try {
      if (!statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    const meta = readMeta(dir)
    if (!meta) continue
    list.push(toMeta(meta, dir))
  }
  return list.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getProject(id: string): MatlabProject {
  const dir = projectDir(id)
  const meta = readMeta(dir)
  if (!meta) throw new Error('项目不存在或已损坏')
  let code = ''
  try {
    code = readFileSync(codePath(dir), 'utf8').replace(/\r\n/g, '\n')
  } catch {
    code = ''
  }
  return { ...toMeta(meta, dir), code, dir, bindings: meta.bindings }
}

/* --------------------------------- 写入 --------------------------------- */

export function createProject(input: MatlabProjectCreateInput = {}): MatlabProjectMeta {
  const requested = typeof input.templateId === 'string' ? input.templateId : 'blank'
  const template = findMatlabTemplate(requested)
  const templateId = template?.id ?? 'blank'
  const code = cleanCode(input.code) ?? template?.code ?? ''
  const createdAt = Date.now()
  const id = `mp-${createdAt.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const dir = projectDir(id)
  mkdirSync(dir, { recursive: true })

  const meta: StoredProject = {
    version: 1,
    id,
    name: uniqueName(cleanName(input.name, template?.name ?? '未命名项目')),
    templateId,
    note: typeof input.note === 'string' ? input.note.slice(0, MAX_NOTE) : '',
    createdAt,
    updatedAt: createdAt,
    runCount: 0,
    bindings: cleanBindings(input.bindings)
  }

  writeFileSync(codePath(dir), code, 'utf8')
  writeMeta(dir, meta)
  return toMeta(meta, dir)
}

export function saveProject(patch: MatlabProjectPatch): MatlabProjectMeta {
  const id = typeof patch?.id === 'string' ? patch.id : ''
  const dir = projectDir(id)
  const meta = readMeta(dir)
  if (!meta) throw new Error('项目不存在或已损坏')

  let changed = false

  if (typeof patch.name === 'string') {
    const name = cleanName(patch.name, meta.name)
    if (name !== meta.name) {
      meta.name = uniqueName(name, id)
      changed = true
    }
  }
  if (typeof patch.note === 'string') {
    const note = patch.note.slice(0, MAX_NOTE)
    if (note !== meta.note) {
      meta.note = note
      changed = true
    }
  }
  if (typeof patch.templateId === 'string' && findMatlabTemplate(patch.templateId)) {
    if (patch.templateId !== meta.templateId) {
      meta.templateId = patch.templateId
      changed = true
    }
  }
  if (patch.bindings) {
    const next: MatlabBindings = {
      datasetId:
        typeof patch.bindings.datasetId === 'string'
          ? patch.bindings.datasetId
          : meta.bindings.datasetId,
      xKey: typeof patch.bindings.xKey === 'string' ? patch.bindings.xKey : meta.bindings.xKey,
      yKey: typeof patch.bindings.yKey === 'string' ? patch.bindings.yKey : meta.bindings.yKey,
      keepWorkspace:
        typeof patch.bindings.keepWorkspace === 'boolean'
          ? patch.bindings.keepWorkspace
          : meta.bindings.keepWorkspace
    }
    if (JSON.stringify(next) !== JSON.stringify(meta.bindings)) {
      meta.bindings = next
      changed = true
    }
  }

  const code = cleanCode(patch.code)
  if (code !== null) {
    let current = ''
    try {
      current = readFileSync(codePath(dir), 'utf8').replace(/\r\n/g, '\n')
    } catch {
      current = ''
    }
    if (code !== current) {
      writeFileSync(codePath(dir), code, 'utf8')
      changed = true
    }
  }

  if (changed) {
    meta.updatedAt = Date.now()
    writeMeta(dir, meta)
  }
  return toMeta(meta, dir)
}

export function duplicateProject(id: string, name?: string): MatlabProjectMeta {
  const dir = projectDir(id)
  const meta = readMeta(dir)
  if (!meta) throw new Error('项目不存在或已损坏')

  const createdAt = Date.now()
  const nextId = `mp-${createdAt.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const nextDir = projectDir(nextId)
  mkdirSync(nextDir, { recursive: true })

  const copy: StoredProject = {
    version: 1,
    id: nextId,
    name: uniqueName(cleanName(name, `${meta.name} 副本`)),
    templateId: meta.templateId,
    note: meta.note,
    createdAt,
    updatedAt: createdAt,
    runCount: 0,
    bindings: { ...meta.bindings }
  }

  // 脚本与用户函数一起复制；运行结果不复制（体积大，且属于历史记录）
  for (const file of [CODE_FILE, ...extraFiles(dir)]) {
    const from = join(dir, file)
    if (!existsSync(from)) continue
    try {
      copyFileSync(from, join(nextDir, file))
    } catch {
      /* 单个文件失败不影响项目复制 */
    }
  }
  writeMeta(nextDir, copy)
  return toMeta(copy, nextDir)
}

export async function deleteProject(id: string): Promise<boolean> {
  const dir = projectDir(id)
  if (!existsSync(dir)) return false
  const root = resolve(projectsRoot())
  const target = resolve(dir)
  if (!target.startsWith(`${root}${sep}`)) throw new Error('只能删除项目目录')

  // 先扔回收站：删错了还能捞回来；系统不支持时再直接删
  try {
    await shell.trashItem(target)
  } catch {
    rmSync(target, { recursive: true, force: true })
  }
  return true
}

export async function openProjectDir(id: string): Promise<void> {
  const dir = projectDir(id)
  mkdirSync(dir, { recursive: true })
  const error = await shell.openPath(dir)
  if (error) throw new Error(error)
}

/** 运行结束后回写统计，列表里能看到「上次运行成功/失败」 */
export function noteRun(id: string, run: MatlabProjectRunRef): void {
  try {
    const dir = projectDir(id)
    const meta = readMeta(dir)
    if (!meta) return
    meta.runCount += 1
    meta.lastRun = run
    meta.updatedAt = Date.now()
    writeMeta(dir, meta)
  } catch {
    /* 记录失败不影响运行结果本身 */
  }
}
