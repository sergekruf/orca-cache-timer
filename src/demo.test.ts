// Демо-страница панели на данных из fixtures.ts: с неё снимается docs/panel.png, чтобы в
// скриншот не попадали настоящие сессии. Файл пишется, только если задан DEMO_HTML.
import { writeFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { mixed } from './fixtures'
import type { SearchHit } from './protocol'
import { resultsHtml, SEARCH_BAR, SEARCH_STYLE } from './searchview'
import { panelHtml, STYLE, type PanelState } from './view'

const THEME =
  ':root { --orca-foreground: #1f2328; --orca-background: #ffffff; --orca-card: #ffffff;' +
  ' --orca-border: #d8dee4; --orca-muted-foreground: #656d76; --orca-accent: #f3f4f6;' +
  ' --orca-ring: #2f6feb; }'

const BOT = 'Бот поддержки'
/** Пример с тем, что появилось после 0.2.2: чаты бота под его карточкой, непрочитанные, открытый чат. */
const demo: PanelState = {
  snapshot: {
    ...mixed,
    rows: mixed.rows
      .filter((row) => row.id !== 'g' && row.id !== 'k')
      .map((row) => ({
        ...row,
        bot: row.workspace === BOT ? BOT : null,
        unread: row.id === 'f' ? 'orca' : row.id === 'e' ? 'panel' : null
      })),
    ssh: { enabled: false, hosts: [] },
    load: { windowMs: 3_600_000, observedMs: 3_600_000, avg: { claude: 1.4, openai: 0.3, deepseek: 0.1 } }
  },
  failure: null,
  oldOpen: false,
  openBots: [BOT],
  current: { workspaceId: 'w1', sessionId: 'a' }
}

export const demoPage = (now: number): string =>
  `<!doctype html><html lang="ru"><meta charset="utf-8"><style>${THEME}${STYLE}${SEARCH_STYLE}</style>` +
  `<body>${SEARCH_BAR}<main>${panelHtml(demo, now)}</main></body></html>`

test('демо-страница собирается из примера и не требует Orca', () => {
  const page = demoPage(Date.now())
  assert.match(page, /Интернет-магазин/)
  assert.match(page, /<details id="old">/)
  assert.match(page, /непрочитанных 2/)
  assert.match(page, /here-exact/)
  if (process.env.DEMO_HTML) writeFileSync(process.env.DEMO_HTML, page)
})

/** Выдуманные результаты поиска для docs/search.png. */
const found = (patch: Partial<SearchHit>): SearchHit => ({
  id: String(patch.title), title: '', agent: 'claude', project: null, bot: null, at: null, snippets: [], copies: 0, open: 'row',
  resume: null, ...patch
})
export const demoSearch = (now: number): string => {
  const day = 86_400_000
  const hits = [
    found({ title: 'Салфетки для праздника', project: 'Интернет-магазин', at: now - 40 * 60_000,
      snippets: ['Готово: [[салфетка]] 33×33 см, по краю узор из листьев.'] }),
    found({ title: 'Вопросы покупателей', bot: BOT, at: now - 2 * day, open: 'bot',
      snippets: ['Покупатель спрашивает, можно ли заменить [[салфетку]] на синюю.'] }),
    found({ title: 'Печать на складе', project: 'Склад', agent: 'codex', at: now - 35 * day, open: 'closed', copies: 2,
      resume: "cd '/Users/me/sklad' && codex resume 'demo'", snippets: ['…принтер мнёт край [[салфеток]], проверь подачу…'] })
  ]
  const answer = { state: 'ok' as const, hits, total: 3, partial: false, broken: false, repaired: [], forms: ['салфетка', 'салфетки'], building: null, reason: null }
  return (
    `<!doctype html><html lang="ru"><meta charset="utf-8"><style>${THEME}${STYLE}${SEARCH_STYLE}</style><body>` +
    SEARCH_BAR.replace('placeholder=', 'value="салфетка" placeholder=').replace(' hidden>', '>') +
    resultsHtml({ query: 'салфетка', busy: false, answer, answered: 'салфетка', hints: {} }, now, null, hits[0].id) +
    `</body></html>`
  )
}

test('демо-страница поиска собирается на выдуманных чатах', () => {
  const page = demoSearch(Date.now())
  assert.match(page, /<mark>Салфетки<\/mark> для праздника/)
  assert.match(page, />закрыт</)
  assert.match(page, />открыт сейчас</)
  if (process.env.DEMO_SEARCH_HTML) writeFileSync(process.env.DEMO_SEARCH_HTML, page)
})
