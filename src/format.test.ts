import { assert, test } from 'orca/testing'
import { ago, brand, cacheLine, clock, tokens, ttlLabel } from './format'
import type { SessionRow } from './protocol'

const base: SessionRow = {
  id: 's',
  title: 'Чат',
  workspace: 'main',
  project: 'проект',
  workspaceId: 'w',
  terminalId: null,
  agent: 'claude',
  model: 'claude-opus-5-5',
  state: 'done',
  cache: 'exact',
  ttlMs: 3_600_000,
  lastAt: 0,
  cachedTokens: 187_000,
  note: null
}

test('форматирует остаток и токены', () => {
  assert.equal(clock(48 * 60_000 + 47_000), '48:47')
  assert.equal(clock(3_600_000), '60:00')
  assert.equal(clock(-5), '00:00')
  assert.equal(tokens(187_400), '187k')
  assert.equal(tokens(1_250_000), '1.3M')
  assert.equal(tokens(640), '640')
  assert.equal(ttlLabel(3_600_000), '1 ч')
  assert.equal(ttlLabel(300_000), '5 мин')
  assert.equal(ago(30_000), 'только что')
  assert.equal(ago(3 * 3_600_000), '3 ч назад')
})

test('Claude: таймер как в Claude Code, потом «остыл»', () => {
  const warm = cacheLine(base, 11 * 60_000 + 13_000)
  assert.equal(warm.timer, '48:47')
  assert.equal(warm.detail, 'TTL 1 ч · в кэше 187k')
  assert.equal(warm.heat, 'warm')
  assert.equal(cacheLine(base, 55 * 60_000).heat, 'low')
  const cold = cacheLine(base, 3_600_000 + 5 * 60_000)
  assert.equal(cold.timer, 'остыл')
  assert.equal(cold.detail, '5 мин назад · TTL 1 ч · в кэше 187k')
  assert.equal(cold.heat, 'cold')
})

test('Codex помечен как примерный, DeepSeek без таймера, без лога нет данных', () => {
  const codex: SessionRow = { ...base, agent: 'codex', cache: 'approx', ttlMs: 600_000 }
  assert.equal(cacheLine(codex, 180_000).timer, '≈ 07:00')
  assert.equal(cacheLine(codex, 180_000).detail, 'TTL ≈10 мин · из кэша 187k')
  assert.equal(cacheLine(codex, 700_000).timer, '≈ остыл')

  const dsh: SessionRow = { ...base, agent: 'dsh', cache: 'hours', ttlMs: null }
  assert.equal(cacheLine(dsh, 2 * 3_600_000).timer, 'часы')
  assert.equal(cacheLine(dsh, 2 * 3_600_000).detail, 'кэш на диске · ответ 2 ч назад · из кэша 187k')

  const lost: SessionRow = {
    ...base,
    cache: 'unknown',
    ttlMs: null,
    lastAt: null,
    cachedTokens: null,
    note: 'файл лога не найден'
  }
  assert.deepEqual(cacheLine(lost, 0), {
    timer: '—',
    detail: 'файл лога не найден',
    heat: 'cold'
  })
})

test('логотип выбирается по модели, без неё — по агенту', () => {
  assert.equal(brand({ agent: 'claude', model: 'claude-opus-5-5' }), 'claude')
  assert.equal(brand({ agent: 'codex', model: 'gpt-6.2-astra' }), 'openai')
  assert.equal(brand({ agent: 'dsh', model: 'deepseek-v4-flash' }), 'deepseek')
  assert.equal(brand({ agent: 'codex', model: null }), 'openai')
  // Модель важнее агента: DeepSeek-модель под Claude Code получает логотип DeepSeek.
  assert.equal(brand({ agent: 'claude', model: 'deepseek-v4-pro' }), 'deepseek')
  assert.equal(brand({ agent: 'gemini', model: null }), 'gemini')
  assert.equal(brand({ agent: 'antigravity', model: null }), 'gemini')
  assert.equal(brand({ agent: 'opencode', model: 'gemini-4-pro' }), 'gemini')
  assert.equal(brand({ agent: 'opencode', model: 'kimi-k3' }), 'kimi')
  assert.equal(brand({ agent: 'opencode', model: 'MiniMax-M3' }), 'minimax')
  assert.equal(brand({ agent: 'opencode', model: 'qwen4-coder' }), 'qwen')
  assert.equal(brand({ agent: 'opencode', model: 'glm-5' }), 'glm')
  assert.equal(brand({ agent: 'opencode', model: null }), 'unknown')
})
