import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from 'orca/testing'
import { cliAgents, sessionsFrom, sshArgsFor, targetsFrom } from './remote'
import { REMOTE_SCRIPT } from './remote-script'

const sshTarget = {
  id: 'ssh-1',
  label: 'Демо-сервер - 203.0.113.15',
  configHost: '203.0.113.15',
  host: '203.0.113.15',
  port: 22,
  username: 'demo',
  identityFile: '/Users/me/.ssh/id_ed25519',
  orcadFence: { environmentId: 'env-1' }
}

test('SSH-цели окружений Orca: адрес, пользователь, ключ, без вопросов', () => {
  assert.deepEqual(sshArgsFor(sshTarget), [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5',
    '-l', 'demo', '-i', '/Users/me/.ssh/id_ed25519', '203.0.113.15'
  ])
  assert.deepEqual(sshArgsFor({ host: 'srv', port: 2222 })?.slice(-3), ['-p', '2222', 'srv'])
  // Значения, похожие на опции ssh, отбрасываются.
  assert.equal(sshArgsFor({ host: '-oProxyCommand=touch /tmp/x' }), null)
  assert.equal(sshArgsFor({ host: 'srv', username: '-x' })?.includes('-l'), false)

  const targets = targetsFrom(
    [sshTarget, { ...sshTarget, id: 'ssh-2', orcadFence: undefined }],
    { environments: [{ id: 'env-1', name: 'Демо-сервер - 203.0.113.15' }] }
  )
  assert.deepEqual(
    targets.map((t) => [t.environmentId, t.name, t.host]),
    [['env-1', 'Демо-сервер - 203.0.113.15', '203.0.113.15']]
  )
  assert.deepEqual(targetsFrom(null, null), [])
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
