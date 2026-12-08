/// Writes, each with its optimistic patch (ARCHITECTURE.md, "Optimistic
/// writes"). A screen calls `answer`, `approve` or `retry`; the store shows
/// the result at once as a layer; the runner's answer settles it, and a
/// refusal or a lost link rolls it back and says why in `ui.refused`.
///
/// Every write that can be shown before the runner answers is shown; the
/// patch is the smallest true thing that will be on screen afterwards (the
/// answered item leaves Needs you, the retried ticket goes back to In
/// progress), never a guess at what else the runner will do.

import type { Changes, Entity } from '../protocol/messages'
import type { Transport, Write } from '../protocol/transport'
import type { Store } from '../store/store'

export class Actions {
  constructor(private readonly store: Store, private readonly transport: Transport) {}

  /// Answer a question on Needs you with one of its options.
  answer(need: string, option: string): Promise<boolean> {
    return this.send({ action: 'answer', need, option }, { need: { drop: [need] } })
  }

  /// Approve a draft or a review waiting on Needs you.
  approve(need: string): Promise<boolean> {
    return this.send({ action: 'approve', need }, { need: { drop: [need] } })
  }

  /// Retry a failed ticket: it shows in progress until the runner says.
  retry(ticket: string): Promise<boolean> {
    const held = this.store.read().server.ticket.byId.get(ticket)
    const shown: Changes = held ? { ticket: { put: [{ ...held, status: 'in_progress' } satisfies Entity<'ticket'>] } } : {}
    return this.send({ action: 'retry', ticket }, shown)
  }

  /// Move the keyboard's row in the list `list` to `index`.
  activate(list: string, index: number): void {
    const active = this.store.read().ui.active
    if (active[list] === index) return
    this.store.ui({ active: { ...active, [list]: index } })
  }

  private async send(write: Write, shown: Changes): Promise<boolean> {
    const token = this.store.optimistic(shown)
    try {
      const answer = await this.transport.write(write)
      this.store.settle(token, answer && answer.type !== 'reset' ? answer.changes : null)
      return true
    } catch (error) {
      this.store.rollback(token, refusal(write, error))
      return false
    }
  }
}

function refusal(write: Write, error: unknown): string {
  const why = error instanceof Error && error.message ? error.message : 'the runner did not answer'
  return `Couldn’t ${write.action}: ${why}`
}
