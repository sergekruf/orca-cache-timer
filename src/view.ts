// Разметка панели. Чистые функции от снимка и времени: их проверяют тесты без браузера.
import { agentLabel, brand, BRANDS, cacheLine, headLine, remaining, type Brand, type CacheLine } from './format'
import { BRAND_NAMES, LOGOS } from './logos'
import type { CurrentChat, SessionRow, SessionsSnapshot, SshSettings } from './protocol'

const DAY = 24 * 60 * 60 * 1000

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
export const escape = (text: string): string => text.replace(/[&<>"]/g, (char) => ESCAPES[char])

/** Давно молчащие чаты не мешают живым: они свёрнуты внизу. */
export const isOld = (row: SessionRow, now: number): boolean =>
  row.lastAt !== null && now - row.lastAt > DAY && row.state !== 'working'

/** Доля оставшегося времени кэша для полоски под строкой, 0..1. */
export function fraction(row: SessionRow, now: number): number {
  const left = remaining(row, now)
  if (left === null || !row.ttlMs) return 0
  return Math.max(0, Math.min(1, left / row.ttlMs))
}

/** Что в строке меняется каждую секунду; панель обновляет это без перерисовки списка. */
export type Tick = CacheLine & { fraction: number }
export const tick = (row: SessionRow, now: number): Tick => ({
  ...cacheLine(row, now),
  fraction: fraction(row, now)
})

/**
 * Точка — статус агента, который Orca сообщает прямо сейчас, а не свежесть кэша: синяя, пока
 * агент отвечает, жёлтая, пока ждёт вас. Агент закончил ответ — точки нет, хотя таймер кэша
 * ещё идёт. Правило подписано в легенде под заголовком.
 */
const STATES: Record<string, { cls: string; text: string } | undefined> = {
  working: { cls: 'working', text: 'отвечает сейчас' },
  blocked: { cls: 'waiting', text: 'ждёт вас' },
  waiting: { cls: 'waiting', text: 'ждёт вас' }
}

/** Подсказки к значку «новое»: откуда отметка. */
const UNREAD_TITLES = {
  orca: 'Не прочитано: агент закончил, пока вы не смотрели, или пометка поставлена вручную. Отметка Orca — пространство жирное и в сайдбаре',
  panel: 'Помечено непрочитанным в этой панели: Orca не умеет помечать отдельный чат. Снимется, когда откроете чат отсюда или в нём будет новый ответ'
} as const

const unreadBadge = (title: string): string => `<span class="unread" title="${escape(title)}">новое</span>`

const MAIL_ICON =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11v8h-11z"/><path d="M2.5 4.5 8 9l5.5-4.5"/></svg>'

/** Кнопка пометки на карточке: «Пометить непрочитанным» или «Пометить прочитанным». */
function markHtml(unread: boolean, attrs: string): string {
  const label = unread ? 'Пометить прочитанным' : 'Пометить непрочитанным'
  return `<span class="mark${unread ? ' on' : ''}" role="button" ${attrs} title="${label}" aria-label="${label}">${MAIL_ICON}</span>`
}

/** Почему строку нельзя нажать; null — можно. */
function closedReason(row: SessionRow): string | null {
  if (row.bot) return null
  if (!row.workspaceId) return row.host ? `Сессия на сервере ${row.host}: откройте её в Orca вручную` : ''
  return null
}

/**
 * Где вы сейчас: `exact` — этот чат открыт в Orca; `space` — открыто его пространство, а какой
 * чат в нём — неизвестно; `top` — то же, но это самый свежий чат пространства.
 */
export type Here = 'exact' | 'top' | 'space'

export const HERE_TITLES: Record<Here, string> = {
  exact: 'Этот чат открыт в Orca сейчас',
  top: 'Открыто пространство этого чата; какая вкладка в нём — неизвестно, это самый свежий чат пространства',
  space: 'Открыто пространство этого чата; какая вкладка в нём — неизвестно'
}

/**
 * Какие строки подсветить. Чат активной вкладки — точно; если активная вкладка не чат из списка
 * (терминал, файл) или неизвестна — все чаты пространства в фокусе, самый свежий сильнее.
 * `rows` отсортированы: свежие сверху.
 */
export function hereMap(rows: SessionRow[], current: CurrentChat | null | undefined): Map<string, Here> {
  const map = new Map<string, Here>()
  if (!current) return map
  if (current.sessionId && rows.some((row) => row.id === current.sessionId)) {
    map.set(current.sessionId, 'exact')
    return map
  }
  if (!current.workspaceId) return map
  for (const row of rows) {
    if (row.workspaceId === current.workspaceId) map.set(row.id, map.size === 0 ? 'top' : 'space')
  }
  return map
}

/** Самая сильная подсветка среди строк (для свёрнутого бота и блока старых). */
export function strongest(rows: SessionRow[], here: Map<string, Here>): Here | null {
  let found: Here | null = null
  for (const row of rows) {
    const level = here.get(row.id)
    if (level === 'exact') return level
    if (level === 'top' || (level === 'space' && !found)) found = level
  }
  return found
}

const hereClass = (level: Here | null | undefined): string => (level ? ` here-${level}` : '')
const hereAttrs = (level: Here | null | undefined): string => (level === 'exact' ? ' aria-current="true"' : '')

export type CardOptions = {
  /** Карточка в списке чатов бота: заголовок — название чата, имя бота уже на карточке выше. */
  inGroup?: boolean
  /** Подсказка на карточке: открывается или почему не открылась. */
  hint?: Hint | null
  /** Открыт ли этот чат в Orca сейчас. */
  here?: Here | null
}

/** Подсказка на карточке: busy — идёт открытие, иначе — почему не открылось. */
export type Hint = { text: string; busy?: boolean }

export function sessionHtml(row: SessionRow, now: number, options: CardOptions = {}): string {
  const line = tick(row, now)
  const kind = brand(row)
  const state = row.state ? STATES[row.state] : undefined
  const named = options.inGroup ? { head: row.title, chat: null, space: null } : headLine(row)
  const { head, chat } = named
  // У проекта на сервере пространство обычно зовётся так же, как проект: второй раз не пишем.
  const space = named.space === head ? null : named.space
  // Адрес сервера не сжимается: иначе в узкой панели от него остаётся «сервер 1…».
  const server = row.host ? `сервер ${row.host}` : null
  const closed = closedReason(row)
  const model = row.model ?? 'модель неизвестна'
  const logoTitle = `${BRAND_NAMES[kind]} · агент ${agentLabel(row.agent)}`
  const hint = options.hint ?? null
  const unread = row.unread ?? null
  return (
    `<button class="session${options.inGroup ? ' sub' : ''}${unread ? ' is-unread' : ''}${hereClass(options.here)}" data-id="${escape(row.id)}"${closed === null ? '' : ' disabled'}${hereAttrs(options.here)}` +
    (closed
      ? ` title="${escape(closed)}"`
      : options.here
        ? ` title="${escape(HERE_TITLES[options.here])}"`
        : row.bot
          ? ` title="${escape(`Открыть чат «${row.title}» бота «${row.bot}»`)}"`
          : '') +
    `>` +
    `<span class="top">` +
    `<span class="brand" title="${escape(logoTitle)}">${LOGOS[kind]}</span>` +
    `<span class="title" title="${escape(head)}">${escape(head)}</span>` +
    (state
      ? `<span class="state ${state.cls}" title="${state.text}" role="img" aria-label="${state.text}"></span>`
      : '') +
    (unread ? unreadBadge(UNREAD_TITLES[unread]) : '') +
    markHtml(Boolean(unread), `data-mark="${escape(row.id)}"`) +
    `<span class="timer ${line.heat}">${escape(line.timer)}</span>` +
    `</span>` +
    (chat ? `<span class="chat" title="${escape(chat)}">${escape(chat)}</span>` : '') +
    `<span class="meta">` +
    (row.bot && !options.inGroup ? `<span class="where">чат бота</span><span> · </span>` : '') +
    (space ? `<span class="place" title="${escape(space)}">${escape(space)}</span><span> · </span>` : '') +
    (server ? `<span class="server">${escape(server)}</span><span> · </span>` : '') +
    `<span class="facts">${escape(model)} · <span class="detail">${escape(line.detail)}</span></span>` +
    `</span>` +
    (hint ? `<span class="note${hint.busy ? ' busy' : ''}" role="status">${escape(hint.text)}</span>` : '') +
    `<span class="bar ${line.heat}" style="width:${(line.fraction * 100).toFixed(1)}%"></span>` +
    `</button>`
  )
}

/** Склонение: 1 чат, 2 чата, 5 чатов. */
export function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100
  const units = n % 10
  if (tens >= 11 && tens <= 14) return many
  if (units === 1) return one
  if (units >= 2 && units <= 4) return few
  return many
}

/** Что на карточке бота меняется каждую секунду. */
export type BotTick = Tick & { counts: string }

/**
 * Сводка по чатам бота: сколько тёплых и отвечают, таймер — ближайший к сбросу живой кэш,
 * а без живого кэша — самый свежий чат.
 */
export function botTick(rows: SessionRow[], now: number): BotTick {
  let nearest: SessionRow | null = null
  let nearestLeft = Infinity
  let warm = 0
  let working = 0
  for (const row of rows) {
    if (row.state === 'working') working++
    if (cacheLine(row, now).heat !== 'cold') warm++
    const left = remaining(row, now)
    if (left !== null && left > 0 && left < nearestLeft) {
      nearest = row
      nearestLeft = left
    }
  }
  const shown = nearest ?? rows[0]
  const line = tick(shown, now)
  const counts =
    `${rows.length} ${plural(rows.length, 'чат', 'чата', 'чатов')} · тёплых ${warm}` +
    (working > 0 ? ` · ${plural(working, 'отвечает', 'отвечают', 'отвечают')} ${working}` : '')
  return { ...line, counts }
}

export type BotGroup = { bot: string; rows: SessionRow[] }
export type ListItem = { row: SessionRow } | BotGroup

/** Чаты одного бота — одна карточка на месте его самого свежего чата. */
export function groupBots(rows: SessionRow[]): ListItem[] {
  const items: ListItem[] = []
  const groups = new Map<string, BotGroup>()
  for (const row of rows) {
    if (!row.bot) {
      items.push({ row })
      continue
    }
    let group = groups.get(row.bot)
    if (!group) {
      group = { bot: row.bot, rows: [] }
      groups.set(row.bot, group)
      items.push(group)
    }
    group.rows.push(row)
  }
  return items
}

const BOT_ICON =
  '<svg class="logo" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M7.25 1.5a.75.75 0 0 1 1.5 0V3h2.5A2.75 2.75 0 0 1 14 5.75v5.5A2.75 2.75 0 0 1 11.25 14h-6.5A2.75 2.75 0 0 1 2 11.25v-5.5A2.75 2.75 0 0 1 4.75 3h2.5zM6 7a1 1 0 1 0 0 2 1 1 0 0 0 0-2m4 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2M6 10.5a.5.5 0 0 0 0 1h4a.5.5 0 0 0 0-1z"/></svg>'

export function botHtml(
  group: BotGroup,
  now: number,
  open: boolean,
  hints: Record<string, Hint> = {},
  here: Map<string, Here> = new Map()
): string {
  const line = botTick(group.rows, now)
  // Свёрнутый бот: подсвечена его карточка. Раскрытый — сам чат под ней.
  const level = open ? null : strongest(group.rows, here)
  const working = group.rows.some((row) => row.state === 'working')
  const unread = group.rows.filter((row) => row.unread).length
  const action = open ? 'Свернуть' : 'Показать'
  return (
    `<div class="group${open ? ' open' : ''}" data-bot="${escape(group.bot)}">` +
    `<button class="session botcard${unread ? ' is-unread' : ''}${hereClass(level)}" data-bot="${escape(group.bot)}" aria-expanded="${open}"` +
    hereAttrs(level) +
    ` title="${escape(`${action} чаты бота «${group.bot}»` + (level ? `. ${level === 'exact' ? 'Открыт сейчас один из его чатов' : 'Открыта папка бота'}` : ''))}">` +
    `<span class="top">` +
    `<span class="chev" aria-hidden="true"></span>` +
    `<span class="brand">${BOT_ICON}</span>` +
    `<span class="title" title="${escape(group.bot)}">${escape(group.bot)}</span>` +
    (working
      ? `<span class="state working" title="отвечает сейчас" role="img" aria-label="отвечает сейчас"></span>`
      : '') +
    (unread
      ? unreadBadge(`Не прочитано чатов: ${unread}. Раскройте бота, чтобы увидеть какие`)
      : '') +
    // Пометка на карточке бота: прочитать все его непрочитанные чаты или пометить самый свежий.
    markHtml(unread > 0, `data-mark-bot="${escape(group.bot)}"`) +
    `<span class="timer ${line.heat}">${escape(line.timer)}</span>` +
    `</span>` +
    `<span class="meta"><span class="counts">${escape(line.counts)}</span></span>` +
    `<span class="bar ${line.heat}" style="width:${(line.fraction * 100).toFixed(1)}%"></span>` +
    `</button>` +
    (open
      ? `<div class="list chats">${group.rows
          .map((row) => sessionHtml(row, now, { inGroup: true, hint: hints[row.id], here: here.get(row.id) }))
          .join('')}</div>`
      : '') +
    `</div>`
  )
}

export type PanelState = {
  snapshot: SessionsSnapshot | null
  failure: string | null
  /** Раскрыт ли блок «Без ответа больше суток». */
  oldOpen: boolean
  /** Показывать только тёплые и отвечающие сейчас сессии. */
  warmOnly?: boolean
  /** Показывать только сессии этой нейросети; null — все. */
  brand?: Brand | null
  /** Показывать только непрочитанные. */
  unreadOnly?: boolean
  /** Боты, чьи чаты раскрыты под карточкой. */
  openBots?: string[]
  /** Подсказки на карточках по id сессии: «открываю…» или почему не открылась. */
  hints?: Record<string, Hint>
  /** Чат, открытый сейчас в Orca. */
  current?: CurrentChat | null
  /** Блок «Серверы по SSH»: раскрыт ли, что набрано в поле и почему правка не прошла. */
  sshOpen?: boolean
  sshDraft?: string
  sshError?: string | null
}

/** Настройка опроса по SSH: видно, включён ли он, какие серверы вписаны; здесь же выключается. */
export function sshHtml(ssh: SshSettings, state: Pick<PanelState, 'sshOpen' | 'sshDraft' | 'sshError'>): string {
  const n = ssh.hosts.length
  const status = ssh.enabled ? `опрос включён · ${n} ${plural(n, 'сервер', 'сервера', 'серверов')}` : 'выключено'
  const hosts = ssh.hosts.map(
    (host) =>
      `<li><span class="ssh-name" title="${escape(host)}">${escape(host)}</span>` +
      `<button class="ssh-btn" data-ssh-remove="${escape(host)}" aria-label="${escape(`Удалить ${host}`)}">Удалить</button></li>`
  )
  return (
    `<details id="ssh"${state.sshOpen ? ' open' : ''}>` +
    `<summary>Серверы по SSH: <span class="ssh-status${ssh.enabled ? ' on' : ''}">${status}</span></summary>` +
    `<div class="ssh-body">` +
    `<p>Для сессий на вашем сервере Orca. Если включить, плагин не чаще раза в 30 секунд, пока открыта панель, ` +
    `заходит по SSH на вписанные серверы и запускает там скрипт python3. Скрипт только читает базу сессий Orca и логи агентов.</p>` +
    (n > 0 ? `<ul>${hosts.join('')}</ul>` : '') +
    `<div class="ssh-add"><input id="ssh-host" type="text" maxlength="330" spellcheck="false" autocapitalize="off" autocomplete="off"` +
    ` placeholder="user@example.com" aria-label="Адрес сервера" value="${escape(state.sshDraft ?? '')}">` +
    `<button class="ssh-btn" id="ssh-add">Добавить</button></div>` +
    (state.sshError ? `<p class="ssh-error" role="alert">${escape(state.sshError)}</p>` : '') +
    `<button class="ssh-btn${ssh.enabled || n === 0 ? '' : ' main'}" id="ssh-toggle"${n === 0 ? ' disabled title="Сначала добавьте сервер"' : ''}>` +
    `${ssh.enabled ? 'Выключить опрос' : 'Включить опрос'}</button>` +
    `</div></details>`
  )
}

/** Что оставляет фильтр «тёплые»: кэш жив (и дисковый у DeepSeek) или агент отвечает прямо сейчас. */
export const isHot = (row: SessionRow, now: number): boolean =>
  row.state === 'working' || cacheLine(row, now).heat !== 'cold'

/** Строки на экране после фильтров, разложенные на свежие и старые. */
export function visible(state: PanelState, now: number): { fresh: SessionRow[]; old: SessionRow[] } {
  const rows = (state.snapshot?.rows ?? []).filter(
    (row) =>
      (!state.warmOnly || isHot(row, now)) &&
      (!state.brand || brand(row) === state.brand) &&
      (!state.unreadOnly || Boolean(row.unread))
  )
  const { fresh, old } = split(rows, now)
  // Сутки без ответа — кэш не жив, даже «дисковый» у DeepSeek: под фильтром «тёплые» блок не нужен.
  return { fresh, old: state.warmOnly ? [] : old }
}

const callout = (cls: string, text: string): string =>
  `<p class="callout ${cls}" role="alert">${escape(text)}</p>`

/** Какие строки попали в свежие и в старые: когда меняется, список перерисовывается целиком. */
export function split(rows: SessionRow[], now: number): { fresh: SessionRow[]; old: SessionRow[] } {
  return { fresh: rows.filter((row) => !isOld(row, now)), old: rows.filter((row) => isOld(row, now)) }
}

export function warmCount(rows: SessionRow[], now: number): { warm: number; timed: number } {
  const timed = split(rows, now).fresh.filter((row) => remaining(row, now) !== null)
  return { warm: timed.filter((row) => (remaining(row, now) ?? 0) > 0).length, timed: timed.length }
}

export type BrandChip = {
  brand: Brand
  /** Отвечают прямо сейчас (статус working). */
  working: number
  /** Кэш жив: таймер не истёк, у DeepSeek — дисковый кэш. */
  warm: number
  /** Сессий этой нейросети в списке (без молчащих больше суток). */
  total: number
  /** Среднее число одновременно отвечающих за час; null — замеров ещё нет. */
  avg: number | null
}

/** Нагрузку меньше минуты наблюдения не показываем: это шум одного замера. */
const MIN_OBSERVED = 60_000

/** Чипы нейросетей: по одному на каждую, что есть в свежих сессиях или работала за час. */
export function brandChips(snapshot: SessionsSnapshot, now: number, keep: Brand | null = null): BrandChip[] {
  const { fresh } = split(snapshot.rows, now)
  const load = snapshot.load && snapshot.load.observedMs >= MIN_OBSERVED ? snapshot.load : null
  const chips = new Map<Brand, BrandChip>()
  const chip = (kind: Brand): BrandChip => {
    let found = chips.get(kind)
    if (!found) {
      found = { brand: kind, working: 0, warm: 0, total: 0, avg: load ? (load.avg[kind] ?? 0) : null }
      chips.set(kind, found)
    }
    return found
  }
  for (const row of fresh) {
    const item = chip(brand(row))
    item.total++
    if (row.state === 'working') item.working++
    if (cacheLine(row, now).heat !== 'cold') item.warm++
  }
  for (const [kind, avg] of Object.entries(load?.avg ?? {}) as [Brand, number][]) {
    if (avg > 0) chip(kind)
  }
  // Выбранная в фильтре нейросеть не пропадает, даже если её сессий не осталось: иначе фильтр не снять.
  if (keep) chip(keep)
  return [...chips.values()].sort(
    (a, b) =>
      b.working - a.working ||
      (b.avg ?? 0) - (a.avg ?? 0) ||
      BRANDS.indexOf(a.brand) - BRANDS.indexOf(b.brand)
  )
}

const decimal = (value: number): string => value.toFixed(1).replace('.', ',')
const minutes = (ms: number): string => `${Math.round(ms / 60_000)} мин`

function chipTitle(item: BrandChip, load: SessionsSnapshot['load']): string {
  const name = BRAND_NAMES[item.brand]
  const lines = [
    `${name}`,
    `● отвечают сейчас: ${item.working}`,
    `○ кэш жив: ${item.warm} из ${item.total}`
  ]
  if (item.avg === null || !load) {
    lines.push('⌀ средняя нагрузка: замеров меньше минуты, считаю')
  } else {
    const partial = load.observedMs < load.windowMs - MIN_OBSERVED
    lines.push(
      `⌀ средняя нагрузка: ${decimal(item.avg)} — столько сессий ${name} в среднем отвечали ` +
        `одновременно за последние ${minutes(load.windowMs)}` +
        (partial ? ` (видно ${minutes(load.observedMs)}: панель была закрыта или Orca перезапускалась)` : '') +
        `. Считается по статусам агентов из Orca при каждом чтении логов, примерно раз в 12 с`
    )
  }
  return lines.join('\n')
}

/** Галочка выбранного фильтра: выбор виден не только цветом. Одна на все фильтры панели. */
const CHECK = '<svg class="check" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8.5 3.2 3.2L13 5"/></svg>'

export function chipHtml(item: BrandChip, load: SessionsSnapshot['load'], picked = false): string {
  const hint = picked ? 'Нажмите, чтобы показать все нейросети' : `Нажмите, чтобы оставить только ${BRAND_NAMES[item.brand]}`
  // Нейросеть без дела (0 / 0 / ⌀0,0) — только значок: цифры в ней ничего не говорят, а место в узкой панели съедают.
  const idle = item.working === 0 && item.warm === 0 && item.avg !== null && decimal(item.avg) === '0,0'
  const numbers = idle
    ? ''
    : `<span class="n run">${item.working > 0 ? '<span class="state working"></span>' : '<span class="dot"></span>'}${item.working}</span>` +
      `<span class="n warm"><span class="ring"></span>${item.warm}</span>` +
      // Пока замеров меньше минуты — тире, а не «…»: многоточие читается как обрезанная цифра.
      `<span class="n avg">⌀${item.avg === null ? '–' : decimal(item.avg)}</span>`
  return (
    `<button class="chip${picked ? ' picked' : ''}${idle ? ' idle' : ''}" data-brand="${item.brand}"` +
    ` aria-pressed="${picked}" title="${escape(`${chipTitle(item, load)}\n\n${hint}`)}">` +
    (picked ? CHECK : '') +
    LOGOS[item.brand] +
    numbers +
    `</button>`
  )
}

export function brandsHtml(snapshot: SessionsSnapshot, now: number, picked: Brand | null = null): string {
  return brandChips(snapshot, now, picked)
    .map((item) => chipHtml(item, snapshot.load, item.brand === picked))
    .join('')
}

/** Счётчик тёплых в шапке — он же переключатель фильтра «только тёплые». */
export function pillHtml(warm: number, timed: number, on: boolean): string {
  const title = on
    ? 'Показаны только тёплые и отвечающие сейчас сессии. Нажмите, чтобы показать все'
    : 'Нажмите, чтобы оставить только тёплые (кэш жив) и отвечающие сейчас сессии'
  return (
    `<button class="pill${warm > 0 ? ' warm' : ''}${on ? ' on' : ''}" id="warm" aria-pressed="${on}" title="${title}">` +
    `${on ? CHECK : ''}` +
    `тёплых ${warm} из ${timed}</button>`
  )
}

/** Сколько непрочитанных — сессий, а не карточек: чаты бота считаются по одному. */
export const unreadCount = (rows: SessionRow[]): number => rows.filter((row) => row.unread).length

/** Счётчик непрочитанных в шапке — он же переключатель фильтра «только непрочитанные». */
export function unreadPillHtml(count: number, on: boolean): string {
  const title = on
    ? 'Показаны только непрочитанные чаты. Нажмите, чтобы показать все'
    : 'Нажмите, чтобы оставить только непрочитанные: чаты, которые закончили работу, пока вы не смотрели, и помеченные вручную'
  return (
    `<button class="pill${count > 0 ? ' has-unread' : ''}${on ? ' on' : ''}" id="unread" aria-pressed="${on}" title="${title}">` +
    `${on ? CHECK : ''}` +
    `непрочитанных ${count}</button>`
  )
}

/** Какие фильтры включены, словами: «Claude + тёплые»; null — фильтров нет. */
export function filterLabel(state: Pick<PanelState, 'brand' | 'warmOnly' | 'unreadOnly'>): string | null {
  const parts = [
    state.brand ? BRAND_NAMES[state.brand] : null,
    state.warmOnly ? 'тёплые' : null,
    state.unreadOnly ? 'непрочитанные' : null
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' + ') : null
}

/** Строка под фильтрами, пока показана часть списка: что выбрано, сколько видно и как снять. */
function filterBar(state: PanelState, shown: number, total: number): string {
  const label = filterLabel(state)
  if (!label) return ''
  return (
    `<p class="filterbar"><span><strong>Только ${escape(label)}</strong> · ${shown} из ${total}</span>` +
    `<button id="reset-filters" class="ssh-btn" title="Показать все сессии">Сбросить</button></p>`
  )
}

/** Заголовок пустого списка под фильтрами. */
function emptyFiltered(state: PanelState): string {
  if (state.unreadOnly) return 'Непрочитанных нет'
  return state.warmOnly ? 'Тёплых сессий нет' : 'Сессий этой нейросети нет'
}

export function panelHtml(state: PanelState, now: number): string {
  const { snapshot, failure } = state
  const rows = snapshot?.rows ?? []
  const { fresh, old } = visible(state, now)
  const { warm, timed } = warmCount(rows, now)
  const filtered = Boolean(state.warmOnly || state.brand || state.unreadOnly)
  const parts: string[] = []
  parts.push(
    `<header><h1>Кэш сессий</h1>` +
      (snapshot ? pillHtml(warm, timed, state.warmOnly ?? false) : '') +
      (snapshot ? unreadPillHtml(unreadCount(rows), state.unreadOnly ?? false) : '') +
      `<button id="refresh" title="Перечитать логи (не чаще раза в 10 секунд)" aria-label="Обновить">` +
      `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8m0-4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16m0 4v-4h-4"/></svg>` +
      `</button></header>`
  )
  if (snapshot && rows.length > 0) {
    parts.push(`<div class="brands" id="brands">${brandsHtml(snapshot, now, state.brand ?? null)}</div>`)
  }
  if (snapshot) parts.push(filterBar(state, fresh.length + old.length, rows.length))
  if (rows.length > 0) {
    parts.push(
      `<p class="legend"><span class="state working"></span>отвечает сейчас` +
        `<span class="state waiting"></span>ждёт вас<span class="unread">новое</span>не прочитано` +
        `<span class="here-item" title="${escape(HERE_TITLES.exact)}. Пунктир — открыто пространство чата, а вкладка неизвестна"><span class="here-key"></span>открыт сейчас</span>` +
        `<span class="sep">·</span>таймер — остаток кэша</p>`
    )
  }
  if (snapshot?.ssh) parts.push(sshHtml(snapshot.ssh, state))
  if (failure) parts.push(callout('danger', failure))
  for (const warning of snapshot?.warnings ?? []) parts.push(callout('warning', warning))
  if (!snapshot && !failure) parts.push(`<p class="hint">Читаю логи сессий…</p>`)
  if (snapshot && rows.length === 0) {
    parts.push(
      `<div class="empty"><strong>Нет открытых сессий</strong>` +
        `<span>Откройте чат с агентом в Orca — он появится здесь.</span></div>`
    )
  }
  if (snapshot && rows.length > 0 && filtered && fresh.length === 0 && old.length === 0) {
    parts.push(
      `<div class="empty"><strong>${emptyFiltered(state)}</strong>` + `<span>Нажмите «Сбросить», чтобы увидеть все.</span></div>`
    )
  }
  const hints = state.hints ?? {}
  const here = hereMap(rows, state.current)
  const card = (row: SessionRow): string => sessionHtml(row, now, { hint: hints[row.id], here: here.get(row.id) })
  if (fresh.length > 0) {
    const openBots = new Set(state.openBots ?? [])
    const items = groupBots(fresh).map((item) =>
      'bot' in item ? botHtml(item, now, openBots.has(item.bot), hints, here) : card(item.row)
    )
    parts.push(`<div class="list">${items.join('')}</div>`)
  }
  if (here.size > 0) {
    // Панель сама к открытому чату не прокручивает: показывает кнопку, когда он вне видимой области.
    parts.push(`<button id="jump" hidden title="Прокрутить к чату, открытому сейчас">к текущему</button>`)
  }
  if (old.length > 0) {
    parts.push(
      `<details id="old"${state.oldOpen ? ' open' : ''}>` +
        `<summary${state.oldOpen ? '' : hereClass(strongest(old, here))}>Без ответа больше суток · ${old.length}</summary>` +
        `<div class="list">${old.map(card).join('')}</div></details>`
    )
  }
  return parts.join('')
}

export const STYLE = `
:root { --ok: #1a7f37; --warn: #9a6700; --run: #2f6feb; --danger: #cf222e; --unread: #8250df;
  --run-picked: #79b8ff; --ok-picked: #56d364; }
html.dark { --ok: #3fb950; --warn: #d29922; --run: #58a6ff; --danger: #f85149; --unread: #a371f7;
  --run-picked: #0757c2; --ok-picked: #116329; }
* { box-sizing: border-box; }
body { margin: 0; padding: 10px; font: 13px/1.35 var(--orca-font-sans, system-ui, sans-serif);
  color: var(--orca-foreground); background: var(--orca-background); }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 2px 2px 10px; }
h1 { flex: 1; margin: 0; font-size: 14px; font-weight: 600; white-space: nowrap; }
.pill { font-size: 11px; padding: 2px 8px; border: 1px solid var(--orca-border); border-radius: 999px;
  color: var(--orca-muted-foreground); white-space: nowrap; }
.pill.warm { color: var(--ok); }
button.pill { display: inline-flex; align-items: center; gap: 4px; font-family: inherit; line-height: inherit;
  background: none; cursor: pointer; }
button.pill:hover { background: var(--orca-accent); }
.pill.has-unread { color: var(--unread); border-color: color-mix(in srgb, var(--unread) 50%, var(--orca-border)); }
/* Включённый фильтр — один вид на всю панель: заливка цветом текста и галочка. Остальные приглушены. */
button.pill.on, button.chip.picked { color: var(--orca-background); background: var(--orca-foreground);
  border-color: var(--orca-foreground); font-weight: 600; }
button.pill.on:hover, button.chip.picked:hover { background: color-mix(in srgb, var(--orca-foreground) 85%, var(--orca-background)); }
.check { flex: none; width: 10px; height: 10px; fill: none; stroke: currentColor; stroke-width: 2.4;
  stroke-linecap: round; stroke-linejoin: round; }
main:has([aria-pressed="true"]) :is(.pill, .chip)[aria-pressed="false"]:not(:hover, :focus-visible) { opacity: .6; }
.filterbar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0 2px 10px; font-size: 12px; }
.filterbar .ssh-btn { padding: 1px 8px; font-size: 11px; }
.unread { flex: none; padding: 0 5px; font-size: 10px; font-weight: 700; line-height: 15px; letter-spacing: .02em;
  color: #fff; background: var(--unread); border-radius: 999px; }
/* Открыт сейчас: рамка цвета текста — не синяя («отвечает»), не жёлтая («ждёт»), не фиолетовая («новое»). */
.session.here-exact { border-color: var(--orca-foreground); box-shadow: inset 0 0 0 1px var(--orca-foreground);
  background: color-mix(in srgb, var(--orca-foreground) 7%, var(--orca-card)); }
.session.here-top { border-color: var(--orca-foreground); border-style: dashed;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--orca-foreground) 35%, transparent); }
.session.here-space { border-color: color-mix(in srgb, var(--orca-foreground) 55%, transparent); border-style: dashed; }
summary.here-exact, summary.here-top, summary.here-space { color: var(--orca-foreground);
  box-shadow: inset 0 0 0 1px var(--orca-foreground); }
.here-item { display: inline-flex; align-items: center; gap: 4px; margin-left: 6px; white-space: nowrap; }
.here-key { flex: none; width: 12px; height: 9px; border-radius: 2px;
  box-shadow: inset 0 0 0 2px var(--orca-foreground); }
#jump { position: fixed; right: 12px; bottom: 12px; padding: 3px 10px; font: inherit; font-size: 11px;
  color: var(--orca-background); background: var(--orca-foreground); border: 0; border-radius: 999px;
  cursor: pointer; box-shadow: 0 2px 6px rgb(0 0 0 / .25); }
#jump[hidden] { display: none; }
#jump:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 1px; }
.session.is-unread { border-left: 3px solid var(--unread); padding-left: 8px; }
.session.is-unread .title { font-weight: 750; }
.session.sub.is-unread { padding-left: 7px; }
.mark { flex: none; display: grid; place-items: center; width: 18px; height: 18px; margin-left: auto;
  border-radius: 4px; color: var(--orca-muted-foreground); opacity: .35; }
.mark + .timer { margin-left: 0; }
.mark.on { opacity: 1; color: var(--unread); }
.mark svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linejoin: round; }
.mark.on svg { fill: color-mix(in srgb, var(--unread) 25%, transparent); }
.session:hover .mark, .session:focus-visible .mark { opacity: 1; }
.mark:hover { color: var(--orca-foreground); background: color-mix(in srgb, var(--orca-foreground) 10%, transparent); }
#refresh { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0;
  border-radius: 6px; background: none; color: var(--orca-muted-foreground); cursor: pointer; }
#refresh:hover { background: var(--orca-accent); color: var(--orca-foreground); }
#refresh svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 2;
  stroke-linecap: round; stroke-linejoin: round; }
.list { display: flex; flex-direction: column; gap: 6px; }
.session { position: relative; display: block; width: 100%; padding: 6px 10px 7px; overflow: hidden;
  text-align: left; font: inherit; color: inherit; cursor: pointer;
  background: var(--orca-card); border: 1px solid var(--orca-border);
  border-radius: calc(var(--orca-radius, 8px) - 2px); }
/* Наведение — только рамкой: заливка есть лишь у открытого сейчас чата, иначе их не различить. */
.session:where(:hover:not(:disabled)) { border-color: color-mix(in srgb, var(--orca-foreground) 30%, var(--orca-border)); }
.session:focus-visible, #refresh:focus-visible, summary:focus-visible {
  outline: 2px solid var(--orca-ring); outline-offset: 1px; }
/* Фокус с клавиатуры — пунктир снаружи, чтобы не путался с выбором (заливкой). */
.pill:focus-visible, .chip:focus-visible { outline: 2px dashed var(--orca-ring); outline-offset: 2px; }
.session:disabled { cursor: default; }
.top { display: flex; align-items: center; gap: 6px; }
.brand { display: flex; flex: none; }
.logo { width: 14px; height: 14px; }
.title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.chat { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
.state { flex: none; width: 7px; height: 7px; border-radius: 50%; }
.state.working { background: var(--run); animation: pulse 1.4s ease-in-out infinite; }
.state.waiting { background: var(--warn); }
@keyframes pulse { 50% { opacity: .3; } }
@media (prefers-reduced-motion: reduce) { .state.working { animation: none; } }
.timer { flex: none; margin-left: auto; padding-left: 6px; font-weight: 500; font-variant-numeric: tabular-nums; }
.timer.warm { color: var(--ok); }
.timer.low { color: var(--warn); }
.timer.cold { color: var(--orca-muted-foreground); font-weight: 400; }
.meta { display: flex; margin-top: 1px; font-size: 11px; color: var(--orca-muted-foreground); white-space: pre; }
.place { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.server, .facts, .where { flex: none; }
.brands { display: flex; flex-wrap: wrap; gap: 3px; margin: -4px 2px 8px; }
.chip { flex: none; display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px 1px 4px;
  font-size: 11px; white-space: nowrap; min-width: max-content;
  font-family: inherit; line-height: inherit; background: none;
  font-variant-numeric: tabular-nums; color: var(--orca-muted-foreground); cursor: pointer;
  border: 1px solid var(--orca-border); border-radius: 999px; }
.chip:hover { background: var(--orca-accent); }
.chip .logo { width: 12px; height: 12px; }
.chip.idle { padding: 1px 4px; }
.chip.idle.picked { padding-right: 6px; }
.chip .n { flex: none; display: inline-flex; align-items: center; gap: 2px; }
.chip .state, .chip .dot, .chip .ring { flex: none; width: 6px; height: 6px; border-radius: 50%; }
.chip .dot { background: var(--orca-border); }
.chip .ring { border: 1.5px solid var(--ok); }
.chip .n.run { font-weight: 600; }
/* «Отвечает» — только точка и её число. На залитом чипе фон обратный, поэтому и оттенки другие. */
.chip .n.run:has(.working) { color: var(--run); }
.chip.picked .n.run:has(.working) { color: var(--run-picked); }
.chip.picked .state.working { background: var(--run-picked); }
.chip.picked .ring { border-color: var(--ok-picked); }
.chip.picked .dot { background: color-mix(in srgb, var(--orca-background) 50%, transparent); }
.legend { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: -4px 2px 8px;
  font-size: 11px; color: var(--orca-muted-foreground); }
.legend .state { margin-left: 6px; }
.legend .state:first-child { margin-left: 0; }
.legend .sep { margin: 0 2px; }
.legend .unread { margin-left: 6px; }
.group { display: flex; flex-direction: column; gap: 4px; }
.chev { flex: none; width: 0; height: 0; border-left: 4px solid currentColor; border-top: 3.5px solid transparent;
  border-bottom: 3.5px solid transparent; color: var(--orca-muted-foreground); transition: transform .12s; }
.group.open .chev { transform: rotate(90deg); }
.botcard .brand { color: var(--orca-muted-foreground); }
.botcard .counts { overflow: hidden; text-overflow: ellipsis; }
.list.chats { gap: 4px; margin-left: 10px; padding-left: 8px; border-left: 2px solid var(--orca-border); }
.session.sub { padding: 5px 9px 6px; }
.note { display: block; margin-top: 2px; font-size: 11px; color: var(--danger); white-space: normal; }
.note.busy { color: var(--orca-muted-foreground); }
.bar { position: absolute; left: 0; bottom: 0; height: 2px; }
.bar.warm { background: var(--ok); }
.bar.low { background: var(--warn); }
.callout { margin: 0 0 8px; padding: 6px 10px; font-size: 12px; border-radius: 6px; border: 1px solid; }
.callout.danger { color: var(--danger); }
.callout.warning { color: var(--warn); }
.hint, .empty { color: var(--orca-muted-foreground); }
.empty { display: flex; flex-direction: column; gap: 4px; padding: 24px 8px; text-align: center; }
.empty strong { color: var(--orca-foreground); }
details { margin-top: 10px; }
summary { padding: 4px 2px; font-size: 12px; color: var(--orca-muted-foreground); cursor: pointer; border-radius: 4px; }
details[open] summary { margin-bottom: 6px; }
#ssh { margin: 0 0 8px; }
#ssh summary { font-size: 11px; padding: 2px; }
.ssh-status.on { color: var(--ok); font-weight: 600; }
.ssh-body { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 8px 10px; font-size: 12px;
  background: var(--orca-card); border: 1px solid var(--orca-border); border-radius: 6px; }
.ssh-body p { margin: 0; color: var(--orca-muted-foreground); }
.ssh-body .ssh-error { color: var(--danger); }
.ssh-body ul { width: 100%; margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.ssh-body li, .ssh-add { display: flex; align-items: center; gap: 6px; width: 100%; }
.ssh-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#ssh-host { flex: 1; min-width: 0; padding: 3px 7px; font: inherit; color: inherit; background: var(--orca-background);
  border: 1px solid var(--orca-border); border-radius: 5px; }
.ssh-btn { flex: none; padding: 3px 9px; font: inherit; color: inherit; background: none; cursor: pointer;
  border: 1px solid var(--orca-border); border-radius: 5px; }
.ssh-btn:hover:not(:disabled) { background: var(--orca-accent); }
.ssh-btn:disabled { opacity: .5; cursor: default; }
.ssh-btn.main { color: var(--orca-background); background: var(--orca-foreground); border-color: var(--orca-foreground); }
.ssh-btn.main:hover { background: color-mix(in srgb, var(--orca-foreground) 85%, var(--orca-background)); }
.ssh-btn:focus-visible, #ssh-host:focus-visible { outline: 2px solid var(--orca-ring); outline-offset: 1px; }
`
