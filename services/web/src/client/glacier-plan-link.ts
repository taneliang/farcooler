/// The Plan's reads over a runner (ov-1758; ov-1754's data plan): what
/// `runnerLink` answers for a `plan` topic.
///
/// - `plan.sections` is the four sections the Plan draws and nothing else of
///   the board. Each comes with a digest, and a read names the digests held,
///   so a section that didn't move isn't sent again.
/// - Next is the first 50 tickets, and more when the person asks (`older`).
///
/// What is held is projected by the core (`glacierPlan`) whole, since a ticket
/// that starts moves from one section to another. Each row has a `v` that is
/// a hash of what it says, so only the rows that changed are drawn again.

import type { Page, TopicRead } from './glacier/app'

export interface PlanRunner {
  workflow_call?(method: string, args: string): Promise<string>
}

const NAMES = Object.freeze(['running', 'next', 'initiatives', 'rulings'] as const)
/// How many tickets of Next the first read asks for, and how many more each time.
const FIRST = 50
const PAGE = 200
/// Where more of Next starts, for the topic's `more`. Whether there is any, the core says on the section.
const MORE = 'next'

/// A section as the runner said it: the link reads its digest, and the rest is the core's.
interface Section { digest: string }
type Answer = { [N in typeof NAMES[number]]?: Section | null } & { old?: boolean; edit?: boolean; keep?: boolean; reorder?: boolean; themes?: boolean }

interface Held {
  answer: Answer
  limit: number
  /// The last read asked: one at a time, so an older answer never lands on a newer one.
  last: Promise<unknown>
}

export class PlanLink {
  private readonly held = new Map<string, Held>()

  constructor(private readonly runner: PlanRunner, private readonly core: ((request: string) => string) | undefined) {}

  read(workspace: string): Promise<TopicRead> {
    const held = this.of(workspace)
    const next = held.last.then(() => this.ask(workspace, held))
    held.last = next.catch(() => {})
    return next
  }

  /// More of Next: the topic's next read holds it (push.ts reads the Plan again after this).
  older(workspace: string): Page {
    this.of(workspace).limit += PAGE
    return { changes: {}, more: MORE }
  }

  private of(workspace: string): Held {
    let held = this.held.get(workspace)
    if (!held) this.held.set(workspace, held = { answer: {}, limit: FIRST, last: Promise.resolve() })
    return held
  }

  private async ask(workspace: string, held: Held): Promise<TopicRead> {
    if (!this.runner.workflow_call || !this.core) return { changes: {}, more: null }
    const digests = Object.fromEntries(NAMES.flatMap(name => {
      const digest = held.answer[name]?.digest
      return digest ? [[name, digest]] : []
    }))
    const answer = JSON.parse(await this.runner.workflow_call('plan.sections', JSON.stringify({ workspace, held: digests, limit: held.limit }))) as Answer
    // A section left out stands as it was; what this browser may do is said each time.
    for (const name of NAMES) answer[name] ??= held.answer[name]
    held.answer = answer
    const { changes } = JSON.parse(this.core(JSON.stringify({ workspace, ...answer }))) as Pick<TopicRead, 'changes'>
    return { changes, more: MORE }
  }
}
