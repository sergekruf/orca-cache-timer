import { assert, test } from 'orca/testing'
import { row } from './fixtures'
import { LOAD_WINDOW, LoadTracker, MAX_GAP } from './load'

const working = (id: string, agent = 'claude', model = 'claude-opus-5-5') =>
  row({ id, title: id, agent, model, state: 'working' })
const idle = (id: string) => row({ id, title: id, state: 'done' })

test('средняя нагрузка — среднее по времени число одновременно отвечающих сессий', () => {
  const tracker = new LoadTracker()
  // 30 с две сессии Claude и одна Codex, потом 30 с ни одной.
  tracker.observe(0, [working('a'), working('b'), working('c', 'codex', 'gpt-6.2-astra'), idle('d')])
  tracker.observe(30_000, [idle('a')])
  const load = tracker.load(60_000)
  assert.equal(load.observedMs, 60_000)
  assert.equal(load.windowMs, LOAD_WINDOW)
  assert.equal(load.avg.claude, 1)
  assert.equal(load.avg.openai, 0.5)
  assert.equal(load.avg.gemini, undefined)
})

test('разрыв между замерами длиннее MAX_GAP не считается наблюдением', () => {
  const tracker = new LoadTracker()
  tracker.observe(0, [working('a')])
  tracker.observe(10 * 60_000, [working('a')])
  const load = tracker.load(10 * 60_000)
  assert.equal(load.observedMs, MAX_GAP)
  assert.equal(load.avg.claude, 1)
})

test('учитывается только последний час, старые замеры выбрасываются', () => {
  const tracker = new LoadTracker()
  let at = 0
  for (; at <= 2 * LOAD_WINDOW; at += 30_000) {
    tracker.observe(at, at < LOAD_WINDOW ? [working('a'), working('b')] : [idle('a')])
  }
  const load = tracker.load(at)
  assert.equal(load.avg.claude ?? 0, 0)
  assert.ok(load.observedMs <= LOAD_WINDOW)
  assert.ok((tracker as unknown as { samples: unknown[] }).samples.length <= LOAD_WINDOW / 30_000 + 4)
  assert.deepEqual(new LoadTracker().load(0), { windowMs: LOAD_WINDOW, observedMs: 0, avg: {} })
})
