// Открытые чаты Orca и родные id их сессий у агентов.
//
// Host API плагинов не отдаёт модель чата и не всегда отдаёт id сессии агента, поэтому связь
// «чат Orca → файл лога» берётся из базы сессий самой Orca. База открывается только на чтение.
// Это внутренний формат Orca: если он изменится, панель покажет предупреждение и останется
// с тем, что даёт host API.
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { TitledChat } from './search'

export type OrcaSession = {
  sessionId: string
  /** Id сессии у агента: по нему называется файл лога. */
  nativeId: string | null
  agent: string
  /** Модель, выбранная в Orca при запуске; лог точнее, это запасной вариант. */
  model: string | null
  title: string | null
  workspaceId: string | null
  /** Папка настроек агента (`~/.claude`, `~/.codex`, `~/.dsh`). */
  home: string | null
  updatedAt: number | null
}

export function defaultOrcaDbPath(env: Record<string, string | undefined> = process.env): string {
  const home = os.homedir()
  const data =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
        : env.XDG_CONFIG_HOME || path.join(home, '.config')
  return path.join(data, 'orca', 'agent-session-domain.db')
}

// Только чаты, у которых сейчас открыта вкладка.
const QUERY = `
select r.session_id as sessionId,
       r.adopted_native_id as nativeId,
       json_extract(r.record_json, '$.provider') as agent,
       json_extract(r.record_json, '$.options.model') as model,
       json_extract(r.record_json, '$.conversationName') as title,
       json_extract(r.record_json, '$.location.workspaceId') as workspaceId,
       json_extract(r.record_json, '$.accountHome.path') as home,
       json_extract(r.record_json, '$.updatedAt') as updatedAt
from agent_session_records r
where r.session_id in (select session_id from agent_session_tabs)`

type Row = Record<string, unknown>
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

export function toSessions(rows: readonly Row[]): OrcaSession[] {
  const sessions: OrcaSession[] = []
  for (const row of rows) {
    const sessionId = text(row.sessionId)
    const agent = text(row.agent)
    if (!sessionId || !agent) continue
    sessions.push({
      sessionId,
      nativeId: text(row.nativeId),
      agent,
      // «deepseek-official/deepseek-v4-flash» → «deepseek-v4-flash»
      model: text(row.model)?.split('/').pop() ?? null,
      title: text(row.title),
      workspaceId: text(row.workspaceId),
      home: text(row.home),
      updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : null
    })
  }
  return sessions
}

async function queryBuiltin(file: string, sql: string): Promise<Row[]> {
  // Модуль есть не в каждой сборке Node, поэтому имя собирается в рантайме.
  const name = 'node:sqlite'
  const sqlite = (await import(name)) as {
    DatabaseSync: new (
      file: string,
      options: { readOnly: boolean }
    ) => { prepare(sql: string): { all(): Row[] }; close(): void }
  }
  const db = new sqlite.DatabaseSync(file, { readOnly: true })
  try {
    return db.prepare(sql).all()
  } finally {
    db.close()
  }
}

function queryCli(file: string, sql: string): Promise<Row[]> {
  return new Promise((resolve, reject) => {
    execFile(
      process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3',
      ['-readonly', '-json', file, sql],
      { maxBuffer: 16 * 1024 * 1024, timeout: 5000 },
      (error, stdout) => {
        if (error) return reject(error)
        try {
          resolve(stdout.trim() ? (JSON.parse(stdout) as Row[]) : [])
        } catch (parseError) {
          reject(parseError)
        }
      }
    )
  })
}

/** Открытые чаты из базы Orca; бросает ошибку, если базу не удалось прочитать. */
export async function readOrcaSessions(file = defaultOrcaDbPath()): Promise<OrcaSession[]> {
  if (!fs.existsSync(file)) throw new Error('база сессий Orca не найдена')
  return toSessions(await querySqlite(file, QUERY))
}

/** Все чаты Orca с названием, и закрытые: для поиска по названиям. */
const TITLES_QUERY = `
select session_id as chatId,
       adopted_native_id as nativeId,
       json_extract(record_json, '$.provider') as agent,
       json_extract(record_json, '$.conversationName') as title,
       json_extract(record_json, '$.location.workspaceId') as workspaceId,
       json_extract(record_json, '$.updatedAt') as updatedAt
from agent_session_records
where json_extract(record_json, '$.conversationName') <> ''`

export async function readOrcaTitles(file = defaultOrcaDbPath()): Promise<TitledChat[]> {
  if (!fs.existsSync(file)) throw new Error('база сессий Orca не найдена')
  return toTitles(await querySqlite(file, TITLES_QUERY))
}

export function toTitles(rows: readonly Row[]): TitledChat[] {
  const chats: TitledChat[] = []
  for (const row of rows) {
    const chatId = text(row.chatId)
    const agent = text(row.agent)
    const title = text(row.title)
    if (!chatId || !agent || !title) continue
    const updatedAt = typeof row.updatedAt === 'number' ? row.updatedAt : null
    chats.push({ chatId, nativeId: text(row.nativeId), agent, title, workspaceId: text(row.workspaceId), updatedAt })
  }
  return chats
}

type ServiceRuns = { runs?: unknown; pastSessionIds?: unknown } | null | undefined

/**
 * Id служебных чатов Orca: ночной уборки памяти бота («Tidy-up») и обзора дел («Look around»).
 * Orca ведёт их список в `bot-look-around.json` рядом с базой сессий и по нему же не показывает
 * эти чаты в `orca bot chats` и отказывается их открывать. По названию судить нельзя: так же
 * может назвать свой чат владелец.
 */
export function parseServiceChats(value: unknown): Set<string> {
  const ids = new Set<string>()
  const collect = (entry: ServiceRuns): void => {
    const runs = Array.isArray(entry?.runs) ? entry.runs.map((run) => (run as { sessionId?: unknown } | null)?.sessionId) : []
    const past = Array.isArray(entry?.pastSessionIds) ? entry.pastSessionIds : []
    for (const id of [...runs, ...past]) if (typeof id === 'string' && id) ids.add(id)
  }
  const bots = (value as { bots?: unknown } | null)?.bots
  if (!bots || typeof bots !== 'object') return ids
  for (const bot of Object.values(bots) as (ServiceRuns & { tidyUp?: ServiceRuns })[]) {
    collect(bot)
    collect(bot?.tidyUp)
  }
  return ids
}

/** Служебные чаты Orca; если список не прочитать, он пуст: лучше лишняя карточка, чем пропавший чат. */
export function readServiceChats(file = path.join(path.dirname(defaultOrcaDbPath()), 'bot-look-around.json')): Set<string> {
  try {
    return parseServiceChats(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch {
    return new Set()
  }
}

/** Запрос к базе SQLite только на чтение: встроенным модулем Node, а без него — через sqlite3. */
export async function querySqlite(file: string, sql: string): Promise<Row[]> {
  let builtin: unknown
  try {
    return await queryBuiltin(file, sql)
  } catch (error) {
    builtin = error
  }
  try {
    return await queryCli(file, sql)
  } catch (error) {
    // В сообщении sqlite3 есть весь текст запроса: оставляем суть, обе причины — для журнала плагина.
    const reason = (value: unknown): string =>
      (value instanceof Error ? value.message : String(value)).split('\n').map((line) => line.trim()).filter(Boolean).pop() ?? 'ошибка'
    throw new Error(`${path.basename(file)}: ${reason(error)} (встроенный модуль: ${reason(builtin)})`)
  }
}
