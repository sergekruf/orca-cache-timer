import { assert, test } from 'orca/testing'
import { failureOf, isNoChat, openBotChat, openPanel, ORCA_BINS, pluginKeyOf, setWorkspaceUnread, workspaceSelector } from './botcli'

test('ответ CLI: ok — открыто, иначе причина от Orca, без JSON — по коду выхода', () => {
  assert.equal(failureOf('{"ok":true,"result":{}}', null), null)
  assert.equal(
    failureOf('{"ok":false,"error":{"code":"invalid_argument","message":"Помощник has no chat x"}}', { message: 'exit 1', code: 1, killed: false }),
    'Помощник has no chat x'
  )
  assert.equal(failureOf('', { message: 'Command failed\nstack', code: 1, killed: false }), 'Command failed')
  assert.equal(failureOf('', { message: 'x', code: null, killed: true }), 'Orca не ответила за 20 секунд')
})

test('openBotChat: ищет CLI по запасным путям, передаёт id, имя бота и --focus', async () => {
  const calls: string[] = []
  await openBotChat('Помощник', 'c-1', async (bin, args) => {
    calls.push(`${bin} ${args.join(' ')}`)
    return bin === 'orca'
      ? { stdout: '', error: { message: 'spawn orca ENOENT', code: 'ENOENT', killed: false } }
      : { stdout: '{"ok":true}', error: null }
  })
  assert.deepEqual(calls, [
    'orca bot chats open c-1 --bot Помощник --focus --json',
    `${ORCA_BINS[1]} bot chats open c-1 --bot Помощник --focus --json`
  ])
  await assert.rejects(
    openBotChat('B', 'c', async () => ({ stdout: '', error: { message: 'x', code: 'ENOENT', killed: false } })),
    /CLI Orca не найден/
  )
  await assert.rejects(
    openBotChat('B', 'c', async () => ({ stdout: '{"ok":false,"error":{"message":"нет"}}', error: null })),
    /^Error: нет$/
  )
})

test('пометка пространства: orca worktree set --unread/--read, селектор из id host API', async () => {
  assert.equal(workspaceSelector('folder:f85e'), 'folder:f85e')
  assert.equal(workspaceSelector('identity:wt2:local:47ac'), 'identity:wt2:local:47ac')
  assert.equal(workspaceSelector('repo1::/Users/me/site'), 'id:repo1::/Users/me/site')
  const calls: string[] = []
  const ok = async (_bin: string, args: string[]) => {
    calls.push(args.join(' '))
    return { stdout: '{"ok":true}', error: null }
  }
  await setWorkspaceUnread('folder:f85e', true, ok)
  await setWorkspaceUnread('repo1::/x', false, ok)
  assert.deepEqual(calls, [
    'worktree set --worktree folder:f85e --unread --json',
    'worktree set --worktree id:repo1::/x --read --json'
  ])
  await assert.rejects(
    setWorkspaceUnread('folder:x', true, async () => ({ stdout: '{"ok":false,"error":{"message":"no worktree"}}', error: null })),
    /no worktree/
  )
})

test('отказ «нет такого чата» отличается от других ошибок', () => {
  assert.ok(isNoChat('Помощник has no chat c-1. `orca bot chats --bot "Помощник" --all` lists them.'))
  assert.ok(!isNoChat('No bot named Помощник'))
  assert.ok(!isNoChat('Orca не ответила за 20 секунд'))
})

test('панель открывается под тем ключом, под которым плагин установлен', async () => {
  const hash = 'a'.repeat(64)
  assert.equal(pluginKeyOf(`file:///Users/me/Library/Application%20Support/orca/plugins/sergekruf.cache-timer/${hash}/src/worker.ts`), 'sergekruf.cache-timer')
  assert.equal(pluginKeyOf('file:///Users/me/orca-cache-timer/src/worker.ts'), 'local.cache-timer')
  const calls: string[][] = []
  await openPanel('local.cache-timer', async (_bin, args) => {
    calls.push(args)
    return { stdout: '{"ok":true}', error: null }
  })
  assert.deepEqual(calls[0].slice(0, 5), ['plugin', 'open', 'local.cache-timer', '--panel', 'cache-timer'])
})
