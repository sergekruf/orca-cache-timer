# orca-cache-timer

> **Orca plugin.** A sidebar panel that shows how much prompt-cache time is left for every agent session (Claude, Codex, DeepSeek). It reads the agents' own logs, writes nothing, and works on macOS with Orca 1.4.259 or newer. Install: `orca plugin install sergekruf/orca-cache-timer`. The interface and the rest of this README are in Russian.

Orca-плагин: боковая панель «Кэш сессий» — сколько ещё жив кэш промпта у каждой сессии (Claude, Codex, DeepSeek).

Карточка на сессию, три строки:

```
[логотип] Проект ●                                48:47
Название вкладки чата
пространство · модель · TTL 1 ч · в кэше 187k
```

- логотип — по модели (Claude, OpenAI, DeepSeek; для остальных нейтральный значок), без модели — по агенту;
- жирным — проект, как он назван в Orca; у сессии в папке (бота) — имя папки, рабочего пространства в серой строке тогда нет;
- точка после проекта: синяя мигает — агент работает, жёлтая — ждёт вас;
- справа остаток кэша: зелёный, жёлтый (меньше пятой части TTL), серое «остыл»; у Codex с «≈», у DeepSeek «часы», без данных «—»;
- полоска по низу карточки — доля оставшегося времени;
- длинные названия обрезаются (полностью — во всплывающей подсказке), модель, TTL и размер кэша видны всегда.

![Панель «Кэш сессий»](docs/panel.png)

На скриншоте демо-данные из `src/fixtures.ts`, не настоящие сессии.

Клик по карточке открывает рабочее пространство сессии. Сессии без ответа больше суток свёрнуты внизу.

## Откуда данные

| Агент | Лог | Что показывается | Точность |
|---|---|---|---|
| Claude | `~/.claude/projects/*/<id>.jsonl` | Таймер. TTL из `usage.cache_creation` последнего ответа, где кэш записывался: `ephemeral_1h_input_tokens` → 1 ч, `ephemeral_5m_input_tokens` → 5 мин. «В кэше» = `cache_read` + `cache_creation` | Точно, отсчёт от времени последнего ответа |
| Codex | `~/.codex/sessions/ГГГГ/ММ/ДД/rollout-*-<id>.jsonl` | Таймер с «≈», TTL ≈10 мин. «Из кэша» = `cached_input_tokens` последнего запроса | Примерно: OpenAI не сообщает TTL |
| DeepSeek Harness | `~/.dsh/sessions/*/<id>/session.v4.jsonl.zstd` | «часы» вместо таймера, время последнего ответа, `cacheReadTokens` | Без таймера: кэш дисковый |

Какой лог у какого чата — берётся из базы сессий Orca (`agent-session-domain.db` в папке данных Orca, только чтение): id чата → id сессии агента. Список рабочих пространств, статусы и терминальные агенты — из host API (`workspace.list`, `agents.list`, событие `agent.status.changed`).

Плагин ничего не пишет: ни в логи агентов, ни в базу и настройки Orca. Панель — HTML (`src/panel.ts`, разметка и стили в `src/view.ts`, логотипы в `src/logos.ts`): компонент `Image` в компонентных панелях этой версии Orca не рисуется, а логотипам нужен inline SVG. Таймер тикает в панели раз в секунду; логи перечитываются не чаще раза в 10 секунд (панель спрашивает раз в 12 секунд, файл без изменений повторно не разбирается).

## Доступы

- `trusted-worker` — свой Node-процесс: читает логи агентов и базу сессий Orca;
- `agent:read` — события смены статуса агента;
- `workspace:read` — названия проектов и рабочих пространств;
- `workspace:write` — только чтобы открыть рабочее пространство по клику (`workspace.open`, `terminal.focus`).

## Установка

Нужны Orca 1.4.259 или новее, macOS и включённые плагины (Settings → Plugins → Turn on plugins).

1. В терминале:

   ```sh
   orca plugin install https://github.com/sergekruf/orca-cache-timer --json
   ```

   Короткая запись — `orca plugin install sergekruf/orca-cache-timer`, конкретная версия — `sergekruf/orca-cache-timer@v0.2.2`. Первый запуск ничего не ставит, а печатает список доступов (раздел «Доступы» выше) и ту же команду с `--approve <отпечаток>`.
2. Сверить список доступов и выполнить напечатанную команду с `--approve`.
3. Открыть панель: значок «Кэш сессий» в правой боковой панели или `orca plugin open sergekruf.cache-timer --panel cache-timer`.

Без доступа к GitHub: скачать `orca-cache-timer-<версия>.zip` со страницы релиза, распаковать и поставить из папки — `orca plugin install <папка>/orca-cache-timer-<версия> --json`. Тогда ключ плагина будет `local.cache-timer`.

Что должно быть на машине:

- агенты, запущенные из Orca: Claude Code, Codex, DeepSeek Harness — любой набор, остальные агенты показываются без таймера;
- их логи на стандартных местах: `~/.claude/projects/`, `~/.codex/sessions/`, `~/.dsh/sessions/` (у чата со своей папкой настроек агента берётся она);
- база сессий Orca `~/Library/Application Support/orca/agent-session-domain.db` — создаётся самой Orca.

Обновление: `orca plugin update sergekruf.cache-timer`. Удаление: `orca plugin uninstall sergekruf.cache-timer`.

## Разработка

```sh
npm install                 # типы Node для tsc; в плагин не попадают
npx tsc -p .                # проверка типов
orca plugin test . --json   # тесты
sh scripts/pack.sh          # dist/orca-cache-timer-<версия>.zip для установки
orca plugin dev load . --json   # живая загрузка из папки; с кодом нужен --approve <отпечаток>
```

Скриншот в `docs/panel.png` снят с демо-страницы, а не с живой панели, чтобы в него не попали настоящие сессии:

```sh
DEMO_HTML=/tmp/panel.html orca plugin test . --json   # src/demo.test.ts пишет страницу на данных fixtures.ts
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars \
  --force-device-scale-factor=2 --window-size=600,650 --screenshot=docs/panel.png file:///tmp/panel.html
```

Обложка и скриншоты для страницы в каталоге Orca (`docs/cover.png`, `docs/screenshot-*.png`, поля `cover` и `screenshots` манифеста) собираются на тех же демо-данных: `sh scripts/catalog-images.sh`.

`orca plugin validate`, `check` и `install` на рабочей папке после `npm install` не проходят: в `node_modules` лежат симлинки. Проверять нужно чистый клон или распакованный архив.

## Ограничения

- Связь чата с логом опирается на внутреннюю базу Orca. Если её формат изменится, панель покажет предупреждение, а у чатов будет «модель неизвестна».
- Таймер считает от последнего ответа в логе. Кэш Anthropic может быть сброшен раньше TTL (смена модели, правка системного промпта) — этого в логе не видно.
- Запросы субагентов лежат в отдельных логах и не учитываются.
- Клик открывает рабочее пространство, а в нём остаётся та вкладка, что была активна последней: способа показать вкладку конкретного чата в host API плагинов (1.10) и в CLI нет. У чатов нет терминала, поэтому `terminal.focus` их не принимает, а `agent.resume` запустил бы вторую копию сессии в фоне. Внутренний метод Orca `session.tabs.activate` это умеет, но плагину пришлось бы читать токен управления приложением из `orca-runtime.json` — так делать не стали.
- Проверено на macOS с логами на этой машине; SSH- и WSL-сессии не читаются.

## Лицензия

[MIT](LICENSE)
