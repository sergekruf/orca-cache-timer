// Разметка поиска. Чистые функции: их проверяют тесты без браузера. Названия и переписка — чужой
// текст, поэтому всё выводится экранированным, а разметкой становятся только отметки совпадений.
import { brand } from './format'
import { BRAND_NAMES, LOGOS } from './logos'
import type { SearchAnswer, SearchHit } from './protocol'
import { escape, HERE_TITLES, plural, type Hint } from './view'

/** С какого числа букв искать: одна буква есть почти в каждом чате. */
export const MIN_QUERY = 2
/** Сколько строк показывать сразу и добавлять кнопкой. */
export const PAGE = 50

export type SearchState = {
  query: string
  busy: boolean
  answer: SearchAnswer | null
  /** Запрос, на который пришёл ответ. */
  answered: string
  hints: Record<string, Hint>
}

/** Кусок переписки: `[[слово]]` — подсветка, всё остальное — текст. */
export function snippetHtml(snippet: string): string {
  return snippet
    .split(/\[\[([\s\S]+?)\]\]/)
    .map((part, i) => (i % 2 === 1 ? `<mark>${escape(part)}</mark>` : escape(part)))
    .join('')
}

/** Название, где подсвечено начало слов, совпавшее с одной из форм запроса. */
export function titleHtml(title: string, forms: string[]): string {
  const longest = [...forms].sort((a, b) => b.length - a.length)
  return title
    .split(/([\p{L}\p{N}]+)/u)
    .map((part, i) => {
      if (i % 2 === 0) return escape(part)
      const form = longest.find((item) => part.toLowerCase().startsWith(item))
      return form ? `<mark>${escape(part.slice(0, form.length))}</mark>${escape(part.slice(form.length))}` : escape(part)
    })
    .join('')
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

/** «14:05» сегодня, «3 дек» в этом году, «3 дек 2025» раньше. */
export function dateLabel(at: number | null, now: number): string {
  if (at === null) return ''
  const date = new Date(at)
  const today = new Date(now)
  if (date.toDateString() === today.toDateString())
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`
  return date.getFullYear() === today.getFullYear() ? day : `${day} ${date.getFullYear()}`
}

/** Как вернуться в закрытый чат. Сам плагин этого не умеет: нужен доступ «запускать агентов». */
export function closedHint(hit: SearchHit): string {
  const where = 'Чат закрыт, из панели его не открыть. Найдите его по названию во вкладке Agents в Orca и продолжите оттуда'
  return hit.resume ? `${where} или выполните в терминале:` : `${where}.`
}

/**
 * Что сказать, когда чат на экране. Прокрутить чат к найденному месту Orca плагину не даёт, а её поиск
 * в чате срабатывает, только когда курсор в самом чате: после клика он в панели. Слово — в том виде,
 * в каком оно стоит в переписке.
 */
export function shownHint(hit: SearchHit, already: boolean, findKey: string): string {
  const word = /\[\[([\s\S]+?)\]\]/.exec(hit.snippets[0] ?? '')?.[1]
  return (
    (already ? 'Этот чат уже открыт. ' : 'Чат открыт. ') +
    (word ? `Чтобы найти место, щёлкните в чат, нажмите ${findKey} и введите «${word}».` : 'Совпало только его название.')
  )
}

function hitHtml(hit: SearchHit, now: number, forms: string[], hint: Hint | undefined, here: boolean): string {
  const kind = brand({ agent: hit.agent, model: null })
  // Чат на экране открыт, даже если его открыли уже после поиска.
  const closed = hit.open === 'closed' && !here
  const action = here ? HERE_TITLES.exact : closed ? 'Чат закрыт. Нажмите, чтобы узнать, как вернуться' : hit.bot ? `Открыть чат бота «${hit.bot}»` : 'Открыть чат'
  const place = hit.bot ? `бот «${hit.bot}»` : (hit.project ?? 'проект неизвестен')
  return (
    `<div class="found"><button class="session hit${here ? ' here-exact' : ''}" data-hit="${escape(hit.id)}"${here ? ' aria-current="true"' : ''} title="${escape(action)}">` +
    `<span class="top"><span class="brand" title="${escape(BRAND_NAMES[kind])}">${LOGOS[kind]}</span>` +
    `<span class="title" title="${escape(hit.title)}">${titleHtml(hit.title, forms)}</span>` +
    `<span class="date">${escape(dateLabel(hit.at, now))}</span></span>` +
    `<span class="meta"><span class="place">${escape(place)}</span>` +
    (here ? `<span> · </span><span class="here-now">открыт сейчас</span>` : '') +
    (closed ? `<span> · </span><span class="closed">закрыт</span>` : '') +
    (hit.copies > 0
      ? `<span class="facts" title="Ветки и перенесённые копии с той же перепиской"> · ещё ${hit.copies} ${plural(hit.copies, 'копия', 'копии', 'копий')}</span>`
      : '') +
    `</span>` +
    (hit.snippets.length > 0
      ? hit.snippets.map((snippet) => `<span class="snippet">${snippetHtml(snippet)}</span>`).join('')
      : `<span class="snippet none">совпало название</span>`) +
    `</button>` +
    (hint
      ? `<div class="note${hint.busy ? ' busy' : ''}" role="status">${escape(hint.text)}` +
        (closed && hit.resume ? `<code>${escape(hit.resume)}</code>` : '') +
        `</div>`
      : '') +
    `</div>`
  )
}

const block = (title: string, how: string): string =>
  `<div class="empty" role="status"><strong>${escape(title)}</strong><span>${escape(how)}</span></div>`

/** Что вместо списка или над ним: состояние поиска понятными словами. */
function notices(answer: SearchAnswer): string[] {
  const list: string[] = []
  if (answer.state === 'disabled')
    list.push('Поиск по тексту выключен в Orca, поэтому искал только по названиям. Включить: настройки Orca, раздел Agent Session Search, «Search inside sessions».')
  if (answer.state === 'not-ready') list.push('Индекс Orca ещё не готов, поэтому искал только по названиям. Повторите через минуту.')
  if (answer.state === 'failed') list.push(`Orca не ответила на поиск: ${answer.reason ?? 'причина неизвестна'}. Нажмите Enter, чтобы повторить.`)
  if (answer.building !== null && answer.state === 'ok')
    list.push(`Orca ещё строит индекс, осталось файлов: ${answer.building}. Найдено может быть не всё.`)
  if (answer.broken) list.push('Индекс Orca обновлялся во время поиска, найдено может быть не всё. Нажмите Enter, чтобы повторить.')
  if (answer.repaired.length > 0) list.push(`Точного совпадения нет. Показано похожее: ${answer.repaired.join(', ')}.`)
  return list
}

/**
 * `filter` — включённые фильтры списка словами: на поиск они не действуют, и это сказано.
 * `current` — id чата, который сейчас на экране.
 */
export function resultsHtml(state: SearchState, now: number, filter: string | null = null, current: string | null = null): string {
  const note = filter ? `<p class="count">Поиск идёт по всем чатам, фильтр «${escape(filter)}» на него не действует.</p>` : ''
  return note + bodyHtml(state, now, current)
}

function bodyHtml(state: SearchState, now: number, current: string | null): string {
  const { answer, busy } = state
  if (state.query.trim().length < MIN_QUERY) return block('Введите хотя бы две буквы', 'Ищу по названиям и тексту всех чатов, и закрытых.')
  // Пока идёт новый поиск, прежние строки остаются на экране приглушёнными: список не мигает.
  if (!answer) return busy ? `<p class="hint" role="status">Ищу…</p>` : ''
  const parts = notices(answer).map((text) => `<p class="callout warning" role="status">${escape(text)}</p>`)
  if (answer.hits.length === 0) {
    if (busy) parts.push(`<p class="hint" role="status">Ищу…</p>`)
    else if (answer.state === 'empty') parts.push(block('Нечего искать', 'Нужна хотя бы одна буква или цифра.'))
    else if (answer.state !== 'failed')
      parts.push(block('Ничего не найдено', 'Попробуйте одно слово вместо нескольких или другое написание.'))
    return parts.join('')
  }
  const { total, partial } = answer
  const count = `${partial ? 'Больше ' : ''}${total} ${plural(partial ? 5 : total, 'чат', 'чата', 'чатов')}`
  parts.push(
    `<p class="count" role="status">${busy ? 'Ищу…' : `${count}${partial ? ': слово частое, добавьте ещё одно' : ''}`}</p>`,
    `<div class="list${busy ? ' stale' : ''}">${answer.hits.map((hit) => hitHtml(hit, now, answer.forms, state.hints[hit.id], hit.id === current)).join('')}</div>`
  )
  if (total > answer.hits.length) {
    const more = Math.min(PAGE, total - answer.hits.length)
    parts.push(`<button id="more" class="ssh-btn"${busy ? ' disabled' : ''}>Показать ещё ${more}</button>`)
  }
  return parts.join('')
}

export const SEARCH_BAR =
  `<div class="searchbar"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>` +
  `<input id="search" type="text" maxlength="200" spellcheck="false" autocapitalize="off" autocomplete="off"` +
  ` placeholder="Поиск по всем чатам" aria-label="Поиск по названиям и тексту всех чатов">` +
  `<button id="search-clear" title="Очистить (Esc)" aria-label="Очистить" hidden>×</button></div>`

export const SEARCH_STYLE = `
.searchbar { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; margin: -10px -10px 8px; padding: 10px 10px 6px;
  background: var(--orca-background); }
.searchbar svg { position: absolute; left: 18px; width: 14px; height: 14px; fill: none; stroke: var(--orca-muted-foreground);
  stroke-width: 2; stroke-linecap: round; pointer-events: none; }
#search { flex: 1; min-width: 0; padding: 5px 26px 5px 28px; font: inherit; color: inherit; background: var(--orca-card);
  border: 1px solid var(--orca-border); border-radius: calc(var(--orca-radius, 8px) - 2px); }
#search::placeholder { color: var(--orca-muted-foreground); }
#search:focus { outline: 2px solid var(--orca-ring); outline-offset: -1px; }
#search-clear { position: absolute; right: 14px; width: 20px; height: 20px; padding: 0; font: inherit; font-size: 15px; line-height: 1;
  color: var(--orca-muted-foreground); background: none; border: 0; border-radius: 4px; cursor: pointer; }
#search-clear:hover { color: var(--orca-foreground); background: var(--orca-accent); }
[hidden] { display: none !important; }
.count { margin: 0 2px 8px; font-size: 11px; color: var(--orca-muted-foreground); }
.list.stale { opacity: .55; }
.hit .title { font-weight: 600; }
.date { flex: none; margin-left: auto; padding-left: 6px; font-size: 11px; color: var(--orca-muted-foreground); }
.here-now { flex: none; color: var(--orca-foreground); }
.closed { flex: none; color: var(--warn); }
.snippet { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; margin-top: 3px;
  font-size: 12px; overflow-wrap: anywhere; }
.snippet.none { color: var(--orca-muted-foreground); }
mark { padding: 0 1px; color: inherit; border-radius: 2px; background: color-mix(in srgb, var(--warn) 32%, transparent); }
.found > .note { margin: 4px 2px 2px; color: var(--orca-foreground); }
.found > .note.busy { color: var(--orca-muted-foreground); }
.found code { display: block; margin-top: 4px; padding: 5px 7px; font-size: 11px; overflow-wrap: anywhere; user-select: all;
  background: var(--orca-card); border: 1px solid var(--orca-border); border-radius: 5px; }
#more { display: block; margin: 8px auto 0; }
`
