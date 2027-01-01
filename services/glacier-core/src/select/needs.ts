/// Needs you's selectors (ov-1755): plain functions of `State`. The list
/// selector returns ids; each row selects its own item, so an item changing
/// renders its row and nothing else.
///
/// Which group an item is in, its words and its answers are the core's
/// (`glacier_shell::needs`); these only order what it sent and decide where
/// a group's head goes.

import type { Entity, NeedAnswer } from '../protocol/messages'
import type { Refusal, State } from '../store/store'
import { orchestratorTerminal, sent } from './thread'

/// One line of the list: an item's id, marked `^` when its group's head is
/// drawn above it. Every line is an item, so J / K move from item to item.
export type NeedLine = string

/// The list in order. A group's head shows above its first item when the list
/// splits (more than one of Yours, Everyone else and On other runners is
/// here), and always for a `headed` group (Runner), as ov-1751 draws it.
/// With `workspace`, only that one's rows (the app's, ov-2243).
export function needLines(state: State, workspace?: string): NeedLine[] {
  const needs = needsIn(state, workspace).filter(need => !workspace || isRow(state, need, workspace)).sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1))
  const plain = new Set<string>()
  for (const need of needs) if (!need.headed) plain.add(need.group)
  const split = plain.size > 1
  const lines: NeedLine[] = []
  let group: string | null = null
  for (const need of needs) {
    const starts = need.group !== group
    group = need.group
    lines.push(starts && (split || need.headed) ? `^${need.id}` : need.id)
  }
  return lines
}

/// What waits in `workspace`: what is asked there, and what the runner asks of all of its workspaces, such as a sign-in.
const needsIn = (state: State, workspace?: string): Entity<'need'>[] =>
  [...state.server.need.byId.values()].filter(need => !workspace || (need.workspace ? need.workspace === workspace : !need.runner))

/// Whether an agent of `workspace` asked `need` with no ticket, and it can be answered from here. A chat draws only those
/// (`questionLines`), so one with nothing but Open, as of an orchestrator stopped at a prompt in its terminal, is a row
/// of Needs you whoever's it is: else it would show nowhere.
const askedInChat = (need: Entity<'need'>, workspace: string): boolean =>
  !need.task && !!need.terminal && need.workspace === workspace && sent(need).length > 0

/// Whether `need` is a question of the orchestrator's own, which is asked in its chat and is no row of the app's Needs you.
export const ownQuestion = (state: State, need: Entity<'need'>, workspace: string): boolean =>
  askedInChat(need, workspace) && need.terminal === orchestratorTerminal(state, workspace)

/// Whether the Agents list of `workspace` has been read, and is in the state: one put aside isn't.
export const agentsHere = ({ topics }: State, workspace: string): boolean => {
  const { status, cursor } = topics[`agents:${workspace}`] ?? {}
  return typeof cursor === 'string' && status !== 'aside'
}

/// Whether `need` may be the orchestrator's own: an agent asked it with no ticket, and the Agents list of `workspace`,
/// which is read only while that is on show, isn't here to say which agent. Until it is, the question is no row and no
/// count, and nothing opens it by itself.
const unsure = (state: State, need: Entity<'need'>, workspace: string): boolean =>
  askedInChat(need, workspace) && !agentsHere(state, workspace)

const isRow = (state: State, need: Entity<'need'>, workspace: string): boolean => !unsure(state, need, workspace) && !ownQuestion(state, need, workspace)

/// Whether a question of `workspace` waits for its Agents list, so that a list with no rows can't say that nothing needs you.
export const unsureIn = (workspace: string) => (state: State): boolean => needsIn(state, workspace).some(need => unsure(state, need, workspace))

/// The same as the app's navigation takes it (navigation.ts's `needsNow`).
export const waitingIn = (state: State, workspace: string): { id: string; ticket: string | null; orchestrator?: boolean; unsure?: boolean }[] =>
  needsIn(state, workspace).sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1))
    .map(need => ({ id: need.id, ticket: need.task ?? null, ...(unsure(state, need, workspace) ? { unsure: true } : ownQuestion(state, need, workspace) && { orchestrator: true }) }))

/// How many of `workspace`'s rows count: the badge on the app's Needs you.
export const needCountIn = (workspace: string) => (state: State): number =>
  needsIn(state, workspace).filter(need => need.counted !== false && isRow(state, need, workspace)).length

/// The item a line stands for.
export const lineNeed = (line: NeedLine): string => (line.startsWith('^') ? line.slice(1) : line)

export const needOf = (id: string) => (state: State): Entity<'need'> | undefined => state.server.need.byId.get(id)

/// Whether the page can open `terminal`, which `need` asked from. The app
/// layer knows: a terminal on a runner behind the one in front isn't one.
export type CanOpen = (need: Entity<'need'>, terminal: string) => boolean

/// The answers the open item offers, which 1–9 press in order: an Open only
/// where the page can open that terminal.
export const answersOf = (need: Entity<'need'>, canOpen: CanOpen): readonly NeedAnswer[] =>
  need.answers.filter(({ press }) => 'ask' in press || 'task' in press || canOpen(need, press.terminal))

/// How many items are in `group`, for its head.
export const groupSize = (group: string, workspace?: string) => (state: State): number =>
  needsIn(state, workspace).filter(need => need.group === group && (!workspace || isRow(state, need, workspace))).length

/// The item that opens when `gone` leaves the list: the one after it, or the
/// one before it at the end. Null when it was the last.
export function nextOpen(lines: readonly NeedLine[], gone: string): string | null {
  const ids = lines.map(lineNeed)
  const at = ids.indexOf(gone)
  if (at < 0) return null
  return ids[at + 1] ?? ids[at - 1] ?? null
}

/// Every word Needs you says, in the core's voice (`glacier_shell::words`).
export interface NeedsWords {
  title: string
  /// The list's accessible name.
  label: string
  emptyTitle: string
  empty: string
  opening: string
  reply: string
  replyLabel: string
  send: string
  cancel: string
  openTicket: string
  /// The open item's link to its pull request or thread.
  onGitHub: string
  answering: string
  /// Said when an answer was refused and the item came back.
  refused: string
  /// Said instead when the runner named why, by its word: a run that waits on a person did nothing with the answer.
  refusedFor?: Readonly<Record<string, string>>
  /// Said when the open item left the list without an answer from here, and nothing is open.
  goneTitle: string
  gone: string
  /// The list's keys, as its tooltip.
  keys: string
  /// An age: `{n}` is the number.
  ages: { now: string; m: string; h: string; d: string }
  /// The tab's title, and with the count in front (`{n}`) while something waits.
  tab: string
  tabCount: string
}

/// Why an answer wasn't taken, in the words the app holds: the runner's reason where it named one.
export const notTakenIn = (words: Pick<NeedsWords, 'refused' | 'refusedFor'>) => (refusal: Pick<Refusal, 'what'>): string =>
  (refusal.what && words.refusedFor?.[refusal.what]) || words.refused

/// What time it is, for the rows' ages. The app layer keeps it, because
/// nothing in Glacier holds a timer: `subscribe` says when to look again.
export interface Clock {
  read(): number
  subscribe(listener: () => void): () => void
}

/// How long ago `since` was, in the core's words: "now", "6m", "3h", "2d".
export function ageIn(ages: NeedsWords['ages'], since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000)
  if (!since || minutes < 1) return since ? ages.now : ''
  if (minutes < 60) return ages.m.replace('{n}', String(minutes))
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return ages.h.replace('{n}', String(hours))
  return ages.d.replace('{n}', String(Math.floor(hours / 24)))
}
