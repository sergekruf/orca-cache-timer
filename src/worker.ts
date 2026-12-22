// Воркер панели «Кэш сессий»: собирает список сессий и читает их логи. В логи агентов и базу
// Orca ничего не пишет; единственное, что он меняет в Orca, — отметку «не прочитано» у
// пространства, когда её ставят или снимают из панели.
import type { OrcaWorkerApi } from 'orca/worker'
import { activeTabOf, sessionOfTab, tabIsGone, TabsReader, type TabsState } from './active'
import { isNoChat, openBotChat, openPanel, pluginKeyOf, setWorkspaceUnread } from './botcli'
import { LoadTracker } from './load'
import { LogReader, type CacheInfo } from './logs'
import { readOrcaSessions, readOrcaTitles, readServiceChats, type OrcaSession } from './orcadb'
import { readRemote, type Exec, type RemoteResult } from './remote'
import { orcaIndex, SearchAborted, searchChats, type Found, type Index, type TitledChat } from './search'
import { parseAddress, parseSettings, SSH_KEY, SSH_OFF } from './ssh-settings'
import type { AgentState, CurrentChat, SearchAnswer, SearchHit, SessionRow, SessionsSnapshot, SshSettings } from './protocol'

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
  /** Id служебных чатов Orca: их не открыть, в панели они не нужны. */
  readServiceChats?: () => Set<string>
  /** Полнотекстовый индекс Orca (`orca search`). */
  index?: Index
  /** Названия всех чатов Orca, и закрытых. */
  readTitles?: () => Promise<TitledChat[]>
  /** Запуск ssh и CLI Orca при опросе серверов. */
  exec?: Exec
  /** Открыть чат бота во вкладке (`orca bot chats open`); бросает ошибку с причиной. */
  openBotChat?: (bot: string, chatId: string) => Promise<void>
  /** Показать эту панель (`orca plugin open`); бросает ошибку с причиной. */
  openPanel?: () => Promise<void>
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

/** Имя папки бота из пути сессии: `~/.orca/bots/<бот>/…`. */
export const botOfFolder = (folder: string | null): string | null =>
  /[\\/]\.orca[\\/]bots[\\/]([^\\/]+)/.exec(folder ?? '')?.[1] ?? null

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
/** Сколько раз читать базу Orca за один снимок и пауза между попытками. */
const DB_ATTEMPTS = 3
const DB_RETRY_PAUSE = 400
/** Сколько показывать прежний список чатов, если база Orca вдруг перестала читаться. */
export const KEEP_CHATS = 5 * 60_000
export const DB_DOWN = 'База сессий Orca сейчас не читается, поэтому у чатов нет моделей и таймеров. Панель повторит сама.'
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

/**
 * Профиль Orca отстаёт от базы на 1–2 с, поэтому у чата, который меняли недавно, отсутствие
 * вкладки в профиле ещё ничего не значит.
 */
export const TAB_GRACE = 60_000

export default function activate(orca: OrcaWorkerApi): void {
  const logs = deps.logs ?? new LogReader()
  const readSessions = deps.readSessions ?? (() => readOrcaSessions())
  const serviceChats = deps.readServiceChats ?? (() => readServiceChats())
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

  /** Чаты, которые при клике оказались закрыты, и когда: скрыты, пока не изменятся в базе снова. */
  const closedChats = new Map<string, number>()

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

  /** Чат нельзя открыть: при клике оказался закрыт или у него точно нет вкладки. */
  function isGone(chat: OrcaSession, open: TabsState | null, at: number): boolean {
    const closedAt = closedChats.get(chat.sessionId)
    if (closedAt !== undefined) {
      if ((chat.updatedAt ?? 0) <= closedAt) return true
      closedChats.delete(chat.sessionId)
    }
    if (!open || chat.updatedAt === null || at - chat.updatedAt < TAB_GRACE) return false
    return tabIsGone(open, chat.sessionId, chat.workspaceId)
  }

  /** Последний удачно прочитанный список чатов: им панель живёт, пока база Orca не читается. */
  let lastChats: { at: number; chats: OrcaSession[] } | null = null
  /** Чем кончилось прошлое чтение базы: ошибка пишется в журнал плагина один раз, а не каждые 10 секунд. */
  let dbFailure: string | null = null

  /**
   * Чаты из базы Orca. Сбой бывает разовым (база занята, пока Orca её открывает), поэтому сначала
   * повтор, потом прежний список. Подробности — только в журнал плагина: в панели ни путей, ни SQL.
   */
  async function loadChats(warnings: string[]): Promise<OrcaSession[]> {
    let failure = ''
    for (let attempt = 0; attempt < DB_ATTEMPTS; attempt++) {
      if (attempt > 0) await sleep(DB_RETRY_PAUSE)
      try {
        const chats = await readSessions()
        if (dbFailure !== null) orca.log('база сессий Orca снова читается')
        dbFailure = null
        lastChats = { at: now(), chats }
        return chats
      } catch (error) {
        failure = message(error)
      }
    }
    if (failure !== dbFailure) orca.log(`база сессий Orca не прочитана: ${failure}`)
    dbFailure = failure
    if (lastChats && now() - lastChats.at < KEEP_CHATS) return lastChats.chats
    warnings.push(DB_DOWN)
    return []
  }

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

    const chats = await loadChats(warnings)

    const service = serviceChats()
    // Профиль не прочитан — вкладки не проверить, показываем все чаты.
    const open = await tabs.read().then(
      ({ state }) => state,
      () => null
    )

    botChats.clear()
    localChats.clear()
    const rows: { row: SessionRow; sortAt: number }[] = []
    // Id, по которым строка уже есть: id чата, id сессии агента, id терминала.
    // Служебные чаты и чаты без вкладки тоже здесь, иначе они вернутся строкой агента из host API.
    const seen = new Set<string>(service)
    for (const chat of chats) {
      if (service.has(chat.sessionId) || isGone(chat, open, startedAt)) {
        seen.add(chat.sessionId)
        if (chat.nativeId) seen.add(chat.nativeId)
        continue
      }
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

  const currentSnapshot = async (): Promise<SessionsSnapshot> => {
    if (snapshot && now() < snapshot.nextReadAt) return snapshot
    building ??= build()
      .then((fresh) => (snapshot = fresh))
      .finally(() => {
        building = null
      })
    return building
  }
  orca.panels.handle('sessions.list', currentSnapshot)

  /** Открытая на этом компьютере сессия из списка: чат, терминал или чат бота с вкладкой. */
  const openRow = (id: string): SessionRow | null => snapshot?.rows.find((r) => r.id === id && !r.host) ?? null

  function toHit(found: Found): SearchHit {
    const id = found.chatId ?? found.sessionId
    const row = openRow(id)
    const workspace =
      findWorkspace(found.workspaceId) ?? workspaces.find((w) => found.cwd !== null && w.path === found.cwd) ?? null
    // CLI открывает чат по имени бота; имя его папки — другое, по нему можно только подписать строку.
    const named = row?.bot ?? (workspace?.bot ? workspace.name : null)
    const bot = named ?? botOfFolder(found.cwd)
    const folder = (found.cwd ?? found.workspaceId?.split('::')[1])?.split(/[\\/]/).filter(Boolean).pop() ?? null
    return {
      id,
      title: row?.title ?? found.title,
      agent: found.agent,
      project: bot ? null : (workspace?.project ?? workspace?.name ?? folder),
      bot,
      at: found.updatedAt,
      snippets: found.snippets,
      copies: found.copies,
      open: row && (row.workspaceId || row.bot) ? 'row' : named && found.chatId ? 'bot' : 'closed',
      resume: found.resume
    }
  }

  const index = deps.index ?? orcaIndex()
  const readTitles = deps.readTitles ?? (() => readOrcaTitles())
  /** Идущий поиск каждой панели: новый запрос обрывает прежний. */
  const searches = new Map<string, AbortController>()

  // Запрос и найденное нигде не остаются: ни в хранилище плагина, ни в журнале, ни в памяти воркера.
  orca.panels.handle('search.run', async ({ query, client, limit }): Promise<SearchAnswer> => {
    const none = { hits: [], total: 0, partial: false, broken: false, repaired: [], forms: [], building: null, reason: null }
    searches.get(client)?.abort()
    const stop = new AbortController()
    searches.set(client, stop)
    try {
      // Снимок — чтобы знать, какие чаты открыты и как названы проекты. Без него поиск тоже работает.
      const [chats, status] = await Promise.all([
        readTitles().catch(() => [] as TitledChat[]),
        index.status(stop.signal).catch(() => null),
        snapshot ? null : currentSnapshot().catch(() => null)
      ])
      const result = await searchChats({
        query,
        index,
        chats,
        service: serviceChats(),
        isOpen: (id) => openRow(id) !== null,
        signal: stop.signal
      })
      return {
        state: result.state,
        hits: result.found.slice(0, Math.max(1, Math.min(500, limit))).map(toHit),
        total: result.found.length,
        partial: result.partial,
        broken: result.broken,
        repaired: result.repaired,
        forms: result.forms,
        building: status?.building ? status.left : null,
        reason: result.reason
      }
    } catch (error) {
      if (error instanceof SearchAborted || stop.signal.aborted) return { ...none, state: 'cancelled' }
      return { ...none, state: 'failed', reason: message(error) }
    } finally {
      if (searches.get(client) === stop) searches.delete(client)
    }
  })

  // Горячая клавиша только показывает панель: поставить в неё курсор Orca плагину не даёт (проверено
  // на 1.4.312, он остаётся в поле чата).
  const showPanel = deps.openPanel ?? (() => openPanel(pluginKeyOf(import.meta.url)))
  orca.commands.register('search', async () => {
    try {
      await showPanel()
      return undefined
    } catch (error) {
      // Строку Orca покажет как есть.
      return `Панель «Кэш сессий» не открылась: ${message(error)}`
    }
  })

  orca.panels.handle('search.open', async ({ id, bot }) => {
    // Чат уже на экране: для владельца клик ничего не меняет, и панель должна так и сказать.
    const already = await currentChat().then(
      (chat) => chat?.sessionId === id,
      () => false
    )
    if (openRow(id)) {
      const answer = await openSession(id)
      return answer.opened ? { ...answer, already } : answer
    }
    if (!bot || bot.startsWith('-') || !/^[0-9a-f-]{36}$/i.test(id)) return { opened: false, closed: true }
    try {
      await openChat(bot, id)
      invalidate()
      return { opened: true, already }
    } catch (error) {
      return { opened: false, closed: isNoChat(message(error)), reason: message(error) }
    }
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

  /** Чата больше нет: панель скажет об этом, а следующий снимок соберётся уже без карточки. */
  function chatClosed(id: string): { opened: false; closed: true; reason: string } {
    closedChats.set(id, now())
    invalidate()
    return { opened: false, closed: true, reason: 'Чат закрыт' }
  }

  async function openSession(id: string): Promise<{ opened: boolean; reason?: string; closed?: boolean }> {
    const row = snapshot?.rows.find((r) => r.id === id)
    if (row?.bot && botChats.has(row.id)) {
      try {
        await openChat(row.bot, row.id)
        await markOpened(row)
        return { opened: true }
      } catch (error) {
        return isNoChat(message(error)) ? chatClosed(row.id) : { opened: false, reason: message(error) }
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
        if (failure) {
          // Не тот чат на экране: его вкладку могли закрыть уже после обновления панели.
          const chats = await readSessions().catch(() => null)
          if (chats && !chats.some((chat) => chat.sessionId === row.id)) return chatClosed(row.id)
          return { opened: false, reason: failure }
        }
      }
      await markOpened(row)
      return { opened: true }
    } catch (error) {
      return { opened: false, reason: message(error) }
    }
  }
  orca.panels.handle('sessions.open', ({ id }) => openSession(id))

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
