// Контракт панель <-> воркер. Его читают и src/panel.tsx, и src/worker.ts.

/** Как показывать кэш сессии. */
export type CacheKind =
  /** Точный TTL из лога (Claude): тикает таймер. */
  | 'exact'
  /** TTL известен только примерно (Codex): таймер с пометкой «примерно». */
  | 'approx'
  /** Дисковый кэш DeepSeek: живёт часы, строгого таймера нет. */
  | 'hours'
  /** Лог не найден или в нём нет данных об использовании: таймера нет. */
  | 'unknown'

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

export type SessionRow = {
  /** Id сессии Orca (или родной id агента, если Orca-сессии нет). */
  id: string
  title: string
  workspace: string | null
  project: string | null
  workspaceId: string | null
  terminalId: string | null
  /** `claude`, `codex`, `dsh` или другой агент Orca. */
  agent: string
  /** Имя модели из лога; null — модель неизвестна. */
  model: string | null
  state: AgentState | null
  cache: CacheKind
  /** Время жизни кэша в мс; null, когда таймера нет. */
  ttlMs: number | null
  /** Момент последнего ответа модели (мс): от него идёт отсчёт. */
  lastAt: number | null
  /** Сколько токенов лежит в кэше (Claude) или прочитано из кэша последним запросом. */
  cachedTokens: number | null
  /** Почему нет данных, по-русски; null, когда всё связано. */
  note: string | null
}

export type SessionsSnapshot = {
  rows: SessionRow[]
  /** Когда воркер последний раз читал логи (мс). */
  readAt: number
  /** Раньше этого момента повторный запрос вернёт тот же снимок. */
  nextReadAt: number
  /** Сообщения о недоступных источниках (база Orca, host API). */
  warnings: string[]
}

declare module 'orca' {
  interface PluginRequests {
    /** Снимок всех сессий; логи перечитываются не чаще раза в 10 с. */
    'sessions.list': { output: SessionsSnapshot }
    /** Показать рабочее пространство сессии (и её терминал, если он есть). */
    'sessions.open': { input: { id: string }; output: { opened: boolean; reason?: string } }
  }
  interface PluginPanelEvents {
    /** Агент сменил статус: панели стоит запросить свежий снимок. */
    'sessions.stale': { at: number }
  }
}
