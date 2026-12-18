// Вызовы CLI Orca, которых нет в host API плагинов: воркер (trusted-worker) запускает `orca`.
// Открыть чат бота во вкладке: `orca bot chats open <id> --bot <имя> --focus --json`.
// Пометить пространство непрочитанным или прочитанным: `orca worktree set --worktree <…> --unread|--read`.
import { execFile, type ExecFileException } from 'node:child_process'

type ExecError = Pick<ExecFileException, 'message' | 'code' | 'killed'>

/** Где искать CLI: у воркера PATH бывает урезан, поэтому и полные пути. */
export const ORCA_BINS = ['orca', '/usr/local/bin/orca', '/Applications/Orca.app/Contents/Resources/bin/orca']
const TIMEOUT = 20_000

type Run = (bin: string, args: string[]) => Promise<{ stdout: string; error: ExecError | null }>

const run: Run = (bin, args) =>
  new Promise((resolve) => {
    execFile(bin, args, { timeout: TIMEOUT, maxBuffer: 1 << 20 }, (error, stdout) =>
      resolve({ stdout: String(stdout ?? ''), error })
    )
  })

/** Ответ CLI с `--json` → null, если открыто, иначе причина по-русски или как её дала Orca. */
export function failureOf(stdout: string, error: ExecError | null): string | null {
  try {
    const answer = JSON.parse(stdout) as { ok?: boolean; error?: { message?: string } }
    if (answer.ok === true) return null
    if (answer.error?.message) return answer.error.message
  } catch {
    // Не JSON: ниже — по коду выхода.
  }
  if (!error) return null
  if (error.killed) return 'Orca не ответила за 20 секунд'
  return error.message.split('\n')[0] || 'CLI Orca завершился с ошибкой'
}

/** Отказ `orca bot chats open`: такого чата у бота больше нет (закрыт, удалён или служебный). */
export const isNoChat = (reason: string): boolean => /\bhas no chat\b/.test(reason)

/** Запускает CLI Orca с `--json`; бросает ошибку с причиной, если команда не удалась. */
async function runOrca(args: string[], exec: Run): Promise<void> {
  for (const bin of ORCA_BINS) {
    const { stdout, error } = await exec(bin, args)
    if (error?.code === 'ENOENT') continue
    const failure = failureOf(stdout, error)
    if (failure) throw new Error(failure)
    return
  }
  throw new Error('CLI Orca не найден (команда orca)')
}

export async function openBotChat(bot: string, chatId: string, exec: Run = run): Promise<void> {
  await runOrca(['bot', 'chats', 'open', chatId, '--bot', bot, '--focus', '--json'], exec)
}

/** Показать панель плагина справа (`orca plugin open`): развернёт правую панель, если она свёрнута. */
export async function openPanel(pluginKey: string, exec: Run = run): Promise<void> {
  await runOrca(['plugin', 'open', pluginKey, '--panel', 'cache-timer', '--environment=local', '--json'], exec)
}

/**
 * Под каким ключом плагин установлен: `local.cache-timer` из папки, `sergekruf.cache-timer` с GitHub.
 * Orca его воркеру не сообщает, но кладёт плагин в `plugins/<ключ>/<хеш>/`.
 */
export const pluginKeyOf = (file: string): string =>
  /[\\/]plugins[\\/]([\w-]+\.cache-timer)[\\/]/.exec(file)?.[1] ?? 'local.cache-timer'

/**
 * Селектор CLI для id пространства из host API: `identity:…` и `folder:…` CLI понимает как есть,
 * старый id worktree (`<id проекта>::<путь>`) — через `id:`.
 */
export const workspaceSelector = (workspaceId: string): string =>
  /^(identity|folder|id):/.test(workspaceId) ? workspaceId : `id:${workspaceId}`

/** Жирное пространство в сайдбаре Orca и в Activity — или снять эту отметку. */
export async function setWorkspaceUnread(workspaceId: string, unread: boolean, exec: Run = run): Promise<void> {
  const args = ['worktree', 'set', '--worktree', workspaceSelector(workspaceId), unread ? '--unread' : '--read', '--json']
  await runOrca(args, exec)
}
