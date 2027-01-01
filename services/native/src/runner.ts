/// The runner the app's screens read (ov-1945, ov-1963): Glacier's own
/// in-memory runner, speaking the push protocol, with what the core made of
/// the fixture (fixture.ts) on its topics. An answer is taken: the item leaves
/// the `needs` topic as a delta, as a real runner's `needs_you_changed` would.

import type { Changes, Entity, Outcome, Repair } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { BUILDER, builderAgent, builderThread, reviewerAgent, ticketPages } from './fixture-ticket'
import { chatRow, LANDING_REPAIRS, ORCHESTRATOR, orchestratorAgent, orchestratorOf, orchestratorThread, otherAgent, OTHERS, otherThread, WORKSPACE } from './fixture'
import { testSetup } from './test-setup'

/// The core's answers for the fixture, as JSON text: `glacierNeeds` of
/// `needsList`, `glacierBoard` of `boardRead` and `glacierLandings` of
/// `landingsRead`, each `{changes}`.
export interface Projected {
  needs: string
  board: string
  landings: string
  /// `glacierPlan` of `planRead`.
  plan?: string
  /// The other workspaces' Boards, by workspace. Without them the stand-in has one workspace.
  boards?: Record<string, string>
}

/// How little the stand-in has, which only the screenshot scripts say (`localStorage['fc.quiet']`, as fold.web.tsx's fold,
/// and on an iPhone `-fcQuiet` at launch, in a test build):
/// `one`, a single question waits; `needs`, nothing waits on the owner while agents work; `all`, no agent works either, and no list has anything.
/// `long`, all that it has, and tickets longer than any window, to be read half-way.
const quietly = (): string | null => testSetup?.quiet ?? (typeof localStorage === 'undefined' ? null : localStorage.getItem('fc.quiet'))

/// A decision, and nothing after it.
const one = (needs: string): string => {
  const { changes } = JSON.parse(needs) as { changes: { need: { put: { id: string }[] } } }
  return JSON.stringify({ changes: { ...changes, need: { put: changes.need.put.filter(({ id }) => id === 'n-decision') } } })
}

export function fixtureRunner(made: Projected): MemoryRunner {
  const said = quietly(), long = said === 'long', quiet = long ? null : said
  const projected: Projected = quiet === 'all' ? { needs: '{}', board: JSON.stringify({ changes: { group: JSON.parse(made.board).changes.group } }), landings: '{}' } : quiet ? { ...made, needs: quiet === 'one' ? one(made.needs) : '{}' } : made
  const changes = (json: string): Changes => (JSON.parse(json) as { changes?: Changes }).changes ?? {}
  const runner = new MemoryRunner()
  runner.push({ kind: 'needs' }, changes(projected.needs))
  runner.push({ kind: 'board', workspace: WORKSPACE }, changes(projected.board))
  // Every ticket, for the Board's search: the stand-in has only its first tab's.
  runner.push({ kind: 'search', workspace: WORKSPACE }, { found: { put: changes(projected.board).ticket?.put ?? [] } } as Changes)
  runner.push({ kind: 'landings', workspace: WORKSPACE }, changes(projected.landings))
  runner.push({ kind: 'plan', workspace: WORKSPACE }, changes(projected.plan ?? '{}'))
  const builder = { ...builderAgent(), ...(quiet && { glyph: 'run', doing: 'Building · step 3 of 4' }) } as { ticket: string }
  const working = quiet === 'all' ? [] : quiet ? [builder, reviewerAgent()] : [builder]
  runner.push({ kind: 'agents', workspace: WORKSPACE }, { agent: { put: [orchestratorAgent(), ...working] } } as Changes)
  runner.push({ kind: 'ticketAgents', ticket: builder.ticket }, { agent: { put: [builder] } } as Changes)
  runner.push({ kind: 'thread', terminal: ORCHESTRATOR }, { row: { put: orchestratorThread() } } as Changes)
  const now = Date.now()
  runner.push({ kind: 'thread', terminal: BUILDER }, { row: { put: builderThread(now) } } as Changes)
  for (const { id, page, notes } of ticketPages(now, long)) runner.push({ kind: 'ticket', id }, { page: { put: [page] }, note: { put: notes } } as Changes)
  // The other workspaces, all at work at once (ov-2246).
  const others = quiet === 'all' || !projected.boards ? [] : OTHERS
  for (const other of others) {
    runner.push({ kind: 'board', workspace: other.id }, changes(projected.boards![other.id]))
    runner.push({ kind: 'landings', workspace: other.id }, {})
    runner.push({ kind: 'agents', workspace: other.id }, { agent: { put: [otherAgent(other)] } } as Changes)
    runner.push({ kind: 'thread', terminal: orchestratorOf(other.id) }, { row: { put: otherThread(now, other) } } as Changes)
  }
  const waits = new Map((changes(projected.needs).need?.put ?? []).map(need => [need.id, need]))
  const chats = new Map([WORKSPACE, ...others.map(({ id }) => id)].map(id => {
    const waiting = [...waits.values()].filter(need => need.workspace === id && need.counted !== false).length
    return [id, { ...chatRow(now, id, waiting), ...(quiet === 'all' && { line: '', at: 0 }) } as Entity<'chat'>]
  }))
  runner.push({ kind: 'chats' }, { chat: { put: [...chats.values()] } })
  const says = (id: string, change: Partial<Entity<'chat'>>): void => {
    const was = chats.get(id)
    if (!was) return
    chats.set(id, { ...was, ...change, v: was.v + 1 })
    runner.push({ kind: 'chats' }, { chat: { put: [chats.get(id)!] } })
  }
  runner.push({ kind: 'changed', ticket: 't-1951', worktree: 'wt-t-1951' }, { changed: { put: [{ id: 't-1951', v: 1, files: 2 }] } } as Changes)
  runner.onWrite = async write => {
    if (write.action === 'answer') {
      const need = waits.get(write.need), chat = chats.get(need?.workspace ?? '')
      waits.delete(write.need)
      runner.push({ kind: 'needs' }, { need: { drop: [write.need] } })
      if (chat && need?.counted !== false) says(chat.id, { needs: chat.needs - 1, waiting: chat.needs === 2 ? '1 needs you' : chat.needs === 1 ? undefined : `${chat.needs - 1} need you` })
    }
    if (write.action === 'chatRead') says(write.workspace, { unread: undefined })
    return null
  }
  // A landing's ⋯ menu and Retry, which change nothing here.
  return Object.assign(runner, {
    repairs: async (_at: unknown, failed: boolean): Promise<Repair[]> => failed ? LANDING_REPAIRS : [],
    repair: async (_at: unknown, repair: Repair | null): Promise<Outcome> => ({ ok: true, message: `${repair?.label ?? 'Retry'}: the stand-in runner took it.`, detail: null }),
  })
}
