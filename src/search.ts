// Поиск по всем чатам этого компьютера через полнотекстовый индекс самой Orca (`orca search`).
//
// Всё локально: воркер запускает CLI Orca, а CLI спрашивает работающую Orca. Нейросетей и сети нет.
// Запросы, ответы и тексты переписки не сохраняются и не пишутся в журнал: они живут в памяти, пока
// собирается ответ панели.
import { execFile } from 'node:child_process'
import { ORCA_BINS } from './botcli'
import { queryWords, wordForms } from './forms'

/** Сколько запросов к индексу самое большее уходит на слова запроса (без листания страниц). */
export const MAX_QUERIES = 24
/** Страниц по 100 бесед на одну форму слова. */
const MAX_PAGES = 3
/** Сколько раз начинать форму заново, если индекс обновился между страницами, и пауза перед этим. */
const STALE_RETRIES = 4
const STALE_PAUSE = 150
/** Одновременных запусков CLI. */
const PARALLEL = 6
const PAGE = 100
const TIMEOUT = 10_000
export const MAX_QUERY = 200
/** Длина куска переписки в строке результата. */
const SNIPPET = 220
/** С какой длины одинаковый кусок переписки говорит, что это копия той же беседы. */
const COPY_SNIPPET = 30

export type IndexHit = {
  agent: string
  /** Id сессии у агента. */
  sessionId: string
  title: string
  cwd: string | null
  updatedAt: number | null
  /** Кусок переписки, совпадения в [[…]]; null — совпало только название. */
  snippet: string | null
  /** Когда написано сообщение с этим куском (мс). */
  saidAt: number | null
  /** Id чата Orca и его пространства; null — сессия шла в терминале. */
  chatId: string | null
  workspaceId: string | null
  /** Команда, которой Orca предлагает продолжить терминальную сессию. */
  resume: string | null
}

export type IndexPage =
  | {
      kind: 'results'
      hits: IndexHit[]
      cursor: string | null
      /** Как индекс понял запрос: фраза, все слова, любое из слов; `typo+…` — исправил опечатку. */
      route: string
      repaired: string[]
      /** Индекс просмотрел не всех кандидатов. */
      partial: boolean
    }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'stale' }

export type IndexState = { enabled: boolean; building: boolean; left: number }

/** Запросы к индексу; в тестах подменяются. */
export type Index = {
  ask: (query: string, cursor: string | null, signal: AbortSignal) => Promise<IndexPage>
  status: (signal: AbortSignal) => Promise<IndexState>
}

/** Чат Orca с названием из базы Orca: так находятся и закрытые чаты, и начало слова в названии. */
export type TitledChat = {
  chatId: string
  nativeId: string | null
  agent: string
  title: string
  workspaceId: string | null
  updatedAt: number | null
}

export type Found = IndexHit & {
  /** Одна строка на слово, самое большее две. */
  snippets: string[]
  /** Совпало название. */
  inTitle: boolean
  /** Сколько ещё копий этой же беседы спрятано под строкой. */
  copies: number
}

export type SearchResult = {
  state: 'ok' | 'empty' | 'disabled' | 'not-ready' | 'failed'
  found: Found[]
  /** Нашлось больше, чем просмотрено. */
  partial: boolean
  /** Часть запросов не удалась: индекс всё время обновлялся или Orca не ответила. Стоит повторить. */
  broken: boolean
  /** Точного совпадения нет, индекс исправил опечатку: на какие слова. */
  repaired: string[]
  /** Все искавшиеся формы: по ним подсвечиваются названия. */
  forms: string[]
  reason: string | null
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
const time = (value: unknown): number | null => {
  const at = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN
  return Number.isFinite(at) ? at : null
}

/** Аргументы CLI. Запрос — в одном аргументе с `--query=`: строка с «-» в начале не станет флагом. */
export function searchArgs(query: string, cursor: string | null): string[] {
  const args = ['search', `--query=${query}`, '--environment=local', '--json', '--debug', `--limit=${PAGE}`]
  return cursor ? [...args, `--cursor=${cursor}`] : args
}

type Raw = Record<string, unknown>
const object = (value: unknown): Raw => (value && typeof value === 'object' ? (value as Raw) : {})

export function parsePage(stdout: string): IndexPage {
  const answer = object(JSON.parse(stdout))
  if (answer.ok !== true) throw new Error(text(object(answer.error).message) ?? 'Orca не приняла запрос')
  const result = object(answer.result)
  if (result.kind === 'unavailable') return { kind: 'unavailable', reason: text(result.reason) ?? 'no-service' }
  if (result.kind !== 'results') return { kind: 'stale' }
  const hits: IndexHit[] = []
  for (const raw of Array.isArray(result.hits) ? result.hits : []) {
    const hit = object(raw)
    const sessionId = text(hit.sessionId)
    const agent = text(hit.agent)
    if (!sessionId || !agent) continue
    const chat = object(hit.structuredSession)
    hits.push({
      agent,
      sessionId,
      title: text(hit.title) ?? 'Без названия',
      cwd: text(hit.cwd),
      updatedAt: time(hit.updatedAt),
      snippet: text(object(hit.evidence).snippet),
      saidAt: time(object(hit.evidence).timestamp),
      chatId: text(chat.sessionId),
      workspaceId: text(chat.workspaceId),
      resume: text(hit.resumeCommand)
    })
  }
  const debug = object(result.debug)
  const repaired = Array.isArray(debug.repairedTerms) ? debug.repairedTerms : []
  return {
    kind: 'results',
    hits,
    cursor: text(object(result.page).cursor),
    route: text(debug.route) ?? '',
    repaired: repaired.filter((term): term is string => typeof term === 'string'),
    partial: object(result.truncated).candidates === true
  }
}

export function parseStatus(stdout: string): IndexState {
  const answer = object(JSON.parse(stdout))
  const result = object(answer.result)
  if (answer.ok !== true) throw new Error('состояние индекса неизвестно')
  const files = typeof result.filesIndexed === 'number' ? result.filesIndexed : 0
  const left = typeof result.filesDue === 'number' ? result.filesDue : 0
  // Несколько файлов в очереди — обычное дело: агенты всё время дописывают логи.
  const building = result.lastSweepCompletedAt == null || left > Math.max(20, files * 0.05)
  return { enabled: result.enabled === true, building, left }
}

type Run = (args: string[], signal: AbortSignal) => Promise<string>

export class SearchAborted extends Error {}

/** Запуск CLI без shell. Текст запроса в ошибки не попадает: `message` у execFile содержит команду. */
const run: Run = async (args, signal) => {
  for (const bin of ORCA_BINS) {
    const { stdout, error } = await new Promise<{ stdout: string; error: { code?: unknown; killed?: boolean } | null }>(
      (resolve) => {
        execFile(bin, args, { timeout: TIMEOUT, maxBuffer: 16 << 20, signal }, (error, stdout) =>
          resolve({ stdout: String(stdout ?? ''), error })
        )
      }
    )
    if (signal.aborted) throw new SearchAborted('отменён')
    if (error?.code === 'ENOENT') continue
    if (stdout.trim().startsWith('{')) return stdout
    if (error?.killed) throw new Error(`Orca не ответила за ${TIMEOUT / 1000} секунд`)
    throw new Error('команда orca search завершилась с ошибкой')
  }
  throw new Error('CLI Orca не найден (команда orca)')
}

export const orcaIndex = (exec: Run = run): Index => ({
  ask: async (query, cursor, signal) => parsePage(await exec(searchArgs(query, cursor), signal)),
  status: async (signal) => parseStatus(await exec(['search', '--index-status', '--environment=local', '--json'], signal))
})

/** Убирает управляющие символы и лишние пробелы: NUL в аргументе execFile не примет. */
export const cleanQuery = (query: string): string =>
  query.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, MAX_QUERY)

const TOKEN = /[\p{L}\p{N}]+/gu
const tokens = (value: string): string[] => value.toLowerCase().match(TOKEN) ?? []

/** Слово названия начинается с одной из форм. */
const startsWithForm = (title: string[], forms: string[]): boolean =>
  title.some((word) => forms.some((form) => word.startsWith(form)))

/** Кусок переписки в одну строку, не длиннее SNIPPET, с совпадением внутри. */
export function clip(snippet: string, size = SNIPPET): string {
  const line = snippet.replace(/\s+/g, ' ').trim()
  if (line.length <= size) return line
  const first = Math.max(0, line.indexOf('[['))
  let start = Math.max(0, Math.min(first - 60, line.length - size))
  if (start > 0) start = line.indexOf(' ', start) + 1 || start
  let cut = line.slice(start, start + size)
  // Не рвём отметку совпадения на границе.
  if (cut.lastIndexOf('[[') > cut.lastIndexOf(']]')) cut = cut.slice(0, cut.lastIndexOf('[['))
  return `${start > 0 ? '…' : ''}${cut.trim()}${start + size < line.length ? '…' : ''}`
}

type Entry = {
  hit: IndexHit
  words: Set<number>
  /** Совпало то, что набрано, а не другая форма. */
  exact: boolean
  inTitle: boolean
  /** По слову запроса: кусок и точный ли он. −1 — кусок по всему запросу сразу. */
  snippets: Map<number, { text: string; exact: boolean }>
  /** Приметы копий: та же папка, название и тот же кусок. */
  marks: Set<string>
  /** То же вместе со временем сообщения: совпадает только у ветки, скопировавшей историю. */
  sameMessage: Set<string>
}

/** Одна беседа: чат Orca узнаётся по своему id, терминальная сессия — по id агента. */
const keyOf = (hit: Pick<IndexHit, 'chatId' | 'sessionId'>, chats: Map<string, string>): string =>
  hit.chatId ?? chats.get(hit.sessionId) ?? hit.sessionId

export type SearchOptions = {
  query: string
  index: Index
  chats?: TitledChat[]
  /** Id служебных чатов Orca: их не показываем. */
  service?: Set<string>
  /** Открытые чаты: копия, которая открыта, главнее. */
  isOpen?: (id: string) => boolean
  signal?: AbortSignal
}

/**
 * Ищет беседы, где есть все слова запроса в любой форме, пусть и в разных сообщениях.
 * Сначала запрос как набран, потом каждая форма каждого слова отдельно: индекс умеет «все слова
 * вместе», но не умеет «эта форма или та».
 */
export async function searchChats(options: SearchOptions): Promise<SearchResult> {
  const { index, service = new Set(), isOpen = () => false } = options
  const signal = options.signal ?? new AbortController().signal
  const query = cleanQuery(options.query)
  const chats = options.chats ?? []
  const result: SearchResult = { state: 'ok', found: [], partial: false, broken: false, repaired: [], forms: [], reason: null }
  if (!query) return { ...result, state: 'empty' }

  const words = queryWords(query)
  const forms = words.map((word) => wordForms(word, Math.max(1, Math.floor(MAX_QUERIES / words.length))))
  result.forms = [...new Set(forms.flat())]
  const byNative = new Map(chats.filter((chat) => chat.nativeId).map((chat) => [chat.nativeId as string, chat.chatId]))

  const entries = new Map<string, Entry>()
  const add = (hit: IndexHit, word: number, exact: boolean): Entry | null => {
    const key = keyOf(hit, byNative)
    if (service.has(key) || service.has(hit.sessionId)) return null
    let entry = entries.get(key)
    if (!entry) {
      entry = { hit, words: new Set(), exact: false, inTitle: false, snippets: new Map(), marks: new Set(), sameMessage: new Set() }
      entries.set(key, entry)
    } else if ((hit.updatedAt ?? 0) > (entry.hit.updatedAt ?? 0)) {
      entry.hit = { ...hit, chatId: hit.chatId ?? entry.hit.chatId, workspaceId: hit.workspaceId ?? entry.hit.workspaceId }
    }
    if (word < 0) words.forEach((_, i) => entry.words.add(i))
    else entry.words.add(word)
    if (exact) entry.exact = true
    if (hit.snippet) {
      const known = entry.snippets.get(word)
      if (!known || (exact && !known.exact)) entry.snippets.set(word, { text: hit.snippet, exact })
      // Короткая фраза вроде «проверь сайт» совпадёт и у разных бесед: это не примета копии.
      if (hit.snippet.length >= COPY_SNIPPET) {
        const mark = JSON.stringify([hit.cwd, hit.title, hit.snippet.replace(/\[\[|\]\]/g, '')])
        entry.marks.add(mark)
        if (hit.saidAt !== null) entry.sameMessage.add(`${hit.saidAt} ${mark}`)
      }
    }
    return entry
  }

  // Что спросить у индекса. word −1 — запрос целиком, нужен только из нескольких слов.
  type Job = { query: string; word: number; exact: boolean }
  const jobs: Job[] = []
  const whole = words.length > 1
  if (whole) jobs.push({ query, word: -1, exact: true })
  forms.forEach((list, word) => list.forEach((form, i) => jobs.push({ query: form, word, exact: i === 0 && !whole })))

  let unavailable: string | null = null
  let failure: string | null = null
  let answered = 0
  /** Что индекс нашёл, исправив опечатку: пригодится, если больше ничего нет. */
  let repaired: { hits: IndexHit[]; terms: string[] } | null = null

  const work = async (job: Job): Promise<void> => {
    let cursor: string | null = null
    let retries = 0
    const typed = job.word < 0 || job.query === forms[job.word][0]
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await index.ask(job.query, cursor, signal)
      if (answer.kind === 'unavailable') {
        unavailable = answer.reason
        return
      }
      if (answer.kind === 'stale') {
        // Индекс обновился между страницами: агенты пишут постоянно, поэтому начинаем заново.
        if (++retries > STALE_RETRIES) {
          result.broken = true
          return
        }
        await new Promise((resolve) => setTimeout(resolve, STALE_PAUSE))
        if (signal.aborted) throw new SearchAborted('отменён')
        cursor = null
        page = -1
        continue
      }
      answered++
      if (answer.route.startsWith('typo')) {
        if (typed && (job.word < 0 || !whole)) repaired = { hits: answer.hits, terms: answer.repaired }
        return
      }
      // «Любое из слов» — не то, что просили: такие беседы найдутся ниже, если в них есть все слова.
      if (answer.route === 'or' && tokens(job.query).length > 1) return
      for (const hit of answer.hits) add(hit, job.word, job.exact)
      if (answer.partial && answer.hits.length > 0) result.partial = true
      cursor = answer.cursor
      if (!cursor) return
    }
    result.partial = true
  }

  const queue = [...jobs]
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
      for (let job = queue.shift(); job && !unavailable; job = queue.shift()) {
        try {
          await work(job)
        } catch (error) {
          if (error instanceof SearchAborted || signal.aborted) throw new SearchAborted('отменён')
          failure = error instanceof Error ? error.message : String(error)
          // CLI не отвечает: остальные запросы ждали бы столько же.
          if (answered === 0) return
        }
      }
    })
  )
  if (signal.aborted) throw new SearchAborted('отменён')

  // Названия чатов Orca: и по началу слова, чего индекс не умеет.
  const typed = query.toLowerCase()
  for (const chat of chats) {
    const title = tokens(chat.title)
    const matched = words.length > 0 ? forms.every((list) => startsWithForm(title, list)) : chat.title.includes(query)
    if (!matched) continue
    const known = entries.get(chat.chatId)
    const entry = add(
      known?.hit ?? {
        agent: chat.agent,
        sessionId: chat.nativeId ?? chat.chatId,
        title: chat.title,
        cwd: null,
        updatedAt: chat.updatedAt,
        snippet: null,
        saidAt: null,
        chatId: chat.chatId,
        workspaceId: chat.workspaceId,
        resume: null
      },
      -1,
      false
    )
    if (entry) entry.inTitle = true
  }

  let list = [...entries.values()].filter((entry) => entry.words.size === words.length)
  if (list.length === 0 && repaired) {
    const { hits, terms } = repaired as { hits: IndexHit[]; terms: string[] }
    entries.clear()
    for (const hit of hits) add(hit, -1, false)
    list = [...entries.values()]
    if (list.length > 0) result.repaired = terms
  }
  for (const entry of list) {
    const title = tokens(entry.hit.title)
    if (words.length > 0 && forms.every((items) => startsWithForm(title, items))) entry.inTitle = true
  }

  // Точное совпадение в названии, точное в тексте или другая форма в названии, остальное; внутри — свежие сверху.
  const rank = (entry: Entry): number =>
    entry.inTitle && entry.hit.title.toLowerCase().includes(typed) ? 0 : entry.exact || entry.inTitle ? 1 : 2
  const best = (a: Entry, b: Entry): number =>
    rank(a) - rank(b) ||
    (b.hit.updatedAt ?? 0) - (a.hit.updatedAt ?? 0) ||
    (a.hit.sessionId < b.hit.sessionId ? -1 : 1)

  result.found = mergeCopies(list, (entry) => isOpen(keyOf(entry.hit, byNative)))
    .sort((a, b) => best(a.entry, b.entry))
    .map(({ entry, copies }) => ({
      ...entry.hit,
      chatId: entry.hit.chatId ?? byNative.get(entry.hit.sessionId) ?? null,
      snippets: snippetsOf(entry),
      inTitle: entry.inTitle,
      copies
    }))
  if (unavailable) result.state = unavailable === 'disabled' ? 'disabled' : 'not-ready'
  else if (failure && answered === 0) result.state = 'failed'
  else if (failure) result.broken = true
  result.reason = failure
  return result
}

function snippetsOf(entry: Entry): string[] {
  const whole = entry.snippets.get(-1)
  const list = whole ? [whole] : [...entry.snippets].sort(([a], [b]) => a - b).map(([, snippet]) => snippet)
  return [...new Set(list.map((snippet) => clip(snippet.text)))].slice(0, 2)
}

/**
 * Копии одной беседы (ветки и перенесённые сессии) — одна строка: у них та же папка, то же название
 * и тот же кусок переписки. Главная — открытая, затем чат Orca, затем самая свежая. Два разных чата
 * Orca — копии, только если совпало и время сообщения: повторяющееся задание каждый раз заводит новый
 * чат с тем же текстом, а ветка копирует сообщения вместе со временем.
 */
function mergeCopies(list: Entry[], isOpen: (entry: Entry) => boolean): { entry: Entry; copies: number }[] {
  const group = new Map<Entry, Entry>()
  const root = (entry: Entry): Entry => {
    const up = group.get(entry)
    return up ? root(up) : entry
  }
  const score = (entry: Entry): number => (isOpen(entry) ? 2 : 0) + (entry.hit.chatId ? 1 : 0)
  const better = (a: Entry, b: Entry): boolean =>
    score(a) !== score(b)
      ? score(a) > score(b)
      : (a.hit.updatedAt ?? 0) !== (b.hit.updatedAt ?? 0)
        ? (a.hit.updatedAt ?? 0) > (b.hit.updatedAt ?? 0)
        : a.hit.sessionId < b.hit.sessionId
  // Порядок постоянный: состав групп не должен зависеть от того, какую форму слова набрали.
  const sorted = [...list].sort((a, b) => (a.hit.sessionId < b.hit.sessionId ? -1 : 1))
  const join = (marksOf: (entry: Entry) => Set<string>, sameChat: boolean): void => {
    const owner = new Map<string, Entry>()
    for (const entry of sorted) {
      for (const mark of [...marksOf(entry)].sort()) {
        const other = owner.get(mark)
        if (!other) {
          owner.set(mark, entry)
          continue
        }
        const [a, b] = [root(entry), root(other)]
        if (a === b || (!sameChat && a.hit.chatId && b.hit.chatId)) continue
        const [main, copy] = better(a, b) ? [a, b] : [b, a]
        group.set(copy, main)
        main.exact ||= copy.exact
        main.inTitle ||= copy.inTitle
      }
    }
  }
  join((entry) => entry.sameMessage, true)
  join((entry) => entry.marks, false)
  const counts = new Map<Entry, number>()
  for (const entry of list) counts.set(root(entry), (counts.get(root(entry)) ?? 0) + 1)
  return [...counts].map(([entry, count]) => ({ entry, copies: count - 1 }))
}
