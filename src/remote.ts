// Сессии на удалённых серверах Orca («окружениях», подключённых по SSH).
//
// Их чаты живут в базе Orca на сервере, а логи агентов лежат там же, поэтому локальная база
// и локальные логи их не видят. Воркер берёт из профиля Orca SSH-цель каждого окружения,
// одним вызовом `ssh <хост> python3 -` читает базу и хвосты логов (только чтение), а названия
// проекта, пространства и статус агента — из официального `orca agent list --environment`.
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { infoFromLines, unknownInfo, type CacheInfo } from './logs'
import { defaultOrcaDbPath } from './orcadb'
import type { AgentState } from './protocol'
import { REMOTE_SCRIPT } from './remote-script'

export type RemoteTarget = {
  /** Id окружения Orca: хост сессий в host API — `runtime:<id>`. */
  environmentId: string
  /** Название окружения, как в Orca: «Демо-сервер - 203.0.113.15». */
  name: string
  /** Адрес сервера для подписи строки. */
  host: string
  /** Аргументы ssh: опции и адрес, без команды. */
  sshArgs: string[]
}

export type RemoteSession = {
  sessionId: string
  nativeId: string | null
  agent: string
  title: string | null
  project: string | null
  workspace: string | null
  /** Путь пространства на сервере (из id `<проект>::<путь>`). */
  folder: string | null
  state: AgentState | null
  updatedAt: number | null
  info: CacheInfo
}

export type RemoteResult = { sessions: RemoteSession[]; warning: string | null }

type Json = Record<string, unknown>
const obj = (value: unknown): Json | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

// Значение, которое попадёт в командную строку ssh, не должно выглядеть как опция.
const safe = (value: string | null): string | null =>
  value && !value.startsWith('-') && !/[\s\0]/.test(value) ? value : null

/** Аргументы ssh для SSH-цели Orca; null, если адреса нет. Без вопросов: BatchMode. */
export function sshArgsFor(target: Json): string[] | null {
  const host = safe(text(target.configHost)) ?? safe(text(target.host))
  if (!host) return null
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5']
  const port = typeof target.port === 'number' ? target.port : null
  if (port && port !== 22) args.push('-p', String(port))
  const user = safe(text(target.username))
  if (user) args.push('-l', user)
  const identity = text(target.identityFile)
  if (identity && path.isAbsolute(identity)) args.push('-i', identity)
  args.push(host)
  return args
}

/**
 * Окружения Orca с SSH-целью: из профиля Orca (`sshTargets`, где у цели записан id окружения)
 * и списка окружений (`orca-environments.json`) для названий.
 */
export function targetsFrom(sshTargets: unknown, environments: unknown): RemoteTarget[] {
  const names = new Map<string, string>()
  for (const env of (obj(environments)?.environments as unknown[]) ?? []) {
    const id = text(obj(env)?.id)
    const name = text(obj(env)?.name)
    if (id && name) names.set(id, name)
  }
  const targets: RemoteTarget[] = []
  for (const raw of Array.isArray(sshTargets) ? sshTargets : []) {
    const target = obj(raw)
    const environmentId = text(obj(target?.orcadFence)?.environmentId)
    if (!target || !environmentId) continue
    const sshArgs = sshArgsFor(target)
    if (!sshArgs) continue
    targets.push({
      environmentId,
      name: names.get(environmentId) ?? text(target.label) ?? environmentId,
      host: text(target.host) ?? text(target.configHost) ?? environmentId,
      sshArgs
    })
  }
  return targets
}

async function readProfileDomain(file: string, domain: string): Promise<unknown> {
  const sql = `select payload from profile_state_documents where domain = '${domain}'`
  let payload: string | null = null
  try {
    const name = 'node:sqlite'
    const sqlite = (await import(name)) as {
      DatabaseSync: new (
        file: string,
        options: { readOnly: boolean }
      ) => { prepare(sql: string): { get(): Record<string, unknown> | undefined }; close(): void }
    }
    const db = new sqlite.DatabaseSync(file, { readOnly: true })
    try {
      payload = text(db.prepare(sql).get()?.payload)
    } finally {
      db.close()
    }
  } catch {
    payload = await run('/usr/bin/sqlite3', ['-readonly', file, sql], 5000).then((out) => out.trim() || null)
  }
  return payload ? JSON.parse(payload) : null
}

/** Удалённые окружения этой Orca; пустой список, если их нет. */
export async function readRemoteTargets(dbFile = defaultOrcaDbPath()): Promise<RemoteTarget[]> {
  const data = path.dirname(dbFile)
  const profile = path.join(data, 'profiles', 'local-default', 'profile-state.db')
  const envFile = path.join(data, 'orca-environments.json')
  if (!fs.existsSync(profile) || !fs.existsSync(envFile)) return []
  const environments = JSON.parse(fs.readFileSync(envFile, 'utf8')) as unknown
  if (!((obj(environments)?.environments as unknown[]) ?? []).length) return []
  return targetsFrom(await readProfileDomain(profile, 'sshTargets'), environments)
}

function run(file: string, args: string[], timeout: number, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || '').trim().split('\n').pop()
        return reject(new Error(detail || error.message))
      }
      resolve(String(stdout))
    })
    if (input !== undefined) child.stdin?.end(input)
  })
}

const ORCA_CLI = [
  process.env.ORCA_CLI_COMMAND,
  '/Applications/Orca.app/Contents/Resources/bin/orca',
  'orca'
].filter((value): value is string => Boolean(value))

type CliAgent = {
  agent: string | null
  title: string | null
  project: string | null
  workspace: string | null
  state: AgentState | null
}

/** Названия и статусы агентов окружения из `orca agent list --environment <id>`. */
export function cliAgents(output: unknown): Map<string, CliAgent> {
  const agents = new Map<string, CliAgent>()
  for (const raw of (obj(obj(output)?.result)?.agents as unknown[]) ?? []) {
    const agent = obj(raw)
    const id = text(agent?.orcaSessionId)
    if (!agent || !id) continue
    const state = text(agent.state)
    agents.set(id, {
      agent: text(agent.agent),
      title: text(agent.title),
      project: text(agent.repo),
      workspace: text(agent.workspace),
      state: state === 'working' || state === 'blocked' || state === 'waiting' || state === 'done' ? state : null
    })
  }
  return agents
}

async function listAgents(environmentId: string): Promise<Map<string, CliAgent>> {
  let last: unknown = null
  for (const cli of ORCA_CLI) {
    try {
      const out = await run(cli, ['agent', 'list', '--environment', environmentId, '--json'], 15_000)
      return cliAgents(JSON.parse(out))
    } catch (error) {
      last = error
    }
  }
  throw last instanceof Error ? last : new Error('orca CLI не найден')
}

/** Ответ удалённого скрипта → сессии с разобранным кэшем. */
export function sessionsFrom(output: unknown, agents: Map<string, CliAgent>): RemoteSession[] {
  const data = obj(output)
  const error = text(data?.error)
  if (error) throw new Error(error)
  const sessions: RemoteSession[] = []
  for (const raw of (data?.sessions as unknown[]) ?? []) {
    const item = obj(raw)
    const sessionId = text(item?.sessionId)
    const agentKind = text(item?.agent)
    if (!item || !sessionId || !agentKind) continue
    const lines = Array.isArray(item.lines) ? item.lines.filter((l): l is string => typeof l === 'string') : null
    const fallbackModel = text(item.model)?.split('/').pop() ?? null
    const parsed = lines ? infoFromLines(agentKind, lines) : unknownInfo(text(item.note) ?? 'нет данных о кэше')
    const workspaceId = text(item.workspaceId)
    const at = workspaceId?.indexOf('::') ?? -1
    const folder = workspaceId && at >= 0 ? workspaceId.slice(at + 2) : null
    const cli = agents.get(sessionId)
    sessions.push({
      sessionId,
      nativeId: text(item.nativeId),
      agent: agentKind,
      title: text(item.title) ?? cli?.title ?? null,
      project: cli?.project ?? null,
      workspace: cli?.workspace ?? (folder ? path.posix.basename(folder) : null),
      folder,
      state: cli?.state ?? (item.turn === 'open' ? 'working' : null),
      updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : null,
      info: { ...parsed, model: parsed.model ?? fallbackModel }
    })
  }
  return sessions
}

/** Сессии одного удалённого окружения. Не бросает: ошибка уходит в `warning`. */
export async function readRemote(target: RemoteTarget): Promise<RemoteResult> {
  const [agents, script] = await Promise.allSettled([
    listAgents(target.environmentId),
    run('/usr/bin/ssh', [...target.sshArgs, 'python3', '-'], 30_000, REMOTE_SCRIPT)
  ])
  const names = agents.status === 'fulfilled' ? agents.value : new Map<string, CliAgent>()
  if (script.status === 'rejected') {
    // Без SSH остаются названия и статусы из Orca, но не кэш.
    const sessions: RemoteSession[] = [...names].map(([sessionId, cli]) => ({
      sessionId,
      nativeId: null,
      agent: cli.agent ?? 'unknown',
      title: cli.title,
      project: cli.project,
      workspace: cli.workspace,
      folder: null,
      state: cli.state,
      updatedAt: null,
      info: unknownInfo('лог на сервере не прочитан')
    }))
    return {
      sessions,
      warning: `Сервер «${target.name}»: логи по SSH не прочитаны (${message(script.reason)})`
    }
  }
  try {
    return { sessions: sessionsFrom(JSON.parse(script.value), names), warning: null }
  } catch (error) {
    return { sessions: [], warning: `Сервер «${target.name}»: ${message(error)}` }
  }
}
