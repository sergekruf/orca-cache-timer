// Воркер панели «Кэш сессий»: собирает список сессий и читает их логи. Ничего не пишет:
// ни в логи агентов, ни в настройки Orca.
import type { OrcaWorkerApi } from 'orca/worker'
import { LogReader, type CacheInfo } from './logs'
import { readOrcaSessions, type OrcaSession } from './orcadb'
import type { AgentState, SessionRow, SessionsSnapshot } from './protocol'

/** Логи перечитываются не чаще этого. */
export const MIN_READ_INTERVAL = 10_000
/** Список рабочих пространств и их агентов обновляется не чаще этого. */
const HOST_SWEEP_INTERVAL = 60_000

type Workspace = { id: string; name: string; project: string | null; path: string }
type LiveState = { state: AgentState; at: number }
type HostAgent = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: AgentState
  stateStartedAt: number
  sessionId?: string | null
  workspace: Workspace
}

/** Что можно подменить в тестах. */
export type WorkerDeps = {
  logs?: Pick<LogReader, 'read'>
  readSessions?: () => Promise<OrcaSession[]>
  now?: () => number
}
let deps: WorkerDeps = {}
export function setDeps(next: WorkerDeps): void {
  deps = next
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const code = (error: unknown): string | null =>
  typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : null

/** `structured-agent-session-<id сессии Orca>:<вкладка>` → id сессии Orca. */
export function chatIdFromPaneKey(paneKey: string): string | null {
  return /^structured-agent-session-([0-9a-f-]{36}):/.exec(paneKey)?.[1] ?? null
}

export default function activate(orca: OrcaWorkerApi): void {
  const logs = deps.logs ?? new LogReader()
  const readSessions = deps.readSessions ?? (() => readOrcaSessions())
  const now = deps.now ?? (() => Date.now())

  let snapshot: SessionsSnapshot | null = null
  let building: Promise<SessionsSnapshot> | null = null
  let workspaces: Workspace[] = []
  let hostAgents: HostAgent[] = []
  let sweptAt = -Infinity
  /** Последний статус по id сессии Orca, id сессии агента и id терминала. */
  const live = new Map<string, LiveState>()

  const remember = (keys: (string | null | undefined)[], state: LiveState): void => {
    for (const key of keys) {
      if (!key) continue
      const known = live.get(key)
      if (!known || known.at <= state.at) live.set(key, state)
    }
  }

  async function sweepHost(warnings: string[]): Promise<void> {
    try {
      const listed = await orca.host.call('workspace.list')
      workspaces = listed.workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        project: w.project ?? null,
        path: w.path
      }))
    } catch (error) {
      warnings.push(`Список рабочих пространств недоступен: ${message(error)}`)
      return
    }
    const agents: HostAgent[] = []
    for (const workspace of workspaces) {
      try {
        const answer = await orca.host.call('agents.list', { workspaceId: workspace.id })
        for (const agent of answer.agents) {
          agents.push({ ...agent, workspace })
          remember([agent.sessionId, agent.terminalId], {
            state: agent.state,
            at: agent.stateStartedAt
          })
        }
      } catch (error) {
        // Лимит запросов: остальное доберём на следующем обходе.
        if (code(error) === 'rate_limited') break
      }
    }
    hostAgents = agents
  }

  const findWorkspace = (id: string | null): Workspace | null => {
    if (!id) return null
    const direct = workspaces.find((w) => w.id === id)
    if (direct) return direct
    // Id чата в worktree: `<id проекта>::<путь>`.
    const at = id.indexOf('::')
    const folder = at < 0 ? null : id.slice(at + 2)
    return (folder && workspaces.find((w) => w.path === folder)) || null
  }

  const toRow = (
    base: Pick<SessionRow, 'id' | 'title' | 'agent' | 'terminalId'>,
    workspace: Workspace | null,
    info: CacheInfo,
    fallbackModel: string | null,
    state: LiveState | null
  ): SessionRow => ({
    ...base,
    workspace: workspace?.name ?? null,
    project: workspace?.project ?? null,
    workspaceId: workspace?.id ?? null,
    model: info.model ?? fallbackModel,
    state: state?.state ?? null,
    cache: info.cache,
    ttlMs: info.ttlMs,
    lastAt: info.lastAt,
    cachedTokens: info.cachedTokens,
    note: info.note
  })

  async function build(): Promise<SessionsSnapshot> {
    const warnings: string[] = []
    const startedAt = now()
    if (startedAt - sweptAt >= HOST_SWEEP_INTERVAL) {
      sweptAt = startedAt
      await sweepHost(warnings)
    }

    let chats: OrcaSession[] = []
    try {
      chats = await readSessions()
    } catch (error) {
      warnings.push(`База сессий Orca недоступна, модели чатов неизвестны: ${message(error)}`)
    }

    const rows: { row: SessionRow; sortAt: number }[] = []
    // Id, по которым строка уже есть: id чата, id сессии агента, id терминала.
    const seen = new Set<string>()
    for (const chat of chats) {
      // Host API может отдать одну сессию несколькими агентами: все они — этот чат.
      const agent = hostAgents.find(
        (a) => a.sessionId && (a.sessionId === chat.sessionId || a.sessionId === chat.nativeId)
      )
      seen.add(chat.sessionId)
      if (chat.nativeId) seen.add(chat.nativeId)
      const info: CacheInfo = chat.nativeId
        ? logs.read(chat.agent, chat.nativeId, chat.home, startedAt)
        : {
            model: null,
            cache: 'unknown',
            ttlMs: null,
            lastAt: null,
            cachedTokens: null,
            note: 'агент ещё не начал сессию'
          }
      const byChat = live.get(chat.sessionId)
      const byNative = chat.nativeId ? live.get(chat.nativeId) : undefined
      const state = (byChat && byNative ? (byNative.at > byChat.at ? byNative : byChat) : (byChat ?? byNative)) ?? null
      const workspace = findWorkspace(chat.workspaceId) ?? agent?.workspace ?? null
      rows.push({
        row: toRow(
          {
            id: chat.sessionId,
            title: chat.title ?? agent?.title ?? 'Без названия',
            agent: chat.agent,
            terminalId: agent?.terminalId ?? null
          },
          workspace,
          info,
          chat.model,
          state
        ),
        sortAt: info.lastAt ?? chat.updatedAt ?? 0
      })
    }

    // Агенты, которых нет в базе чатов (запущены в терминале).
    for (const agent of hostAgents) {
      const id = agent.sessionId ?? agent.terminalId
      if (!id || seen.has(id)) continue
      seen.add(id)
      const kind = agent.agent ?? 'unknown'
      const info: CacheInfo = agent.sessionId
        ? logs.read(kind, agent.sessionId, null, startedAt)
        : {
            model: null,
            cache: 'unknown',
            ttlMs: null,
            lastAt: null,
            cachedTokens: null,
            note: 'Orca не сообщила id сессии агента'
          }
      const state = live.get(id) ?? { state: agent.state, at: agent.stateStartedAt }
      rows.push({
        row: toRow(
          {
            id,
            title: agent.title ?? agent.workspace.name,
            agent: kind,
            terminalId: agent.terminalId
          },
          agent.workspace,
          info,
          null,
          state
        ),
        sortAt: info.lastAt ?? agent.stateStartedAt
      })
    }

    rows.sort((a, b) => b.sortAt - a.sortAt)
    const readAt = now()
    return {
      rows: rows.map((r) => r.row),
      readAt,
      nextReadAt: readAt + MIN_READ_INTERVAL,
      warnings
    }
  }

  orca.panels.handle('sessions.list', async () => {
    if (snapshot && now() < snapshot.nextReadAt) return snapshot
    building ??= build()
      .then((fresh) => (snapshot = fresh))
      .finally(() => {
        building = null
      })
    return building
  })

  orca.panels.handle('sessions.open', async ({ id }) => {
    const row = snapshot?.rows.find((r) => r.id === id)
    if (!row?.workspaceId) return { opened: false, reason: 'Рабочее пространство не найдено' }
    try {
      await orca.host.call('workspace.open', { workspaceId: row.workspaceId })
      if (row.terminalId && orca.host.has('terminal.focus')) {
        await orca.host.call('terminal.focus', { terminalId: row.terminalId })
      }
      return { opened: true }
    } catch (error) {
      return { opened: false, reason: message(error) }
    }
  })

  orca.events.on('agent.status.changed', (event) => {
    remember([chatIdFromPaneKey(event.paneKey), event.sessionId, event.terminalId], {
      state: event.state,
      at: event.receivedAt
    })
    // Панель сама решит, когда спросить снимок: раньше nextReadAt логи не перечитаются.
    orca.panels.post('sessions.stale', { at: event.receivedAt })
  })
}
