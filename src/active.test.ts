import { assert, test } from 'orca/testing'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { activeTabOf, parseTabs, readActiveView, sessionOfTab, tabIsGone, TabsReader } from './active'

const CHAT = 'structured-agent-session-aaaaaaaa-0000-0000-0000-000000000001'
const BOT_CHAT = 'structured-agent-session-bbbbbbbb-0000-0000-0000-000000000002'
const part = (key: unknown[], value: unknown) => ({ key: JSON.stringify(key), payload: JSON.stringify(value) })

const parts = [
  part(['activeWorktreeId'], 'repo1::/Users/me/site'),
  part(['activeGroupIdByWorktree', 'repo1::/Users/me/site'], 'g2'),
  part(['tabGroups', 'repo1::/Users/me/site'], [
    { id: 'g1', activeTabId: 'terminal-1' },
    { id: 'g2', activeTabId: CHAT }
  ]),
  part(['tabGroups', 'folder:bot'], [{ id: 'gb', activeTabId: BOT_CHAT }]),
  part(['unifiedTabs', 'folder:bot'], [
    { id: 'agent-chat-tab-v1-1', entityId: 'cccccccc-0000-0000-0000-000000000003', contentType: 'agent-session' },
    { id: 'file-1', entityId: '/Users/me/a.md', contentType: 'editor' },
    null
  ]),
  { key: 'не json', payload: '1' }
]

test('активная вкладка — в активной группе пространства, а при одной группе — в ней', () => {
  const state = parseTabs(parts)
  assert.equal(state.activeWorktreeId, 'repo1::/Users/me/site')
  assert.equal(activeTabOf(state, 'repo1::/Users/me/site'), CHAT)
  // У папки бота активная группа не сохранена, но группа одна.
  assert.equal(activeTabOf(state, 'folder:bot'), BOT_CHAT)
  assert.equal(activeTabOf(state, 'нет такого'), null)
})

test('вкладка чата Orca даёт id сессии, другие вкладки — нет', () => {
  assert.equal(sessionOfTab(CHAT), 'aaaaaaaa-0000-0000-0000-000000000001')
  assert.equal(sessionOfTab('terminal-1'), null)
  assert.equal(sessionOfTab(null), null)
  // У переоткрытого чата в id вкладки нет сессии: её называет список вкладок.
  const { chats } = parseTabs(parts)
  assert.deepEqual(chats, { 'agent-chat-tab-v1-1': 'cccccccc-0000-0000-0000-000000000003' })
  assert.equal(sessionOfTab('agent-chat-tab-v1-1', chats), 'cccccccc-0000-0000-0000-000000000003')
  assert.equal(sessionOfTab('file-1', chats), null)
})

test('профиль перечитывается только когда база изменилась', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-timer-active-'))
  const db = path.join(dir, 'profile-state.db')
  fs.writeFileSync(db, 'x')
  fs.writeFileSync(path.join(dir, 'active-view.json'), JSON.stringify({ activeView: 'terminal' }))
  let queries = 0
  const reader = new TabsReader(
    () => dir,
    async () => {
      queries++
      return parts
    }
  )
  const first = await reader.read()
  assert.equal(first.view, 'terminal')
  assert.equal(first.state.activeWorktreeId, 'repo1::/Users/me/site')
  await reader.read()
  assert.equal(queries, 1)
  fs.writeFileSync(db, 'xy')
  await reader.read()
  assert.equal(queries, 2)
  fs.writeFileSync(path.join(dir, 'active-view.json'), JSON.stringify({ activeView: 'settings' }))
  assert.equal(readActiveView(dir), 'settings')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('вкладки нет точно, только когда список вкладок пространства прочитан', () => {
  const state = parseTabs(parts)
  assert.deepEqual(state.listed, ['folder:bot'])
  assert.equal(tabIsGone(state, 'cccccccc-0000-0000-0000-000000000003', 'folder:bot'), false)
  assert.equal(tabIsGone(state, 'dddddddd-0000-0000-0000-000000000004', 'folder:bot'), true)
  assert.equal(tabIsGone(state, 'dddddddd-0000-0000-0000-000000000004', 'repo1::/Users/me/site'), false)
  assert.equal(tabIsGone(state, 'dddddddd-0000-0000-0000-000000000004', null), false)
  assert.equal(tabIsGone({ ...state, chats: {} }, 'dddddddd-0000-0000-0000-000000000004', 'folder:bot'), false)
})
