/// Workspaces' rows (ov-2246, docs/app-navigation.md): a workspace is a chat with its orchestrator, and this is the list
/// of them, as the system's own list of messages has it. The pinned are first, in the order they were pinned, then the
/// others by the last word, and those with none in the runner's order. Only counts cross workspaces, and each row is one
/// workspace's alone.
///
/// Plain functions of `State`, with no React.

import type { Entity } from '../protocol/messages'
import type { State } from '../store/store'
import { workspaceNames, type Called } from './workspace-names'

export interface ChatRow extends Called {
  readonly id: string
  readonly line: string
  readonly says: Entity<'chat'>['says']
  readonly at: number
  readonly unread: boolean
  readonly needs: number
  readonly waiting: string | null
  readonly pinned: boolean
}

/// A workspace as the runner names it where it has no rows: one from before them.
export interface Plain { readonly id: string; readonly name?: string; readonly label?: string }

/// Every row, in order. `named` is what the runner calls its workspaces, used only while it has given no rows.
export function chatRows({ server }: State, named: readonly Plain[], pins: readonly string[]): ChatRow[] {
  const chats = [...server.chat.byId.values()]
  const pinned = (id: string): number => { const at = pins.indexOf(id); return at < 0 ? pins.length : at }
  if (!chats.length) return named.map((each): ChatRow => ({
    id: each.id, name: each.label ?? each.name ?? each.id, detail: null, line: '', says: 'words', at: 0, unread: false, needs: 0, waiting: null, pinned: pins.includes(each.id),
  })).sort((a, b) => pinned(a.id) - pinned(b.id))
  const names = workspaceNames(chats.map(({ id, name, repository }) => ({ id, name, repository, runner: '', prefix: '' })))
  return chats.sort((a, b) => pinned(a.id) - pinned(b.id) || b.at - a.at || a.rank - b.rank || (a.id < b.id ? -1 : 1)).map(chat => ({
    id: chat.id, ...names.get(chat.id)!, line: chat.line, says: chat.says, at: chat.at, unread: !!chat.unread, needs: chat.needs, waiting: chat.waiting ?? null, pinned: pins.includes(chat.id),
  }))
}

export const sameRows = (a: readonly ChatRow[], b: readonly ChatRow[]): boolean =>
  a === b || (a.length === b.length && a.every((row, i) => (Object.keys(row) as (keyof ChatRow)[]).every(key => row[key] === b[i][key])))

/// How many things need the person in every workspace but `here`: all that one says of another.
export const elsewhere = (rows: readonly ChatRow[], here: string): number => rows.reduce((sum, { id, needs }) => id === here ? sum : sum + needs, 0)

/// When `workspace` last said something the person hasn't read, or null: what reading its chat now tells the runner.
export const unreadAt = (workspace: string) => ({ server }: State): number | null => {
  const chat = server.chat.byId.get(workspace)
  return chat?.unread ? chat.at : null
}

/// The letter of its round mark, and which of `colors` that has: the same for a workspace wherever it is drawn.
export function avatarOf({ id, name }: { id: string; name: string }, colors: number): { letter: string; color: number } {
  let sum = 0
  for (const char of id) sum = (sum * 31 + char.codePointAt(0)!) >>> 0
  const [letter = '?'] = name.match(/[\p{L}\p{N}]/u) ?? []
  return { letter: letter.toLocaleUpperCase(), color: sum % colors }
}

/// When a row last said something, as the systems' own lists of messages have it: the time today, then Yesterday, the day
/// within a week, and the date. `''` for never.
export function timeOf(at: number, now: number, yesterday: string, locale?: string): string {
  if (!at) return ''
  const day = (ms: number): number => { const date = new Date(ms); return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000 }
  const then = new Date(at), ago = day(now) - day(at)
  // A runner whose clock is ahead of this one's said it just now.
  if (ago <= 0) return then.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  if (ago === 1) return yesterday
  return ago < 7 ? then.toLocaleDateString(locale, { weekday: 'long' }) : then.toLocaleDateString(locale, { day: 'numeric', month: 'numeric', year: '2-digit' })
}
