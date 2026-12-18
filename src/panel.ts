// Панель «Кэш сессий» (HTML-панель: нужны inline SVG логотипов и своя раскладка строки).
// Таймер тикает здесь раз в секунду, а логи читает воркер: его панель спрашивает не чаще
// раза в 12 секунд.
import './protocol'
import type { CurrentChat, SessionRow, SessionsSnapshot, SshChange } from './protocol'
import { BRANDS, type Brand } from './format'
import { SearchBox } from './searchbox'
import { resultsHtml, SEARCH_BAR, SEARCH_STYLE } from './searchview'
import {
  botTick,
  brandsHtml,
  filterLabel,
  groupBots,
  hereMap,
  panelHtml,
  pillHtml,
  STYLE,
  tick,
  visible,
  warmCount,
  type PanelState
} from './view'

const POLL_INTERVAL = 12_000
/** После смены статуса агента ждём, пока он допишет лог. */
const STALE_DELAY = 1500

const state: PanelState = {
  snapshot: null,
  failure: null,
  oldOpen: false,
  warmOnly: false,
  brand: null,
  unreadOnly: false,
  openBots: [],
  hints: {},
  current: null
}
/** Ключ хранилища плагина, где лежат фильтры: переживают перезапуск панели и Orca. */
const FILTER_KEY = 'panel.filter'
/** Какие боты раскрыты. */
const BOTS_KEY = 'panel.openBots'
/** Сколько висит подсказка «не открылся». */
const HINT_TTL = 10_000
let nextPollAt = 0
let loading = false
/** Состав свежих и старых строк на экране: пока он тот же, обновляются только цифры. */
let drawn = ''
/** Разметка чипов нейросетей на экране. */
let drawnBrands = ''
/** Разметка счётчика тёплых на экране. */
let drawnPill = ''

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const style = document.createElement('style')
style.textContent = STYLE + SEARCH_STYLE
document.head.append(style)
// Строка поиска живёт вне списка: его перерисовка не сбивает набор и курсор.
const bar = document.createElement('div')
bar.innerHTML = SEARCH_BAR
const root = document.createElement('main')
const results = document.createElement('section')
results.hidden = true
document.body.append(...Array.from(bar.childNodes), results, root)
const field = document.querySelector<HTMLInputElement>('#search')!
const clear = document.querySelector<HTMLButtonElement>('#search-clear')!
/** Id этой панели: её новый поиск обрывает прежний, а поиск в другом окне — нет. */
const client = Math.random().toString(36).slice(2)
const search = new SearchBox({
  run: (query, limit) => orca.plugin.request('search.run', { query, client, limit }),
  open: ({ id, bot }) => orca.plugin.request('search.open', { id, bot }),
  isCurrent: (id) => state.current?.sessionId === id,
  findKey: /Mac/.test(navigator.platform) ? 'Cmd+F' : 'Ctrl+F',
  draw: drawSearch
})

function drawSearch(): void {
  const { active } = search
  clear.hidden = field.value === ''
  if (results.hidden === active) {
    results.hidden = !active
    root.hidden = active
    window.scrollTo(0, 0)
  }
  // Перерисовка не должна уводить клавиатурный фокус со строки результата.
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.hit : undefined
  results.innerHTML = active ? resultsHtml(search.state, Date.now(), filterLabel(state), state.current?.sessionId ?? null) : ''
  if (focused) results.querySelector<HTMLElement>(`[data-hit="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true })
}

function clearSearch(): void {
  field.value = ''
  search.clear()
  field.focus()
}

field.addEventListener('input', () => search.type(field.value))
field.addEventListener('keydown', (event) => {
  // Enter, который завершает ввод через IME, поиск не запускает.
  if (event.key === 'Enter' && !event.isComposing) search.submit()
})
clear.addEventListener('click', clearSearch)
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && field.value !== '') clearSearch()
})
results.addEventListener('click', (event) => {
  const target = event.target as Element
  if (target.closest('#more')) return search.more()
  const id = target.closest<HTMLElement>('[data-hit]')?.dataset.hit
  if (id) void search.open(id)
})

function layoutKey(now: number): string {
  // Под фильтром «тёплые» остывшая сессия должна пропасть: состав строк считаем уже после фильтров.
  const { fresh, old } = visible(state, now)
  const hints = Object.entries(state.hints ?? {}).map(([id, hint]) => `${id}:${hint.busy ? 1 : 0}${hint.text}`)
  // Отметка «новое» меняет карточку и счётчик в шапке: она тоже часть состава.
  const ids = (rows: SessionRow[]): string => rows.map((row) => `${row.id}${row.unread ? `!${row.unread}` : ''}`).join()
  const unread = (state.snapshot?.rows ?? []).filter((row) => row.unread).length
  // Подсветка открытого сейчас чата меняет карточки: перерисовываем, когда она другая.
  const here = [...hereMap(state.snapshot?.rows ?? [], state.current)].map(([id, level]) => `${id}=${level}`)
  return (
    `${state.warmOnly}|${state.brand}|${state.unreadOnly}|${unread}|${ids(fresh)}|${ids(old)}` +
    `|${(state.openBots ?? []).join()}|${hints.join()}|${here.join()}`
  )
}

/** Селектор фильтра в фокусе: перерисовка не должна ронять клавиатурный фокус. */
function focusedFilter(): string | null {
  const item = document.activeElement
  if (!(item instanceof HTMLElement)) return null
  if (item.dataset.brand) return `.chip[data-brand="${item.dataset.brand}"]`
  return item.id === 'warm' || item.id === 'unread' ? `#${item.id}` : null
}

function draw(): void {
  const now = Date.now()
  drawn = layoutKey(now)
  drawnBrands = state.snapshot ? brandsHtml(state.snapshot, now, state.brand ?? null) : ''
  drawnPill = ''
  // Пока пользователь набирает адрес сервера, перерисовка не должна сбивать поле.
  const active = document.activeElement
  const typing = active instanceof HTMLInputElement && active.id === 'ssh-host' ? active : null
  const caret = typing && ([typing.selectionStart, typing.selectionEnd] as const)
  const filter = focusedFilter()
  root.innerHTML = panelHtml(state, now)
  if (filter) root.querySelector<HTMLElement>(filter)?.focus({ preventScroll: true })
  if (caret) {
    const field = root.querySelector<HTMLInputElement>('#ssh-host')
    field?.focus({ preventScroll: true })
    field?.setSelectionRange(caret[0], caret[1])
  }
  updateJump()
}

/** Карточка открытого сейчас чата: сам чат, а если он в свёрнутом боте или блоке — их карточка. */
function currentCard(): HTMLElement | null {
  const cards = Array.from(root.querySelectorAll<HTMLElement>('.here-exact, .here-top'))
  // В закрытом блоке «Без ответа больше суток» карточку не видно — к его заголовку.
  return cards.find((card) => card.offsetParent !== null) ?? null
}

/** Кнопка «к текущему» — только когда карточка открытого чата вне видимой области. */
function updateJump(): void {
  const jump = root.querySelector<HTMLElement>('#jump')
  if (!jump) return
  const card = currentCard()
  const box = card?.getBoundingClientRect()
  const away = Boolean(box && (box.bottom < 0 || box.top > window.innerHeight))
  if (jump.hidden === away) jump.hidden = !away
  if (away && box) jump.textContent = box.top < 0 ? '↑ к текущему' : '↓ к текущему'
}

let currentBusy = false
/** Какой чат открыт в Orca: спрашиваем раз в секунду, пока панель видна, и сразу после смены пространства. */
async function loadCurrent(): Promise<void> {
  if (currentBusy) return
  currentBusy = true
  try {
    const current: CurrentChat | null = await orca.plugin.request('sessions.current')
    const before = JSON.stringify(state.current ?? null)
    const chat = state.current?.sessionId ?? null
    state.current = current
    // В результатах поиска помечен чат на экране: он сменился — отметка переходит.
    if (search.active && (current?.sessionId ?? null) !== chat) drawSearch()
    if (JSON.stringify(current ?? null) !== before && layoutKey(Date.now()) !== drawn) draw()
  } catch {
    // Воркер не ответил: оставляем прежнюю подсветку до следующего опроса.
  } finally {
    currentBusy = false
  }
}

/** Раз в секунду: таймеры, цвета и полоски, без пересборки списка (не сбивает наведение и фокус). */
function refreshTimers(): void {
  const snapshot = state.snapshot
  if (!snapshot) return
  const now = Date.now()
  if (layoutKey(now) !== drawn) return draw()
  const byId = new Map<string, SessionRow>(snapshot.rows.map((row) => [row.id, row]))
  for (const item of Array.from(root.querySelectorAll<HTMLElement>('.session[data-id]'))) {
    const row = byId.get(item.dataset.id ?? '')
    if (!row) continue
    const line = tick(row, now)
    const timer = item.querySelector<HTMLElement>('.timer')
    const detail = item.querySelector<HTMLElement>('.detail')
    const bar = item.querySelector<HTMLElement>('.bar')
    if (timer) {
      timer.textContent = line.timer
      timer.className = `timer ${line.heat}`
    }
    if (detail) detail.textContent = line.detail
    if (bar) {
      bar.className = `bar ${line.heat}`
      bar.style.width = `${(line.fraction * 100).toFixed(1)}%`
    }
  }
  // Карточки ботов: таймер ближайшего кэша и счётчики.
  const groups = new Map<string, SessionRow[]>()
  for (const item of groupBots(visible(state, now).fresh)) if ('bot' in item) groups.set(item.bot, item.rows)
  for (const card of Array.from(root.querySelectorAll<HTMLElement>('.botcard'))) {
    const rows = groups.get(card.dataset.bot ?? '')
    if (!rows) continue
    const line = botTick(rows, now)
    const timer = card.querySelector<HTMLElement>('.timer')
    const counts = card.querySelector<HTMLElement>('.counts')
    const bar = card.querySelector<HTMLElement>('.bar')
    if (timer) {
      timer.textContent = line.timer
      timer.className = `timer ${line.heat}`
    }
    if (counts) counts.textContent = line.counts
    if (bar) {
      bar.className = `bar ${line.heat}`
      bar.style.width = `${(line.fraction * 100).toFixed(1)}%`
    }
  }
  const pill = root.querySelector<HTMLElement>('#warm')
  if (pill) {
    const { warm, timed } = warmCount(snapshot.rows, now)
    const html = pillHtml(warm, timed, state.warmOnly ?? false)
    if (html !== drawnPill && html !== pill.outerHTML) {
      const focused = document.activeElement === pill
      pill.outerHTML = html
      if (focused) root.querySelector<HTMLElement>('#warm')?.focus({ preventScroll: true })
    }
    drawnPill = html
  }
  // Чипы меняются редко (остыл кэш): пересобираем, только если текст другой, чтобы не сбить подсказку.
  const brands = root.querySelector<HTMLElement>('#brands')
  if (brands) {
    const html = brandsHtml(snapshot, now, state.brand ?? null)
    if (html !== drawnBrands) {
      drawnBrands = html
      const filter = focusedFilter()
      brands.innerHTML = html
      if (filter?.startsWith('.chip')) root.querySelector<HTMLElement>(filter)?.focus({ preventScroll: true })
    }
  }
}

async function load(): Promise<void> {
  if (loading) return
  loading = true
  nextPollAt = Date.now() + POLL_INTERVAL
  try {
    const fresh: SessionsSnapshot = await orca.plugin.request('sessions.list')
    state.snapshot = fresh
    state.failure = null
    nextPollAt = Math.max(nextPollAt, fresh.nextReadAt)
  } catch (error) {
    state.failure = `Не удалось получить сессии: ${text(error)}`
  } finally {
    loading = false
  }
  draw()
}

const hintTimers = new Map<string, ReturnType<typeof setTimeout>>()

function setHint(id: string, hint: { text: string; busy?: boolean } | null): void {
  const hints = { ...state.hints }
  if (hint) hints[id] = hint
  else delete hints[id]
  state.hints = hints
  clearTimeout(hintTimers.get(id))
  hintTimers.delete(id)
  if (hint && !hint.busy) hintTimers.set(id, setTimeout(() => setHint(id, null), HINT_TTL))
  draw()
}

/** Подсказка на самой карточке: и пока открывается, и если не открылась. */
async function open(id: string): Promise<void> {
  if (state.hints?.[id]?.busy) return
  // Воркер до нескольких секунд проверяет, что показан именно этот чат.
  setHint(id, { text: 'Открываю…', busy: true })
  try {
    const answer = await orca.plugin.request('sessions.open', { id })
    if (answer.opened) setHint(id, null)
    else if (answer.closed) setHint(id, { text: 'Чат закрыт' })
    else setHint(id, { text: `Не открылся: ${answer.reason ?? 'причина неизвестна'}` })
    // Открытый чат прочитан: воркер снял отметку, свежий снимок — на следующем тике.
    if (answer.opened) nextPollAt = 0
  } catch (error) {
    setHint(id, { text: `Не открылся: ${text(error)}` })
  }
}

/**
 * Пометить непрочитанным или прочитанным. Карточка меняется сразу, воркер ставит отметку в Orca
 * (или в своё хранилище) и отдаёт свежий снимок.
 */
async function mark(ids: string[], unread: boolean): Promise<void> {
  const rows = state.snapshot?.rows ?? []
  for (const row of rows) if (ids.includes(row.id)) row.unread = unread ? (row.unread ?? 'panel') : null
  draw()
  const hintId = ids[0]
  try {
    const answer = await orca.plugin.request('sessions.mark', { ids, unread })
    if (answer.reason && hintId) setHint(hintId, { text: answer.reason })
  } catch (error) {
    if (hintId) setHint(hintId, { text: `Пометка не сохранилась: ${text(error)}` })
  }
  nextPollAt = 0
  await load()
}

/** Пометка на карточке бота: прочитать все его непрочитанные чаты или пометить самый свежий. */
function markBot(bot: string): void {
  const rows = (state.snapshot?.rows ?? []).filter((row) => row.bot === bot)
  const unread = rows.filter((row) => row.unread)
  if (unread.length > 0) void mark(unread.map((row) => row.id), false)
  else if (rows[0]) void mark([rows[0].id], true)
}

/** Правка настройки опроса по SSH: добавить, удалить сервер, включить, выключить. */
async function changeSsh(change: SshChange): Promise<void> {
  try {
    const answer = await orca.plugin.request('ssh.change', change)
    if (state.snapshot) state.snapshot = { ...state.snapshot, ssh: answer.ssh }
    state.sshError = answer.reason ?? null
    if (change.action === 'add' && !answer.reason) state.sshDraft = ''
  } catch (error) {
    state.sshError = `Настройка не изменилась: ${text(error)}`
  }
  draw()
  await load()
}

function addHost(): void {
  const host = (state.sshDraft ?? '').trim()
  if (host) void changeSsh({ action: 'add', host })
}

function toggleBot(bot: string): void {
  const open = new Set(state.openBots ?? [])
  if (open.has(bot)) open.delete(bot)
  else open.add(bot)
  state.openBots = [...open]
  orca.storage.set(BOTS_KEY, state.openBots).catch(() => {
    // Не сохранилось — раскрытие живёт до перезапуска панели.
  })
  draw()
}

function saveFilter(): void {
  const filter = { warmOnly: state.warmOnly ?? false, brand: state.brand ?? null, unreadOnly: state.unreadOnly ?? false }
  orca.storage.set(FILTER_KEY, filter).catch(() => {
    // Не сохранилось — фильтр работает до перезапуска панели, это не повод мешать.
  })
}

async function restoreFilter(): Promise<void> {
  try {
    const saved = (await orca.storage.get(FILTER_KEY)) as { warmOnly?: unknown; brand?: unknown; unreadOnly?: unknown } | null
    state.warmOnly = saved?.warmOnly === true
    state.unreadOnly = saved?.unreadOnly === true
    state.brand = BRANDS.includes(saved?.brand as Brand) ? (saved?.brand as Brand) : null
  } catch {
    // Хранилище недоступно: начинаем без фильтров.
  }
  try {
    const bots = await orca.storage.get(BOTS_KEY)
    state.openBots = Array.isArray(bots) ? bots.filter((b): b is string => typeof b === 'string') : []
  } catch {
    // Хранилище недоступно: все боты свёрнуты.
  }
}

root.addEventListener('click', (event) => {
  const target = event.target as Element
  if (target.closest('#refresh')) return void load()
  if (target.closest('#jump')) return currentCard()?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  if (target.closest('#ssh-add')) return addHost()
  if (target.closest('#ssh-toggle')) return void changeSsh({ action: state.snapshot?.ssh?.enabled ? 'disable' : 'enable' })
  const removed = target.closest<HTMLElement>('[data-ssh-remove]')?.dataset.sshRemove
  if (removed !== undefined) return void changeSsh({ action: 'remove', host: removed })
  if (target.closest('#warm')) {
    state.warmOnly = !state.warmOnly
    saveFilter()
    return draw()
  }
  if (target.closest('#unread')) {
    state.unreadOnly = !state.unreadOnly
    saveFilter()
    return draw()
  }
  if (target.closest('#reset-filters')) {
    state.warmOnly = false
    state.unreadOnly = false
    state.brand = null
    saveFilter()
    return draw()
  }
  // Кнопка пометки внутри карточки: карточку при этом не открываем и бота не раскрываем.
  const markEl = target.closest<HTMLElement>('.mark')
  if (markEl) {
    if (markEl.dataset.markBot !== undefined) return markBot(markEl.dataset.markBot)
    const markId = markEl.dataset.mark
    const row = state.snapshot?.rows.find((r) => r.id === markId)
    if (row) void mark([row.id], !row.unread)
    return
  }
  const chip = target.closest<HTMLElement>('.chip')?.dataset.brand as Brand | undefined
  if (chip) {
    state.brand = state.brand === chip ? null : chip
    saveFilter()
    return draw()
  }
  const bot = target.closest<HTMLElement>('.botcard')?.dataset.bot
  if (bot !== undefined) return toggleBot(bot)
  const id = target.closest<HTMLElement>('.session:not(:disabled)')?.dataset.id
  if (id) void open(id)
})
root.addEventListener('input', (event) => {
  const field = event.target as HTMLInputElement
  if (field.id === 'ssh-host') state.sshDraft = field.value
})
root.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.target as Element).id === 'ssh-host') addHost()
})
// `toggle` не всплывает, поэтому ловим на погружении.
root.addEventListener(
  'toggle',
  (event) => {
    const details = event.target as HTMLDetailsElement
    if (details.id === 'old') state.oldOpen = details.open
    if (details.id === 'ssh') state.sshOpen = details.open
  },
  true
)

orca.plugin.on('sessions.focus', () => void loadCurrent())
window.addEventListener('scroll', updateJump, { passive: true })

orca.plugin.on('sessions.stale', () => {
  // Раньше nextReadAt воркер вернёт тот же снимок, поэтому спрашиваем не раньше.
  const earliest = Math.max(Date.now() + STALE_DELAY, state.snapshot?.nextReadAt ?? 0)
  nextPollAt = Math.min(nextPollAt, earliest)
})

draw()
void restoreFilter().then(() => {
  draw()
  void loadCurrent()
  return load()
})
setInterval(() => {
  if (document.visibilityState === 'hidden') return
  refreshTimers()
  updateJump()
  void loadCurrent()
  if (Date.now() >= nextPollAt) void load()
}, 1000)
