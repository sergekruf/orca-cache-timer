// Панель «Кэш сессий» (HTML-панель: нужны inline SVG логотипов и своя раскладка строки).
// Таймер тикает здесь раз в секунду, а логи читает воркер: его панель спрашивает не чаще
// раза в 12 секунд.
import './protocol'
import type { SessionRow, SessionsSnapshot } from './protocol'
import { panelHtml, split, STYLE, tick, warmCount, type PanelState } from './view'

const POLL_INTERVAL = 12_000
/** После смены статуса агента ждём, пока он допишет лог. */
const STALE_DELAY = 1500

const state: PanelState = { snapshot: null, failure: null, oldOpen: false }
let nextPollAt = 0
let loading = false
/** Состав свежих и старых строк на экране: пока он тот же, обновляются только цифры. */
let drawn = ''

const text = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const style = document.createElement('style')
style.textContent = STYLE
document.head.append(style)
const root = document.createElement('main')
document.body.append(root)

function layoutKey(now: number): string {
  const { fresh, old } = split(state.snapshot?.rows ?? [], now)
  return `${fresh.map((row) => row.id).join()}|${old.map((row) => row.id).join()}`
}

function draw(): void {
  const now = Date.now()
  drawn = layoutKey(now)
  root.innerHTML = panelHtml(state, now)
}

/** Раз в секунду: таймеры, цвета и полоски, без пересборки списка (не сбивает наведение и фокус). */
function refreshTimers(): void {
  const snapshot = state.snapshot
  if (!snapshot) return
  const now = Date.now()
  if (layoutKey(now) !== drawn) return draw()
  const byId = new Map<string, SessionRow>(snapshot.rows.map((row) => [row.id, row]))
  for (const item of Array.from(root.querySelectorAll<HTMLElement>('.session'))) {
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
  const pill = root.querySelector<HTMLElement>('#warm')
  if (pill) {
    const { warm, timed } = warmCount(snapshot.rows, now)
    pill.textContent = `тёплых ${warm} из ${timed}`
    pill.className = warm > 0 ? 'pill warm' : 'pill'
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

async function open(id: string): Promise<void> {
  const title = state.snapshot?.rows.find((row) => row.id === id)?.title ?? id
  try {
    const answer = await orca.plugin.request('sessions.open', { id })
    state.failure = answer.opened ? null : `Не удалось открыть «${title}»: ${answer.reason}`
  } catch (error) {
    state.failure = `Не удалось открыть «${title}»: ${text(error)}`
  }
  draw()
}

root.addEventListener('click', (event) => {
  const target = event.target as Element
  if (target.closest('#refresh')) return void load()
  const id = target.closest<HTMLElement>('.session:not(:disabled)')?.dataset.id
  if (id) void open(id)
})
// `toggle` не всплывает, поэтому ловим на погружении.
root.addEventListener(
  'toggle',
  (event) => {
    const details = event.target as HTMLDetailsElement
    if (details.id === 'old') state.oldOpen = details.open
  },
  true
)

orca.plugin.on('sessions.stale', () => {
  // Раньше nextReadAt воркер вернёт тот же снимок, поэтому спрашиваем не раньше.
  const earliest = Math.max(Date.now() + STALE_DELAY, state.snapshot?.nextReadAt ?? 0)
  nextPollAt = Math.min(nextPollAt, earliest)
})

draw()
void load()
setInterval(() => {
  if (document.visibilityState === 'hidden') return
  refreshTimers()
  if (Date.now() >= nextPollAt) void load()
}, 1000)
