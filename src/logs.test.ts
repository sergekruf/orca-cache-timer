import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as zlib from 'node:zlib'
import { assert, test } from 'orca/testing'
import { LogReader, scanClaude, scanCodex, scanDsh, splitZstdFrames, TTL_1H, TTL_5M } from './logs'

const claude = (
  time: string,
  usage: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): string =>
  JSON.stringify({
    type: 'assistant',
    isSidechain: false,
    timestamp: time,
    message: { model: 'claude-opus-5-5', role: 'assistant', usage },
    ...extra
  })

test('Claude: TTL 1 ч из последнего ответа, токены = чтение + запись', () => {
  const scan = scanClaude([
    claude('2026-12-08T08:00:00.000Z', {
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 50,
      cache_creation: { ephemeral_5m_input_tokens: 50, ephemeral_1h_input_tokens: 0 }
    }),
    '{"type":"user","message":{"role":"user"}}',
    claude('2026-12-08T08:46:26.690Z', {
      input_tokens: 2,
      cache_read_input_tokens: 90708,
      cache_creation_input_tokens: 11613,
      cache_creation: { ephemeral_1h_input_tokens: 11613, ephemeral_5m_input_tokens: 0 }
    })
  ])
  assert.deepEqual(scan, {
    found: true,
    model: 'claude-opus-5-5',
    lastAt: Date.parse('2026-12-08T08:46:26.690Z'),
    cachedTokens: 102321,
    ttlMs: TTL_1H
  })
})

test('Claude: ответ только с чтением кэша берёт TTL у предыдущего', () => {
  const scan = scanClaude([
    claude('2026-12-08T08:00:00.000Z', {
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 700,
      cache_creation: { ephemeral_5m_input_tokens: 700, ephemeral_1h_input_tokens: 0 }
    }),
    claude('2026-12-08T08:01:00.000Z', {
      cache_read_input_tokens: 700,
      cache_creation_input_tokens: 0,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }
    })
  ])
  assert.equal(scan.ttlMs, TTL_5M)
  assert.equal(scan.lastAt, Date.parse('2026-12-08T08:01:00.000Z'))
  assert.equal(scan.cachedTokens, 700)
})

test('Claude: субагенты и синтетические ответы не считаются', () => {
  const usage = {
    cache_read_input_tokens: 5,
    cache_creation_input_tokens: 5,
    cache_creation: { ephemeral_1h_input_tokens: 5 }
  }
  const scan = scanClaude([
    claude('2026-12-08T08:00:00.000Z', usage),
    claude('2026-12-08T09:00:00.000Z', usage, { isSidechain: true }),
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-08T10:00:00.000Z',
      message: { model: '<synthetic>', usage: { cache_read_input_tokens: 0 } }
    })
  ])
  assert.equal(scan.lastAt, Date.parse('2026-12-08T08:00:00.000Z'))
  assert.equal(scanClaude(['{"type":"user"}', 'мусор']).found, false)
})

test('Codex: модель и токены из хвоста, TTL примерный', () => {
  const info = scanCodex([
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.2-astra' } }),
    JSON.stringify({
      timestamp: '2026-12-07T13:17:08.773Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { last_token_usage: { input_tokens: 204466, cached_input_tokens: 204160 } }
      }
    }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })
  ])
  assert.deepEqual(info, {
    model: 'gpt-6.2-astra',
    cache: 'approx',
    ttlMs: 600_000,
    lastAt: Date.parse('2026-12-07T13:17:08.773Z'),
    cachedTokens: 204160,
    note: null
  })
  assert.equal(scanCodex(['{"type":"session_meta","payload":{}}']), null)
})

const dshLines = [
  '{"type":"request/context","seq":1,"time":5,"data":{"provider":"deepseek-official","model":"deepseek-v4-flash"}}',
  '{"type":"assistant/message","seq":2,"time":1796702717526,"data":{"message":{"role":"assistant"},"usage":{"inputTokens":496,"cacheReadTokens":122112}}}',
  '{"type":"turn/end","seq":3,"time":1796702717529,"data":{}}'
]

test('DeepSeek: без таймера, время последнего ответа и чтение из кэша', () => {
  assert.deepEqual(scanDsh(dshLines), {
    model: 'deepseek-v4-flash',
    cache: 'hours',
    ttlMs: null,
    lastAt: 1796702717526,
    cachedTokens: 122112,
    note: null
  })
})

test('находит логи по id сессии и читает zstd из нескольких кадров', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-timer-'))
  try {
    const homes = {
      claude: path.join(root, 'claude'),
      codex: path.join(root, 'codex'),
      dsh: path.join(root, 'dsh')
    }
    const claudeId = '11111111-aaaa-bbbb-cccc-000000000001'
    const claudeDir = path.join(homes.claude, 'projects', '-Users-me-site')
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.writeFileSync(
      path.join(claudeDir, `${claudeId}.jsonl`),
      claude('2026-12-08T08:46:26.690Z', {
        cache_read_input_tokens: 10,
        cache_creation_input_tokens: 20,
        cache_creation: { ephemeral_1h_input_tokens: 20 }
      }) + '\n'
    )
    const codexId = '01a248ce-5a04-7bf1-ad30-67d9b161308e'
    const codexDir = path.join(homes.codex, 'sessions', '2026', '12', '06')
    fs.mkdirSync(codexDir, { recursive: true })
    fs.writeFileSync(
      path.join(codexDir, `rollout-2026-12-06T05-43-34-${codexId}.jsonl`),
      JSON.stringify({
        timestamp: '2026-12-07T13:17:08.773Z',
        type: 'token_usage_record',
        payload: { model: 'gpt-6.2-sol', usage: { cached_input_tokens: 7040 } }
      }) + '\n'
    )
    const dshId = '30f88afa-9e1c-40fd-b875-8558903e5d5a'
    const dshDir = path.join(homes.dsh, 'sessions', '--Users-me--', dshId)
    fs.mkdirSync(dshDir, { recursive: true })
    const compress = (zlib as unknown as { zstdCompressSync(data: Buffer): Buffer }).zstdCompressSync
    const frames = [dshLines[0] + '\n', dshLines[1] + '\n' + dshLines[2] + '\n'].map((part) =>
      compress(Buffer.from(part))
    )
    assert.equal(splitZstdFrames(Buffer.concat(frames)).length, 2)
    fs.writeFileSync(path.join(dshDir, 'session.v4.jsonl.zstd'), Buffer.concat(frames))

    const reader = new LogReader(homes)
    const fromClaude = reader.read('claude', claudeId)
    assert.equal(fromClaude.cache, 'exact')
    assert.equal(fromClaude.ttlMs, TTL_1H)
    assert.equal(fromClaude.cachedTokens, 30)
    assert.equal(reader.read('codex', codexId).model, 'gpt-6.2-sol')
    assert.equal(reader.read('codex', codexId).cachedTokens, 7040)
    assert.equal(reader.read('dsh', dshId).cachedTokens, 122112)
    assert.equal(reader.read('claude', 'no-such-session').note, 'файл лога не найден')
    assert.equal(reader.read('claude', '../../etc/passwd').note, 'файл лога не найден')
    assert.equal(reader.read('gemini', claudeId).cache, 'unknown')
    // Логи агентов, которых плагин не читает, не ищутся: «файл лога не найден» сбивал бы с толку.
    assert.equal(reader.read('antigravity', claudeId).note, 'логи этого агента не поддерживаются')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
