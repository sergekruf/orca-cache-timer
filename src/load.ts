// Средняя нагрузка по нейросетям: сколько их сессий в среднем отвечали одновременно.
// Источник — статусы агентов, которые воркер и так собирает в снимок (Orca сообщает
// «working», пока агент отвечает). Каждый снимок — замер; между замерами число считается
// постоянным, но не дольше MAX_GAP: дальше время не наблюдалось и в среднее не идёт.
import { brand, type Brand } from './format'
import type { BrandLoad, SessionRow } from './protocol'

/** Окно, за которое считается среднее. */
export const LOAD_WINDOW = 60 * 60_000
/** Замер действует не дольше этого: панель спрашивает снимок раз в 12 с, пока открыта. */
export const MAX_GAP = 60_000

type Sample = { at: number; working: Partial<Record<Brand, number>> }

export class LoadTracker {
  private samples: Sample[] = []

  observe(at: number, rows: readonly SessionRow[]): void {
    const working: Partial<Record<Brand, number>> = {}
    for (const row of rows) {
      if (row.state !== 'working') continue
      const kind = brand(row)
      working[kind] = (working[kind] ?? 0) + 1
    }
    const last = this.samples[this.samples.length - 1]
    if (last && at < last.at) return
    this.samples.push({ at, working })
    // Замеры целиком раньше окна больше не нужны.
    const from = at - LOAD_WINDOW - MAX_GAP
    while (this.samples.length > 0 && this.samples[0].at < from) this.samples.shift()
  }

  load(now: number): BrandLoad {
    const from = now - LOAD_WINDOW
    let observedMs = 0
    const area: Partial<Record<Brand, number>> = {}
    this.samples.forEach((sample, i) => {
      const next = this.samples[i + 1]?.at ?? now
      const start = Math.max(sample.at, from)
      const end = Math.min(next, sample.at + MAX_GAP, now)
      if (end <= start) return
      observedMs += end - start
      for (const [kind, count] of Object.entries(sample.working) as [Brand, number][]) {
        area[kind] = (area[kind] ?? 0) + count * (end - start)
      }
    })
    const avg: Partial<Record<Brand, number>> = {}
    if (observedMs > 0) {
      for (const [kind, sum] of Object.entries(area) as [Brand, number][]) avg[kind] = sum / observedMs
    }
    return { windowMs: LOAD_WINDOW, observedMs, avg }
  }
}
