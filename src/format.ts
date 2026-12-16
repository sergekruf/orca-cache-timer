// Тексты строки кэша. Чистые функции: их проверяют тесты без панели.
import type { SessionRow } from './protocol'

/** Остаток как ММ:СС (минуты не обрезаются: 60:00 для целого часа). */
export function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function tokens(count: number): string {
  if (count >= 999_500) return `${(count / 1_000_000).toFixed(1).replace('.0', '')}M`
  if (count >= 1000) return `${Math.round(count / 1000)}k`
  return String(count)
}

export function ttlLabel(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  return minutes % 60 === 0 ? `${minutes / 60} ч` : `${minutes} мин`
}

export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'только что'
  if (minutes < 60) return `${minutes} мин назад`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} ч назад`
  return `${Math.floor(hours / 24)} дн назад`
}

const AGENTS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  dsh: 'DeepSeek',
  gemini: 'Gemini',
  antigravity: 'Antigravity'
}
export const agentLabel = (agent: string): string => AGENTS[agent] ?? agent

export type Brand = 'claude' | 'openai' | 'deepseek' | 'gemini' | 'kimi' | 'minimax' | 'qwen' | 'glm' | 'unknown'

/** Порядок чипов в строке нейросетей при равной нагрузке. */
export const BRANDS: readonly Brand[] = ['claude', 'openai', 'gemini', 'deepseek', 'kimi', 'minimax', 'qwen', 'glm', 'unknown']

const AGENT_BRANDS: Record<string, Brand> = {
  claude: 'claude',
  codex: 'openai',
  dsh: 'deepseek',
  gemini: 'gemini',
  antigravity: 'gemini',
  kimi: 'kimi'
}

/** Чей логотип рисовать: сначала по имени модели, без неё — по агенту. */
export function brand(row: Pick<SessionRow, 'agent' | 'model'>): Brand {
  const model = row.model?.toLowerCase() ?? ''
  if (/claude|opus|sonnet|haiku|fable|mythos/.test(model)) return 'claude'
  if (/deepseek/.test(model)) return 'deepseek'
  if (/^(gpt|o\d|codex|chatgpt)/.test(model)) return 'openai'
  if (/gemini|gemma/.test(model)) return 'gemini'
  if (/kimi|moonshot/.test(model)) return 'kimi'
  if (/minimax|abab/.test(model)) return 'minimax'
  if (/qwen|qwq/.test(model)) return 'qwen'
  if (/glm|zhipu|chatglm/.test(model)) return 'glm'
  return AGENT_BRANDS[row.agent] ?? 'unknown'
}

export type CacheLine = {
  /** Справа в первой строке: остаток ММ:СС, «остыл», «часы» или «—». */
  timer: string
  /** Хвост второй строки: TTL и токены. */
  detail: string
  /** warm — кэш жив, low — осталось меньше пятой части, cold — остыл или неизвестно. */
  heat: 'warm' | 'low' | 'cold'
}

/** Осталось ли время у кэша строки; null, когда строгого таймера нет. */
export function remaining(row: SessionRow, now: number): number | null {
  if (row.ttlMs === null || row.lastAt === null) return null
  return row.lastAt + row.ttlMs - now
}

const join = (...parts: (string | null)[]): string => parts.filter(Boolean).join(' · ')

export function cacheLine(row: SessionRow, now: number): CacheLine {
  const cached = row.cachedTokens
  const answered = row.lastAt === null ? null : `ответ ${ago(now - row.lastAt)}`

  if (row.cache === 'hours') {
    return {
      timer: 'часы',
      detail: join('кэш на диске', answered, cached === null ? null : `из кэша ${tokens(cached)}`),
      heat: 'warm'
    }
  }
  const left = remaining(row, now)
  if (left === null || row.ttlMs === null || row.cache === 'unknown') {
    return {
      timer: '—',
      detail: join(
        row.note ?? 'нет данных о кэше',
        answered,
        cached === null ? null : `в кэше ${tokens(cached)}`
      ),
      heat: 'cold'
    }
  }
  const approx = row.cache === 'approx'
  const ttl = `TTL ${approx ? '≈' : ''}${ttlLabel(row.ttlMs)}`
  // Claude: столько лежит в кэше. Codex: столько последний запрос взял из кэша.
  const size = cached === null ? null : `${approx ? 'из кэша' : 'в кэше'} ${tokens(cached)}`
  if (left <= 0) {
    return { timer: approx ? '≈ остыл' : 'остыл', detail: join(ago(-left), ttl, size), heat: 'cold' }
  }
  return {
    timer: `${approx ? '≈ ' : ''}${clock(left)}`,
    detail: join(ttl, size),
    heat: left / row.ttlMs < 0.2 ? 'low' : 'warm'
  }
}

export type HeadLine = {
  /** Жирная первая строка: проект, а у сессии в папке (бота) — имя папки. */
  head: string
  /** Вторая строка: название вкладки чата; null, когда оно уже стоит в первой. */
  chat: string | null
  /** Рабочее пространство для серой строки; null, когда оно уже стоит в первой или его нет. */
  space: string | null
}

/**
 * У чата в папке (бота) проекта нет, а имя папки Orca отдаёт как рабочее пространство:
 * оно и идёт в заголовок.
 */
export function headLine(row: Pick<SessionRow, 'title' | 'project' | 'workspace'>): HeadLine {
  if (row.project) return { head: row.project, chat: row.title, space: row.workspace }
  if (row.workspace) return { head: row.workspace, chat: row.title, space: null }
  return { head: row.title, chat: null, space: null }
}
