// Разметка панели. Чистые функции от снимка и времени: их проверяют тесты без браузера.
import { agentLabel, brand, cacheLine, headLine, remaining, type CacheLine } from './format'
import { BRAND_NAMES, LOGOS } from './logos'
import type { SessionRow, SessionsSnapshot } from './protocol'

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

const STATES: Record<string, { cls: string; text: string } | undefined> = {
  working: { cls: 'working', text: 'работает' },
  blocked: { cls: 'waiting', text: 'ждёт вас' },
  waiting: { cls: 'waiting', text: 'ждёт вас' }
}

export function sessionHtml(row: SessionRow, now: number): string {
  const line = tick(row, now)
  const kind = brand(row)
  const state = row.state ? STATES[row.state] : undefined
  const { head, chat, space } = headLine(row)
  const model = row.model ?? 'модель неизвестна'
  const logoTitle = `${BRAND_NAMES[kind]} · агент ${agentLabel(row.agent)}`
  return (
    `<button class="session" data-id="${escape(row.id)}"${row.workspaceId ? '' : ' disabled'}>` +
    `<span class="top">` +
    `<span class="brand" title="${escape(logoTitle)}">${LOGOS[kind]}</span>` +
    `<span class="title" title="${escape(head)}">${escape(head)}</span>` +
    (state
      ? `<span class="state ${state.cls}" title="${state.text}" role="img" aria-label="${state.text}"></span>`
      : '') +
    `<span class="timer ${line.heat}">${escape(line.timer)}</span>` +
    `</span>` +
    (chat ? `<span class="chat" title="${escape(chat)}">${escape(chat)}</span>` : '') +
    `<span class="meta">` +
    (space ? `<span class="place" title="${escape(space)}">${escape(space)}</span><span> · </span>` : '') +
    `<span class="facts">${escape(model)} · <span class="detail">${escape(line.detail)}</span></span>` +
    `</span>` +
    `<span class="bar ${line.heat}" style="width:${(line.fraction * 100).toFixed(1)}%"></span>` +
    `</button>`
  )
}

export type PanelState = {
  snapshot: SessionsSnapshot | null
  failure: string | null
  /** Раскрыт ли блок «Без ответа больше суток». */
  oldOpen: boolean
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

export function panelHtml(state: PanelState, now: number): string {
  const { snapshot, failure } = state
  const rows = snapshot?.rows ?? []
  const { fresh, old } = split(rows, now)
  const { warm, timed } = warmCount(rows, now)
  const parts: string[] = []
  parts.push(
    `<header><h1>Кэш сессий</h1>` +
      (snapshot ? `<span class="pill${warm > 0 ? ' warm' : ''}" id="warm">тёплых ${warm} из ${timed}</span>` : '') +
      `<button id="refresh" title="Перечитать логи (не чаще раза в 10 секунд)" aria-label="Обновить">` +
      `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8m0-4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16m0 4v-4h-4"/></svg>` +
      `</button></header>`
  )
  if (failure) parts.push(callout('danger', failure))
  for (const warning of snapshot?.warnings ?? []) parts.push(callout('warning', warning))
  if (!snapshot && !failure) parts.push(`<p class="hint">Читаю логи сессий…</p>`)
  if (snapshot && rows.length === 0) {
    parts.push(
      `<div class="empty"><strong>Нет открытых сессий</strong>` +
        `<span>Откройте чат с агентом в Orca — он появится здесь.</span></div>`
    )
  }
  if (fresh.length > 0) {
    parts.push(`<div class="list">${fresh.map((row) => sessionHtml(row, now)).join('')}</div>`)
  }
  if (old.length > 0) {
    parts.push(
      `<details id="old"${state.oldOpen ? ' open' : ''}>` +
        `<summary>Без ответа больше суток · ${old.length}</summary>` +
        `<div class="list">${old.map((row) => sessionHtml(row, now)).join('')}</div></details>`
    )
  }
  return parts.join('')
}

export const STYLE = `
:root { --ok: #1a7f37; --warn: #9a6700; --run: #2f6feb; --danger: #cf222e; }
html.dark { --ok: #3fb950; --warn: #d29922; --run: #58a6ff; --danger: #f85149; }
* { box-sizing: border-box; }
body { margin: 0; padding: 10px; font: 13px/1.35 var(--orca-font-sans, system-ui, sans-serif);
  color: var(--orca-foreground); background: var(--orca-background); }
header { display: flex; align-items: center; gap: 8px; margin: 2px 2px 10px; }
h1 { flex: 1; margin: 0; font-size: 14px; font-weight: 600; }
.pill { font-size: 11px; padding: 2px 8px; border: 1px solid var(--orca-border); border-radius: 999px;
  color: var(--orca-muted-foreground); white-space: nowrap; }
.pill.warm { color: var(--ok); }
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
.session:hover:not(:disabled) { background: var(--orca-accent); }
.session:focus-visible, #refresh:focus-visible, summary:focus-visible {
  outline: 2px solid var(--orca-ring); outline-offset: 1px; }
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
.facts { flex: none; }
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
`
