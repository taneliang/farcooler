/// A `PushLink` over the browser's `WebRunner` (ov-1762, ov-1742): what the
/// frame's two topics read from the real runner.
///
/// - `agents:<workspace>` is `terminal.list` and Needs You, projected by the
///   core (`glacierAgents`): the Agents list. It is read when the topic opens
///   and again only when a terminal, fleet or task event says it moved
///   (`touches` in glacier/protocol/push.ts), so a runner where nothing
///   happens is sent nothing, and only the rows whose `v` changed reach the
///   store.
/// - `needs` is `needs_you.list` (`glacierNeeds`), read again on
///   `needs_you_changed`.
///
/// - `board:<workspace>` and its tabs are glacier-board-link.ts's (ov-1756):
///   read once, then only what changed since the board's revision.
/// - `thread:<terminal>` is the orchestrator's rows (ov-1743): the newest
///   page of `agent.rows` when it opens, then `agent.rows_follow`, which the
///   runner holds open while nothing changes; older pages of 200 as the pane
///   scrolls up. The core projects them (`glacierRows`). Nothing re-reads the
///   transcript: a page is read only when the runner can't say what changed.
/// - The pane's writes: a message as typed (`compose`, with what was pasted,
///   ov-1739), Stop (`interrupt`), and a question's answer (`answer`, or
///   `answerDecision` for a decision), by the Needs You item last read.
///
/// Landings wait on the runner's `landing.list` (ov-1765): their topic reads
/// as empty, and nothing here polls.

import type { PushLink, Topic, TopicRead, Write } from './glacier/app'
import { eventFeed } from './runner-events'
import { BoardLink, type BoardCore, type BoardRunner } from './glacier-board-link'

/// The parts of a `WebRunner` the link uses. The thread's and the writes'
/// are absent from a runner that only lists (the tests of the frame).
export interface LinkedRunner extends BoardRunner {
  subscribe(listener: ((json: string) => void) | undefined): void
  terminals(): Promise<string>
  needsYou(): Promise<string>
  agentRows?(terminal: string, before: number | undefined, limit: number): Promise<string>
  agentRowsFollow?(terminal: string, epoch: number, afterRev: number, waitMs: number): Promise<string>
  /// `pasted` is what of `text` the person pasted; a runner before ov-1739 takes the two arguments.
  compose?(terminal: string, text: string, pasted: string[]): Promise<boolean>
  interrupt?(terminal: string): Promise<void>
  answer?(terminal: string, ask: string, option: string): Promise<void>
  answerDecision?(task: string, body: string): Promise<void>
}

/// The core's projections (`fc-web`'s `glacierAgents`, `glacierNeeds`,
/// `glacierRows` and `glacierRowsFollow`, and the
/// Board's `glacierBoard` and `glacierBoardReads`).
export interface Projections extends BoardCore {
  agents(request: string): string
  needs(list: string): string
  rows?(page: string, thread: string): string
  rowsFollow?(answer: string, thread: string, epoch: number): string
}

/// The newest rows a thread opens with, and the older pages after (ARCHITECTURE.md, data plan).
export const NEWEST_ROWS = 100
export const OLDER_ROWS = 200
/// How long the runner holds a follow while nothing changes (ms).
export const FOLLOW_WAIT_MS = 20_000

/// How the core says a question is answered (`via` on a need).
type Via = { terminal: string; ask: string } | { task: string }

/// `beside` are the runners connected behind the one in front, for their
/// Needs you alone (the old page counted every runner's asks): the `needs`
/// topic is the union of their lists, read again on any of their
/// `needs_you_changed`, and nothing else of theirs reaches the frame. A
/// runner that can't be reached right now adds nothing.
export function runnerLink(runner: LinkedRunner, project: Projections, beside: readonly LinkedRunner[] = []): PushLink & { reread(): void } {
  const nothing = (): TopicRead => ({ changes: {}, more: null })
  const stops: (() => void)[] = []
  let heard: ((json: string) => void) | undefined
  /// Which runner listed each Needs You item last read, by id, and how the
  /// core says each question is answered: where an answer goes.
  let listed = new Map<string, LinkedRunner>()
  let via = new Map<string, Via>()
  const keep = (lists: (string | null)[], projected: TopicRead): void => {
    const from = [runner, ...beside]
    listed = new Map()
    lists.forEach((list, i) => {
      for (const item of list ? (JSON.parse(list) as { items?: { id: string }[] }).items ?? [] : []) listed.set(item.id, from[i])
    })
    via = new Map()
    for (const need of (projected.changes.need?.put ?? [])) if (need.via) via.set(need.id, need.via)
  }
  /// Each write the pane makes, by its action (the Write's own names, not the runner's words). Each resolves true
  /// once sent, or undefined when this runner can't make it.
  const writes: { [A in Write['action']]?: (write: Extract<Write, { action: A }>) => Promise<true | undefined> } = {
    say: async write => {
      if (!runner.compose) return undefined
      await runner.compose(write.terminal, write.text, [...write.pasted])
      return true
    },
    stop: async write => {
      if (!runner.interrupt) return undefined
      await runner.interrupt(write.terminal)
      return true
    },
    answer: async write => {
      const how = via.get(write.need)
      const from = listed.get(write.need)
      if (how && from && 'ask' in how && from.answer) await from.answer(how.terminal, how.ask, write.option)
      else if (how && from && 'task' in how && from.answerDecision) await from.answerDecision(how.task, write.option)
      else return undefined
      return true
    },
  }
  const rows = async (terminal: string, before: number | undefined, limit: number): Promise<TopicRead> => {
    if (!runner.agentRows || !project.rows) return nothing()
    return JSON.parse(project.rows(await runner.agentRows(terminal, before, limit), terminal)) as TopicRead
  }
  const board = new BoardLink(runner, project)
  return {
    // Through each runner's one event feed (runner-events.ts): `WebRunner.subscribe` holds a single listener, so
    // calling it here would be replaced by the plan tab's, and the Agents list would stop hearing terminals come and
    // go once Plan had been open (ov-1778).
    subscribe: listener => {
      stops.splice(0).forEach(stop => stop())
      heard = listener
      if (!listener) return
      stops.push(eventFeed(runner).listen(listener))
      for (const other of beside) {
        stops.push(eventFeed(other).listen(json => { if ((JSON.parse(json) as { kind?: string }).kind === 'needs_you_changed') listener(json) }))
      }
    },
    async read(topic: Topic): Promise<TopicRead> {
      if (topic.kind === 'needs') {
        const lists = await Promise.all([runner.needsYou(), ...beside.map(other => other.needsYou().catch(() => null))])
        const items = lists.flatMap(list => list ? (JSON.parse(list) as { items?: unknown[] }).items ?? [] : [])
        const projected = JSON.parse(project.needs(JSON.stringify({ items }))) as TopicRead
        keep(lists, projected)
        return projected
      }
      if (topic.kind === 'agents') {
        const [terminals, needs] = await Promise.all([runner.terminals(), runner.needsYou()])
        const request = JSON.stringify({ workspace: topic.workspace, terminals: JSON.parse(terminals), needs: JSON.parse(needs) })
        return JSON.parse(project.agents(request)) as TopicRead
      }
      if (topic.kind === 'thread') return rows(topic.terminal, undefined, NEWEST_ROWS)
      if (topic.kind === 'board') return topic.tab ? board.tab(topic.workspace, topic.tab) : board.first(topic.workspace)
      return nothing()
    },
    async follow(topic, after) {
      if (topic.kind !== 'thread' || !runner.agentRowsFollow || !project.rowsFollow) return null
      const [epoch, rev] = after.split(':').map(Number)
      const answer = await runner.agentRowsFollow(topic.terminal, epoch, rev, FOLLOW_WAIT_MS)
      return JSON.parse(project.rowsFollow(answer, topic.terminal, epoch)) as { changes: TopicRead['changes']; after: string } | null
    },
    local: topic => (topic.kind === 'board' && !topic.tab ? board.local(topic.workspace) : null),
    async older(topic, before) {
      if (topic.kind === 'board' && topic.tab) return board.older(topic.workspace, topic.tab, before)
      if (topic.kind !== 'thread') return { changes: {}, more: null }
      const page = await rows(topic.terminal, Number(before), OLDER_ROWS)
      return { changes: page.changes, more: page.more ?? null }
    },
    async write(action) {
      const done = await writes[action.action]?.(action as never)
      if (done === undefined) throw new Error('unsupported')
    },
    // The runner's terminals can move with no event of theirs: tmux out of reach reads as none, and its return says
    // nothing (ov-1778). The page asks the Agents list to read them again then, as a fleet change would.
    reread: () => heard?.(JSON.stringify({ kind: 'fleet_changed' })),
  }
}
