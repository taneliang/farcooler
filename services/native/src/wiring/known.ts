/// What the runner's lists and the person's typing say of where the app is, told to the model (ov-2243) as the store moves:
/// what waits in each workspace, what has gone from its list, and what is being written.
///
/// No React Native here: the Node tests run this.

import { gone, needsNow, sent, type as typed, type Item, type Nav } from '@farcooler/glacier-core/select/navigation'
import { waitingIn } from '@farcooler/glacier-core/select/needs'
import { pageOf } from '@farcooler/glacier-core/select/ticket'
import type { State } from '@farcooler/glacier-core/store/store'

/// Whether what waits may read differently: the list moved, was read again, or the orchestrator is another terminal.
export const waitsMoved = (was: State | null, now: State): boolean =>
  !was || was.server.need !== now.server.need || was.server.agent !== now.server.agent || was.topics.needs !== now.topics.needs

/// `begun` is what the model's `opens` was when the last read of Needs you came: the next one began after that, as a
/// topic is read one at a time. A question that was in the list and no longer is has gone, whenever it was opened.
export function known(s: Nav, was: State | null, now: State, begun: number): Nav {
  if (waitsMoved(was, now) && typeof now.topics.needs?.cursor === 'string') for (const id of s.order) {
    const { waiting: before, lists: { needs: { open } } } = s.spaces[id], waiting = waitingIn(now, id)
    const item = open?.item, there = item?.kind !== 'need' || waiting.some(need => need.id === item.id)
    if (there && !open?.gone && JSON.stringify(before) === JSON.stringify(waiting)) continue
    s = needsNow(s, id, waiting, before?.some(need => need.id === (item as { id?: string } | undefined)?.id) ? s.opens : begun)
  }
  for (const id of s.order) for (const { open } of Object.values(s.spaces[id].lists)) if (open && !open.gone && left(open.item, id, was, now)) s = gone(s, id, open.item)
  if (s.at === null || was?.ui === now.ui) return s
  const { about, place, lists } = s.spaces[s.at], open = lists[place].open
  // Whoever writes in a question that opened by itself has opened it.
  if (open && !open.chosen && open.item.kind === 'need') {
    const { id, ticket } = open.item, reply = now.ui.replies[id], message = ticket === null ? undefined : now.ui.drafts[`ticket:${ticket}`]?.text
    if (reply !== undefined && reply !== was?.ui.replies[id]) s = typed(s, `need:${id}`, reply)
    else if (message && message !== was?.ui.drafts[`ticket:${ticket}`]?.text) s = typed(s, `ticket:${ticket}`, message)
  }
  return about !== null && was?.ui.drafts[s.at!]?.text && !now.ui.drafts[s.at!]?.text ? sent(s, s.at!, 'chat') : s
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
