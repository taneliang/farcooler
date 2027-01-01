/// What the runner's lists and the person's typing say of where the app is, told to the model (ov-2243) as the store moves:
/// what waits in each workspace, what has gone from its list, and what is being written.
///
/// No React Native here: the Node tests run this.

import { gone, launch, needsNow, sent, type as typed, workspacesNow, type Item, type Nav } from '@farcooler/glacier-core/select/navigation'
import { waitingIn } from '@farcooler/glacier-core/select/needs'
import { pageOf } from '@farcooler/glacier-core/select/ticket'
import type { State } from '@farcooler/glacier-core/store/store'

/// Whether Needs you moved, or was read again.
export const needsRead = (was: State | null, now: State): boolean =>
  !was || was.server.need !== now.server.need || was.topics.needs !== now.topics.needs
/// Whether what waits may read differently: that, or an Agents list was read, or let go, or has another orchestrator.
const waitsMoved = (s: Nav, was: State | null, now: State): boolean =>
  !was || needsRead(was, now) || was.server.agent !== now.server.agent || s.order.some(id => typeof was.topics[`agents:${id}`]?.cursor !== typeof now.topics[`agents:${id}`]?.cursor)

/// The workspaces there are, in Workspaces' order. `nameless` stood for the connection's (`workspace`) until the runner named
/// any (workspace.ts): what was done there is that one's. One that is there for the first time is as it was `kept`, and one
/// that no longer is takes all of its own with it. Which is on show is the person's, and no list changes that (ov-2246).
export function namedNow(s: Nav, named: readonly string[], workspace: string, nameless: string, kept: Nav['spaces'] = {}): Nav {
  const all = named.length ? named : [workspace]
  if (all.length === s.order.length && all.every((id, i) => id === s.order[i])) return s
  const held = s.order.length === 1 && s.order[0] === nameless && !all.includes(nameless), to = all.includes(workspace) ? workspace : all[0]
  const had = launch({ workspaces: all.filter(id => kept[id]), last: null, columns: s.columns, kept: { full: s.full, spaces: kept } }).spaces
  const { [nameless]: first } = s.spaces, used = held && (first.level !== 'chat' || Object.values(first.lists).some(({ open }) => open))
  const from = held ? { ...s, order: [to], at: s.at === null ? null : to, spaces: { [to]: (!used && had[to]) || first } } : s
  return workspacesNow({ ...from, spaces: { ...had, ...from.spaces } }, all)
}

/// The workspaces that Needs you or Workspaces has and this runner hasn't named: made since it was dialed.
export const unnamedIn = ({ server }: State, named: readonly { id: string }[]): string[] =>
  [...new Set([...[...server.need.byId.values()].flatMap(({ workspace, runner }) => workspace && !runner ? [workspace] : []), ...server.chat.byId.keys()])].filter(workspace => !named.some(({ id }) => id === workspace))

/// `begun` is what the model's `opens` was when the last read of Needs you came: the next one began after that, as a
/// topic is read one at a time. An Agents list says nothing of what has gone from Needs you. A question that was in the
/// list and no longer is has gone, whenever it was opened.
export function known(s: Nav, was: State | null, now: State, begun: number): Nav {
  if (!needsRead(was, now)) begun = -1
  if (waitsMoved(s, was, now) && typeof now.topics.needs?.cursor === 'string') for (const id of s.order) {
    const { waiting: before, lists: { needs: { open } } } = s.spaces[id], waiting = waitingIn(now, id)
    const item = open?.item, there = item?.kind !== 'need' || waiting.some(need => need.id === item.id)
    if (there && !open?.gone && JSON.stringify(before) === JSON.stringify(waiting)) continue
    s = needsNow(s, id, waiting, before?.some(need => need.id === (item as { id?: string } | undefined)?.id) ? s.opens : begun)
  }
  for (const id of s.order) for (const { open } of Object.values(s.spaces[id].lists)) if (open && !open.gone && left(open.item, id, was, now)) s = gone(s, id, open.item)
  if (s.at === null || was?.ui === now.ui) return s
  // Whoever writes in the chat that shows beside Workspaces is in it.
  const writes = now.ui.drafts[s.at]?.text
  if (s.listing && s.columns === 2 && writes && was && writes !== was.ui.drafts[s.at]?.text) s = typed(s, 'chat', writes)
  const at = s.at!, { about, place, lists } = s.spaces[at], open = lists[place].open
  // Whoever writes in a question that opened by itself has opened it.
  if (open && !open.chosen && open.item.kind === 'need') {
    const { id, ticket } = open.item, reply = now.ui.replies[id], message = ticket === null ? undefined : now.ui.drafts[`ticket:${ticket}`]?.text
    if (reply !== undefined && reply !== was?.ui.replies[id]) s = typed(s, `need:${id}`, reply)
    else if (message && message !== was?.ui.drafts[`ticket:${ticket}`]?.text) s = typed(s, `ticket:${ticket}`, message)
  }
  return about !== null && was?.ui.drafts[at]?.text && !now.ui.drafts[at]?.text ? sent(s, at, 'chat') : s
}

/// Whether a row has left its list. Only a list that is all here can say so: one read a page at a time, or still without
/// the engine's steps (`partial`), may only not have it yet.
function left(item: Item, workspace: string, was: State | null, now: State): boolean {
  if (item.kind === 'ticket') return !!pageOf(item.id)(now)?.missing
  if (item.kind !== 'landing' && item.kind !== 'agent') return false
  const topic = now.topics[`${item.kind === 'landing' ? 'landings' : 'agents'}:${workspace}`]
  if (topic?.status !== 'live' || topic.more !== null || topic.partial) return false
  const has = ({ server }: State): boolean => item.kind === 'landing' ? server.landingRow.byId.has(item.id) : [...server.agent.byId.values()].some(agent => agent.terminal === item.id)
  return !!was && has(was) && !has(now)
}
