import { assert, test } from 'orca/testing'
import type { SearchAnswer, SearchHit } from './protocol'
import { SearchBox, SHOWN_TTL, type SearchDeps } from './searchbox'
import { closedHint, dateLabel, resultsHtml, shownHint, snippetHtml, titleHtml, type SearchState } from './searchview'

const hit = (patch: Partial<SearchHit> = {}): SearchHit => ({
  id: 'h1', title: 'Каталог семян', agent: 'claude', project: 'Магазин', bot: null, at: null,
  snippets: ['новая [[салфетка]]'], copies: 0, open: 'row', resume: null, ...patch
})
const answer = (patch: Partial<SearchAnswer> = {}): SearchAnswer => ({
  state: 'ok', hits: [hit()], total: 1, partial: false, broken: false, repaired: [], forms: ['салфетка'], building: null, reason: null, ...patch
})
const view = (patch: Partial<SearchState>) =>
  resultsHtml({ query: 'салфетка', busy: false, answer: answer(), answered: 'салфетка', hints: {}, ...patch }, 0)

/** Поиск с ручными часами и ответами по требованию. `fade` — прошло время подсказок, которые исчезают сами. */
function box(open: SearchDeps['open'] = async () => ({ opened: true }), isCurrent: SearchDeps['isCurrent'] = () => false) {
  const runs: { query: string; limit: number; reply: (value: SearchAnswer) => Promise<void> }[] = []
  let timer: (() => void) | null = null
  const fades = new Set<() => void>()
  const search = new SearchBox({
    run: (query, limit) =>
      new Promise((resolve) => {
        runs.push({ query, limit, reply: async (value) => { resolve(value); await Promise.resolve(); await Promise.resolve() } })
      }),
    open,
    isCurrent,
    findKey: 'Cmd+F',
    draw: () => {},
    wait: (task, ms) => {
      if (ms === SHOWN_TTL) {
        fades.add(task)
        return () => void fades.delete(task)
      }
      timer = task
      return () => { timer = null }
    }
  })
  return { search, runs, tick: () => { const task = timer; timer = null; task?.() }, fade: () => { for (const task of [...fades]) { fades.delete(task); task() } } }
}

test('набор букв запускает один поиск после паузы, Enter — сразу', () => {
  const { search, runs, tick } = box()
  for (const query of ['с', 'са', 'сал', 'салфетка']) search.type(query)
  assert.equal(runs.length, 0)
  tick()
  assert.deepEqual(runs.map((run) => run.query), ['салфетка'])
  search.type('вуз')
  search.submit()
  tick()
  assert.deepEqual(runs.map((run) => run.query), ['салфетка', 'вуз'])
})

test('старый ответ не затирает новый, и ответ после очистки не возвращает результаты', async () => {
  const { search, runs, tick } = box()
  search.type('старое')
  tick()
  search.type('новое')
  tick()
  await runs[1].reply(answer({ hits: [hit({ id: 'new' })] }))
  await runs[0].reply(answer({ hits: [hit({ id: 'old' })] }))
  assert.deepEqual([search.state.answer?.hits[0].id, search.state.answered, search.state.busy], ['new', 'новое', false])
  // Ответ на прежний запрос, пришедший во время паузы перед следующим, тоже не нужен.
  search.type('ещё')
  tick()
  search.type('ещё одно')
  await runs[2].reply(answer({ hits: [hit({ id: 'late' })] }))
  assert.equal(search.state.answer?.hits[0].id, 'new')
  search.clear()
  assert.deepEqual([search.active, search.state.answer, search.state.busy], [false, null, false])
})

test('ошибка воркера — понятное состояние, «Показать ещё» просит больше', async () => {
  const search = new SearchBox({ run: async () => { throw new Error('нет ответа') }, open: async () => ({ opened: true }), isCurrent: () => false, findKey: 'Cmd+F', draw: () => {} })
  search.state.query = 'салфетка'
  await search.search()
  assert.deepEqual([search.state.answer?.state, search.state.answer?.reason], ['failed', 'нет ответа'])
  const { search: second, runs } = box()
  second.type('салфетка')
  second.submit()
  await runs[0].reply(answer({ total: 80 }))
  second.more()
  assert.deepEqual(runs.map((run) => run.limit), [50, 100])
})

test('закрытый чат не открывается: подсказка и команда, повторный клик её прячет', async () => {
  let opened = 0
  const { search, runs } = box(async () => { opened++; return { opened: true } })
  search.type('салфетка')
  search.submit()
  const closed = hit({ open: 'closed', resume: "cd '/w' && codex resume 1" })
  await runs[0].reply(answer({ hits: [closed, hit({ id: 'h2' })] }))
  await search.open('h1')
  assert.equal(search.state.hints.h1.text, closedHint(closed))
  assert.match(view({ answer: search.state.answer, hints: search.state.hints }), /<code>cd '\/w' &amp;&amp; codex resume 1<\/code>/)
  await search.open('h1')
  assert.equal(search.state.hints.h1, undefined)
  assert.equal(opened, 0)
  await search.open('h2')
  assert.equal(opened, 1)
})

test('клик по чату, который уже на экране: ответ сразу, слово из переписки и Cmd+F, потом подсказка исчезает', async () => {
  let reply = (_: { opened: boolean; already?: boolean }): void => {}
  const { search, runs, fade } = box(() => new Promise((resolve) => (reply = resolve)), (id) => id === 'h1')
  search.type('салфетка')
  search.submit()
  await runs[0].reply(answer({ hits: [hit({ snippets: ['рулон [[салфеток]] и [[ценник]]'] })] }))
  const click = search.open('h1')
  const text = 'Этот чат уже открыт. Чтобы найти место, щёлкните в чат, нажмите Cmd+F и введите «салфеток».'
  assert.deepEqual(search.state.hints.h1, { text, busy: false })
  assert.match(view({ answer: search.state.answer, hints: search.state.hints }), /role="status">Этот чат уже открыт/)
  reply({ opened: true, already: true })
  await click
  assert.deepEqual(search.state.hints, { h1: { text, busy: false } })
  fade()
  assert.equal(search.state.hints.h1, undefined)
})

test('панель ещё не знает, что чат на экране: об этом говорит воркер', async () => {
  const { search, runs } = box(async () => ({ opened: true, already: true }))
  search.type('салфетка')
  search.submit()
  await runs[0].reply(answer())
  await search.open('h1')
  assert.match(search.state.hints.h1.text, /^Этот чат уже открыт/)
})

test('открытие другого чата: «Открываю…», затем «Чат открыт» и исчезает; отказ остаётся с причиной', async () => {
  let reply = (_: { opened: boolean; reason?: string }): void => {}
  const { search, runs, fade } = box(() => new Promise((resolve) => (reply = resolve)))
  search.type('салфетка')
  search.submit()
  await runs[0].reply(answer())
  let click = search.open('h1')
  assert.deepEqual(search.state.hints.h1, { text: 'Открываю…', busy: true })
  reply({ opened: true })
  await click
  assert.equal(search.state.hints.h1.text, 'Чат открыт. Чтобы найти место, щёлкните в чат, нажмите Cmd+F и введите «салфетка».')
  fade()
  assert.equal(search.state.hints.h1, undefined)
  click = search.open('h1')
  reply({ opened: false, reason: 'другая вкладка' })
  await click
  fade()
  assert.deepEqual(search.state.hints, { h1: { text: 'Не открылся: другая вкладка', busy: false } })
})

test('ответ на клик не теряется, если пока чат открывался, пришли новые результаты', async () => {
  let reply = (_: { opened: boolean }): void => {}
  const { search, runs, tick } = box(() => new Promise((resolve) => (reply = resolve)))
  search.type('салфетка')
  search.submit()
  await runs[0].reply(answer())
  const click = search.open('h1')
  search.type('салфетка на')
  tick()
  await runs[1].reply(answer())
  assert.equal(search.state.hints.h1.text, 'Открываю…')
  reply({ opened: true })
  await click
  assert.match(search.state.hints.h1.text, /^Чат открыт/)
  search.clear()
  assert.deepEqual(search.state.hints, {})
})

test('чат на экране помечен в результатах, как в списке; отметка переходит вместе с ним', () => {
  const state: SearchState = {
    query: 'салфетка', busy: false, answered: 'салфетка', hints: {},
    answer: answer({ total: 2, hits: [hit(), hit({ id: 'h2', open: 'closed' })] })
  }
  const marked = (current: string | null) =>
    [...resultsHtml(state, 0, null, current).matchAll(/class="session hit here-exact" data-hit="(\w+)" aria-current="true"/g)].map((m) => m[1])
  assert.deepEqual([marked('h1'), marked('h2'), marked('нет'), marked(null)], [['h1'], ['h2'], [], []])
  assert.match(resultsHtml(state, 0, null, 'h1'), />открыт сейчас</)
  // Чат открыли уже после поиска: «закрыт» ему больше не подходит.
  assert.ok(!resultsHtml(state, 0, null, 'h2').includes('>закрыт<'))
  assert.match(resultsHtml(state, 0, null, 'h1'), />закрыт</)
})

test('совпало только название: искать в чате нечего, и Cmd+F не предлагается', () => {
  assert.equal(shownHint(hit({ snippets: [] }), true, 'Cmd+F'), 'Этот чат уже открыт. Совпало только его название.')
})

test('названия и переписка экранируются, размечены только совпадения', () => {
  assert.equal(snippetHtml('<img src=x onerror=alert(1)> [[<b>салфетка</b>]] & "я"'),
    '&lt;img src=x onerror=alert(1)&gt; <mark>&lt;b&gt;салфетка&lt;/b&gt;</mark> &amp; &quot;я&quot;')
  assert.equal(titleHtml('<i>Салфетками</i> тут', ['салфетка', 'салфетками']), '&lt;i&gt;<mark>Салфетками</mark>&lt;/i&gt; тут')
  const bad = '"><script>alert(1)</script>'
  const html = view({ answer: answer({ hits: [hit({ id: bad, title: bad, project: bad, snippets: [bad], agent: bad })], repaired: [bad] }) })
  assert.ok(!html.includes('<script>'))
})

test('состояния названы словами', () => {
  assert.match(view({ query: 'э', answer: null }), /хотя бы две буквы/)
  assert.match(view({ answer: null, busy: true }), /Ищу…/)
  assert.match(view({ answer: answer({ hits: [], total: 0 }) }), /Ничего не найдено/)
  assert.match(view({ answer: answer({ state: 'disabled' }) }), /выключен в Orca/)
  assert.match(view({ answer: answer({ state: 'not-ready' }) }), /ещё не готов/)
  assert.match(view({ answer: answer({ building: 300 }) }), /строит индекс, осталось файлов: 300/)
  assert.match(view({ answer: answer({ state: 'failed', hits: [], reason: 'нет связи' }) }), /не ответила на поиск: нет связи/)
  assert.match(view({ answer: answer({ broken: true }) }), /обновлялся во время поиска/)
  assert.match(view({ answer: answer({ repaired: ['javascript'] }) }), /Показано похожее: javascript/)
  assert.match(view({ answer: answer({ hits: [hit({ open: 'closed' })] }) }), />закрыт</)
  assert.match(view({ answer: answer({ total: 70 }) }), /Показать ещё 50/)
})

test('фильтр списка на поиск не действует, и это написано', () => {
  const state: SearchState = { query: 'салфетка', busy: false, answer: answer(), answered: 'салфетка', hints: {} }
  assert.match(resultsHtml(state, 0, 'Claude + тёплые'), /фильтр «Claude \+ тёплые» на него не действует/)
  assert.ok(!resultsHtml(state, 0).includes('фильтр'))
})

test('дата: сегодня — время, в этом году — без года', () => {
  const now = new Date(2026, 11, 17, 12).getTime()
  assert.equal(dateLabel(new Date(2026, 11, 17, 9, 5).getTime(), now), '09:05')
  assert.equal(dateLabel(new Date(2026, 11, 3).getTime(), now), '3 дек')
  assert.equal(dateLabel(new Date(2025, 4, 3).getTime(), now), '3 мая 2025')
  assert.equal(dateLabel(null, now), '')
})
