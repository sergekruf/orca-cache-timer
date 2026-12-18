// Контракт панель <-> воркер. Его читают и src/panel.tsx, и src/worker.ts.
import type { Brand } from './format'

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
  /** Адрес удалённого сервера Orca, где идёт сессия; null — на этом компьютере. */
  host?: string | null
  /**
   * Имя бота, если сессия в папке бота Orca (`~/.orca/bots/…`). Панель собирает такие строки
   * под карточкой бота; чат открывается через `orca bot chats open`.
   */
  bot?: string | null
  /**
   * Не прочитано: `orca` — Orca пометила пространство (агент закончил, пока вы не смотрели, или
   * пометка поставлена через `orca worktree set --unread`); `panel` — пометка только в хранилище
   * плагина (отдельный чат бота или сессия без своего пространства: Orca так не умеет).
   * Нет поля — прочитано.
   */
  unread?: 'orca' | 'panel' | null
}

/** Средняя нагрузка по нейросетям за последний час (см. src/load.ts). */
export type BrandLoad = {
  /** Окно, за которое считается среднее (мс). */
  windowMs: number
  /** Сколько времени внутри окна воркер видел статусы: только оно идёт в среднее (мс). */
  observedMs: number
  /** Среднее число одновременно отвечающих сессий нейросети за наблюдаемое время. */
  avg: Partial<Record<Brand, number>>
}

/** Опрос серверов по SSH: выключен, пока пользователь сам не впишет адрес и не включит его. */
export type SshSettings = {
  enabled: boolean
  /** Адреса, которые вписал пользователь: `[пользователь@]сервер[:порт]`. */
  hosts: string[]
}

export type SshChange =
  | { action: 'add'; host: string }
  | { action: 'remove'; host: string }
  | { action: 'enable' }
  | { action: 'disable' }

export type SessionsSnapshot = {
  rows: SessionRow[]
  /** Когда воркер последний раз читал логи (мс). */
  readAt: number
  /** Раньше этого момента повторный запрос вернёт тот же снимок. */
  nextReadAt: number
  /** Сообщения о недоступных источниках (база Orca, host API). */
  warnings: string[]
  /** Средняя нагрузка; нет у снимков старых версий воркера. */
  load?: BrandLoad
  /** Настройка опроса по SSH; нет у снимков старых версий воркера. */
  ssh?: SshSettings
}

/**
 * Чат, открытый сейчас в Orca. `sessionId` — id сессии активной вкладки-чата (точно); null —
 * активная вкладка не чат или неизвестна, тогда известно только пространство `workspaceId`.
 */
export type CurrentChat = { workspaceId: string | null; sessionId: string | null }

/** Строка результата поиска. */
export type SearchHit = {
  /** Id чата Orca, а у терминальной сессии — id сессии агента. */
  id: string
  title: string
  agent: string
  /** Проект, а без него — папка. */
  project: string | null
  bot: string | null
  /** Когда беседа менялась последний раз (мс). */
  at: number | null
  /** Куски переписки, совпадения в [[…]]. Пусто — совпало только название. */
  snippets: string[]
  /** Сколько ещё копий этой беседы спрятано. */
  copies: number
  /**
   * Что сделает клик: `row` — чат открыт, показать его; `bot` — чат бота, Orca вернёт ему вкладку;
   * `closed` — закрыт, из плагина его не открыть.
   */
  open: 'row' | 'bot' | 'closed'
  /** Команда, которая продолжит закрытую терминальную сессию; null — только через Orca. */
  resume: string | null
}

export type SearchAnswer = {
  /** `cancelled` — пришёл следующий запрос этой же панели. */
  state: 'ok' | 'empty' | 'disabled' | 'not-ready' | 'failed' | 'cancelled'
  hits: SearchHit[]
  /** Сколько бесед нашлось всего: `hits` — только первые. */
  total: number
  /** Индекс отдал не всё: слово слишком частое. */
  partial: boolean
  /** Часть запросов не удалась, найдено может быть не всё: стоит повторить. */
  broken: boolean
  /** Точного совпадения нет, показано похожее: на эти слова индекс исправил опечатку. */
  repaired: string[]
  /** Формы слов запроса: по ним подсвечиваются названия. */
  forms: string[]
  /** Индекс Orca ещё строится: сколько файлов осталось; null — построен. */
  building: number | null
  reason: string | null
}

declare module 'orca' {
  interface PluginRequests {
    /** Снимок всех сессий; логи перечитываются не чаще раза в 10 с. */
    'sessions.list': { output: SessionsSnapshot }
    /**
     * Показать рабочее пространство сессии (и её терминал, если он есть), а чат бота — в его вкладке.
     * `opened` — только если на экране именно этот чат: вкладку обычного чата Orca плагинам
     * переключать не даёт, тогда `reason` говорит, что сделать.
     * `closed` — чата больше нет: карточка исчезнет при следующем обновлении.
     */
    'sessions.open': { input: { id: string }; output: { opened: boolean; reason?: string; closed?: boolean } }
    /**
     * Пометить сессии непрочитанными или прочитанными. Где можно — через Orca (пространство
     * становится жирным в сайдбаре), иначе пометка хранится в хранилище плагина.
     */
    'sessions.mark': { input: { ids: string[]; unread: boolean }; output: { ok: boolean; reason?: string } }
    /** Изменить настройку опроса по SSH; `reason` — почему не вышло. */
    'ssh.change': { input: SshChange; output: { ssh: SshSettings; reason?: string } }
    /**
     * Поиск по названиям и тексту всех чатов этого компьютера через индекс Orca. `client` — id
     * панели: её следующий запрос обрывает предыдущий. `limit` — сколько строк вернуть.
     */
    'search.run': { input: { query: string; client: string; limit: number }; output: SearchAnswer }
    /** Открыть найденное; у закрытого чата `opened: false`. `already` — он и до клика был на экране. */
    'search.open': {
      input: { id: string; bot: string | null }
      output: { opened: boolean; already?: boolean; reason?: string; closed?: boolean }
    }
    /** Какой чат открыт в Orca сейчас; null — открыт не чат (настройки) или узнать не удалось. */
    'sessions.current': { output: CurrentChat | null }
  }
  interface PluginPanelEvents {
    /** Агент сменил статус: панели стоит запросить свежий снимок. */
    'sessions.stale': { at: number }
    /** Сменилось пространство в фокусе: панели стоит спросить `sessions.current` сразу. */
    'sessions.focus': { at: number }
  }
}
