import { assert, test } from 'orca/testing'
import { mixed, row, snapshot } from './fixtures'
import { headLine } from './format'
import { escape, panelHtml, sessionHtml, split, warmCount } from './view'

const now = Date.now()
const idle = { failure: null, oldOpen: false }

test('строка сессии: логотип, проект, таймер; ниже вкладка чата; ниже пространство, модель, TTL и кэш', () => {
  const html = sessionHtml(row({ id: 'b', title: '📊 Аналитика' }), now)
  assert.match(html, /^<button class="session" data-id="b">/)
  assert.match(html, /<span class="brand" title="Claude · агент Claude"><svg class="logo"/)
  assert.match(html, /<span class="title" title="Интернет-магазин">Интернет-магазин<\/span>/)
  assert.match(html, /<span class="chat" title="📊 Аналитика">📊 Аналитика<\/span><span class="meta">/)
  assert.match(html, /<span class="timer warm">48:\d\d<\/span>/)
  assert.match(html, /<span class="place" title="master">master<\/span>/)
  assert.match(html, /claude-opus-5-5 · <span class="detail">TTL 1 ч · в кэше 187k<\/span>/)
  assert.match(html, /<span class="bar warm" style="width:8\d\.\d%">/)
  assert.ok(!html.includes('class="state'))
})

test('статус — точка, без рабочего пространства строка не нажимается, текст экранируется', () => {
  assert.match(sessionHtml(mixed.rows[0], now), /<span class="state working" title="работает"/)
  assert.match(
    sessionHtml(row({ id: 'w', title: 'x', state: 'blocked' }), now),
    /<span class="state waiting" title="ждёт вас"/
  )
  const lost = sessionHtml(row({ id: 'n', title: '<b>&"', workspaceId: null, model: null }), now)
  assert.match(lost, /data-id="n" disabled>/)
  assert.match(lost, /<span class="chat" title="&lt;b&gt;&amp;&quot;">&lt;b&gt;&amp;&quot;<\/span>/)
  assert.match(lost, /модель неизвестна · /)
  assert.match(lost, /title="Claude · агент Claude"/)
  assert.equal(escape('a<b>"c"&'), 'a&lt;b&gt;&quot;c&quot;&amp;')
})

test('заголовок: у бота (папки) — имя папки, без проекта и пространства — название чата', () => {
  const bot = sessionHtml(mixed.rows[3], now)
  assert.match(bot, /<span class="title" title="Бот поддержки">Бот поддержки<\/span>/)
  assert.match(bot, /<span class="chat" title="Ответы на заявки">Ответы на заявки<\/span><span class="meta"><span class="facts">/)
  assert.deepEqual(headLine({ title: 'Чат', project: 'П', workspace: 'main' }), { head: 'П', chat: 'Чат', space: 'main' })
  assert.deepEqual(headLine({ title: 'Чат', project: null, workspace: 'Бот' }), { head: 'Бот', chat: 'Чат', space: null })
  const bare = sessionHtml(row({ id: 'z', title: 'Чат', project: null, workspace: null }), now)
  assert.match(bare, /<span class="title" title="Чат">Чат<\/span>/)
  assert.ok(!bare.includes('class="chat"') && !bare.includes('class="place"'))
})

test('панель: счётчик тёплых, старые сессии свёрнуты, логотипы по моделям', () => {
  const html = panelHtml({ ...idle, snapshot: mixed }, now)
  assert.match(html, /<span class="pill warm" id="warm">тёплых 4 из 5<\/span>/)
  assert.match(html, /<details id="old"><summary>Без ответа больше суток · 1<\/summary>/)
  assert.match(html, /title="OpenAI · агент Codex".*≈ 0[67]:\d\d/)
  assert.match(html, /title="DeepSeek · агент DeepSeek".*<span class="timer warm">часы<\/span>/)
  assert.match(html, /<span class="timer cold">остыл<\/span>/)
  assert.match(html, /<span class="timer cold">—<\/span>/)
  assert.deepEqual(
    split(mixed.rows, now).old.map((r) => r.id),
    ['h']
  )
  assert.deepEqual(warmCount(mixed.rows, now), { warm: 4, timed: 5 })
  assert.match(panelHtml({ ...idle, snapshot: mixed, oldOpen: true }, now), /<details id="old" open>/)
})

test('загрузка, пустой список, ошибки и предупреждения воркера', () => {
  assert.match(panelHtml({ ...idle, snapshot: null }, now), /Читаю логи сессий/)
  const empty = panelHtml({ ...idle, snapshot: snapshot([], ['База недоступна']) }, now)
  assert.match(empty, /Нет открытых сессий/)
  assert.match(empty, /<p class="callout warning" role="alert">База недоступна<\/p>/)
  assert.match(
    panelHtml({ snapshot: mixed, failure: 'Не удалось открыть «Чат»: нет доступа', oldOpen: false }, now),
    /<p class="callout danger" role="alert">Не удалось открыть «Чат»: нет доступа<\/p>/
  )
})
