import { assert, test } from 'orca/testing'
import { clip, cleanQuery, MAX_QUERIES, orcaIndex, parsePage, parseStatus, SearchAborted, searchArgs, searchChats, type Index, type IndexHit, type IndexPage, type TitledChat } from './search'

// Все беседы выдуманы.
const hit = (patch: Partial<IndexHit> = {}): IndexHit => ({
  agent: 'claude',
  sessionId: 's1',
  title: 'Каталог товаров',
  cwd: '/Users/me/shop',
  updatedAt: 1000,
  snippet: 'готовая [[салфетка]] для большого стола',
  saidAt: null,
  chatId: null,
  workspaceId: null,
  resume: null,
  ...patch
})
const page = (hits: IndexHit[], patch: Partial<Extract<IndexPage, { kind: 'results' }>> = {}): IndexPage => ({
  kind: 'results', hits, cursor: null, route: 'or', repaired: [], partial: false, ...patch
})
const status = async () => ({ enabled: true, building: false, left: 0 })
/** Индекс, который знает ответы на отдельные запросы, а на остальные отвечает пусто. */
const fake = (answers: Record<string, IndexHit[] | IndexPage>): Index & { asked: string[] } => {
  const asked: string[] = []
  return {
    asked,
    status,
    ask: async (query) => {
      asked.push(query)
      const answer = answers[query]
      return Array.isArray(answer) ? page(answer) : (answer ?? page([]))
    }
  }
}
const ids = (found: { sessionId: string }[]) => found.map((item) => item.sessionId)

test('запрос уходит одним аргументом и не становится флагом', async () => {
  assert.deepEqual(searchArgs('--limit 5; rm -rf /', null)[1], '--query=--limit 5; rm -rf /')
  const calls: string[][] = []
  const index = orcaIndex(async (args) => {
    calls.push(args)
    return JSON.stringify({ ok: true, result: { kind: 'results', hits: [], page: { cursor: null } } })
  })
  await searchChats({ query: '-вуз', index })
  assert.ok(calls.length > 0)
  for (const args of calls) {
    assert.equal(args[0], 'search')
    assert.ok(args[1].startsWith('--query='))
    assert.ok(args.includes('--environment=local'))
  }
  assert.equal(calls[0][1], '--query=вуз')
})

test('формы объединяются без повторов, точные совпадения выше, внутри — свежие', async () => {
  const index = fake({
    салфетка: [hit({ sessionId: 'old-exact', title: 'Старый', updatedAt: 10 }), hit({ sessionId: 'both', updatedAt: 20 })],
    салфетки: [
      hit({ sessionId: 'both', updatedAt: 20, snippet: 'две [[салфетки]]' }),
      hit({ sessionId: 'fresh-form', updatedAt: 900, snippet: 'все [[салфетки]] тут' })
    ]
  })
  const byOne = await searchChats({ query: 'салфетка', index })
  assert.deepEqual(ids(byOne.found), ['both', 'old-exact', 'fresh-form'])
  assert.deepEqual(byOne.found[0].snippets, ['готовая [[салфетка]] для большого стола'])
  const byMany = await searchChats({ query: 'салфетки', index })
  assert.deepEqual(ids(byMany.found).sort(), ids(byOne.found).sort())
  assert.equal(byMany.found[0].sessionId, 'fresh-form')
})

test('несколько слов: нужны все, пусть и в разных сообщениях и формах', async () => {
  const index = fake({
    // Индекс не нашёл все слова вместе и вернул «любое из слов»: это не ответ.
    'печать салфетки': page([hit({ sessionId: 'noise' })], { route: 'or' }),
    печати: [hit({ sessionId: 'a', snippet: 'для [[печати]]' }), hit({ sessionId: 'only-print' })],
    салфетка: [hit({ sessionId: 'a', snippet: 'новая [[салфетка]]' }), hit({ sessionId: 'only-label' })]
  })
  const { found } = await searchChats({ query: 'печать салфетки', index })
  assert.deepEqual(ids(found), ['a'])
  assert.deepEqual(found[0].snippets, ['для [[печати]]', 'новая [[салфетка]]'])
})

test('запросов ограниченное число, сколько бы слов ни набрали', async () => {
  for (const query of ['салфетка', 'расчёт', 'печать салфетки', 'каталог товаров склада магазина доставки заказов клиентов отчёта лишнее']) {
    const index = fake({})
    await searchChats({ query, index })
    assert.ok(index.asked.length <= MAX_QUERIES + 1, `${query}: ${index.asked.length}`)
  }
})

test('одна беседа — одна строка: чат Orca, его родной id и копии с той же перепиской', async () => {
  const chats: TitledChat[] = [
    { chatId: 'chat-1', nativeId: 'native-1', agent: 'claude', title: 'Упаковка', workspaceId: 'w', updatedAt: 5 }
  ]
  const index = fake({
    салфетка: [
      hit({ sessionId: 'native-1', title: 'Упаковка' }),
      hit({ sessionId: 'fork', title: 'Ветка', updatedAt: 1 }),
      hit({ sessionId: 'fork-2', title: 'Ветка', updatedAt: 2 }),
      hit({ sessionId: 'other', title: 'Ветка', cwd: '/Users/me/other' })
    ],
    салфетки: [hit({ sessionId: 'native-1', chatId: 'chat-1', title: 'Упаковка', snippet: '[[салфетки]]' })]
  })
  const { found } = await searchChats({ query: 'салфетка', index, chats })
  assert.deepEqual(
    found.map((item) => [item.sessionId, item.chatId, item.copies]).sort(),
    [['fork-2', null, 1], ['native-1', 'chat-1', 0], ['other', null, 0]]
  )
  // Одинаковые чаты Orca — не копии, короткая фраза — не примета.
  const twins = fake({ салфетка: ['a', 'b'].map((id) => hit({ sessionId: id, chatId: `chat-${id}` })) })
  assert.equal((await searchChats({ query: 'салфетка', index: twins })).found.length, 2)
  // …если только это не ветка, скопировавшая то же сообщение вместе со временем.
  const branch = fake({ салфетка: ['a', 'b'].map((id) => hit({ sessionId: id, chatId: `chat-${id}`, saidAt: 7 })) })
  const merged = await searchChats({ query: 'салфетка', index: branch, isOpen: (id) => id === 'chat-b' })
  assert.deepEqual(merged.found.map((item) => [item.chatId, item.copies]), [['chat-b', 1]])
  const short = fake({ салфетка: ['a', 'b'].map((id) => hit({ sessionId: id, snippet: 'где [[салфетка]]?' })) })
  assert.equal((await searchChats({ query: 'салфетка', index: short })).found.length, 2)
  // Открытая копия главнее свежей.
  const open = await searchChats({ query: 'салфетка', index, chats, isOpen: (id) => id === 'fork' })
  assert.ok(ids(open.found).includes('fork') && !ids(open.found).includes('fork-2'))
})

test('названия: закрытый чат находится и по началу слова, служебные скрыты', async () => {
  const chats: TitledChat[] = [
    { chatId: 'c1', nativeId: null, agent: 'codex', title: 'Каталог семян', workspaceId: null, updatedAt: 5 },
    { chatId: 'c2', nativeId: 'n2', agent: 'claude', title: 'Каталог памяти', workspaceId: null, updatedAt: 6 }
  ]
  const index = fake({ каталог: [hit({ sessionId: 'n2', chatId: 'c2' }), hit({ sessionId: 'text', title: 'Другое', updatedAt: 99 })] })
  const { found } = await searchChats({ query: 'катал', index, chats, service: new Set(['c2']) })
  assert.deepEqual(found.map((item) => [item.chatId, item.inTitle, item.snippets.length]), [['c1', true, 0]])
  // Совпадение в названии выше совпадения в тексте.
  const named = await searchChats({ query: 'каталог', index, chats, service: new Set(['c2']) })
  assert.deepEqual(named.found.map((item) => item.chatId ?? item.sessionId), ['c1', 'text'])
})

test('опечатка: исправление индекса — только когда больше ничего нет и с пометкой', async () => {
  const typo = page([hit({ sessionId: 'near' })], { route: 'typo+or', repaired: ['javascript'] })
  const { found, repaired } = await searchChats({ query: 'javscript', index: fake({ javscript: typo }) })
  assert.deepEqual([ids(found), repaired], [['near'], ['javascript']])
  // Выдуманные правилами формы исправлять нечего.
  const form = page([hit({ sessionId: 'wrong' })], { route: 'typo+or', repaired: ['салфеткой'] })
  const strict = await searchChats({ query: 'салфетка', index: fake({ салфетка: [hit()], салфетком: form }) })
  assert.deepEqual([ids(strict.found), strict.repaired], [['s1'], []])
})

test('страницы листаются, устаревшая страница начинается заново, предел — «не всё»', async () => {
  let stale = 3
  const index: Index = {
    status,
    ask: async (query, cursor) => {
      if (query !== 'api') return page([])
      if (!cursor) return page([hit({ sessionId: 'p1' })], { cursor: '2' })
      if (stale > 0) {
        stale--
        return { kind: 'stale' }
      }
      return page([hit({ sessionId: `p${cursor}`, snippet: `стр. ${cursor} [[api]]` })], { cursor: String(Number(cursor) + 1) })
    }
  }
  const { found, partial, broken } = await searchChats({ query: 'api', index })
  assert.deepEqual(ids(found).sort(), ['p1', 'p2', 'p3'])
  assert.deepEqual([partial, broken], [true, false])
  // Индекс обновляется без остановки: первая страница есть, но сказано, что это не всё.
  stale = Infinity
  const lost = await searchChats({ query: 'api', index })
  assert.deepEqual([ids(lost.found), lost.partial, lost.broken], [['p1'], false, true])
})

test('состояния: выключен, не готов, не ответил, нечего искать', async () => {
  const off = (reason: string) => ({ status, ask: async (): Promise<IndexPage> => ({ kind: 'unavailable', reason }) })
  const chats: TitledChat[] = [{ chatId: 'c1', nativeId: null, agent: 'codex', title: 'Семена', workspaceId: null, updatedAt: 5 }]
  const disabled = await searchChats({ query: 'семена', index: off('disabled'), chats })
  assert.deepEqual([disabled.state, disabled.found.length], ['disabled', 1])
  assert.equal((await searchChats({ query: 'семена', index: off('not-ready') })).state, 'not-ready')
  const broken: Index = { status, ask: async () => { throw new Error('Orca не ответила за 10 секунд') } }
  const failed = await searchChats({ query: 'семена', index: broken })
  assert.deepEqual([failed.state, failed.reason], ['failed', 'Orca не ответила за 10 секунд'])
  assert.equal((await searchChats({ query: ' \u0000 ', index: broken })).state, 'empty')
  assert.deepEqual((await searchChats({ query: '-', index: broken })).found, [])
})

test('отмена обрывает поиск', async () => {
  const stop = new AbortController()
  const index: Index = { status, ask: async () => { stop.abort(); return page([hit()]) } }
  await assert.rejects(searchChats({ query: 'семена', index, signal: stop.signal }), (error) => error instanceof SearchAborted)
})

test('разбор ответа CLI: чат Orca, совпадение только в названии, ошибка', () => {
  const answer = {
    ok: true,
    result: {
      kind: 'results',
      hits: [
        { agent: 'claude', sessionId: 'n1', title: 'А', cwd: '/w', updatedAt: '2026-01-02T03:04:05Z', evidence: { snippet: '[[а]]' },
          structuredSession: { sessionId: 'c1', workspaceId: 'w1' } },
        { agent: 'codex', sessionId: 'n2', title: 'Б', evidence: null, resumeCommand: 'codex resume n2' },
        { agent: 'codex' }
      ],
      page: { cursor: 'x', hasMore: true },
      truncated: { candidates: true },
      debug: { route: 'or' }
    }
  }
  const parsed = parsePage(JSON.stringify(answer))
  assert.ok(parsed.kind === 'results')
  assert.deepEqual(parsed.hits.map((item) => [item.sessionId, item.chatId, item.snippet, item.resume, item.updatedAt]), [
    ['n1', 'c1', '[[а]]', null, Date.UTC(2026, 0, 2, 3, 4, 5)],
    ['n2', null, null, 'codex resume n2', null]
  ])
  assert.deepEqual([parsed.cursor, parsed.partial], ['x', true])
  assert.throws(() => parsePage(JSON.stringify({ ok: false, error: { message: 'нет связи' } })), /нет связи/)
})

test('индекс строится, если файлов в очереди много или первого прохода ещё не было', () => {
  const at = (result: object) => parseStatus(JSON.stringify({ ok: true, result: { enabled: true, filesIndexed: 1000, ...result } }))
  assert.equal(at({ filesDue: 3, lastSweepCompletedAt: 1 }).building, false)
  assert.deepEqual(at({ filesDue: 400, lastSweepCompletedAt: 1 }), { enabled: true, building: true, left: 400 })
  assert.equal(at({ filesDue: 0, lastSweepCompletedAt: null }).building, true)
})

test('кусок переписки укорачивается вокруг совпадения', () => {
  const long = `${'слово '.repeat(80)}[[салфетка]] ${'хвост '.repeat(80)}`
  const cut = clip(long)
  assert.ok(cut.length <= 222 && cut.includes('[[салфетка]]') && cut.startsWith('…') && cut.endsWith('…'))
  assert.equal(clip('а\n\n б'), 'а б')
  assert.equal(cleanQuery('  а\u0000\n б '), 'а б')
  assert.equal(cleanQuery('я'.repeat(500)).length, 200)
})
