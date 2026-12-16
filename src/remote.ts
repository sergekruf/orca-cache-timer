// Сессии на удалённых серверах Orca («окружениях», подключённых по SSH).
//
// Их чаты живут в базе Orca на сервере, а логи агентов лежат там же, поэтому локальная база
// и локальные логи их не видят. Воркер читает только серверы, которые пользователь сам вписал
// в панели, и только пока опрос включён (src/ssh-settings.ts): одним вызовом
// `ssh <адрес> python3 -` — базу и хвосты логов (только чтение), а названия проекта,
// пространства и статус агента — из официального `orca agent list --environment`.
import { execFile } from 'node:child_process'
import * as path from 'node:path'
import { infoFromLines, unknownInfo, type CacheInfo } from './logs'
import type { AgentState } from './protocol'
import { REMOTE_SCRIPT } from './remote-script'
import { parseAddress, sshArgs } from './ssh-settings'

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

export type RemoteResult = {
  /** Id окружения Orca на этом сервере: хост сессий в host API — `runtime:<id>`. */
  environmentId: string | null
  sessions: RemoteSession[]
  warning: string | null
}

/** Запуск программы без shell; в тестах подменяется. */
export type Exec = (
  file: string,
  args: string[],
  options: { timeout: number; input?: string; signal?: AbortSignal }
) => Promise<string>

type Json = Record<string, unknown>
const obj = (value: unknown): Json | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const run: Exec = (file, args, { timeout, input, signal }) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout, signal, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || '').trim().split('\n').pop()
        return reject(new Error(detail || error.message))
      }
      resolve(String(stdout))
    })
    // Процесс мог закончиться раньше, чем прочитал скрипт: причину скажет код выхода.
    child.stdin?.on('error', () => {})
    if (input !== undefined) child.stdin?.end(input)
  })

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

/**
 * Окружение Orca на этом сервере — то, в названии которого есть его адрес («Демо — 203.0.113.15»).
 * Нужно только для названий и статусов; null — не нашлось.
 */
export function environmentFor(output: unknown, host: string): string | null {
  const exact = new RegExp(`(^|[^\\w.-])${host.replace(/[.]/g, '\\.')}($|[^\\w.-])`, 'i')
  for (const raw of (obj(obj(output)?.result)?.environments as unknown[]) ?? []) {
    const id = text(obj(raw)?.id)
    if (id && exact.test(text(obj(raw)?.name) ?? '')) return id
  }
  return null
}

async function orcaJson(exec: Exec, args: string[], signal?: AbortSignal): Promise<unknown> {
  let last: unknown = null
  for (const cli of ORCA_CLI) {
    if (signal?.aborted) break
    try {
      return JSON.parse(await exec(cli, [...args, '--json'], { timeout: 15_000, signal }))
    } catch (error) {
      last = error
    }
  }
  throw last instanceof Error ? last : new Error('orca CLI не найден')
}

type Names = { environmentId: string | null; agents: Map<string, CliAgent> }

/** Названия и статусы с сервера через Orca; без них сессии видны, но с именами папок. */
async function readNames(exec: Exec, host: string, signal?: AbortSignal): Promise<Names> {
  let environmentId: string | null = null
  try {
    environmentId = environmentFor(await orcaJson(exec, ['environment', 'list'], signal), host)
    if (!environmentId) return { environmentId, agents: new Map() }
    return { environmentId, agents: cliAgents(await orcaJson(exec, ['agent', 'list', '--environment', environmentId], signal)) }
  } catch {
    return { environmentId, agents: new Map() }
  }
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

/**
 * Сессии одного сервера из настройки. Не бросает: ошибка уходит в `warning`. Негодный адрес
 * до ssh не доходит. `signal` обрывает запущенный ssh, когда опрос выключили.
 */
export async function readRemote(address: string, signal?: AbortSignal, exec: Exec = run): Promise<RemoteResult> {
  const target = parseAddress(address)
  if (!target) return { environmentId: null, sessions: [], warning: `Адрес «${address}» не годится для SSH` }
  const [{ environmentId, agents }, script] = await Promise.all([
    readNames(exec, target.host, signal),
    exec('/usr/bin/ssh', [...sshArgs(target), 'python3', '-'], { timeout: 30_000, input: REMOTE_SCRIPT, signal }).then(
      (out) => ({ out }),
      (error: unknown) => ({ error })
    )
  ])
  if ('error' in script) {
    // Без SSH остаются названия и статусы из Orca, но не кэш.
    const sessions: RemoteSession[] = [...agents].map(([sessionId, cli]) => ({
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
      environmentId,
      sessions,
      warning: `Сервер «${target.host}»: логи по SSH не прочитаны (${message(script.error)})`
    }
  }
  try {
    return { environmentId, sessions: sessionsFrom(JSON.parse(script.out), agents), warning: null }
  } catch (error) {
    return { environmentId, sessions: [], warning: `Сервер «${target.host}»: ${message(error)}` }
  }
}
