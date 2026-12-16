// Настройка опроса серверов по SSH: какие адреса вписал пользователь и включён ли опрос.
// Хранится в хранилище плагина. Из профиля Orca и ~/.ssh адреса не берутся.
import type { SshSettings } from './protocol'

export const SSH_KEY = 'remote.ssh'
export const SSH_OFF: SshSettings = { enabled: false, hosts: [] }

export type SshAddress = { user: string | null; host: string; port: number | null }

// Первый символ — буква или цифра, дальше без пробелов, кавычек и прочего: адрес не может стать
// параметром ssh (`-oProxyCommand=…`) ни целиком, ни в части пользователя.
const ADDRESS = /^(?:([A-Za-z0-9_][A-Za-z0-9._-]{0,63})@)?([A-Za-z0-9][A-Za-z0-9._-]{0,252})(?::(\d{1,5}))?$/

/** `[пользователь@]сервер[:порт]`, сервер — адрес или имя из ~/.ssh/config; null — адрес не годится. */
export function parseAddress(value: unknown): SshAddress | null {
  const match = typeof value === 'string' ? ADDRESS.exec(value) : null
  if (!match) return null
  const port = match[3] === undefined ? null : Number(match[3])
  if (port !== null && (port < 1 || port > 65_535)) return null
  return { user: match[1] ?? null, host: match[2], port }
}

/** Аргументы ssh до удалённой команды. Без вопросов (BatchMode), адрес — после `--`. */
export function sshArgs(address: SshAddress): string[] {
  const args = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5']
  if (address.port !== null) args.push('-p', String(address.port))
  if (address.user) args.push('-l', address.user)
  return [...args, '--', address.host]
}

/** Настройка из хранилища: негодные адреса отбрасываются, без адресов опрос выключен. */
export function parseSettings(value: unknown): SshSettings {
  const raw = (value ?? {}) as { enabled?: unknown; hosts?: unknown }
  const hosts = Array.isArray(raw.hosts) ? raw.hosts.filter((h): h is string => parseAddress(h) !== null) : []
  return { enabled: raw.enabled === true && hosts.length > 0, hosts: [...new Set(hosts)] }
}
