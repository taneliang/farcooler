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
/// The Board and a thread are still the old screens' (ov-1755 to ov-1760):
/// their topics read as empty, and nothing here polls.

import type { PushLink, Topic, TopicRead } from './glacier/app'
import { eventFeed } from './runner-events'

/// The parts of a `WebRunner` the link uses.
export interface LinkedRunner {
  subscribe(listener: ((json: string) => void) | undefined): void
  terminals(): Promise<string>
  needsYou(): Promise<string>
}

/// The core's projections (`fc-web`'s `glacierAgents` and `glacierNeeds`).
export interface Projections {
  agents(request: string): string
  needs(list: string): string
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
        return JSON.parse(project.needs(JSON.stringify({ items }))) as TopicRead
      }
      if (topic.kind === 'agents') {
        const [terminals, needs] = await Promise.all([runner.terminals(), runner.needsYou()])
        const request = JSON.stringify({ workspace: topic.workspace, terminals: JSON.parse(terminals), needs: JSON.parse(needs) })
        return JSON.parse(project.agents(request)) as TopicRead
      }
      return nothing()
    },
    follow: () => Promise.resolve(null),
    older: () => Promise.resolve({ changes: {}, more: null }),
    write: () => Promise.reject(new Error('unsupported')),
    // The runner's terminals can move with no event of theirs: tmux out of reach reads as none, and its return says
    // nothing (ov-1778). The page asks the Agents list to read them again then, as a fleet change would.
    reread: () => heard?.(JSON.stringify({ kind: 'fleet_changed' })),
  }
}
