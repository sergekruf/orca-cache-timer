// Чтение логов агентов. Только чтение: ни один файл здесь не открывается на запись.
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as zlib from 'node:zlib'
import type { CacheKind } from './protocol'

export const TTL_1H = 60 * 60 * 1000
export const TTL_5M = 5 * 60 * 1000
/** OpenAI не сообщает TTL; по документации кэш живёт 5–10 минут без обращений. */
export const TTL_CODEX_APPROX = 10 * 60 * 1000

export type CacheInfo = {
  model: string | null
  cache: CacheKind
  ttlMs: number | null
  lastAt: number | null
  cachedTokens: number | null
  note: string | null
}

export type AgentHomes = { claude: string; codex: string; dsh: string }

export function defaultHomes(env: Record<string, string | undefined> = process.env): AgentHomes {
  const home = os.homedir()
  return {
    claude: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    codex: env.CODEX_HOME || path.join(home, '.codex'),
    dsh: env.DSH_HOME || path.join(home, '.dsh')
  }
}

const unknown = (note: string, model: string | null = null): CacheInfo => ({
  model,
  cache: 'unknown',
  ttlMs: null,
  lastAt: null,
  cachedTokens: null,
  note
})

type Json = Record<string, unknown>
const obj = (value: unknown): Json | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
const num = (value: unknown): number => (typeof value === 'number' && isFinite(value) ? value : 0)
const str = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

function parseLine(line: string): Json | null {
  try {
    return obj(JSON.parse(line))
  } catch {
    return null
  }
}

// ---------- Claude ----------

export type ClaudeScan = {
  /** Последний ответ ассистента с usage найден. */
  found: boolean
  model: string | null
  lastAt: number | null
  cachedTokens: number
  /** TTL, если в просмотренных строках есть запись в кэш. */
  ttlMs: number | null
}

/**
 * Строки лога Claude Code, от старых к новым. TTL берётся из последнего ответа, где кэш
 * записывался: `ephemeral_1h_input_tokens` → 1 ч, `ephemeral_5m_input_tokens` → 5 мин. Ответ,
 * который кэш только читал, продлевает его на тот же TTL, поэтому ищем запись раньше.
 */
export function scanClaude(lines: readonly string[]): ClaudeScan {
  const scan: ClaudeScan = { found: false, model: null, lastAt: null, cachedTokens: 0, ttlMs: null }
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue
    const row = parseLine(line)
    if (!row || row.type !== 'assistant' || row.isSidechain === true) continue
    const message = obj(row.message)
    const usage = obj(message?.usage)
    if (!message || !usage || message.model === '<synthetic>') continue
    const created = num(usage.cache_creation_input_tokens)
    if (!scan.found) {
      scan.found = true
      scan.model = str(message.model)
      const at = Date.parse(String(row.timestamp))
      scan.lastAt = isFinite(at) ? at : null
      scan.cachedTokens = num(usage.cache_read_input_tokens) + created
    }
    const split = obj(usage.cache_creation)
    if (num(split?.ephemeral_1h_input_tokens) > 0) scan.ttlMs = TTL_1H
    else if (num(split?.ephemeral_5m_input_tokens) > 0) scan.ttlMs = TTL_5M
    // Старые версии не делят запись по TTL: у API по умолчанию 5 минут.
    else if (created > 0 && !split) scan.ttlMs = TTL_5M
    if (scan.ttlMs !== null) break
  }
  return scan
}

function claudeInfo(file: string): CacheInfo {
  const size = fs.statSync(file).size
  let scan: ClaudeScan | null = null
  // Нужные записи почти всегда в хвосте; читаем больше, только если их там нет.
  for (const want of [512 * 1024, 4 * 1024 * 1024, 32 * 1024 * 1024, MAX_READ]) {
    scan = scanClaude(readTailLines(file, want))
    if ((scan.found && scan.ttlMs !== null) || want >= size) break
  }
  return claudeInfoFromScan(scan)
}

/** Данные кэша Claude по результату `scanClaude`. */
export function claudeInfoFromScan(scan: ClaudeScan | null): CacheInfo {
  if (!scan || !scan.found) return unknown('в логе ещё нет ответов модели')
  if (scan.cachedTokens === 0) {
    return { ...unknown('последний ответ не использовал кэш', scan.model), lastAt: scan.lastAt }
  }
  if (scan.ttlMs === null) {
    return {
      ...unknown('в логе не найдена запись в кэш, TTL неизвестен', scan.model),
      lastAt: scan.lastAt,
      cachedTokens: scan.cachedTokens
    }
  }
  return {
    model: scan.model,
    cache: 'exact',
    ttlMs: scan.ttlMs,
    lastAt: scan.lastAt,
    cachedTokens: scan.cachedTokens,
    note: null
  }
}

// ---------- Codex ----------

/** Строки rollout-файла Codex, от старых к новым. */
export function scanCodex(lines: readonly string[]): CacheInfo | null {
  let model: string | null = null
  let lastAt: number | null = null
  let cached: number | null = null
  for (let i = lines.length - 1; i >= 0 && (model === null || lastAt === null); i--) {
    const line = lines[i]
    if (!line.includes('token_') && !line.includes('"turn_context"')) continue
    const row = parseLine(line)
    const payload = obj(row?.payload)
    if (!row || !payload) continue
    if (row.type === 'turn_context' || row.type === 'token_usage_record') {
      model ??= str(payload.model)
    }
    if (lastAt !== null) continue
    const usage =
      row.type === 'token_usage_record'
        ? obj(payload.usage)
        : row.type === 'event_msg' && payload.type === 'token_count'
          ? obj(obj(payload.info)?.last_token_usage)
          : null
    if (!usage) continue
    const at = Date.parse(String(row.timestamp))
    if (!isFinite(at)) continue
    lastAt = at
    cached = num(usage.cached_input_tokens)
  }
  if (lastAt === null) return model ? unknown('в логе ещё нет ответов модели', model) : null
  return {
    model,
    cache: 'approx',
    ttlMs: TTL_CODEX_APPROX,
    lastAt,
    cachedTokens: cached,
    note: null
  }
}

// ---------- DeepSeek Harness ----------

/** Строки распакованного session.v4.jsonl, от старых к новым. */
export function scanDsh(lines: readonly string[]): CacheInfo | null {
  let model: string | null = null
  let lastAt: number | null = null
  let cached: number | null = null
  for (let i = lines.length - 1; i >= 0 && (model === null || lastAt === null); i--) {
    const line = lines[i]
    const isContext = line.startsWith('{"type":"request/context"')
    const isAnswer = line.startsWith('{"type":"assistant/message"')
    if (!isContext && !isAnswer) continue
    const row = parseLine(line)
    const data = obj(row?.data)
    if (!row || !data) continue
    if (isContext) {
      model ??= str(data.model)
      continue
    }
    if (lastAt !== null) continue
    const usage = obj(data.usage) ?? obj(obj(data.message)?.usage) ?? obj(row.usage)
    if (!usage) continue
    lastAt = num(row.time) || null
    cached = num(usage.cacheReadTokens)
  }
  if (lastAt === null && model === null) return null
  return { model, cache: 'hours', ttlMs: null, lastAt, cachedTokens: cached, note: null }
}

/**
 * Данные кэша по уже прочитанным строкам лога: так разбираются логи с удалённого сервера,
 * откуда приходят только нужные строки.
 */
export function infoFromLines(agent: string, lines: readonly string[]): CacheInfo {
  if (agent === 'claude') return claudeInfoFromScan(scanClaude(lines))
  if (agent === 'codex') return scanCodex(lines) ?? unknown('в логе нет данных о токенах')
  if (agent === 'dsh') return scanDsh(lines) ?? unknown('в логе нет данных о токенах')
  return unknown('логи этого агента не поддерживаются')
}

/** Агенты, чьи логи плагин умеет читать. */
const SUPPORTED = new Set(['claude', 'codex', 'dsh'])

export const unknownInfo = unknown

// ---------- файлы ----------

const MAX_READ = 128 * 1024 * 1024

/** Последние `want` байт файла по строкам; первая, возможно обрезанная, отбрасывается. */
export function readTailLines(file: string, want: number): string[] {
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const length = Math.min(size, want)
    const buffer = Buffer.alloc(length)
    fs.readSync(fd, buffer, 0, length, size - length)
    const lines = buffer.toString('utf8').split('\n')
    if (length < size) lines.shift()
    return lines
  } finally {
    fs.closeSync(fd)
  }
}

const ZSTD_PATHS = ['zstd', '/opt/homebrew/bin/zstd', '/usr/local/bin/zstd', '/usr/bin/zstd']

/**
 * Делит файл zstd на кадры. DeepSeek Harness дописывает лог новыми кадрами, а
 * `zstdDecompressSync` распаковывает только первый, поэтому границы находим сами (RFC 8878).
 */
export function splitZstdFrames(data: Buffer): Buffer[] {
  const frames: Buffer[] = []
  let pos = 0
  while (pos + 4 <= data.length) {
    const start = pos
    const magic = data.readUInt32LE(pos)
    pos += 4
    if (magic >>> 4 === 0x184d2a5) {
      // Пропускаемый кадр: длина и произвольные данные.
      pos += 4 + data.readUInt32LE(pos)
      continue
    }
    if (magic !== 0xfd2fb528) throw new Error('это не zstd')
    const descriptor = data[pos]
    const single = (descriptor & 0x20) !== 0
    const contentSize = [single ? 1 : 0, 2, 4, 8][descriptor >> 6]
    const dictionary = [0, 1, 2, 4][descriptor & 3]
    pos += 1 + (single ? 0 : 1) + dictionary + contentSize
    for (;;) {
      if (pos + 3 > data.length) throw new Error('файл zstd обрезан')
      const header = data.readUIntLE(pos, 3)
      pos += 3
      pos += ((header >> 1) & 3) === 1 ? 1 : header >> 3
      if (header & 1) break
    }
    if (descriptor & 4) pos += 4
    if (pos > data.length) throw new Error('файл zstd обрезан')
    frames.push(data.subarray(start, pos))
  }
  return frames
}

function readZstd(file: string): string {
  const native = (zlib as { zstdDecompressSync?: (input: Buffer) => Buffer }).zstdDecompressSync
  if (typeof native === 'function') {
    const parts = splitZstdFrames(fs.readFileSync(file)).map((frame) => native(frame))
    return Buffer.concat(parts).toString('utf8')
  }
  for (const bin of ZSTD_PATHS) {
    try {
      return execFileSync(bin, ['-dc', file], { maxBuffer: MAX_READ }).toString('utf8')
    } catch {
      // пробуем следующий путь
    }
  }
  throw new Error('нет распаковщика zstd')
}

const listDirs = (dir: string): string[] => {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

/** Находит логи по родному id сессии и помнит, что уже прочитано, пока файл не изменился. */
export class LogReader {
  private readonly paths = new Map<string, string>()
  private readonly parsed = new Map<string, { stamp: string; info: CacheInfo }>()
  private codexIndex: Map<string, string> | null = null
  private codexIndexedAt = 0
  private readonly homes: AgentHomes

  constructor(homes: AgentHomes = defaultHomes()) {
    this.homes = homes
  }

  /** Данные кэша для сессии агента `agent` с родным id `nativeId`. */
  read(agent: string, nativeId: string, home?: string | null, now = Date.now()): CacheInfo {
    try {
      if (!SUPPORTED.has(agent)) return unknown('логи этого агента не поддерживаются')
      const file = this.locate(agent, nativeId, home ?? null, now)
      if (!file) return unknown('файл лога не найден')
      const stat = fs.statSync(file)
      const stamp = `${stat.mtimeMs}:${stat.size}`
      const known = this.parsed.get(file)
      if (known && known.stamp === stamp) return known.info
      const info = this.parse(agent, file)
      this.parsed.set(file, { stamp, info })
      return info
    } catch (error) {
      return unknown(`лог не прочитан: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private parse(agent: string, file: string): CacheInfo {
    if (agent === 'claude') return claudeInfo(file)
    if (agent === 'codex') {
      const size = fs.statSync(file).size
      for (const want of [512 * 1024, 8 * 1024 * 1024, MAX_READ]) {
        const info = scanCodex(readTailLines(file, want))
        if (info?.lastAt != null || want >= size) return info ?? unknown('в логе нет данных о токенах')
      }
    }
    if (agent === 'dsh') {
      return scanDsh(readZstd(file).split('\n')) ?? unknown('в логе нет данных о токенах')
    }
    return unknown('логи этого агента не поддерживаются')
  }

  private locate(agent: string, id: string, home: string | null, now: number): string | null {
    // Id попадает в имя файла: всё, что не похоже на id, отбрасываем.
    if (!/^[A-Za-z0-9_-]{8,}$/.test(id)) return null
    const key = `${agent}:${id}`
    const known = this.paths.get(key)
    if (known && fs.existsSync(known)) return known
    const found =
      agent === 'claude'
        ? this.findClaude(id, home)
        : agent === 'codex'
          ? this.findCodex(id, home, now)
          : agent === 'dsh'
            ? this.findDsh(id, home)
            : null
    if (found) this.paths.set(key, found)
    return found
  }

  private findClaude(id: string, home: string | null): string | null {
    const root = path.join(home ?? this.homes.claude, 'projects')
    for (const dir of listDirs(root)) {
      const file = path.join(root, dir, `${id}.jsonl`)
      if (fs.existsSync(file)) return file
    }
    return null
  }

  private findCodex(id: string, home: string | null, now: number): string | null {
    // Файлы лежат в sessions/ГГГГ/ММ/ДД; обходим дерево не чаще раза в минуту.
    if (!this.codexIndex || (!this.codexIndex.has(id) && now - this.codexIndexedAt > 60_000)) {
      const index = new Map<string, string>()
      const root = path.join(home ?? this.homes.codex, 'sessions')
      for (const y of listDirs(root)) {
        for (const m of listDirs(path.join(root, y))) {
          for (const d of listDirs(path.join(root, y, m))) {
            const dir = path.join(root, y, m, d)
            let names: string[] = []
            try {
              names = fs.readdirSync(dir)
            } catch {
              continue
            }
            for (const name of names) {
              const match = /^rollout-.*?-([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/.exec(name)
              if (match) index.set(match[1], path.join(dir, name))
            }
          }
        }
      }
      this.codexIndex = index
      this.codexIndexedAt = now
    }
    return this.codexIndex.get(id) ?? null
  }

  private findDsh(id: string, home: string | null): string | null {
    const root = path.join(home ?? this.homes.dsh, 'sessions')
    for (const dir of listDirs(root)) {
      for (const name of [id, `session-${id}`]) {
        const file = path.join(root, dir, name, 'session.v4.jsonl.zstd')
        if (fs.existsSync(file)) return file
      }
    }
    return null
  }
}
