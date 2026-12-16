// Демо-страница панели на данных из fixtures.ts: с неё снимается docs/panel.png, чтобы в
// скриншот не попадали настоящие сессии. Файл пишется, только если задан DEMO_HTML.
import { writeFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { mixed } from './fixtures'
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
  `<!doctype html><html lang="ru"><meta charset="utf-8"><style>${THEME}${STYLE}</style>` +
  `<body><main>${panelHtml(demo, now)}</main></body></html>`

test('демо-страница собирается из примера и не требует Orca', () => {
  const page = demoPage(Date.now())
  assert.match(page, /Интернет-магазин/)
  assert.match(page, /<details id="old">/)
  assert.match(page, /непрочитанных 2/)
  assert.match(page, /here-exact/)
  if (process.env.DEMO_HTML) writeFileSync(process.env.DEMO_HTML, page)
})
