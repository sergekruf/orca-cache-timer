import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from 'orca/testing'
import { cliAgents, environmentFor, readRemote, sessionsFrom, type Exec } from './remote'
import { REMOTE_SCRIPT } from './remote-script'
import { parseAddress, parseSettings, sshArgs } from './ssh-settings'

const BAD = [
  '', ' ', '-oProxyCommand=touch /tmp/x', '-x', '--', '-l@example.com', 'demo@-oProxyCommand=x', 'demo@', '@example.com',
  'example.com -p 22', 'example.com\n-x', 'example.com\n', 'a@b@c', 'example.com;id', '$(id)', '`id`', 'example.com:0',
  'example.com:70000', 'example.com:-1', 'ssh://example.com', null, 22, ['example.com']
]

test('адрес сервера: принимается обычный, а похожий на параметр ssh отклоняется', () => {
  assert.deepEqual(parseAddress('example.com'), { user: null, host: 'example.com', port: null })
  assert.deepEqual(parseAddress('demo@203.0.113.15:2222'), { user: 'demo', host: '203.0.113.15', port: 2222 })
  assert.deepEqual(parseAddress('my_server-1'), { user: null, host: 'my_server-1', port: null })
  for (const bad of BAD) assert.equal(parseAddress(bad), null, `должен быть отклонён: ${JSON.stringify(bad)}`)
  assert.deepEqual(sshArgs({ user: 'demo', host: 'example.com', port: 2222 }), [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5',
    '-p', '2222', '-l', 'demo', '--', 'example.com'
  ])
})

test('настройка из хранилища: по умолчанию выключено, негодные адреса отброшены', () => {
  const off = { enabled: false, hosts: [] }
  for (const value of [null, undefined, 'x', 1, {}, { enabled: true }, { enabled: true, hosts: BAD }]) {
    assert.deepEqual(parseSettings(value), off)
  }
  assert.deepEqual(parseSettings({ hosts: ['example.com'] }), { enabled: false, hosts: ['example.com'] })
  assert.deepEqual(parseSettings({ enabled: 'yes', hosts: ['example.com'] }), { enabled: false, hosts: ['example.com'] })
  assert.deepEqual(parseSettings({ enabled: true, hosts: ['-x', 'example.com', 'example.com'] }), {
    enabled: true,
    hosts: ['example.com']
  })
})

test('негодный адрес не доходит ни до одной программы', async () => {
  const calls: string[] = []
  const exec: Exec = async (file) => {
    calls.push(file)
    return '{}'
  }
  const result = await readRemote('-oProxyCommand=touch /tmp/x', undefined, exec)
  assert.match(result.warning ?? '', /не годится/)
  assert.deepEqual(calls, [])
})

test('сервер без окружения Orca и ошибка ssh: сессии видны, ошибка названа', async () => {
  const session = { sessionId: 's1', nativeId: null, agent: 'claude', title: 'Чат', workspaceId: 'p::/srv/shop' }
  const alone: Exec = async (file) => {
    if (file === '/usr/bin/ssh') return JSON.stringify({ sessions: [session] })
    throw new Error('нет CLI')
  }
  const found = await readRemote('example.com', undefined, alone)
  assert.deepEqual([found.environmentId, found.warning, found.sessions[0]?.workspace], [null, null, 'shop'])
  const refused = await readRemote('example.com', undefined, async () => {
    throw new Error('Permission denied')
  })
  assert.deepEqual(refused.sessions, [])
  assert.match(refused.warning ?? '', /example\.com.*Permission denied/)
})

test('окружение Orca находится по адресу в названии, похожий адрес не подходит', () => {
  const list = { result: { environments: [{ id: 'env-15', name: 'Демо - 203.0.113.15' }, { id: 'env-1', name: 'Другой - 203.0.113.1' }] } }
  assert.equal(environmentFor(list, '203.0.113.1'), 'env-1')
  assert.equal(environmentFor(list, '203.0.113.15'), 'env-15')
  assert.equal(environmentFor(list, '203.0.113'), null)
  assert.equal(environmentFor(null, 'example.com'), null)
})

const usage = (read: number, created: number) => ({
  input_tokens: 2,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: created,
  cache_creation: { ephemeral_1h_input_tokens: created, ephemeral_5m_input_tokens: 0 }
})

test('ответ скрипта с сервера: кэш по строкам лога, названия и статус из Orca', () => {
  const agents = cliAgents({
    result: {
      agents: [
        { orcaSessionId: 's1', agent: 'claude', title: 'бот', repo: 'Демо-сервер', workspace: 'Демо-сервер', state: 'working' }
      ]
    }
  })
  const sessions = sessionsFrom(
    {
      sessions: [
        {
          sessionId: 's1',
          nativeId: 'n1',
          agent: 'claude',
          model: 'claude-opus-5-5',
          title: 'Разбор отзывов',
          workspaceId: 'proj::/home/demo/agents',
          updatedAt: 7,
          turn: 'settled',
          lines: [
            JSON.stringify({
              type: 'assistant',
              timestamp: '2026-12-09T08:13:50.553Z',
              message: { model: 'claude-opus-5-5', usage: usage(99290, 1076) }
            })
          ],
          note: null
        },
        { sessionId: 's2', nativeId: null, agent: 'claude', model: null, title: null,
          workspaceId: 'proj::/home/demo/agents', updatedAt: null, turn: 'open', lines: null,
          note: 'агент ещё не начал сессию' }
      ]
    },
    agents
  )
  assert.deepEqual(
    sessions.map((s) => [s.title, s.project, s.workspace, s.folder, s.state, s.info.cache, s.info.ttlMs, s.info.cachedTokens]),
    [
      ['Разбор отзывов', 'Демо-сервер', 'Демо-сервер', '/home/demo/agents', 'working', 'exact', 3_600_000, 100366],
      [null, null, 'agents', '/home/demo/agents', 'working', 'unknown', null, null]
    ]
  )
  assert.equal(sessions[1].info.note, 'агент ещё не начал сессию')
  assert.throws(() => sessionsFrom({ error: 'база сессий Orca на сервере не найдена' }, agents), /база сессий/)
})

function python(): string | null {
  for (const bin of ['python3', '/usr/bin/python3']) {
    try {
      execFileSync(bin, ['-c', 'import sqlite3'], { stdio: 'ignore' })
      return bin
    } catch {
      // нет такого
    }
  }
  return null
}

test('скрипт для сервера читает базу Orca и логи и ничего не меняет', async () => {
  const bin = python()
  // Без python3 на этой машине проверить скрипт нечем.
  if (!bin) return
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-timer-remote-'))
  try {
    fs.mkdirSync(path.join(home, '.orca'))
    const dbFile = path.join(home, '.orca', 'agent-session-domain.db')
    const name = 'node:sqlite'
    const sqlite = (await import(name)) as {
      DatabaseSync: new (file: string) => { exec(sql: string): void; close(): void }
    }
    const db = new sqlite.DatabaseSync(dbFile)
    const record = (id: string) =>
      JSON.stringify({
        provider: 'claude',
        options: { model: 'claude-opus-5-5' },
        conversationName: 'чат ' + id,
        location: { workspaceId: 'p::/home/me/agents' },
        accountHome: { path: path.join(home, '.claude') },
        updatedAt: 5,
        lastTurn: { state: 'settled' }
      }).replace(/'/g, "''")
    db.exec(`create table agent_session_records (session_id text primary key, record_json text,
      adopted_native_id text);
      create table agent_session_tabs (tab_id text primary key, session_id text, position integer);
      insert into agent_session_records values ('s1', '${record('s1')}', 'native-0001');
      insert into agent_session_records values ('s2', '${record('s2')}', null);
      insert into agent_session_records values ('closed', '${record('closed')}', 'native-0002');
      insert into agent_session_tabs values ('t1', 's1', 0), ('t2', 's2', 1);`)
    db.close()
    const logDir = path.join(home, '.claude', 'projects', '-home-me-agents')
    fs.mkdirSync(logDir, { recursive: true })
    const log = path.join(logDir, 'native-0001.jsonl')
    fs.writeFileSync(
      log,
      [
        JSON.stringify({ type: 'user', message: { content: 'привет' } }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-09T08:00:00.000Z',
          message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'длинный ответ' }], usage: usage(10, 20) }
        })
      ].join('\n') + '\n'
    )
    const before = fs.statSync(log).mtimeMs
    const out = execFileSync(bin, ['-'], { input: REMOTE_SCRIPT, env: { ...process.env, HOME: home } })
    const answer = JSON.parse(out.toString()) as { sessions: { sessionId: string; lines: string[] | null; note: string | null }[] }
    assert.deepEqual(answer.sessions.map((s) => s.sessionId).sort(), ['s1', 's2'])
    const s1 = answer.sessions.find((s) => s.sessionId === 's1')
    assert.equal(s1?.lines?.length, 1)
    // На машину уходит только usage, без текста ответа.
    assert.equal(s1?.lines?.[0].includes('длинный ответ'), false)
    const parsed = sessionsFrom(answer, new Map())
    assert.equal(parsed.find((s) => s.sessionId === 's1')?.info.cachedTokens, 30)
    assert.equal(answer.sessions.find((s) => s.sessionId === 's2')?.note, 'агент ещё не начал сессию')
    assert.equal(fs.statSync(log).mtimeMs, before)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
