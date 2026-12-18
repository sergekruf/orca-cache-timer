import { assert, test } from 'orca/testing'
import { mixed, row, snapshot } from './fixtures'
import { headLine } from './format'
import {
  botHtml,
  botTick,
  brandChips,
  brandsHtml,
  escape,
  groupBots,
  hereMap,
  isHot,
  panelHtml,
  plural,
  sessionHtml,
  split,
  sshHtml,
  unreadCount,
  unreadPillHtml,
  visible,
  warmCount
} from './view'

const now = Date.now()
const idle = { failure: null, oldOpen: false }

test('строка сессии: логотип, проект, таймер; ниже вкладка чата; ниже пространство, модель, TTL и кэш', () => {
  const html = sessionHtml(row({ id: 'b', title: '🔔 Уведомления' }), now)
  assert.match(html, /^<button class="session" data-id="b">/)
  assert.match(html, /<span class="brand" title="Claude · агент Claude"><svg class="logo"/)
  assert.match(html, /<span class="title" title="Интернет-магазин">Интернет-магазин<\/span>/)
  assert.match(html, /<span class="chat" title="🔔 Уведомления">🔔 Уведомления<\/span><span class="meta">/)
  assert.match(html, /<span class="timer warm">48:\d\d<\/span>/)
  assert.match(html, /<span class="place" title="master">master<\/span>/)
  assert.match(html, /claude-opus-5-5 · <span class="detail">TTL 1 ч · в кэше 187k<\/span>/)
  assert.match(html, /<span class="bar warm" style="width:8\d\.\d%">/)
  assert.ok(!html.includes('class="state'))
})

test('статус — точка, без рабочего пространства строка не нажимается, текст экранируется', () => {
  assert.match(sessionHtml(mixed.rows[0], now), /<span class="state working" title="отвечает сейчас"/)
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

test('чат бота нажимается: в общем списке — «чат бота», в группе — название чата и подсказка', () => {
  const chat = row({ id: 'j', title: 'Сравнение моделей', project: null, workspace: 'Помощник', bot: 'Помощник' })
  const flat = sessionHtml(chat, now)
  assert.match(flat, /^<button class="session" data-id="j" title="Открыть чат «Сравнение моделей» бота «Помощник»">/)
  assert.match(flat, /<span class="meta"><span class="where">чат бота<\/span><span> · <\/span><span class="facts">/)
  const inside = sessionHtml(chat, now, { inGroup: true, hint: { text: 'Не открылся: нет такого чата' } })
  assert.match(inside, /^<button class="session sub" data-id="j" title=/)
  assert.match(inside, /<span class="title" title="Сравнение моделей">Сравнение моделей<\/span>/)
  assert.ok(!inside.includes('class="chat"') && !inside.includes('class="where"'))
  assert.match(inside, /claude-opus-5-5 · <span class="detail">TTL 1 ч · в кэше 187k<\/span><\/span><\/span><span class="note" role="status">Не открылся: нет такого чата<\/span>/)
  assert.match(sessionHtml(chat, now, { inGroup: true, hint: { text: 'Открываю чат…', busy: true } }), /<span class="note busy" role="status">Открываю чат…<\/span>/)
  assert.match(sessionHtml(row({ id: 'k', title: 'Чат' }), now), /^<button class="session" data-id="k">/)
})

const minute = 60_000
const bots = snapshot([
  row({ id: 'p1', title: 'Сайт', lastAt: now - 5 * minute }),
  row({ id: 'j1', title: 'Сводка', project: null, workspace: 'Помощник', bot: 'Помощник', state: 'working', lastAt: now - minute }),
  row({ id: 's1', title: 'Цены', project: null, workspace: 'Аналитик', bot: 'Аналитик', agent: 'codex', model: 'gpt-6.2-sol', cache: 'approx', ttlMs: 10 * minute, lastAt: now - 2 * minute }),
  row({ id: 'j2', title: 'Бэкап', project: null, workspace: 'Помощник', bot: 'Помощник', lastAt: now - 50 * minute }),
  row({ id: 'j3', title: 'Старый', project: null, workspace: 'Помощник', bot: 'Помощник', lastAt: now - 3 * 60 * minute }),
  row({ id: 'j4', title: 'Позавчера', project: null, workspace: 'Помощник', bot: 'Помощник', lastAt: now - 50 * 60 * minute })
])

test('чаты ботов собраны под карточкой бота на месте самого свежего чата; свёрнуты по умолчанию', () => {
  assert.deepEqual(
    groupBots(bots.rows.slice(0, 5)).map((item) => ('bot' in item ? `${item.bot}:${item.rows.map((r) => r.id)}` : item.row.id)),
    ['p1', 'Помощник:j1,j2,j3', 'Аналитик:s1']
  )
  const html = panelHtml({ ...idle, snapshot: bots }, now)
  assert.match(html, /<div class="list"><button class="session" data-id="p1">[^]*<\/button><div class="group" data-bot="Помощник"><button class="session botcard" data-bot="Помощник" aria-expanded="false" title="Показать чаты бота «Помощник»">/)
  assert.ok(!html.includes('data-id="j1"') && !html.includes('data-id="j2"'))
  // Молчащий больше суток чат бота — в свёрнутом блоке, отдельной карточкой.
  assert.match(html, /<summary>Без ответа больше суток · 1<\/summary><div class="list"><button class="session" data-id="j4"/)
})

test('карточка бота: имя, сколько чатов тёплые и отвечают, ближайший к сбросу кэш', () => {
  const jarvis = bots.rows.filter((r) => r.bot === 'Помощник' && r.id !== 'j4')
  const line = botTick(jarvis, now)
  assert.equal(line.counts, '3 чата · тёплых 2 · отвечает 1')
  // Ближайший к сбросу — «Бэкап»: от часа осталось ~10 минут.
  assert.match(line.timer, /^(09|10):\d\d$/)
  assert.equal(line.heat, 'low')
  const html = botHtml({ bot: 'Помощник', rows: jarvis }, now, false)
  assert.match(html, /<span class="title" title="Помощник">Помощник<\/span><span class="state working" title="отвечает сейчас"/)
  assert.match(html, /<span class="meta"><span class="counts">3 чата · тёплых 2 · отвечает 1<\/span><\/span>/)
  const cold = botTick([row({ id: 'x', title: 'x', bot: 'B', lastAt: now - 3 * 60 * minute })], now)
  assert.equal(cold.timer, 'остыл')
  assert.equal(cold.counts, '1 чат · тёплых 0')
  assert.equal(plural(5, 'чат', 'чата', 'чатов'), 'чатов')
  assert.equal(plural(21, 'чат', 'чата', 'чатов'), 'чат')
  assert.equal(plural(12, 'чат', 'чата', 'чатов'), 'чатов')
})

test('раскрытый бот показывает свои чаты; фильтры действуют внутри, пустая группа пропадает', () => {
  const open = panelHtml({ ...idle, snapshot: bots, openBots: ['Помощник'] }, now)
  assert.match(open, /<div class="group open" data-bot="Помощник"><button class="session botcard" data-bot="Помощник" aria-expanded="true" title="Свернуть чаты бота «Помощник»">/)
  assert.match(open, /<\/button><div class="list chats"><button class="session sub" data-id="j1"[^]*data-id="j2"[^]*data-id="j3"[^]*<\/div><\/div>/)
  assert.ok(!open.match(/class="list chats">[^]*data-id="s1"[^]*<\/div><\/div><div class="group" data-bot="Аналитик"/))
  const warm = panelHtml({ ...idle, snapshot: bots, openBots: ['Помощник'], warmOnly: true }, now)
  assert.match(warm, /data-id="j1"[^]*data-id="j2"/)
  assert.ok(!warm.includes('data-id="j3"'))
  assert.match(warm, /<span class="counts">2 чата · тёплых 2 · отвечает 1<\/span>/)
  const openai = panelHtml({ ...idle, snapshot: bots, openBots: ['Помощник'], brand: 'openai' }, now)
  assert.ok(!openai.includes('data-bot="Помощник"'))
  assert.match(openai, /<div class="group" data-bot="Аналитик">/)
})

test('легенда под заголовком объясняет точки: синяя — отвечает, жёлтая — ждёт; рамка — открыт сейчас; таймер — кэш', () => {
  const html = panelHtml({ ...idle, snapshot: mixed }, now)
  assert.match(
    html,
    /<\/div><p class="legend"><span class="state working"><\/span>отвечает сейчас<span class="state waiting"><\/span>ждёт вас<span class="unread">новое<\/span>не прочитано<span class="here-item" title="[^"]+"><span class="here-key"><\/span>открыт сейчас<\/span><span class="sep">·<\/span>таймер — остаток кэша<\/p>/
  )
  assert.ok(!panelHtml({ ...idle, snapshot: snapshot([]) }, now).includes('class="legend"'))
})

test('сессия на сервере: адрес сервера целиком, пространство с именем проекта не повторяется', () => {
  const same = sessionHtml(
    row({ id: 's', title: 'Чат', project: 'Демо-сервер', workspace: 'Демо-сервер', workspaceId: null, host: '203.0.113.15' }),
    now
  )
  assert.match(same, /data-id="s" disabled title="Сессия на сервере 203\.0\.113\.15: откройте её в Orca вручную">/)
  assert.match(same, /<span class="meta"><span class="server">сервер 203\.0\.113\.15<\/span><span> · <\/span><span class="facts">/)
  const other = sessionHtml(row({ id: 't', title: 'Чат', workspace: 'ветка', host: '10.0.0.1' }), now)
  assert.match(other, /<span class="place" title="ветка">ветка<\/span><span> · <\/span><span class="server">сервер 10\.0\.0\.1<\/span>/)
})

test('панель: счётчик тёплых, старые сессии свёрнуты, логотипы по моделям', () => {
  const html = panelHtml({ ...idle, snapshot: mixed }, now)
  assert.match(html, /<button class="pill warm" id="warm" aria-pressed="false" title="Нажмите, чтобы оставить только тёплые[^"]*">тёплых 4 из 5<\/button>/)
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

test('строка нейросетей: отвечают, тёплые, средняя нагрузка; работающие первыми, признак — только точка', () => {
  const chips = brandChips(mixed, now)
  assert.deepEqual(
    chips.map((c) => [c.brand, c.working, c.warm, c.total, c.avg]),
    [
      ['claude', 1, 3, 5, 1.4],
      ['gemini', 1, 0, 1, 0.6],
      ['openai', 0, 1, 1, 0.3],
      ['deepseek', 0, 1, 1, 0]
    ]
  )
  const html = panelHtml({ ...idle, snapshot: mixed }, now)
  assert.match(html, /<\/header><div class="brands" id="brands"><button class="chip" data-brand="claude" aria-pressed="false" title="Claude\n● отвечают сейчас: 1\n○ кэш жив: 3 из 5\n⌀ средняя нагрузка: 1,4 — столько сессий Claude в среднем отвечали одновременно за последние 60 мин\. /)
  assert.match(html, /<span class="n run"><span class="state working"><\/span>1<\/span><span class="n warm"><span class="ring"><\/span>3<\/span><span class="n avg">⌀1,4<\/span>/)
  assert.match(html, /<button class="chip" data-brand="deepseek" aria-pressed="false" title="DeepSeek[^"]*Нажмите, чтобы оставить только DeepSeek"><svg[^]*?<span class="n run"><span class="dot"><\/span>0<\/span>/)
})

test('нагрузка без минуты замеров не показывается, нейросеть из прошлого часа остаётся чипом', () => {
  const early = snapshot(mixed.rows, [], { windowMs: 3_600_000, observedMs: 20_000, avg: { claude: 2 } })
  assert.ok(brandChips(early, now).every((c) => c.avg === null))
  assert.match(brandsHtml(early, now), /⌀–/)
  assert.ok(!brandsHtml(early, now).includes('⌀…'))
  assert.match(brandsHtml(early, now), /замеров меньше минуты/)
  const past = snapshot([mixed.rows[0]], [], { windowMs: 3_600_000, observedMs: 600_000, avg: { kimi: 0.2 } })
  const kimi = brandChips(past, now).find((c) => c.brand === 'kimi')
  assert.deepEqual(kimi, { brand: 'kimi', working: 0, warm: 0, total: 0, avg: 0.2 })
  assert.match(brandsHtml(past, now), /видно 10 мин: панель была закрыта/)
  assert.ok(!panelHtml({ ...idle, snapshot: snapshot([]) }, now).includes('id="brands"'))
})

test('нейросеть без дела (0 / 0 / ⌀0,0) — только значок, с выбором в фильтре тоже', () => {
  const quiet = snapshot(
    [row({ id: 'q', title: 'Тихий', agent: 'codex', model: 'gpt-6', lastAt: now - 3 * 3_600_000 })],
    [],
    { windowMs: 3_600_000, observedMs: 600_000, avg: {} }
  )
  const chip = brandChips(quiet, now).find((c) => c.brand === 'openai')
  assert.deepEqual(chip && [chip.working, chip.warm, chip.avg], [0, 0, 0])
  assert.match(brandsHtml(quiet, now), /<button class="chip idle" data-brand="openai"[^>]*><svg[^]*?<\/svg><\/button>/)
  assert.ok(!brandsHtml(quiet, now).includes('class="n '))
  assert.match(brandsHtml(quiet, now, 'openai'), /<button class="chip picked idle" data-brand="openai" aria-pressed="true"/)
  const early = snapshot(quiet.rows, [], { windowMs: 3_600_000, observedMs: 20_000, avg: {} })
  assert.match(brandsHtml(early, now), /class="n avg">⌀–</)
})

test('фильтр «тёплые»: остаются живой кэш, дисковый кэш DeepSeek и отвечающие; значок подсвечен', () => {
  assert.deepEqual(
    mixed.rows.filter((r) => isHot(r, now)).map((r) => r.id),
    ['a', 'b', 'c', 'd', 'e', 'k']
  )
  const state = { ...idle, snapshot: mixed, warmOnly: true }
  assert.deepEqual(visible(state, now), { fresh: mixed.rows.filter((r) => ['a', 'b', 'c', 'd', 'e', 'k'].includes(r.id)), old: [] })
  const html = panelHtml(state, now)
  assert.match(html, /<button class="pill warm on" id="warm" aria-pressed="true" title="Показаны только тёплые[^"]*"><svg class="check"/)
  assert.match(html, /тёплых 4 из 5<\/button>/)
  assert.ok(!html.includes('data-id="f"') && !html.includes('data-id="g"') && !html.includes('id="old"'))
  const stale = row({ id: 's', title: 'Старый', agent: 'dsh', model: 'deepseek-v4', cache: 'hours', ttlMs: null, lastAt: now - 3 * 24 * 3_600_000 })
  assert.ok(isHot(stale, now))
  assert.deepEqual(visible({ ...idle, snapshot: snapshot([stale]), warmOnly: true }, now), { fresh: [], old: [] })
  const cold = panelHtml({ ...idle, snapshot: snapshot([mixed.rows[5]]), warmOnly: true }, now)
  assert.match(cold, /<strong>Тёплых сессий нет<\/strong><span>Нажмите «Сбросить»/)
})

test('фильтр по нейросети: чип нажат, в списке только её сессии; чип не пропадает без сессий', () => {
  const html = panelHtml({ ...idle, snapshot: mixed, brand: 'openai' }, now)
  assert.match(html, /<button class="chip picked" data-brand="openai" aria-pressed="true" title="OpenAI[^"]*показать все нейросети"><svg class="check"/)
  assert.deepEqual(visible({ ...idle, snapshot: mixed, brand: 'openai' }, now).fresh.map((r) => r.id), ['d'])
  assert.deepEqual(
    visible({ ...idle, snapshot: mixed, brand: 'claude', warmOnly: true }, now).fresh.map((r) => r.id),
    ['a', 'b', 'c']
  )
  const gone = panelHtml({ ...idle, snapshot: snapshot([mixed.rows[0]]), brand: 'deepseek' }, now)
  assert.match(gone, /data-brand="deepseek" aria-pressed="true"/)
  assert.match(gone, /Сессий этой нейросети нет/)
})

test('непрочитанная карточка: жирная, со значком «новое» и кнопкой «Пометить прочитанным»', () => {
  const read = sessionHtml(row({ id: 'r', title: 'Чат' }), now)
  assert.match(read, /^<button class="session" data-id="r">/)
  assert.match(read, /<span class="mark" role="button" data-mark="r" title="Пометить непрочитанным"/)
  assert.ok(!read.includes('class="unread"'))
  const orca = sessionHtml(row({ id: 'u', title: 'Чат', unread: 'orca' }), now)
  assert.match(orca, /^<button class="session is-unread" data-id="u">/)
  assert.match(orca, /<span class="unread" title="Не прочитано: агент закончил[^"]*Отметка Orca[^"]*">новое<\/span><span class="mark on" role="button" data-mark="u" title="Пометить прочитанным"/)
  const panel = sessionHtml(row({ id: 'p', title: 'Чат', bot: 'Помощник', unread: 'panel' }), now, { inGroup: true })
  assert.match(panel, /^<button class="session sub is-unread" data-id="p"/)
  assert.match(panel, /title="Помечено непрочитанным в этой панели: Orca не умеет помечать отдельный чат/)
})

test('фильтр «непрочитанные»: счётчик в шапке, сочетается с «тёплыми» и нейросетью, работает в группах ботов', () => {
  const marked = snapshot(
    bots.rows.map((r) => (['p1', 'j2', 'j3', 's1'].includes(r.id) ? { ...r, unread: r.id === 'p1' ? 'orca' : 'panel' } : r))
  )
  assert.equal(unreadCount(marked.rows), 4)
  assert.match(panelHtml({ ...idle, snapshot: marked }, now), /<button class="pill has-unread" id="unread" aria-pressed="false"[^>]*>непрочитанных 4<\/button>/)
  assert.equal(unreadPillHtml(0, false).includes('has-unread'), false)
  assert.match(unreadPillHtml(2, true), /class="pill has-unread on" id="unread" aria-pressed="true"[^>]*><svg[^]*непрочитанных 2/)

  // Карточка бота со своим значком, если внутри есть непрочитанный чат.
  const all = panelHtml({ ...idle, snapshot: marked }, now)
  assert.match(all, /<button class="session botcard is-unread" data-bot="Помощник"[^]*?<span class="unread" title="Не прочитано чатов: 2[^]*?data-mark-bot="Помощник" title="Пометить прочитанным"/)

  const unread = panelHtml({ ...idle, snapshot: marked, unreadOnly: true, openBots: ['Помощник'] }, now)
  assert.match(unread, /data-id="p1"/)
  assert.match(unread, /data-id="j2"[^]*data-id="j3"/)
  assert.ok(!unread.includes('data-id="j1"'), 'прочитанный чат бота скрыт и внутри группы')
  assert.match(unread, /<span class="counts">2 чата · тёплых 1<\/span>/)

  // Вместе с «тёплыми»: остывший «Старый» уходит, вместе с нейросетью — остаётся только Codex.
  const warm = panelHtml({ ...idle, snapshot: marked, unreadOnly: true, warmOnly: true, openBots: ['Помощник'] }, now)
  assert.match(warm, /data-id="j2"/)
  assert.ok(!warm.includes('data-id="j3"'))
  const codex = panelHtml({ ...idle, snapshot: marked, unreadOnly: true, brand: 'openai' }, now)
  assert.match(codex, /data-bot="Аналитик"/)
  assert.ok(!codex.includes('data-id="p1"') && !codex.includes('data-bot="Помощник"'))

  const none = panelHtml({ ...idle, snapshot: bots, unreadOnly: true }, now)
  assert.match(none, /<strong>Непрочитанных нет<\/strong><span>Нажмите «Сбросить»/)
  assert.match(none, /id="unread" aria-pressed="true"/)
})

test('подсветка открытого сейчас чата: точно — один чат, иначе всё пространство и самый свежий сильнее', () => {
  const rows = [
    row({ id: 'a', title: 'A', workspaceId: 'w1' }),
    row({ id: 'b', title: 'B', workspaceId: 'w2' }),
    row({ id: 'c', title: 'C', workspaceId: 'w1' })
  ]
  assert.deepEqual([...hereMap(rows, { workspaceId: 'w1', sessionId: 'c' })], [['c', 'exact']])
  // Активная вкладка — не чат из списка: подсвечено пространство, свежий чат сильнее.
  assert.deepEqual([...hereMap(rows, { workspaceId: 'w1', sessionId: 'терминал' })], [
    ['a', 'top'],
    ['c', 'space']
  ])
  assert.equal(hereMap(rows, null).size, 0)
  assert.equal(hereMap(rows, { workspaceId: null, sessionId: null }).size, 0)

  const exact = sessionHtml(rows[2], now, { here: 'exact' })
  assert.match(exact, /^<button class="session here-exact" data-id="c" aria-current="true" title="Этот чат открыт в Orca сейчас">/)
  assert.match(sessionHtml(rows[0], now, { here: 'top' }), /^<button class="session here-top" data-id="a" title="Открыто пространство/)
  // С отметкой «новое» подсветка не спорит: обе на карточке.
  assert.match(sessionHtml({ ...rows[0], unread: 'orca' }, now, { here: 'exact' }), /class="session is-unread here-exact"/)

  const html = panelHtml({ ...idle, snapshot: snapshot(rows), current: { workspaceId: 'w1', sessionId: 'c' } }, now)
  assert.equal((html.match(/here-exact/g) ?? []).length, 1)
  assert.match(html, /<span class="here-key"><\/span>открыт сейчас/)
  assert.match(html, /<button id="jump" hidden/)
  // Нет открытого чата — нет и кнопки «к текущему».
  assert.ok(!/id="jump"/.test(panelHtml({ ...idle, snapshot: snapshot(rows) }, now)))
})

test('открытый чат в свёрнутом боте подсвечивает карточку бота, в раскрытом — сам чат', () => {
  const rows = [
    row({ id: 'x', title: 'Первый', bot: 'Помощник', workspaceId: 'wb' }),
    row({ id: 'y', title: 'Второй', bot: 'Помощник', workspaceId: 'wb' })
  ]
  const here = hereMap(rows, { workspaceId: 'wb', sessionId: 'y' })
  const group = { bot: 'Помощник', rows }
  const closed = botHtml(group, now, false, {}, here)
  assert.match(closed, /<button class="session botcard here-exact" data-bot="Помощник" aria-expanded="false" aria-current="true"/)
  const open = botHtml(group, now, true, {}, here)
  assert.match(open, /class="session botcard" data-bot/)
  assert.match(open, /class="session sub here-exact" data-id="y"/)
  assert.ok(!/data-id="x" aria-current/.test(open))
  // Сам бот не раскрывается.
  assert.match(panelHtml({ ...idle, snapshot: snapshot(rows), current: { workspaceId: 'wb', sessionId: 'y' } }, now), /group" data-bot="Помощник"/)
})

test('блок SSH: видно состояние, серверы можно удалить, опрос — выключить', () => {
  const off = sshHtml({ enabled: false, hosts: [] }, {})
  assert.match(off, /Серверы по SSH: <span class="ssh-status">выключено/)
  assert.match(off, /id="ssh-toggle" disabled/)
  const on = sshHtml({ enabled: true, hosts: ['demo@example.com'] }, { sshOpen: true, sshError: 'a<b' })
  assert.match(on, /опрос включён · 1 сервер</)
  assert.match(on, /data-ssh-remove="demo@example.com"/)
  assert.match(on, /Выключить опрос/)
  assert.match(on, /a&lt;b/)
})

test('работает и выбран — разные признаки: точка и заливка с галочкой, во всех четырёх сочетаниях', () => {
  const chips = (brand: 'claude' | 'openai' | null) => {
    const html = brandsHtml(mixed, now, brand)
    return (kind: string) => new RegExp(`<button class="([^"]*)" data-brand="${kind}" aria-pressed="(\\w+)"[^]*?</button>`).exec(html) ?? []
  }
  const about = ([html = '', cls, pressed]: string[]) => [cls, pressed, html.includes('class="check"'), html.includes('state working')]
  assert.deepEqual(about(chips(null)('claude')), ['chip', 'false', false, true])
  assert.deepEqual(about(chips('claude')('claude')), ['chip picked', 'true', true, true])
  assert.deepEqual(about(chips(null)('openai')), ['chip', 'false', false, false])
  assert.deepEqual(about(chips('openai')('openai')), ['chip picked', 'true', true, false])
})

test('пока фильтр включён, видно, что показана часть списка, и есть «Сбросить»', () => {
  assert.ok(!panelHtml({ ...idle, snapshot: mixed }, now).includes('filterbar'))
  const total = mixed.rows.length
  const one = panelHtml({ ...idle, snapshot: mixed, brand: 'openai' }, now)
  assert.match(one, new RegExp(`<strong>Только OpenAI</strong> · 1 из ${total}</span><button id="reset-filters"[^>]*>Сбросить<`))
  const many = panelHtml({ ...idle, snapshot: mixed, brand: 'claude', warmOnly: true, unreadOnly: true }, now)
  assert.match(many, /<strong>Только Claude \+ тёплые \+ непрочитанные<\/strong> · 0 из/)
})
