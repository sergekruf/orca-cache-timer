// Какой чат сейчас открыт в Orca.
//
// Host API плагинов сообщает только пространство в фокусе (`workspace.changed`), а вкладку — нет.
// Активные вкладки Orca сама сохраняет в профиле (`profile-state.db`, документ `workspaceSession`):
// пространство в фокусе, активную группу вкладок пространства и активную вкладку каждой группы.
// Чат Orca там — вкладка `structured-agent-session-<id сессии>`, а у переоткрытого чата —
// `agent-chat-tab-v1-<uuid>`, и его сессию называет список вкладок (`unifiedTabs`). Так что чат
// определяется точно, включая чаты ботов. Orca пишет туда примерно через 1–2 с после переключения. База открывается
// только на чтение. Это внутренний формат Orca: если он изменится, подсветки просто не будет.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { defaultOrcaDbPath, querySqlite } from './orcadb'

/** Что сохранено в профиле Orca о вкладках. Ключи — id пространств в формате Orca. */
export type TabsState = {
  /** Пространство в фокусе: `<id проекта>::<путь>` или `folder:<id>`. */
  activeWorktreeId: string | null
  /** Активная группа вкладок каждого пространства (при разделённом экране их несколько). */
  activeGroups: Record<string, string>
  /** Группы вкладок пространства и активная вкладка каждой. */
  groups: Record<string, { id: string; activeTabId: string | null }[]>
  /** Вкладки чатов: id вкладки → id сессии. */
  chats: Record<string, string>
  /** Пространства, для которых в профиле есть список вкладок. */
  listed: string[]
}

/** Части документа `workspaceSession`, нужные для активной вкладки. */
export const TABS_QUERY = `
select part_key as key, payload
from profile_state_document_parts
where domain = 'workspaceSession'
  and (part_key = '["activeWorktreeId"]'
       or json_extract(part_key, '$[0]') in ('activeGroupIdByWorktree', 'tabGroups', 'unifiedTabs'))`

type Part = Record<string, unknown>

const json = (text: unknown): unknown => {
  if (typeof text !== 'string') return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function parseTabs(parts: readonly Part[]): TabsState {
  const state: TabsState = { activeWorktreeId: null, activeGroups: {}, groups: {}, chats: {}, listed: [] }
  for (const part of parts) {
    const key = json(part.key)
    if (!Array.isArray(key)) continue
    const value = json(part.payload)
    const [name, worktree] = key as unknown[]
    if (name === 'activeWorktreeId') {
      state.activeWorktreeId = typeof value === 'string' && value ? value : null
    } else if (typeof worktree !== 'string') {
      continue
    } else if (name === 'activeGroupIdByWorktree' && typeof value === 'string') {
      state.activeGroups[worktree] = value
    } else if (name === 'tabGroups' && Array.isArray(value)) {
      state.groups[worktree] = value
        .filter((group): group is { id: string; activeTabId?: unknown } => typeof group?.id === 'string')
        .map((group) => ({ id: group.id, activeTabId: typeof group.activeTabId === 'string' ? group.activeTabId : null }))
    } else if (name === 'unifiedTabs' && Array.isArray(value)) {
      state.listed.push(worktree)
      for (const tab of value as ({ id?: unknown; entityId?: unknown; contentType?: unknown } | null)[]) {
        if (tab?.contentType === 'agent-session' && typeof tab.id === 'string' && typeof tab.entityId === 'string')
          state.chats[tab.id] = tab.entityId
      }
    }
  }
  return state
}

/** Активная вкладка пространства: в его активной группе, а без неё — в единственной группе. */
export function activeTabOf(state: TabsState, worktreeId: string): string | null {
  const groups = state.groups[worktreeId] ?? []
  const groupId = state.activeGroups[worktreeId]
  const group = groups.find((g) => g.id === groupId) ?? (groups.length === 1 ? groups[0] : undefined)
  return group?.activeTabId ?? null
}

/** Вкладка чата Orca → id его сессии; null — вкладка не чат (терминал, файл, браузер). */
export function sessionOfTab(tabId: string | null, chats: Record<string, string> = {}): string | null {
  return (tabId && chats[tabId]) || (tabId && /^structured-agent-session-([0-9a-f-]{36})$/.exec(tabId)?.[1]) || null
}

/**
 * Вкладки чата точно нет: список вкладок его пространства прочитан, а чата нет ни в одном
 * пространстве. Если списка нет или в профиле не нашлось ни одного чата (Orca сменила формат) — false.
 */
export function tabIsGone(state: TabsState, sessionId: string, worktreeId: string | null): boolean {
  if (!worktreeId || !state.listed.includes(worktreeId)) return false
  const open = Object.entries(state.chats)
  return open.length > 0 && !open.some(([tab, session]) => session === sessionId || sessionOfTab(tab) === sessionId)
}

/** Папка активного профиля Orca. */
export function profileDir(orcaDir = path.dirname(defaultOrcaDbPath())): string {
  let id = 'local-default'
  try {
    const index = JSON.parse(fs.readFileSync(path.join(orcaDir, 'orca-profile-index.json'), 'utf8')) as {
      activeProfileId?: unknown
    }
    if (typeof index.activeProfileId === 'string' && /^[\w.-]+$/.test(index.activeProfileId)) id = index.activeProfileId
  } catch {
    // Индекса нет: профиль по умолчанию.
  }
  return path.join(orcaDir, 'profiles', id)
}

/**
 * Что открыто в главной области Orca: `terminal` — пространство с вкладками, `settings` — настройки
 * и т. п.; null — неизвестно.
 */
export function readActiveView(dir: string): string | null {
  try {
    const view = (JSON.parse(fs.readFileSync(path.join(dir, 'active-view.json'), 'utf8')) as { activeView?: unknown })
      .activeView
    return typeof view === 'string' ? view : null
  } catch {
    return null
  }
}

/** Читает вкладки из профиля, но заново — только когда база изменилась. */
export class TabsReader {
  private stamp = ''
  private state: TabsState | null = null
  private pending: Promise<TabsState> | null = null
  private readonly dir: () => string
  private readonly query: (file: string, sql: string) => Promise<Part[]>

  constructor(dir: () => string = () => profileDir(), query: (file: string, sql: string) => Promise<Part[]> = querySqlite) {
    this.dir = dir
    this.query = query
  }

  async read(): Promise<{ state: TabsState; view: string | null }> {
    const dir = this.dir()
    const file = path.join(dir, 'profile-state.db')
    const stamp = ['', '-wal']
      .map((suffix) => {
        try {
          const stat = fs.statSync(file + suffix)
          return `${stat.mtimeMs}:${stat.size}`
        } catch {
          return '-'
        }
      })
      .join('|')
    if (stamp === '-|-') throw new Error('профиль Orca не найден')
    if (!this.state || stamp !== this.stamp) {
      this.pending ??= this.query(file, TABS_QUERY)
        .then(parseTabs)
        .finally(() => {
          this.pending = null
        })
      this.state = await this.pending
      this.stamp = stamp
    }
    return { state: this.state, view: readActiveView(dir) }
  }
}
