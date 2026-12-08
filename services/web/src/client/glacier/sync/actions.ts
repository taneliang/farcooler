/// Writes, each with its optimistic patch (ARCHITECTURE.md, "Optimistic
/// writes"). A screen calls `answer`, `approve` or `retry`; the store shows
/// the result at once as a layer; the runner's answer settles it, and a
/// refusal or a lost link rolls it back and records it in `ui.refused`,
/// whose sentence the core words (R-112).
///
/// Every write that can be shown before the runner answers is shown; the
/// patch is the smallest true thing that will be on screen afterwards (the
/// answered item leaves Needs you; the retried ticket says it is being
/// retried), never a guess at what else the runner will do.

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

  /// Retry a failed ticket: it shows the retry on its way until the runner
  /// says where the ticket went.
  retry(ticket: string): Promise<boolean> {
    const held = this.store.read().server.ticket.byId.get(ticket)
    const shown: Changes = held ? { ticket: { put: [{ ...held, pending: 'retry' } satisfies Entity<'ticket'>] } } : {}
    return this.send({ action: 'retry', ticket }, shown)
  }

  /// Move the keyboard's row in the list `list` to the row keyed `key`.
  activate(list: string, key: string): void {
    const active = this.store.read().ui.active
    if (active[list] === key) return
    this.store.ui({ active: { ...active, [list]: key } })
  }

  private async send(write: Write, shown: Changes): Promise<boolean> {
    const token = this.store.optimistic(shown)
    try {
      const answer = await this.transport.write(write)
      this.store.settle(token, answer && answer.type !== 'reset' ? answer.changes : null)
      return true
    } catch (error) {
      this.store.rollback(token, { action: write.action, error: error instanceof Error ? error.message : String(error) })
      return false
    }
  }
}
