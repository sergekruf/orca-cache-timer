import { assert, test } from 'orca/testing'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parseServiceChats, readServiceChats } from './orcadb'

test('служебные чаты: обзоры и уборки каждого бота, текущие и прошлые', () => {
  const ids = parseServiceChats({
    bots: {
      b1: {
        runs: [{ sessionId: 'look-1', startedAt: 1 }, null, {}],
        pastSessionIds: ['look-0', 7],
        suggestions: [{ id: 's-1', runSessionId: 'not-a-run' }],
        tidyUp: { runs: [{ sessionId: 'tidy-1' }], pastSessionIds: ['tidy-0'] }
      },
      b2: { tidyUp: { runs: [{ sessionId: 'tidy-2' }] } },
      b3: null
    }
  })
  assert.deepEqual([...ids].sort(), ['look-0', 'look-1', 'tidy-0', 'tidy-1', 'tidy-2'])
  for (const bad of [null, 'x', [], {}, { bots: null }, { bots: { b: { runs: 'x', tidyUp: 1 } } }])
    assert.equal(parseServiceChats(bad).size, 0)
})

test('список служебных чатов не прочитан — он пуст, чаты остаются', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-timer-service-'))
  const file = path.join(dir, 'bot-look-around.json')
  assert.equal(readServiceChats(file).size, 0)
  fs.writeFileSync(file, '{"bots":')
  assert.equal(readServiceChats(file).size, 0)
  fs.writeFileSync(file, '{"bots":{"b":{"tidyUp":{"runs":[{"sessionId":"tidy-1"}]}}}}')
  assert.deepEqual([...readServiceChats(file)], ['tidy-1'])
  fs.rmSync(dir, { recursive: true, force: true })
})
