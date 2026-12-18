#!/usr/bin/env python3
"""Собирает страницы обложки и скриншотов каталога из демо-страницы панели (fixtures.ts)."""
import re
import sys
from pathlib import Path

DARK = (':host { --orca-foreground: #e8eaed; --orca-background: #131417; --orca-card: #1a1c20;'
        ' --orca-border: #2c2f36; --orca-muted-foreground: #8d939e; --orca-accent: #23262c;'
        ' --orca-ring: #58a6ff; display: block; }')


def shadow(name: str) -> str:
    """Демо-страница в shadow DOM с тёмной темой Orca вместо светлой."""
    demo = (Path(sys.argv[1]) / name).read_text()
    style = re.search(r'<style>(.*?)</style>', demo, re.S).group(1)
    body = re.search(r'<body>(.*)</body>', demo, re.S).group(1)
    style = re.sub(r':root \{ --orca-foreground.*?\}', '', style, count=1, flags=re.S)
    style = style.replace(':root {', ':host {').replace('html.dark {', ':host {')
    style = style.replace('body {', '.pbody {')
    return (f'<template shadowrootmode="open"><style>{style}{DARK}'
            '.state.working { animation: none; }</style>'
            f'<div class="pbody">{body}</div></template>')


panel = shadow('panel.html')

BASE = '''
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { background: #0a0b0d; color: #eceef1; font-family: system-ui, -apple-system, sans-serif;
  -webkit-font-smoothing: antialiased; overflow: hidden; }
.stage { position: relative; display: flex; align-items: center; height: 100%; }
.glow { position: absolute; inset: 0;
  background: radial-gradient(60% 70% at 78% 45%, rgba(63,185,80,.13), transparent 70%),
              radial-gradient(45% 55% at 8% 100%, rgba(88,166,255,.10), transparent 70%); }
.text { position: relative; flex: 1; min-width: 0; }
.eyebrow { color: #3fb950; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; }
h1 { margin: 0; font-weight: 700; letter-spacing: -.02em; line-height: 1.05; }
.lead { color: #aab0ba; line-height: 1.4; }
.agents { color: #8d939e; }
.agents b { color: #eceef1; font-weight: 600; }
.frame { position: relative; flex: none; border: 1px solid #2c2f36; border-radius: 14px; overflow: hidden;
  background: #131417; box-shadow: 0 30px 80px rgba(0,0,0,.55); }
.frame .bar { display: flex; align-items: center; gap: 7px; height: 30px; padding: 0 12px;
  background: #1a1c20; border-bottom: 1px solid #2c2f36; color: #8d939e; font-size: 12px; }
.frame .bar i { width: 10px; height: 10px; border-radius: 50%; background: #33363d; }
.frame .bar span { margin-left: 8px; }
ul { list-style: none; margin: 0; padding: 0; }
li { display: flex; gap: .7em; color: #aab0ba; line-height: 1.35; }
li b { color: #eceef1; font-weight: 600; }
.k { flex: none; font-variant-numeric: tabular-nums; font-weight: 600; text-align: right; }
.ok { color: #3fb950; } .warn { color: #d29922; } .cold { color: #8d939e; }
'''

def page(css: str, html: str, script: str = '') -> str:
    return (f'<!doctype html><html lang="ru"><meta charset="utf-8"><style>{BASE}{css}</style>'
            f'<body>{html}<script>{script}</script></body></html>')

def frame(width: int, zoom: float, content: str = panel) -> str:
    return (f'<div class="frame" style="zoom:{zoom}"><div class="bar"><i></i><i></i><i></i>'
            f'<span>Orca · правая панель</span></div>'
            f'<div id="panel" style="width:{width}px">{content}</div></div>')

# Обложка 1600×1000.
cover = page('''
.stage { padding: 0 90px; gap: 80px; }
.eyebrow { font-size: 19px; margin-bottom: 22px; }
h1 { font-size: 104px; }
.lead { font-size: 31px; margin: 30px 0 38px; }
.agents { font-size: 23px; }
''', f'''<div class="stage"><div class="glow"></div>
<div class="text"><div class="eyebrow">Плагин для Orca</div><h1>Кэш<br>сессий</h1>
<p class="lead">Сколько ещё жив кэш промпта у&nbsp;каждой агентной сессии, какие чаты не&nbsp;прочитаны, и&nbsp;поиск по&nbsp;всем чатам.</p>
<div class="agents"><b>Claude</b> · <b>Codex</b> · <b>DeepSeek</b></div></div>
{frame(500, 1.36)}</div>''')

# Скриншот 1: вся панель, 1280×800 при масштабе 2.
shot_panel = page('''
.stage { padding: 0 76px; gap: 64px; }
h1 { font-size: 50px; margin-bottom: 14px; }
.lead { font-size: 21px; margin: 0 0 34px; }
ul { display: grid; gap: 20px; font-size: 18px; }
.k { width: 92px; }
.new { padding: 1px 8px; font-size: 14px; font-weight: 700; color: #fff; background: #a371f7; border-radius: 999px; }
.here { display: inline-block; width: 26px; height: 17px; border-radius: 4px; box-shadow: inset 0 0 0 2px #e8eaed; }
''', f'''<div class="stage"><div class="glow"></div>
<div class="text"><h1>Все сессии —<br>в&nbsp;одной панели</h1>
<p class="lead">Тёплые сверху, остывшие ниже, чаты бота&nbsp;— под его карточкой.</p>
<ul>
<li><span class="k ok">59:40</span><span><b>Кэш жив.</b> Следующий запрос прочитает контекст из&nbsp;кэша&nbsp;— дёшево и&nbsp;быстро.</span></li>
<li><span class="k warn">00:40</span><span><b>Почти истёк.</b> Ответьте сейчас, чтобы не&nbsp;платить за&nbsp;контекст заново.</span></li>
<li><span class="k cold">остыл</span><span><b>Кэш сброшен.</b> Весь контекст будет записан в&nbsp;кэш заново.</span></li>
<li><span class="k ok">≈ 07:00</span><span><b>Codex</b>&nbsp;— оценка, <b>DeepSeek</b>&nbsp;— кэш на&nbsp;диске, живёт часами.</span></li>
<li><span class="k"><span class="new">новое</span></span><span><b>Не&nbsp;прочитано.</b> Агент закончил, пока вы не&nbsp;смотрели. Пометить можно и&nbsp;вручную.</span></li>
<li><span class="k"><span class="here"></span></span><span><b>Открыт сейчас.</b> Рамка показывает, какой чат на&nbsp;экране Orca.</span></li>
</ul></div>
{frame(500, 1.08)}</div>''')

# Скриншот 2: три строки крупно.
shot_row = page('''
.stage { flex-direction: column; justify-content: center; padding: 0 90px; gap: 34px; }
.text { flex: none; width: 100%; text-align: center; }
h1 { font-size: 42px; }
.lead { font-size: 21px; margin: 14px 0 0; }
ul { position: relative; display: grid; grid-template-columns: repeat(4, 1fr); gap: 28px; width: 100%; font-size: 16px; }
li { flex-direction: column; gap: 6px; padding-top: 14px; border-top: 1px solid #2c2f36; }
.k { text-align: left; font-size: 19px; }
''', f'''<div class="stage"><div class="glow"></div>
<div class="text"><h1>Что видно в&nbsp;строке сессии</h1>
<p class="lead">Проект и&nbsp;чат, модель, таймер до&nbsp;сброса кэша, полоса остатка и&nbsp;отметка «новое».</p></div>
{frame(520, 1.5)}
<ul>
<li><span class="k ok">59:40</span><span>Сколько осталось до&nbsp;сброса кэша промпта</span></li>
<li><span class="k">TTL 1 ч</span><span>Срок жизни кэша: 5&nbsp;минут или 1&nbsp;час</span></li>
<li><span class="k">в кэше 187k</span><span>Сколько токенов контекста лежит в&nbsp;кэше</span></li>
<li><span class="k cold">остыл</span><span>Кэш сброшен&nbsp;— контекст оплатится заново</span></li>
</ul></div>''', '''
const root = document.getElementById('panel').shadowRoot;
const keep = new Set(['a', 'c', 'f']);
root.querySelectorAll('.session').forEach((el) => { if (!keep.has(el.dataset.id)) el.remove(); });
root.querySelectorAll('details').forEach((el) => el.remove());
root.querySelectorAll('.group, #brands, .searchbar').forEach((el) => el.remove());
root.getElementById('unread').textContent = 'непрочитанных 1';
root.getElementById('warm').textContent = 'тёплых 2 из 3';
''')

# Скриншот 3: поиск.
shot_search = page('''
.stage { padding: 0 76px; gap: 64px; }
h1 { font-size: 50px; margin-bottom: 14px; }
.lead { font-size: 21px; margin: 0 0 34px; }
ul { display: grid; gap: 18px; font-size: 18px; }
''', f'''<div class="stage"><div class="glow"></div>
<div class="text"><h1>Поиск по&nbsp;всем чатам</h1>
<p class="lead">По&nbsp;названиям и&nbsp;тексту, вместе с&nbsp;закрытыми.</p>
<ul>
<li><span><b>Только на&nbsp;вашем компьютере.</b> Ищет индекс самой Orca, без&nbsp;нейросетей.</span></li>
<li><span><b>Ничего не&nbsp;хранит.</b> Запросы и&nbsp;найденное не&nbsp;сохраняются и&nbsp;не&nbsp;отправляются.</span></li>
<li><span><b>Формы слов.</b> «Салфетка», «салфетки» и&nbsp;«салфеток» дают один список.</span></li>
</ul></div>
{frame(500, 1.2, shadow('search.html'))}</div>''')

out = Path(sys.argv[1])
(out / 'cover.html').write_text(cover)
(out / 'shot-panel.html').write_text(shot_panel)
(out / 'shot-row.html').write_text(shot_row)
(out / 'shot-search.html').write_text(shot_search)
