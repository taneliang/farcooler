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
/// - `thread:<terminal>` is the orchestrator's rows (ov-1743): the newest
///   page of `agent.rows` when it opens, then `agent.rows_follow`, which the
///   runner holds open while nothing changes; older pages of 200 as the pane
///   scrolls up. The core projects them (`glacierRows`). Nothing re-reads the
///   transcript: a page is read only when the runner can't say what changed.
/// - The pane's writes: a message as typed (`compose`, with what was pasted,
///   ov-1739), Stop (`interrupt`), and a question's answer (`answer`, or
///   `answerDecision` for a decision), by the Needs You item last read.
///
/// The Board is still the old screens' (ov-1755 to ov-1760), and landings
/// wait on the runner's `landing.list` (ov-1765): their topics read as empty,
/// and nothing here polls.

import type { PushLink, Topic, TopicRead } from './glacier/app'
import { eventFeed } from './runner-events'

/// The parts of a `WebRunner` the link uses. The thread's and the writes'
/// are absent from a runner that only lists (the tests of the frame).
export interface LinkedRunner {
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
/// `glacierRows` and `glacierRowsFollow`).
export interface Projections {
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

/// A Needs You item, as much of it as an answer needs.
interface Item {
  id: string
  kind: string
  ask_id?: string | null
  terminal?: { id: string } | null
  task?: { id: string } | null
}

/// `beside` are the runners connected behind the one in front, for their
/// Needs you alone (the old page counted every runner's asks): the `needs`
/// topic is the union of their lists, read again on any of their
/// `needs_you_changed`, and nothing else of theirs reaches the frame. A
/// runner that can't be reached right now adds nothing.
export function runnerLink(runner: LinkedRunner, project: Projections, beside: readonly LinkedRunner[] = []): PushLink & { reread(): void } {
  const nothing = (): TopicRead => ({ changes: {}, more: null })
  const stops: (() => void)[] = []
  let heard: ((json: string) => void) | undefined
  /// The Needs You items last read, by id, with the runner that listed each:
  /// what a question's answer is sent with, and where.
  let items = new Map<string, { item: Item; from: LinkedRunner }>()
  const keep = (lists: (string | null)[]): void => {
    const from = [runner, ...beside]
    const next = new Map<string, { item: Item; from: LinkedRunner }>()
    lists.forEach((list, i) => {
      for (const item of list ? (JSON.parse(list) as { items?: Item[] }).items ?? [] : []) next.set(item.id, { item, from: from[i] })
    })
    items = next
  }
  const rows = async (terminal: string, before: number | undefined, limit: number): Promise<TopicRead> => {
    if (!runner.agentRows || !project.rows) return nothing()
    return JSON.parse(project.rows(await runner.agentRows(terminal, before, limit), terminal)) as TopicRead
  }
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
        keep(lists)
        const items = lists.flatMap(list => list ? (JSON.parse(list) as { items?: unknown[] }).items ?? [] : [])
        return JSON.parse(project.needs(JSON.stringify({ items }))) as TopicRead
      }
      if (topic.kind === 'agents') {
        const [terminals, needs] = await Promise.all([runner.terminals(), runner.needsYou()])
        const request = JSON.stringify({ workspace: topic.workspace, terminals: JSON.parse(terminals), needs: JSON.parse(needs) })
        return JSON.parse(project.agents(request)) as TopicRead
      }
      if (topic.kind === 'thread') return rows(topic.terminal, undefined, NEWEST_ROWS)
      return nothing()
    },
    async follow(topic, after) {
      if (topic.kind !== 'thread' || !runner.agentRowsFollow || !project.rowsFollow) return null
      const [epoch, rev] = after.split(':').map(Number)
      const answer = await runner.agentRowsFollow(topic.terminal, epoch, rev, FOLLOW_WAIT_MS)
      return JSON.parse(project.rowsFollow(answer, topic.terminal, epoch)) as { changes: TopicRead['changes']; after: string } | null
    },
    async older(topic, before) {
      if (topic.kind !== 'thread') return { changes: {}, more: null }
      const page = await rows(topic.terminal, Number(before), OLDER_ROWS)
      return { changes: page.changes, more: page.more ?? null }
    },
    async write(action) {
      switch (action.action) {
        case 'say':
          if (!runner.compose) break
          await runner.compose(action.terminal, action.text, [...action.pasted])
          return
        case 'stop':
          if (!runner.interrupt) break
          return runner.interrupt(action.terminal)
        case 'answer': {
          const held = items.get(action.need)
          if (!held) break
          const { item, from } = held
          if (item.kind === 'ask' && item.ask_id && item.terminal && from.answer) return from.answer(item.terminal.id, item.ask_id, action.option)
          if (item.kind !== 'ask' && item.task && from.answerDecision) return from.answerDecision(item.task.id, action.option)
          break
        }
      }
      throw new Error('unsupported')
    },
    // The runner's terminals can move with no event of theirs: tmux out of reach reads as none, and its return says
    // nothing (ov-1778). The page asks the Agents list to read them again then, as a fleet change would.
    reread: () => heard?.(JSON.stringify({ kind: 'fleet_changed' })),
  }
}
