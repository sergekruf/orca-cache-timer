// Пример снимка для тестов и сценариев проверки панели.
import type { SessionRow, SessionsSnapshot } from './protocol'

const now = Date.now()
const minute = 60_000

export const row = (patch: Partial<SessionRow> & Pick<SessionRow, 'id' | 'title'>): SessionRow => ({
  workspace: 'master',
  project: 'Интернет-магазин',
  workspaceId: 'w1',
  terminalId: null,
  agent: 'claude',
  model: 'claude-opus-5-5',
  state: 'done',
  cache: 'exact',
  ttlMs: 60 * minute,
  lastAt: now - 11 * minute - 13_000,
  cachedTokens: 187_000,
  note: null,
  ...patch
})

export const snapshot = (
  rows: SessionRow[],
  warnings: string[] = [],
  load?: SessionsSnapshot['load']
): SessionsSnapshot => ({
  rows,
  readAt: now,
  nextReadAt: now + 10_000,
  warnings,
  ...(load ? { load } : {})
})

export const mixed = snapshot([
  row({ id: 'a', title: 'Каталог товаров', state: 'working', lastAt: now - 20_000 }),
  row({ id: 'b', title: '🔔 Уведомления' }),
  row({
    id: 'c',
    title: 'Короткий кэш',
    project: 'dotfiles',
    ttlMs: 5 * minute,
    lastAt: now - 4 * minute - 20_000,
    cachedTokens: 42_300
  }),
  row({
    id: 'd',
    title: 'Ответы на заявки',
    project: null,
    workspace: 'Бот поддержки',
    agent: 'codex',
    model: 'gpt-6.2-astra',
    cache: 'approx',
    ttlMs: 10 * minute,
    lastAt: now - 3 * minute,
    cachedTokens: 204_160
  }),
  row({
    id: 'e',
    title: 'Погода на неделю',
    project: null,
    workspace: 'Бот поддержки',
    agent: 'dsh',
    model: 'deepseek-v4-flash',
    cache: 'hours',
    ttlMs: null,
    lastAt: now - 200 * minute,
    cachedTokens: 122_112
  }),
  row({ id: 'f', title: 'Главная страница', project: 'Сайт студии', lastAt: now - 190 * minute }),
  row({ id: 'h', title: 'Черновик статьи', project: 'Блог', lastAt: now - 96 * 24 * 60 * minute }),
  row({
    id: 'g',
    title: 'Новый чат',
    project: 'orca-cache-timer',
    workspace: 'Кэш сессий',
    model: null,
    cache: 'unknown',
    ttlMs: null,
    lastAt: null,
    cachedTokens: null,
    note: 'файл лога не найден'
  }),
  row({
    id: 'k',
    title: 'Иллюстрации',
    project: 'Сайт студии',
    agent: 'gemini',
    model: 'gemini-3-pro',
    state: 'working',
    cache: 'unknown',
    ttlMs: null,
    lastAt: now - minute,
    cachedTokens: null,
    note: 'лог агента не читается'
  })
], [], { windowMs: 60 * minute, observedMs: 60 * minute, avg: { claude: 1.4, openai: 0.3, gemini: 0.6 } })
