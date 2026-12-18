// Поведение строки поиска: пауза перед запросом, порядок ответов, открытие найденного.
// Без DOM: панель передаёт сюда запросы и получает перерисовку, поэтому гонки проверяются тестами.
import type { SearchAnswer, SearchHit } from './protocol'
import { closedHint, MIN_QUERY, PAGE, shownHint, type SearchState } from './searchview'

/** Сколько ждать после последней буквы. */
export const DEBOUNCE = 350
/** Сколько висит подсказка у открытого чата: прочитать и успеть перейти в него. */
export const SHOWN_TTL = 10_000

type OpenAnswer = { opened: boolean; already?: boolean; reason?: string; closed?: boolean }

export type SearchDeps = {
  run: (query: string, limit: number) => Promise<SearchAnswer>
  open: (hit: SearchHit) => Promise<OpenAnswer>
  /** Этот чат сейчас на экране. */
  isCurrent: (id: string) => boolean
  /** Сочетание поиска в чате Orca: Cmd+F или Ctrl+F. */
  findKey: string
  draw: () => void
  wait?: (task: () => void, ms: number) => () => void
}

const later = (task: () => void, ms: number): (() => void) => {
  const id = setTimeout(task, ms)
  return () => clearTimeout(id)
}

export class SearchBox {
  readonly state: SearchState = { query: '', busy: false, answer: null, answered: '', hints: {} }
  private readonly deps: SearchDeps
  private readonly wait: NonNullable<SearchDeps['wait']>
  private stopWaiting: (() => void) | null = null
  /** Номер последнего запроса: ответы на прежние отбрасываются. */
  private turn = 0
  private limit = PAGE
  /** Чаты, которые сейчас открываются: второй запрос не нужен. */
  private readonly opening = new Set<string>()
  /** Подсказки, которые исчезнут сами. */
  private readonly fading = new Map<string, () => void>()

  constructor(deps: SearchDeps) {
    this.deps = deps
    this.wait = deps.wait ?? later
  }

  /** Вместо обычного списка показаны результаты. */
  get active(): boolean {
    return this.state.query.trim() !== ''
  }

  type(query: string): void {
    const same = query.trim() === this.state.query.trim()
    this.state.query = query
    if (same) return
    this.stopWaiting?.()
    this.stopWaiting = null
    // Ответ на прежний запрос уже не нужен, даже если придёт.
    this.turn++
    this.limit = PAGE
    if (query.trim().length < MIN_QUERY) {
      this.state.busy = false
      this.state.answer = null
      this.state.answered = ''
      for (const id of Object.keys(this.state.hints)) this.hint(id, null)
    } else {
      this.state.busy = true
      this.stopWaiting = this.wait(() => void this.search(), DEBOUNCE)
    }
    this.deps.draw()
  }

  clear(): void {
    this.type('')
  }

  /** Enter: не ждать паузы; повторяет поиск, если ответ уже есть. */
  submit(): void {
    if (this.state.query.trim().length >= MIN_QUERY) void this.search()
  }

  more(): void {
    this.limit += PAGE
    void this.search()
  }

  async search(): Promise<void> {
    this.stopWaiting?.()
    this.stopWaiting = null
    const turn = ++this.turn
    const query = this.state.query.trim()
    this.state.busy = true
    this.deps.draw()
    let answer: SearchAnswer
    try {
      answer = await this.deps.run(query, this.limit)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      answer = { state: 'failed', hits: [], total: 0, partial: false, broken: false, repaired: [], forms: [], building: null, reason }
    }
    if (turn !== this.turn) return
    this.state.busy = false
    this.state.answer = answer
    this.state.answered = query
    // Ответ на клик не пропадает, если следом пришли новые результаты.
    for (const id of Object.keys(this.state.hints)) if (!this.opening.has(id) && !this.fading.has(id)) this.hint(id, null)
    this.deps.draw()
  }

  /** Подсказка под результатом; `ttl` — через сколько она исчезнет сама. Панель не перерисовывает. */
  private hint(id: string, text: string | null, options: { busy?: boolean; ttl?: number } = {}): void {
    this.fading.get(id)?.()
    this.fading.delete(id)
    const hints = { ...this.state.hints }
    if (text === null) delete hints[id]
    else hints[id] = { text, busy: options.busy ?? false }
    this.state.hints = hints
    if (options.ttl) this.fading.set(id, this.wait(() => this.say(id, null), options.ttl))
  }

  private say(id: string, text: string | null, options?: { busy?: boolean; ttl?: number }): void {
    this.hint(id, text, options)
    this.deps.draw()
  }

  /** Любой клик кончается подсказкой: чат открыт, уже был открыт, закрыт или не открылся и почему. */
  async open(id: string): Promise<void> {
    const hit = this.state.answer?.hits.find((item) => item.id === id)
    if (!hit) return
    const shown = (already: boolean): void =>
      this.say(id, shownHint(hit, already, this.deps.findKey), { ttl: SHOWN_TTL })
    const current = this.deps.isCurrent(id)
    // Чат на экране: отвечаем сразу, не дожидаясь воркера.
    if (current) shown(true)
    if (hit.open === 'closed') {
      if (!current) this.say(id, this.state.hints[id] ? null : closedHint(hit))
      return
    }
    if (this.opening.has(id)) return
    this.opening.add(id)
    if (!current) this.say(id, 'Открываю…', { busy: true })
    let answer: OpenAnswer
    try {
      answer = await this.deps.open(hit)
    } catch (error) {
      answer = { opened: false, reason: error instanceof Error ? error.message : String(error) }
    } finally {
      this.opening.delete(id)
    }
    // Поиск очистили, пока чат открывался: показывать подсказку негде.
    if (!this.state.answer) return
    if (answer.opened) {
      if (!current) shown(answer.already ?? false)
    } else this.say(id, answer.closed ? closedHint(hit) : `Не открылся: ${answer.reason ?? 'причина неизвестна'}`)
  }
}
