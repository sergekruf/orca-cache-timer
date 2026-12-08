// Демо-страница панели на данных из fixtures.ts: с неё снимается docs/panel.png, чтобы в
// скриншот не попадали настоящие сессии. Файл пишется, только если задан DEMO_HTML.
import { writeFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { mixed } from './fixtures'
import { panelHtml, STYLE } from './view'

const THEME =
  ':root { --orca-foreground: #1f2328; --orca-background: #ffffff; --orca-card: #ffffff;' +
  ' --orca-border: #d8dee4; --orca-muted-foreground: #656d76; --orca-accent: #f3f4f6;' +
  ' --orca-ring: #2f6feb; }'

export const demoPage = (now: number): string =>
  `<!doctype html><html lang="ru"><meta charset="utf-8"><style>${THEME}${STYLE}</style>` +
  `<body><main>${panelHtml({ snapshot: mixed, failure: null, oldOpen: true }, now)}</main></body></html>`

test('демо-страница собирается из примера и не требует Orca', () => {
  const page = demoPage(Date.now())
  assert.match(page, /Интернет-магазин/)
  assert.match(page, /<details id="old" open>/)
  if (process.env.DEMO_HTML) writeFileSync(process.env.DEMO_HTML, page)
})
