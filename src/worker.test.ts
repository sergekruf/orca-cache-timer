import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { CacheInfo } from './logs'
import type { Exec } from './remote'
import * as main from './worker'

const info = (patch: Partial<CacheInfo> = {}): CacheInfo => ({
  model: 'claude-opus-5-5',
  cache: 'exact',
  ttlMs: 3_600_000,
  lastAt: 1000,
  cachedTokens: 187_000,
  note: null,
  ...patch
})

const chat = {
  sessionId: 'aaaaaaaa-0000-0000-0000-000000000001',
  nativeId: 'native-claude-1',
  agent: 'claude',
  model: 'claude-fable-5-2',
  title: 'Каталог товаров',
  workspaceId: 'repo1::/Users/me/site',
  home: '/Users/me/.claude',
  updatedAt: 500
}

const SITE = 'repo1::/Users/me/site'
/** Профиль Orca: в фокусе `worktree`, в каждом пространстве активна вкладка чата `active[…]`. */
const profile = (worktree: string, active: Record<string, string>) => ({
  state: {
    activeWorktreeId: worktree,
    activeGroups: {},
    groups: Object.fromEntries(
      Object.entries(active).map(([key, id]) => [key, [{ id: 'g', activeTabId: `structured-agent-session-${id}` as string | null }]])
    ),
    chats: {} as Record<string, string>,
    listed: [] as string[]
  },
  view: 'terminal' as string | null
})

function host(extra: { id: string; path: string }[] = []) {
  return mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-site',
            kind: 'worktree',
            name: 'master',
            project: 'Сайт',
            path: '/Users/me/site',
            branch: 'master',
            hostId: 'local'
          },
          ...extra.map((w) => ({ ...w, kind: 'worktree' as const, name: w.id, project: 'Магазин', branch: 'main', hostId: 'local' }))
        ],
        truncated: false
      },
      'workspace.open': { opened: true },
      'terminal.focus': { focused: true },
      'agents.list': {
        agents: [
          {
            terminalId: 't9',
            title: 'codex в терминале',
            agent: 'codex',
            state: 'done',
            stateStartedAt: 3000,
            sessionId: 'native-codex-9'
          }
        ]
      }
    }
  })
}

test('связывает чаты Orca с логами и сортирует по свежести ответа', async () => {
  let clock = 100_000
  const reads: string[] = []
  main.setDeps({
    now: () => clock,
    readSessions: async () => [
      chat,
      { ...chat, sessionId: 'bbbbbbbb-0000-0000-0000-000000000002', nativeId: null, title: 'Пустой' }
    ],
    logs: {
      read: (agent, id) => {
        reads.push(`${agent}:${id}`)
        return agent === 'codex'
          ? info({ model: 'gpt-6.2-astra', cache: 'approx', ttlMs: 600_000, lastAt: 3000 })
          : info()
      }
    }
  })
  const worker = await mountWorker(main, { host: host() })
  const first = await worker.request('sessions.list')
  assert.deepEqual(
    first.rows.map((row) => [row.title, row.agent, row.model, row.project, row.workspaceId, row.cache]),
    [
      ['codex в терминале', 'codex', 'gpt-6.2-astra', 'Сайт', 'ws-site', 'approx'],
      ['Каталог товаров', 'claude', 'claude-opus-5-5', 'Сайт', 'ws-site', 'exact'],
      ['Пустой', 'claude', 'claude-fable-5-2', 'Сайт', 'ws-site', 'unknown']
    ]
  )
  assert.equal(first.rows[2].note, 'агент ещё не начал сессию')
  assert.deepEqual(first.warnings, [])
  assert.deepEqual(reads, ['claude:native-claude-1', 'codex:native-codex-9'])

  // Раньше 10 секунд логи не перечитываются.
  clock += 9_000
  assert.equal(await worker.request('sessions.list'), first)
  assert.equal(reads.length, 2)
  clock += 2_000
  assert.notEqual(await worker.request('sessions.list'), first)
  assert.equal(reads.length, 4)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('событие статуса обновляет строку чата и будит панель', async () => {
  let clock = 100_000
  main.setDeps({ now: () => clock, readSessions: async () => [chat], logs: { read: () => info() } })
  const worker = await mountWorker(main, { host: host() })
  await worker.request('sessions.list')
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: `structured-agent-session-${chat.sessionId}:11111111-2222-3333-4444-555555555555`,
    state: 'working',
    receivedAt: 101_000
  })
  assert.deepEqual(
    worker.posts.filter((post) => post.event === 'sessions.stale'),
    [{ event: 'sessions.stale', payload: { at: 101_000 } }]
  )
  clock += 11_000
  const next = await worker.request('sessions.list')
  assert.equal(next.rows.find((row) => row.id === chat.sessionId)?.state, 'working')
  // Снимок несёт среднюю нагрузку: 11 с без работающих, потом замер с одной сессией Claude.
  assert.deepEqual(next.load, { windowMs: 3_600_000, observedMs: 11_000, avg: {} })
  clock += 11_000
  const third = await worker.request('sessions.list')
  assert.equal(third.load?.observedMs, 22_000)
  assert.equal(third.load?.avg.claude, 0.5)
  await worker.deactivate()
})

test('открывает рабочее пространство сессии и её терминал', async () => {
  main.setDeps({
    now: () => 1,
    readSessions: async () => [chat],
    logs: { read: () => info() },
    tabs: { read: async () => profile(SITE, { [SITE]: chat.sessionId }) }
  })
  const mock = host()
  const worker = await mountWorker(main, { host: mock })
  await worker.request('sessions.list')
  assert.deepEqual(await worker.request('sessions.open', { id: chat.sessionId }), { opened: true })
  assert.deepEqual(await worker.request('sessions.open', { id: 'native-codex-9' }), { opened: true })
  assert.deepEqual(mock.callsOf('workspace.open').length, 2)
  assert.deepEqual(mock.callsOf('terminal.focus').length, 1)
  assert.equal((await worker.request('sessions.open', { id: 'нет такой' })).opened, false)
  // Терминал не показан — это не «открыто».
  mock.respond('terminal.focus', { focused: false })
  assert.deepEqual(await worker.request('sessions.open', { id: 'native-codex-9' }), {
    opened: false,
    reason: 'Orca не показала терминал этой сессии'
  })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('без базы Orca: короткое предупреждение без путей и SQL, подробности в журнале, агенты из host API', async () => {
  main.setDeps({
    now: () => 1,
    sleep: async () => {},
    readSessions: async () => {
      throw new Error('agent-session-domain.db: unable to open database file (встроенный модуль: select …)')
    },
    logs: { read: () => info({ model: null, cache: 'unknown', ttlMs: null, note: 'файл лога не найден' }) }
  })
  const worker = await mountWorker(main, { host: host() })
  const snapshot = await worker.request('sessions.list')
  assert.deepEqual(snapshot.warnings, [main.DB_DOWN])
  assert.ok(!/select|\.db|\//.test(main.DB_DOWN))
  assert.deepEqual(
    snapshot.rows.map((row) => [row.title, row.model]),
    [['codex в терминале', null]]
  )
  assert.equal(worker.logs.filter((line) => line.includes('unable to open database file')).length, 1)
  await worker.deactivate()
})

test('разовый сбой базы Orca: повтор, потом прежний список; панель сама приходит в норму', async () => {
  let clock = 100_000
  let fails = 0
  main.setDeps({
    now: () => clock,
    sleep: async () => {},
    readSessions: async () => {
      if (fails > 0) {
        fails--
        throw new Error('unable to open database file')
      }
      return [chat]
    },
    readServiceChats: () => new Set(),
    logs: { read: () => info() },
    tabs: { read: async () => profile(SITE, {}) }
  })
  const worker = await mountWorker(main, { host: host() })
  const list = async () => {
    clock += 11_000
    const snapshot = await worker.request('sessions.list')
    return [snapshot.warnings, snapshot.rows.find((row) => row.id === chat.sessionId)?.model ?? null]
  }
  assert.deepEqual(await list(), [[], 'claude-opus-5-5'])
  // Две неудачи подряд: третья попытка того же снимка удалась.
  fails = 2
  assert.deepEqual(await list(), [[], 'claude-opus-5-5'])
  // База не читается совсем: панель показывает прежний список без предупреждения…
  fails = Infinity
  assert.deepEqual(await list(), [[], 'claude-opus-5-5'])
  assert.deepEqual(await list(), [[], 'claude-opus-5-5'])
  // …но не дольше пяти минут.
  clock += main.KEEP_CHATS
  assert.deepEqual(await list(), [[main.DB_DOWN], null])
  fails = 0
  assert.deepEqual(await list(), [[], 'claude-opus-5-5'])
  const logged = worker.logs.filter((line) => /база сессий Orca/.test(line))
  assert.equal(logged.length, 2)
  assert.match(logged[1], /снова читается/)
  await worker.deactivate()
})

test('одна сессия, отданная host API дважды, показывается один раз строкой чата', async () => {
  const agent = {
    terminalId: null,
    title: null,
    agent: 'claude',
    state: 'done' as const,
    stateStartedAt: 2000,
    sessionId: chat.nativeId
  }
  const mock = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-site',
            kind: 'worktree',
            name: 'master',
            project: 'Сайт',
            path: '/Users/me/site',
            branch: 'master',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      // Тот же id сессии агента дважды, плюс терминальный агент, тоже дважды.
      'agents.list': {
        agents: [
          agent,
          agent,
          { ...agent, agent: 'codex', sessionId: 'native-codex-9', title: 'codex в терминале' },
          { ...agent, agent: 'codex', sessionId: 'native-codex-9', title: null }
        ]
      }
    }
  })
  const reads: string[] = []
  main.setDeps({
    now: () => 1,
    readSessions: async () => [chat],
    logs: {
      read: (kind, id) => {
        reads.push(`${kind}:${id}`)
        return info()
      }
    }
  })
  const worker = await mountWorker(main, { host: mock })
  const snapshot = await worker.request('sessions.list')
  assert.deepEqual(
    snapshot.rows.map((row) => [row.id, row.title]),
    [
      [chat.sessionId, 'Каталог товаров'],
      ['native-codex-9', 'codex в терминале']
    ]
  )
  assert.deepEqual(reads, ['claude:native-claude-1', 'codex:native-codex-9'])
  await worker.deactivate()
})

/** Вместо программ: записывает запуски ssh и отвечает, как сервер с одной сессией. */
function sshStub() {
  const ssh: string[][] = []
  const signals: (AbortSignal | undefined)[] = []
  const others: string[] = []
  const exec: Exec = async (file, args, options) => {
    if (file === '/usr/bin/ssh') {
      ssh.push(args)
      signals.push(options.signal)
      return JSON.stringify({
        sessions: [
          {
            sessionId: 'remote-chat-1', nativeId: 'remote-native-1', agent: 'claude', title: 'Разбор отзывов',
            workspaceId: 'proj::/home/demo/agents', updatedAt: 200_000, turn: 'settled', lines: null, note: null
          }
        ]
      })
    }
    others.push(args.join(' '))
    return JSON.stringify({
      result: {
        environments: [{ id: 'env-1', name: 'Демо-сервер - example.com' }],
        agents: [{ orcaSessionId: 'remote-chat-1', repo: 'Демо-сервер', workspace: 'Демо-сервер', state: 'done' }]
      }
    })
  }
  return { ssh, signals, others, exec, hosts: () => ssh.map((args) => args[args.indexOf('--') + 1]) }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

test('без настройки ssh не запускается ни разу, вписанный сервер без включения — тоже', async () => {
  let clock = 100_000
  const stub = sshStub()
  main.setDeps({ now: () => clock, readSessions: async () => [chat], logs: { read: () => info() }, exec: stub.exec })
  const worker = await mountWorker(main, { host: host() })
  const poll = async () => {
    for (let i = 0; i < 3; i++) {
      clock += 60_000
      await worker.request('sessions.list')
      await settle()
    }
  }
  await poll()
  assert.deepEqual((await worker.request('sessions.list')).ssh, { enabled: false, hosts: [] })
  // Включить пустой список нельзя.
  assert.deepEqual((await worker.request('ssh.change', { action: 'enable' })).ssh, { enabled: false, hosts: [] })
  await poll()
  // Адрес вписан, но опрос не включён.
  const added = await worker.request('ssh.change', { action: 'add', host: ' demo@example.com ' })
  assert.deepEqual(added, { ssh: { enabled: false, hosts: ['demo@example.com'] } })
  await poll()
  assert.deepEqual(stub.ssh, [])
  assert.deepEqual(stub.others, [])
  await worker.deactivate()
})

test('с включённой настройкой ssh идёт только на вписанные серверы, не чаще раза в 30 секунд', async () => {
  let clock = 100_000
  const stub = sshStub()
  main.setDeps({ now: () => clock, readSessions: async () => [chat], logs: { read: () => info() }, exec: stub.exec })
  const worker = await mountWorker(main, { host: host() })
  await worker.request('ssh.change', { action: 'add', host: 'demo@example.com' })
  await worker.request('ssh.change', { action: 'enable' })
  // Сервер читается в фоне; когда он ответил, воркер будит панель и пересобирает снимок.
  await worker.request('sessions.list')
  await settle()
  assert.ok(worker.posts.some((post) => post.event === 'sessions.stale'))
  const next = await worker.request('sessions.list')
  const row = next.rows.find((r) => r.id === 'remote-chat-1')
  assert.deepEqual(
    row && [row.title, row.project, row.host, row.state, row.workspaceId],
    ['Разбор отзывов', 'Демо-сервер', 'example.com', 'done', null]
  )
  assert.equal(next.rows[0].id, 'remote-chat-1')
  assert.deepEqual(next.ssh, { enabled: true, hosts: ['demo@example.com'] })

  clock += 11_000
  await worker.request('sessions.list')
  await settle()
  assert.deepEqual(stub.hosts(), ['example.com'])
  clock += 30_000
  await worker.request('sessions.list')
  await settle()
  assert.deepEqual(stub.hosts(), ['example.com', 'example.com'])
  assert.deepEqual(stub.ssh[0].slice(-6), ['-l', 'demo', '--', 'example.com', 'python3', '-'])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('выключение и удаление сервера останавливают опрос и обрывают запущенный ssh', async () => {
  let clock = 100_000
  const stub = sshStub()
  let hang = false
  main.setDeps({
    now: () => clock,
    readSessions: async () => [chat],
    logs: { read: () => info() },
    exec: async (file, args, options) => {
      const out = await stub.exec(file, args, options)
      if (!hang || file !== '/usr/bin/ssh') return out
      return new Promise<string>((_, reject) => options.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    }
  })
  const worker = await mountWorker(main, { host: host() })
  const poll = async () => {
    clock += 60_000
    await worker.request('sessions.list')
    await settle()
    return worker.request('sessions.list')
  }
  await worker.request('ssh.change', { action: 'add', host: 'example.com' })
  await worker.request('ssh.change', { action: 'add', host: 'example.org' })
  await worker.request('ssh.change', { action: 'enable' })
  await poll()
  assert.deepEqual(stub.hosts(), ['example.com', 'example.org'])

  await worker.request('ssh.change', { action: 'remove', host: 'example.org' })
  await poll()
  assert.deepEqual(stub.hosts(), ['example.com', 'example.org', 'example.com'])

  hang = true
  await poll()
  assert.equal(stub.signals.at(-1)?.aborted, false)
  const off = await worker.request('ssh.change', { action: 'disable' })
  assert.deepEqual(off.ssh, { enabled: false, hosts: ['example.com'] })
  assert.equal(stub.signals.at(-1)?.aborted, true)
  const runs = stub.ssh.length
  const others = stub.others.length
  await poll()
  const last = await poll()
  assert.equal(stub.ssh.length, runs)
  assert.equal(stub.others.length, others)
  assert.equal(last.rows.some((r) => r.host), false)
  assert.deepEqual(last.warnings, [])

  // Удалён последний сервер — опрос выключен, и новый адрес сам его не запустит.
  await worker.request('ssh.change', { action: 'enable' })
  await worker.request('ssh.change', { action: 'remove', host: 'example.com' })
  const again = await worker.request('ssh.change', { action: 'add', host: 'example.net' })
  assert.deepEqual(again.ssh, { enabled: false, hosts: ['example.net'] })
  await worker.deactivate()
})

test('плохой адрес отклоняется с причиной и в ssh не попадает', async () => {
  const stub = sshStub()
  main.setDeps({ now: () => 1, readSessions: async () => [chat], logs: { read: () => info() }, exec: stub.exec })
  const worker = await mountWorker(main, { host: host() })
  for (const bad of ['-oProxyCommand=touch /tmp/x', '-x', 'demo@-x', 'example.com -p 22', 'example.com;id']) {
    const answer = await worker.request('ssh.change', { action: 'add', host: bad })
    assert.match(answer.reason ?? '', /Адрес не подходит/)
    assert.deepEqual(answer.ssh.hosts, [])
  }
  await worker.request('ssh.change', { action: 'enable' })
  await worker.request('sessions.list')
  await settle()
  assert.deepEqual(stub.ssh, [])
  await worker.deactivate()
})

test('чат бота (папка ~/.orca/bots) открывается через orca bot chats open, ошибка доходит до панели', async () => {
  const botChat = {
    ...chat,
    sessionId: 'cccccccc-0000-0000-0000-000000000003',
    nativeId: 'native-bot-3',
    title: 'Сравнение моделей',
    workspaceId: 'folder:bot-1'
  }
  const mock = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'folder:bot-1', kind: 'folder', name: 'Помощник', project: null, path: '/Users/me/.orca/bots/bot', branch: null, hostId: null },
          { id: 'folder:grp', kind: 'folder', name: 'Клиенты', project: null, path: '/Users/me/clients', branch: null, hostId: null }
        ],
        truncated: false
      },
      'workspace.open': { opened: true },
      'agents.list': { agents: [] }
    }
  })
  const opened: string[] = []
  let refuse: string | null = null
  main.setDeps({
    now: () => 1,
    readSessions: async () => [botChat, { ...chat, workspaceId: 'folder:grp' }],
    logs: { read: () => info() },
    tabs: { read: async () => profile('folder:grp', { 'folder:grp': chat.sessionId }) },
    openBotChat: async (bot, id) => {
      if (refuse) throw new Error(refuse)
      opened.push(`${bot}:${id}`)
    }
  })
  const worker = await mountWorker(main, { host: mock })
  const snapshot = await worker.request('sessions.list')
  assert.deepEqual(
    snapshot.rows.map((row) => [row.title, row.workspace, row.workspaceId, row.bot]),
    [
      ['Сравнение моделей', 'Помощник', 'folder:bot-1', 'Помощник'],
      ['Каталог товаров', 'Клиенты', 'folder:grp', null]
    ]
  )
  const answer = await worker.request('sessions.open', { id: botChat.sessionId })
  assert.deepEqual(answer, { opened: true })
  assert.deepEqual(opened, [`Помощник:${botChat.sessionId}`])
  assert.equal(mock.callsOf('workspace.open').length, 0)
  refuse = 'Orca не ответила за 20 секунд'
  assert.deepEqual(await worker.request('sessions.open', { id: botChat.sessionId }), {
    opened: false,
    reason: 'Orca не ответила за 20 секунд'
  })
  assert.deepEqual(await worker.request('sessions.open', { id: chat.sessionId }), { opened: true })
  await worker.deactivate()
})

test('папка бота: только ~/.orca/bots/<бот>, не любая папка', () => {
  assert.ok(main.isBotFolder('folder', '/Users/me/.orca/bots/bot'))
  assert.ok(main.isBotFolder('folder', 'C:\\Users\\me\\.orca\\bots\\bot-2\\'))
  assert.ok(!main.isBotFolder('worktree', '/Users/me/.orca/bots/bot'))
  assert.ok(!main.isBotFolder('folder', '/Users/me/.orca/bots'))
  assert.ok(!main.isBotFolder('folder', '/Users/me/projects/bots/bot'))
})

test('не прочитано: отметка Orca на свежем чате, пометка через CLI или в хранилище, снимается открытием, ответом и Orca', async () => {
  const older = { ...chat, sessionId: 'aaaaaaaa-0000-0000-0000-00000000000a', nativeId: 'n-a', title: 'Старый чат' }
  const newer = { ...chat, sessionId: 'aaaaaaaa-0000-0000-0000-00000000000b', nativeId: 'n-b', title: 'Свежий чат' }
  const botChat = { ...chat, sessionId: 'cccccccc-0000-0000-0000-00000000000c', nativeId: 'n-c', title: 'Чат бота', workspaceId: 'folder:bot-1' }
  let siteUnread = true
  const lastAt: Record<string, number> = { 'n-a': 1000, 'n-b': 2000, 'n-c': 500 }
  const mock = mockHost({
    results: {
      'workspace.list': (params: { includeStatus?: boolean } | undefined) => ({
        workspaces: [
          { id: 'ws-site', kind: 'worktree', name: 'master', project: 'Сайт', path: '/Users/me/site', branch: 'master', hostId: 'local',
            ...(params?.includeStatus ? { status: { state: 'done', unread: siteUnread, terminalCount: 1, lastActivityAt: 2000 } } : {}) },
          { id: 'folder:bot-1', kind: 'folder', name: 'Помощник', project: null, path: '/Users/me/.orca/bots/bot', branch: null, hostId: null,
            ...(params?.includeStatus ? { status: { state: 'done', unread: false, terminalCount: 1, lastActivityAt: 500 } } : {}) }
        ],
        truncated: false
      }),
      'workspace.open': { opened: true },
      'agents.list': { agents: [] }
    }
  })
  let clock = 100_000
  const cli: string[] = []
  main.setDeps({
    now: () => clock,
    readSessions: async () => [older, newer, botChat],
    logs: { read: (_agent, id) => info({ lastAt: lastAt[id] }) },
    openBotChat: async () => {},
    setWorkspaceUnread: async (id, unread) => {
      cli.push(`${id} ${unread ? 'unread' : 'read'}`)
      if (id === 'ws-site') siteUnread = unread
    }
  })
  const worker = await mountWorker(main, { host: mock })
  const unread = async () => {
    const snap = await worker.request('sessions.list')
    return Object.fromEntries(snap.rows.map((row) => [row.title, row.unread ?? null]))
  }

  // Orca пометила пространство: значок на самом свежем его чате.
  assert.deepEqual(await unread(), { 'Свежий чат': 'orca', 'Старый чат': null, 'Чат бота': null })
  assert.deepEqual(mock.callsOf('workspace.list')[0], { includeStatus: true })

  // Чат проекта — через Orca (CLI), чат бота — только в хранилище плагина.
  assert.deepEqual(await worker.request('sessions.mark', { ids: [older.sessionId, botChat.sessionId], unread: true }), { ok: true })
  assert.deepEqual(cli, ['ws-site unread'])
  assert.deepEqual(mock.data().storage[main.MARKS_KEY], {
    [older.sessionId]: { at: 100_000, workspaceId: 'ws-site', orca: true },
    [botChat.sessionId]: { at: 100_000, workspaceId: 'folder:bot-1', orca: false }
  })
  assert.deepEqual(await unread(), { 'Свежий чат': null, 'Старый чат': 'orca', 'Чат бота': 'panel' })

  // Открыли чат бота из панели — пометка снята.
  assert.deepEqual(await worker.request('sessions.open', { id: botChat.sessionId }), { opened: true })
  assert.equal((await unread())['Чат бота'], null)

  // «Пометить прочитанным» снимает и отметку Orca у пространства.
  assert.deepEqual(await worker.request('sessions.mark', { ids: [older.sessionId], unread: false }), { ok: true })
  assert.deepEqual(cli, ['ws-site unread', 'ws-site read'])
  assert.deepEqual(await unread(), { 'Свежий чат': null, 'Старый чат': null, 'Чат бота': null })

  // Новый ответ в чате после пометки снимает её.
  await worker.request('sessions.mark', { ids: [botChat.sessionId], unread: true })
  assert.equal((await unread())['Чат бота'], 'panel')
  lastAt['n-c'] = clock + 5_000
  clock += 11_000
  assert.equal((await unread())['Чат бота'], null)
  assert.deepEqual(mock.data().storage[main.MARKS_KEY], {})

  // Агент снова заработал — тоже новая активность.
  await worker.request('sessions.mark', { ids: [botChat.sessionId], unread: true })
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: `structured-agent-session-${botChat.sessionId}:11111111-2222-3333-4444-555555555555`,
    state: 'working',
    receivedAt: clock + 1
  })
  assert.equal((await unread())['Чат бота'], null)

  // Пространство прочитали в самой Orca — пометка, поставленная через неё, уходит.
  await worker.request('sessions.mark', { ids: [newer.sessionId], unread: true })
  assert.equal((await unread())['Свежий чат'], 'orca')
  siteUnread = false
  clock += 11_000
  assert.equal((await unread())['Свежий чат'], null)
  assert.deepEqual(mock.data().storage[main.MARKS_KEY], {})
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('пометки из хранилища переживают перезапуск; Orca не пометила — пометка остаётся в панели с причиной', async () => {
  const mock = mockHost({
    storage: { [main.MARKS_KEY]: { [chat.sessionId]: { at: 5, workspaceId: 'ws-site', orca: false }, bad: { at: 'x' } } },
    results: {
      'workspace.list': { workspaces: [{ id: 'ws-site', kind: 'worktree', name: 'master', project: 'Сайт', path: '/Users/me/site', branch: 'master', hostId: 'local' }], truncated: false },
      'agents.list': { agents: [] }
    }
  })
  const other = { ...chat, sessionId: 'dddddddd-0000-0000-0000-00000000000d', nativeId: 'n-d' }
  main.setDeps({
    now: () => 10,
    readSessions: async () => [chat, other],
    logs: { read: () => info({ lastAt: 1 }) },
    setWorkspaceUnread: async () => {
      throw new Error('CLI Orca не найден (команда orca)')
    }
  })
  const worker = await mountWorker(main, { host: mock })
  const first = await worker.request('sessions.list')
  assert.equal(first.rows.find((row) => row.id === chat.sessionId)?.unread, 'panel')
  const answer = await worker.request('sessions.mark', { ids: [other.sessionId], unread: true })
  assert.equal(answer.ok, true)
  assert.match(answer.reason ?? '', /^Orca не пометила пространство \(CLI Orca не найден/)
  const next = await worker.request('sessions.list')
  assert.equal(next.rows.find((row) => row.id === other.sessionId)?.unread, 'panel')
  await worker.deactivate()
})

test('открытый сейчас чат: вкладка из профиля Orca, свежее событие workspace.changed главнее', async () => {
  let clock = 100_000
  const state = {
    activeWorktreeId: 'repo1::/Users/me/site' as string | null,
    activeGroups: { 'repo1::/Users/me/site': 'g1' } as Record<string, string>,
    groups: {
      'repo1::/Users/me/site': [{ id: 'g1', activeTabId: `structured-agent-session-${chat.sessionId}` as string | null }],
      'repo2::/Users/me/shop': [{ id: 'g2', activeTabId: 'terminal-7' }]
    } as Record<string, { id: string; activeTabId: string | null }[]>,
    chats: {} as Record<string, string>,
    listed: [] as string[]
  }
  let view: string | null = 'terminal'
  main.setDeps({
    now: () => clock,
    readSessions: async () => [chat],
    logs: { read: () => info() },
    tabs: { read: async () => ({ state, view }) }
  })
  const mock = host([{ id: 'ws-shop', path: '/Users/me/shop' }])
  const worker = await mountWorker(main, { host: mock })
  await worker.request('sessions.list')
  // Первое событие при подписке — текущий фокус; пока он свежий, профиль не нужен для пространства.
  clock += 5_000
  assert.deepEqual(await worker.request('sessions.current'), { workspaceId: 'ws-site', sessionId: chat.sessionId })

  // Переключились в сайдбаре: событие пришло, профиль Orca ещё старый.
  await worker.emit('workspace.changed', { context: { workspaceId: 'ws-shop', branch: 'main', displayName: 'shop', terminals: [] } })
  assert.deepEqual(worker.posts.at(-1), { event: 'sessions.focus', payload: { at: 105_000 } })
  assert.deepEqual(await worker.request('sessions.current'), { workspaceId: 'ws-shop', sessionId: null })
  // Через несколько секунд верим профилю.
  clock += 5_000
  assert.deepEqual(await worker.request('sessions.current'), { workspaceId: 'ws-site', sessionId: chat.sessionId })
  // Переоткрытый чат: в id вкладки нет сессии, её называет список вкладок.
  state.groups['repo1::/Users/me/site'][0].activeTabId = 'agent-chat-tab-v1-77'
  state.chats['agent-chat-tab-v1-77'] = 'aaaaaaaa-0000-0000-0000-000000000099'
  assert.deepEqual(await worker.request('sessions.current'), {
    workspaceId: 'ws-site',
    sessionId: 'aaaaaaaa-0000-0000-0000-000000000099'
  })
  // Настройки Orca: открыт не чат.
  view = 'settings'
  assert.equal(await worker.request('sessions.current'), null)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('клик по чату: открыт только тот, что на экране; иначе причина, и отметка «не прочитано» остаётся', async () => {
  const first = { ...chat, sessionId: 'aaaaaaaa-0000-0000-0000-00000000000a', nativeId: 'n-a', title: 'Первый' }
  const second = { ...chat, sessionId: 'aaaaaaaa-0000-0000-0000-00000000000b', nativeId: 'n-b', title: 'Второй' }
  const other = { ...chat, sessionId: 'aaaaaaaa-0000-0000-0000-00000000000c', nativeId: 'n-c', title: 'Магазин', workspaceId: 'repo2::/Users/me/shop' }
  const SHOP = 'repo2::/Users/me/shop'
  // В пространстве «Сайт» на экране первый чат, в «Магазине» последней была вкладка его чата.
  const active = { [SITE]: first.sessionId, [SHOP]: other.sessionId }
  let focused = SITE
  let readable = true
  let sleeps = 0
  const mock = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'ws-site', kind: 'worktree', name: 'master', project: 'Сайт', path: '/Users/me/site', branch: 'master', hostId: 'local' },
          { id: 'ws-shop', kind: 'worktree', name: 'main', project: 'Магазин', path: '/Users/me/shop', branch: 'main', hostId: 'local' }
        ],
        truncated: false
      },
      'workspace.open': { opened: true },
      'agents.list': { agents: [] }
    }
  })
  main.setDeps({
    now: () => 100_000,
    readSessions: async () => [first, second, other],
    logs: { read: () => info() },
    setWorkspaceUnread: async () => {
      throw new Error('нет CLI')
    },
    tabs: {
      read: async () => {
        if (!readable) throw new Error('профиль Orca не найден')
        return profile(focused, active)
      }
    },
    sleep: async () => {
      // Профиль Orca отстаёт от экрана: смена пространства видна с третьей проверки.
      if (++sleeps === 2) focused = SHOP
    }
  })
  const worker = await mountWorker(main, { host: mock })
  await worker.request('sessions.list')
  await worker.request('sessions.mark', { ids: [first.sessionId, second.sessionId, other.sessionId], unread: true })
  const unread = async () =>
    (await worker.request('sessions.list')).rows.filter((row) => row.unread).map((row) => row.title)

  // Чат уже на экране: открыт сразу, без ожидания.
  assert.deepEqual(await worker.request('sessions.open', { id: first.sessionId }), { opened: true })
  assert.equal(sleeps, 0)
  assert.deepEqual(await unread(), ['Второй', 'Магазин'])

  // Чат другого пространства, который был в нём последним.
  assert.deepEqual(await worker.request('sessions.open', { id: other.sessionId }), { opened: true })
  assert.equal(sleeps, 2)
  assert.deepEqual(await unread(), ['Второй'])

  // Второй чат того же пространства: Orca вкладку не переключила.
  focused = SITE
  const missed = await worker.request('sessions.open', { id: second.sessionId })
  assert.equal(missed.opened, false)
  assert.match(missed.reason ?? '', /на другой вкладке\. Выберите «Второй»/)
  assert.deepEqual(await unread(), ['Второй'])
  assert.deepEqual(await worker.request('sessions.current'), { workspaceId: 'ws-site', sessionId: first.sessionId })

  // Профиль не прочитан и отказ самой Orca — тоже не «открыто».
  readable = false
  assert.match((await worker.request('sessions.open', { id: second.sessionId })).reason ?? '', /узнать не удалось/)
  readable = true
  mock.respond('workspace.open', () => {
    throw new Error('окно Orca закрыто')
  })
  assert.deepEqual(await worker.request('sessions.open', { id: second.sessionId }), {
    opened: false,
    reason: 'окно Orca закрыто'
  })
  assert.deepEqual(await unread(), ['Второй'])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

const BOT = 'folder:bot-1'
const botChat = (n: number, title: string, patch: Partial<typeof chat> = {}) => ({
  ...chat,
  sessionId: `cccccccc-0000-0000-0000-00000000000${n}`,
  nativeId: `native-bot-${n}`,
  title,
  workspaceId: BOT,
  ...patch
})
const botHost = (agents: unknown[] = []) =>
  mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          { id: BOT, kind: 'folder', name: 'Помощник', project: null, path: '/Users/me/.orca/bots/bot', branch: null, hostId: null }
        ],
        truncated: false
      },
      'workspace.open': { opened: true },
      'agents.list': { agents } as never
    }
  })

test('служебные чаты Orca скрыты и не возвращаются строкой агента; чат владельца с тем же названием остаётся', async () => {
  const service = botChat(1, 'Tidy-up')
  const own = botChat(2, 'Tidy-up')
  const agent = { terminalId: null, title: 'Tidy-up', agent: 'claude', state: 'done', stateStartedAt: 1 }
  let ids = new Set([service.sessionId, 'cccccccc-0000-0000-0000-000000000009'])
  let clock = 100_000
  main.setDeps({
    now: () => clock,
    readSessions: async () => [service, own],
    readServiceChats: () => ids,
    logs: { read: () => info() },
    tabs: {
      read: async () => {
        throw new Error('профиль Orca не найден')
      }
    }
  })
  const mock = botHost([
    { ...agent, sessionId: service.nativeId },
    // Служебный чат, у которого вкладки нет вовсе.
    { ...agent, sessionId: 'cccccccc-0000-0000-0000-000000000009' }
  ])
  const worker = await mountWorker(main, { host: mock })
  const shown = async () => (await worker.request('sessions.list')).rows.map((row) => row.id)
  assert.deepEqual(await shown(), [own.sessionId])
  // Список служебных чатов не прочитан: показываем всё.
  ids = new Set()
  clock += 20_000
  assert.ok((await shown()).includes(service.sessionId))
  await worker.deactivate()
})

test('чат без вкладки скрыт, только если это точно: профиль прочитан, пространство в нём есть, чат не новый', async () => {
  const open = botChat(1, 'Открытый')
  const gone = botChat(2, 'Без вкладки')
  const fresh = botChat(3, 'Новый', { updatedAt: 999_000 })
  const elsewhere = botChat(4, 'Пространства нет в профиле', { workspaceId: 'folder:unknown' })
  let clock = 1_000_000
  let state = { ...profile(BOT, {}).state, chats: { 'agent-chat-tab-v1-1': open.sessionId } as Record<string, string>, listed: [BOT] }
  let readable = true
  main.setDeps({
    now: () => clock,
    readSessions: async () => [open, gone, fresh, elsewhere],
    readServiceChats: () => new Set(),
    logs: { read: () => info() },
    tabs: {
      read: async () => {
        if (!readable) throw new Error('профиль Orca не найден')
        return { state, view: 'terminal' }
      }
    }
  })
  const worker = await mountWorker(main, { host: botHost() })
  const shown = async () => {
    clock += 11_000
    return (await worker.request('sessions.list')).rows.map((row) => row.title)
  }
  assert.deepEqual(await shown(), ['Открытый', 'Новый', 'Пространства нет в профиле'])
  // Профиль не прочитан или в нём не нашлось ни одного чата — не прячем ничего.
  readable = false
  assert.equal((await shown()).length, 4)
  readable = true
  state = { ...state, chats: {} }
  assert.equal((await shown()).length, 4)
  await worker.deactivate()
})

test('чат бота закрылся перед кликом: «Чат закрыт», карточка исчезает и возвращается, если чат снова ожил', async () => {
  const closed = botChat(1, 'Закрытый')
  const other = botChat(2, 'Другой')
  let clock = 100_000
  main.setDeps({
    now: () => clock,
    readSessions: async () => [closed, other],
    readServiceChats: () => new Set(),
    logs: { read: () => info() },
    tabs: { read: async () => profile(BOT, {}) },
    openBotChat: async (bot, id) => {
      throw new Error(`${bot} has no chat ${id}. \`orca bot chats --bot "${bot}" --all\` lists them.`)
    }
  })
  const worker = await mountWorker(main, { host: botHost() })
  const shown = async () => (await worker.request('sessions.list')).rows.map((row) => row.title)
  assert.deepEqual(await shown(), ['Закрытый', 'Другой'])
  assert.deepEqual(await worker.request('sessions.open', { id: closed.sessionId }), {
    opened: false,
    closed: true,
    reason: 'Чат закрыт'
  })
  // Снимок собирается заново, не дожидаясь 10 секунд.
  assert.deepEqual(await shown(), ['Другой'])
  closed.updatedAt = clock + 1
  clock += 20_000
  assert.deepEqual(await shown(), ['Закрытый', 'Другой'])
  await worker.deactivate()
})

test('обычный чат закрылся перед кликом: «Чат закрыт», а не совет искать его вкладку', async () => {
  const second = { ...chat, sessionId: 'aaaaaaaa-0000-0000-0000-00000000000b', nativeId: 'n-b', title: 'Второй' }
  let chats = [chat, second]
  main.setDeps({
    now: () => 100_000,
    readSessions: async () => chats,
    readServiceChats: () => new Set(),
    logs: { read: () => info() },
    tabs: { read: async () => profile(SITE, { [SITE]: chat.sessionId }) },
    sleep: async () => {}
  })
  const worker = await mountWorker(main, { host: host() })
  await worker.request('sessions.list')
  chats = [chat]
  assert.equal((await worker.request('sessions.open', { id: second.sessionId })).closed, true)
  assert.ok(!(await worker.request('sessions.list')).rows.some((row) => row.id === second.sessionId))
  await worker.deactivate()
})

test('поиск: открытый чат, чат бота, закрытая сессия; новый запрос обрывает прежний; ничего не сохраняется', async () => {
  const BOT_CHAT = 'cccccccc-0000-0000-0000-000000000001'
  const opened: string[] = []
  const found = (patch: object) => ({
    agent: 'claude', sessionId: 'n', title: 'Без имени', cwd: null, updatedAt: 1, snippet: '[[семена]]', saidAt: null, chatId: null,
    workspaceId: null, resume: null, ...patch
  })
  let hold: Promise<void> | null = null
  main.setDeps({
    now: () => 100_000,
    readSessions: async () => [chat],
    readServiceChats: () => new Set(['service']),
    readTitles: async () => [],
    logs: { read: () => info() },
    tabs: { read: async () => profile(SITE, { [SITE]: chat.sessionId }) },
    sleep: async () => {},
    openBotChat: async (bot, id) => void opened.push(`${bot}:${id}`),
    index: {
      status: async () => ({ enabled: true, building: true, left: 300 }),
      ask: async (query, _cursor, signal) => {
        if (hold) await hold
        if (signal.aborted) throw new Error('aborted')
        return {
          kind: 'results', cursor: null, route: 'or', repaired: [], partial: false,
          hits: query !== 'семена' ? [] : [
            found({ sessionId: chat.nativeId, chatId: chat.sessionId, workspaceId: SITE, updatedAt: 9 }),
            found({ sessionId: 'n2', chatId: BOT_CHAT, workspaceId: 'folder:bot', title: 'Чат бота', updatedAt: 8 }),
            found({ sessionId: 'n3', cwd: '/Users/me/old-shop', title: 'Терминал', resume: 'codex resume n3', updatedAt: 7 }),
            found({ sessionId: 'n4', chatId: 'service', title: 'Служебный' })
          ]
        }
      }
    }
  })
  const worker = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.list': {
          workspaces: [
            { id: SITE, kind: 'worktree', name: 'master', project: 'Сайт', path: '/Users/me/site', branch: 'master', hostId: 'local' },
            { id: 'folder:bot', kind: 'folder', name: 'Орк', project: null, path: '/Users/me/.orca/bots/bot', branch: null, hostId: null }
          ],
          truncated: false
        },
        'agents.list': { agents: [] },
        'workspace.open': { opened: true }
      }
    })
  })
  const ask = (query: string, client = 'p') => worker.request('search.run', { query, client, limit: 50 })
  const answer = await ask('семена')
  assert.deepEqual(
    answer.hits.map((item) => [item.title, item.project, item.bot, item.open]),
    [
      ['Каталог товаров', 'Сайт', null, 'row'],
      ['Чат бота', null, 'Орк', 'bot'],
      ['Терминал', 'old-shop', null, 'closed']
    ]
  )
  assert.deepEqual([answer.total, answer.building], [3, 300])
  assert.deepEqual(await worker.request('search.open', { id: BOT_CHAT, bot: 'Орк' }), { opened: true, already: false })
  // Чат уже на экране: открывать нечего, и воркер так и отвечает.
  assert.deepEqual(await worker.request('search.open', { id: chat.sessionId, bot: null }), { opened: true, already: true })
  assert.deepEqual(opened, [`Орк:${BOT_CHAT}`])
  assert.equal((await worker.request('search.open', { id: 'n3', bot: null })).closed, true)
  assert.equal((await worker.request('search.open', { id: BOT_CHAT, bot: '--all' })).closed, true)

  let release = (): void => {}
  hold = new Promise((resolve) => (release = resolve))
  const first = ask('семена')
  const other = ask('семена', 'другое окно')
  const second = ask('семена')
  release()
  assert.equal((await first).state, 'cancelled')
  assert.deepEqual([(await second).total, (await other).total], [3, 3])
  // Ни запрос, ни найденное не попали в хранилище, журнал и события.
  assert.ok(!/семена|Терминал/.test(JSON.stringify([worker.host.data(), worker.logs, worker.posts])))
  await worker.deactivate()
})

test('горячая клавиша показывает панель; отказ Orca — словами', async () => {
  let refusal: string | null = null
  let shown = 0
  main.setDeps({
    openPanel: async () => {
      if (refusal) throw new Error(refusal)
      shown++
    }
  })
  const worker = await mountWorker(main, { host: botHost() })
  assert.equal(await worker.command('search'), undefined)
  assert.equal(shown, 1)
  refusal = 'нет открытого пространства'
  assert.equal(await worker.command('search'), 'Панель «Кэш сессий» не открылась: нет открытого пространства')
  await worker.deactivate()
})
