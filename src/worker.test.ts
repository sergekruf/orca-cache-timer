import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { CacheInfo } from './logs'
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

function host() {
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
          }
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
  assert.deepEqual(worker.posts, [{ event: 'sessions.stale', payload: { at: 101_000 } }])
  clock += 11_000
  const next = await worker.request('sessions.list')
  assert.equal(next.rows.find((row) => row.id === chat.sessionId)?.state, 'working')
  await worker.deactivate()
})

test('открывает рабочее пространство сессии и её терминал', async () => {
  main.setDeps({ now: () => 1, readSessions: async () => [chat], logs: { read: () => info() } })
  const mock = host()
  const worker = await mountWorker(main, { host: mock })
  await worker.request('sessions.list')
  assert.deepEqual(await worker.request('sessions.open', { id: chat.sessionId }), { opened: true })
  assert.deepEqual(await worker.request('sessions.open', { id: 'native-codex-9' }), { opened: true })
  assert.deepEqual(mock.callsOf('workspace.open').length, 2)
  assert.deepEqual(mock.callsOf('terminal.focus').length, 1)
  assert.equal((await worker.request('sessions.open', { id: 'нет такой' })).opened, false)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('без базы Orca показывает предупреждение и агентов из host API', async () => {
  main.setDeps({
    now: () => 1,
    readSessions: async () => {
      throw new Error('файл занят')
    },
    logs: { read: () => info({ model: null, cache: 'unknown', ttlMs: null, note: 'файл лога не найден' }) }
  })
  const worker = await mountWorker(main, { host: host() })
  const snapshot = await worker.request('sessions.list')
  assert.deepEqual(snapshot.warnings, [
    'База сессий Orca недоступна, модели чатов неизвестны: файл занят'
  ])
  assert.deepEqual(
    snapshot.rows.map((row) => [row.title, row.model]),
    [['codex в терминале', null]]
  )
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
