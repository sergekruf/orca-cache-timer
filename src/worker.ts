// Воркер панели «Кэш сессий»: собирает список сессий и читает их логи. В логи агентов и базу
// Orca ничего не пишет; единственное, что он меняет в Orca, — отметку «не прочитано» у
// пространства, когда её ставят или снимают из панели.
import type { OrcaWorkerApi } from 'orca/worker'
import { activeTabOf, sessionOfTab, TabsReader } from './active'
import { openBotChat, setWorkspaceUnread } from './botcli'
import { LoadTracker } from './load'
import { LogReader, type CacheInfo } from './logs'
import { readOrcaSessions, type OrcaSession } from './orcadb'
import { readRemote, type Exec, type RemoteResult } from './remote'
import { parseAddress, parseSettings, SSH_KEY, SSH_OFF } from './ssh-settings'
import type { AgentState, CurrentChat, SessionRow, SessionsSnapshot, SshSettings } from './protocol'

/** Логи перечитываются не чаще этого. */
export const MIN_READ_INTERVAL = 10_000
/** Список рабочих пространств и их агентов обновляется не чаще этого. */
const HOST_SWEEP_INTERVAL = 60_000
/** Если пользователь включил опрос серверов по SSH, каждый сервер читается не чаще этого. */
export const REMOTE_INTERVAL = 30_000

type Workspace = {
  id: string
  name: string
  project: string | null
  path: string
  hostId: string | null
  /** Папка бота Orca (`~/.orca/bots/<бот>`). */
  bot: boolean
  /** Отметка Orca «не прочитано» (host API 1.7, `includeStatus`); null — Orca не сообщила. */
  unread: boolean | null
}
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
  /** Запуск ssh и CLI Orca при опросе серверов. */
  exec?: Exec
  /** Открыть чат бота во вкладке (`orca bot chats open`); бросает ошибку с причиной. */
  openBotChat?: (bot: string, chatId: string) => Promise<void>
  /** Отметка «не прочитано» у пространства (`orca worktree set --unread|--read`). */
  setWorkspaceUnread?: (workspaceId: string, unread: boolean) => Promise<void>
  /** Активные вкладки из профиля Orca. */
  tabs?: Pick<TabsReader, 'read'>
  /** Пауза между проверками, переключился ли чат. */
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}
let deps: WorkerDeps = {}
export function setDeps(next: WorkerDeps): void {
  deps = next
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const code = (error: unknown): string | null =>
  typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : null

/** Папка бота Orca: `~/.orca/bots/<бот>` (на Windows с обратными слешами). */
export const isBotFolder = (kind: string, folder: string): boolean =>
  kind === 'folder' && /[\\/]\.orca[\\/]bots[\\/][^\\/]+[\\/]?$/.test(folder)

/** `structured-agent-session-<id сессии Orca>:<вкладка>` → id сессии Orca. */
export function chatIdFromPaneKey(paneKey: string): string | null {
  return /^structured-agent-session-([0-9a-f-]{36}):/.exec(paneKey)?.[1] ?? null
}

/**
 * Пометка «не прочитано», поставленная из панели. `orca: true` — Orca пометила и пространство,
 * тогда пометка живёт, пока Orca его не прочитает. Хранится в хранилище плагина.
 */
export type Mark = { at: number; workspaceId: string | null; orca: boolean }
export const MARKS_KEY = 'unread.marks'

export function parseMarks(value: unknown): Record<string, Mark> {
  const marks: Record<string, Mark> = {}
  if (!value || typeof value !== 'object') return marks
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const mark = raw as Partial<Mark> | null
    if (typeof mark?.at !== 'number') continue
    marks[id] = {
      at: mark.at,
      workspaceId: typeof mark.workspaceId === 'string' ? mark.workspaceId : null,
      orca: mark.orca === true
    }
  }
  return marks
}

/** Пространство, которое можно пометить через Orca: своё у сессии и на этом компьютере. */
export const orcaSpace = (row: SessionRow): string | null =>
  row.workspaceId && !row.bot && !row.host ? row.workspaceId : null

/**
 * Расставляет `unread` по строкам (уже отсортированным, свежие сверху). Пометка из панели —
 * на своей строке. Отметку Orca у пространства несут его строки с такой пометкой, а без них —
 * самый свежий чат пространства: Orca помечает пространство целиком, а не вкладку.
 */
export function applyUnread(rows: SessionRow[], unreadSpaces: Set<string>, marks: Record<string, Mark>): void {
  const claimed = new Set<string>()
  for (const row of rows) {
    const mark = marks[row.id]
    if (mark?.orca && row.workspaceId) claimed.add(row.workspaceId)
  }
  for (const row of rows) {
    const mark = marks[row.id]
    if (mark) {
      row.unread = mark.orca ? 'orca' : 'panel'
    } else if (row.workspaceId && unreadSpaces.has(row.workspaceId) && !claimed.has(row.workspaceId)) {
      row.unread = 'orca'
      claimed.add(row.workspaceId)
    } else {
      row.unread = null
    }
  }
}

/**
 * Какие пометки снять: в чате с тех пор был ответ, или Orca прочитала помеченное ею пространство
 * (его открыли в Orca). `statusAt` — когда получены отметки Orca: пометку свежее них не трогаем.
 */
export function staleMarks(
  marks: Record<string, Mark>,
  rows: SessionRow[],
  spaces: Map<string, boolean | null>,
  statusAt: number
): string[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const stale: string[] = []
  for (const [id, mark] of Object.entries(marks)) {
    const row = byId.get(id)
    if (row?.lastAt != null && row.lastAt > mark.at) stale.push(id)
    else if (mark.orca && mark.workspaceId && spaces.get(mark.workspaceId) === false && statusAt > mark.at + MARK_GRACE)
      stale.push(id)
  }
  return stale
}
/** Сколько ждать, пока Orca применит отметку, прежде чем верить её «прочитано». */
const MARK_GRACE = 2000
/**
 * Сколько событие `workspace.changed` главнее профиля Orca: оно приходит сразу, а профиль
 * Orca записывает через 1–2 с после переключения.
 */
export const FOCUS_TRUST = 4000
/** Сколько раз и как часто проверять, что чат открылся: профиль Orca отстаёт на 1–2 с. */
const OPEN_CHECKS = 16
const OPEN_CHECK_INTERVAL = 250

export default function activate(orca: OrcaWorkerApi): void {
  const logs = deps.logs ?? new LogReader()
  const readSessions = deps.readSessions ?? (() => readOrcaSessions())
  const now = deps.now ?? (() => Date.now())
  const exec = deps.exec
  const openChat = deps.openBotChat ?? openBotChat
  const setUnread = deps.setWorkspaceUnread ?? ((id: string, unread: boolean) => setWorkspaceUnread(id, unread))
  const tabs = deps.tabs ?? new TabsReader()
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  /** Последнее пространство в фокусе по событию `workspace.changed`. */
  let focus: { id: string | null; at: number } | null = null
  let marks: Record<string, Mark> = {}
  const marksLoaded = orca.storage
    .get(MARKS_KEY)
    .then((value) => {
      marks = parseMarks(value)
    })
    .catch(() => {
      // Хранилище недоступно: пометки живут до перезапуска воркера.
    })
  const saveMarks = (): void => {
    orca.storage.set(MARKS_KEY, marks).catch(() => {
      // Не сохранилось — пометки живут до перезапуска воркера.
    })
  }
  let ssh: SshSettings = SSH_OFF
  const sshLoaded = orca.storage
    .get(SSH_KEY)
    .then((value) => {
      ssh = parseSettings(value)
    })
    .catch(() => {
      // Настройку не прочитать — опрос остаётся выключенным.
    })
  /** Когда получены отметки Orca «не прочитано». */
  let statusAt = -Infinity
  /** Id чатов ботов из базы Orca: их открывает `orca bot chats open`. */
  const botChats = new Set<string>()
  /** Id чатов Orca на этом компьютере (не терминалов): их вкладка видна в профиле Orca. */
  const localChats = new Set<string>()

  const tracker = new LoadTracker()
  let snapshot: SessionsSnapshot | null = null
  let building: Promise<SessionsSnapshot> | null = null
  let workspaces: Workspace[] = []
  let hostAgents: HostAgent[] = []
  let sweptAt = -Infinity
  /** Последний статус по id сессии Orca, id сессии агента и id терминала. */
  const live = new Map<string, LiveState>()
  /** Последний ответ каждого сервера из настройки, когда его спрашивали и чем оборвать ssh. */
  const remote = new Map<string, { at: number; result: RemoteResult | null; busy: boolean; stop: AbortController }>()

  /** Серверы для опроса: только вписанные пользователем и только при включённом опросе. */
  const polled = (): string[] => (ssh.enabled ? ssh.hosts : [])

  /**
   * Серверы читаются в фоне: SSH медленнее локального диска, и снимок их не ждёт.
   * Когда ответ приходит, панели говорят обновиться.
   */
  function refreshRemote(at: number): void {
    for (const host of polled()) {
      const known = remote.get(host)
      if (known && (known.busy || at - known.at < REMOTE_INTERVAL)) continue
      const entry = { at, result: known?.result ?? null, busy: true, stop: new AbortController() }
      remote.set(host, entry)
      void readRemote(host, entry.stop.signal, exec).then((result) => {
        entry.result = result
        entry.busy = false
        // Пока сервер отвечал, опрос выключили или сервер удалили: ответ не нужен.
        if (remote.get(host) !== entry) return
        // Следующий снимок соберётся заново, а не вернёт кэш без этих строк.
        if (snapshot) snapshot = { ...snapshot, nextReadAt: 0 }
        orca.panels.post('sessions.stale', { at: now() })
      })
    }
  }

  /** Обрывает ssh и забывает ответы серверов, которые больше не опрашиваются. */
  function dropRemote(): void {
    const keep = new Set(polled())
    for (const [host, entry] of remote) {
      if (keep.has(host)) continue
      entry.stop.abort()
      remote.delete(host)
    }
  }

  const remember = (keys: (string | null | undefined)[], state: LiveState): void => {
    for (const key of keys) {
      if (!key) continue
      const known = live.get(key)
      if (!known || known.at <= state.at) live.set(key, state)
    }
  }

  /** Список пространств с отметками «не прочитано»: один вызов, поэтому на каждом снимке. */
  async function listWorkspaces(warnings: string[]): Promise<boolean> {
    try {
      const listed = await orca.host.call('workspace.list', { includeStatus: true })
      workspaces = listed.workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        project: w.project ?? null,
        path: w.path,
        hostId: w.hostId ?? null,
        bot: isBotFolder(w.kind, w.path),
        unread: w.status ? w.status.unread : null
      }))
      statusAt = now()
      return true
    } catch (error) {
      warnings.push(`Список рабочих пространств недоступен: ${message(error)}`)
      return false
    }
  }

  async function sweepHost(): Promise<void> {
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
    note: info.note,
    host: null,
    bot: workspace?.bot ? workspace.name : null
  })

  async function build(): Promise<SessionsSnapshot> {
    const warnings: string[] = []
    const startedAt = now()
    await marksLoaded
    await sshLoaded
    const listed = await listWorkspaces(warnings)
    if (listed && startedAt - sweptAt >= HOST_SWEEP_INTERVAL) {
      sweptAt = startedAt
      await sweepHost()
    }

    let chats: OrcaSession[] = []
    try {
      chats = await readSessions()
    } catch (error) {
      warnings.push(`База сессий Orca недоступна, модели чатов неизвестны: ${message(error)}`)
    }

    botChats.clear()
    localChats.clear()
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
      if (workspace?.bot) botChats.add(chat.sessionId)
      localChats.add(chat.sessionId)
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

    // Сессии на серверах, которые пользователь вписал и включил.
    refreshRemote(startedAt)
    for (const address of polled()) {
      const result = remote.get(address)?.result
      if (!result) continue
      if (result.warning) warnings.push(result.warning)
      const hostId = result.environmentId && `runtime:${result.environmentId}`
      for (const session of result.sessions) {
        if (seen.has(session.sessionId)) continue
        seen.add(session.sessionId)
        if (session.nativeId) seen.add(session.nativeId)
        // Открыть можно, только если Orca отдаёт это пространство плагину.
        const workspace =
          (session.folder &&
            hostId &&
            workspaces.find((w) => w.path === session.folder && w.hostId === hostId)) ||
          null
        const known = live.get(session.sessionId)
        rows.push({
          row: {
            ...toRow(
              {
                id: session.sessionId,
                title: session.title ?? 'Без названия',
                agent: session.agent,
                terminalId: null
              },
              workspace,
              session.info,
              null,
              known ?? (session.state ? { state: session.state, at: 0 } : null)
            ),
            project: session.project ?? workspace?.project ?? null,
            workspace: session.workspace ?? workspace?.name ?? null,
            host: parseAddress(address)?.host ?? address
          },
          sortAt: session.info.lastAt ?? session.updatedAt ?? 0
        })
      }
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
    const list = rows.map((r) => r.row)
    const spaces = new Map(workspaces.map((w) => [w.id, w.unread]))
    const stale = staleMarks(marks, list, spaces, statusAt)
    if (stale.length > 0) {
      for (const id of stale) delete marks[id]
      saveMarks()
    }
    applyUnread(list, new Set(workspaces.filter((w) => w.unread).map((w) => w.id)), marks)
    tracker.observe(readAt, list)
    return {
      rows: list,
      readAt,
      nextReadAt: readAt + MIN_READ_INTERVAL,
      warnings,
      load: tracker.load(readAt),
      ssh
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

  /** Следующий запрос панели соберёт снимок заново: отметки поменялись. */
  const invalidate = (): void => {
    if (snapshot) snapshot = { ...snapshot, nextReadAt: 0 }
  }

  orca.panels.handle('ssh.change', async (change) => {
    await sshLoaded
    let { enabled, hosts } = ssh
    if (change.action === 'add') {
      const host = change.host.trim()
      if (!parseAddress(host)) {
        return { ssh, reason: 'Адрес не подходит. Нужен вид user@example.com, example.com:2222 или имя из ~/.ssh/config' }
      }
      if (!hosts.includes(host)) hosts = [...hosts, host]
    } else if (change.action === 'remove') {
      hosts = hosts.filter((host) => host !== change.host)
    } else {
      enabled = change.action === 'enable'
    }
    // Без серверов опрос выключен: следующий вписанный адрес сам по себе его не запустит.
    ssh = { enabled: enabled && hosts.length > 0, hosts }
    dropRemote()
    invalidate()
    try {
      await orca.storage.set(SSH_KEY, ssh)
    } catch (error) {
      return { ssh, reason: `Настройка действует до перезапуска Orca, сохранить не удалось: ${message(error)}` }
    }
    return { ssh }
  })

  /**
   * Чат открыт из панели: пометка снимается, как в Orca при открытии. Отметку Orca у пространства
   * снимаем явно: чат бота открывает CLI, и Orca может не счесть папку просмотренной.
   */
  async function markOpened(row: SessionRow): Promise<void> {
    if (marks[row.id]) {
      delete marks[row.id]
      saveMarks()
    }
    if (row.unread === 'orca' && row.workspaceId && !row.host) {
      await setUnread(row.workspaceId, false).catch(() => {
        // Не снялась — Orca снимет сама, когда пространство откроют в ней.
      })
    }
    invalidate()
  }

  /** Открыт ли чат на самом деле: null — да, иначе что сказать в панели. */
  async function chatFailure(row: SessionRow): Promise<string | null> {
    try {
      for (let check = 0; check < OPEN_CHECKS; check++) {
        if (check > 0) await sleep(OPEN_CHECK_INTERVAL)
        if ((await currentChat())?.sessionId === row.id) return null
      }
    } catch {
      return 'пространство открыто, но какой чат в нём показан, узнать не удалось'
    }
    return `пространство открыто, но на другой вкладке. Выберите «${row.title}» во вкладках или слева в проектах`
  }

  orca.panels.handle('sessions.open', async ({ id }) => {
    const row = snapshot?.rows.find((r) => r.id === id)
    if (row?.bot && botChats.has(row.id)) {
      try {
        await openChat(row.bot, row.id)
        await markOpened(row)
        return { opened: true }
      } catch (error) {
        return { opened: false, reason: message(error) }
      }
    }
    if (!row?.workspaceId) return { opened: false, reason: 'Рабочее пространство не найдено' }
    try {
      await orca.host.call('workspace.open', { workspaceId: row.workspaceId })
      if (row.terminalId && orca.host.has('terminal.focus')) {
        const { focused } = await orca.host.call('terminal.focus', { terminalId: row.terminalId })
        if (!focused) return { opened: false, reason: 'Orca не показала терминал этой сессии' }
      } else if (localChats.has(row.id)) {
        // `workspace.open` показывает пространство на той вкладке, что была в нём последней.
        const failure = await chatFailure(row)
        if (failure) return { opened: false, reason: failure }
      }
      await markOpened(row)
      return { opened: true }
    } catch (error) {
      return { opened: false, reason: message(error) }
    }
  })

  orca.panels.handle('sessions.mark', async ({ ids, unread }) => {
    await marksLoaded
    const at = now()
    const rows = ids
      .map((id) => snapshot?.rows.find((r) => r.id === id))
      .filter((row): row is SessionRow => Boolean(row))
    const failures: string[] = []
    if (unread) {
      for (const row of rows) {
        const space = orcaSpace(row)
        let viaOrca = false
        if (space) {
          try {
            await setUnread(space, true)
            viaOrca = true
          } catch (error) {
            failures.push(`Orca не пометила пространство (${message(error)}), пометка только в панели`)
          }
        }
        marks[row.id] = { at, workspaceId: row.workspaceId, orca: viaOrca }
      }
    } else {
      const spaces = new Set<string>()
      for (const row of rows) {
        delete marks[row.id]
        if (row.unread === 'orca' && row.workspaceId && !row.host) spaces.add(row.workspaceId)
      }
      for (const space of spaces) {
        // Другой чат этого пространства ещё помечен через Orca — отметку пространства не снимаем.
        if (Object.values(marks).some((mark) => mark.orca && mark.workspaceId === space)) continue
        try {
          await setUnread(space, false)
        } catch (error) {
          failures.push(`Orca не сняла отметку: ${message(error)}`)
        }
      }
    }
    saveMarks()
    invalidate()
    return failures.length > 0 ? { ok: unread, reason: failures[0] } : { ok: true }
  })

  /**
   * Открытый сейчас чат. Пространство — из профиля Orca, а сразу после переключения — из события
   * `workspace.changed`; вкладка — активная вкладка активной группы этого пространства в профиле.
   */
  async function currentChat(): Promise<CurrentChat | null> {
    const { state, view } = await tabs.read()
    // Настройки и другие экраны без вкладок: чат не открыт.
    if (view !== null && view !== 'terminal') return null
    let key = state.activeWorktreeId
    if (focus && now() - focus.at < FOCUS_TRUST) {
      // Незнакомое пространство в событии — верим профилю, а не гасим подсветку.
      const focused = focus.id ? findWorkspace(focus.id) : null
      if (focused && focused.id !== findWorkspace(key)?.id) {
        key = Object.keys(state.groups).find((k) => findWorkspace(k)?.id === focused.id) ?? focus.id
      }
    }
    if (!key) return null
    return { workspaceId: findWorkspace(key)?.id ?? null, sessionId: sessionOfTab(activeTabOf(state, key), state.chats) }
  }

  orca.panels.handle('sessions.current', async () => {
    try {
      return await currentChat()
    } catch {
      // Профиль Orca не прочитан: подсветки нет, список работает как раньше.
      return null
    }
  })

  orca.events.on('workspace.changed', (event) => {
    focus = { id: event.context?.workspaceId ?? null, at: now() }
    orca.panels.post('sessions.focus', { at: focus.at })
  })

  orca.events.on('agent.status.changed', (event) => {
    const keys = [chatIdFromPaneKey(event.paneKey), event.sessionId, event.terminalId]
    remember(keys, {
      state: event.state,
      at: event.receivedAt
    })
    // Агент снова заработал после пометки — это новая активность: пометка из панели снимается.
    if (event.state === 'working') {
      const hit = keys.filter((key): key is string => Boolean(key && marks[key] && marks[key].at < event.receivedAt))
      for (const key of hit) delete marks[key]
      if (hit.length > 0) {
        saveMarks()
        invalidate()
      }
    }
    // Панель сама решит, когда спросить снимок: раньше nextReadAt логи не перечитаются.
    orca.panels.post('sessions.stale', { at: event.receivedAt })
  })
}
