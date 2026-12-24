/// The phone's own notifications that a key is about to end (ov-2115): one per
/// key, a day before, handed to iOS as soon as the key is kept, so it comes
/// with the app closed and with no network. A key that is renewed, refused or
/// signed out takes its notification with it, showing or still to come.
///
/// The app's part is only to keep iOS's list the one the keys ask for, at each
/// launch, on coming to the front and whenever a key changes.
///
/// No React Native here: the Node tests run this.

import { type Held, type Reminder, REMINDER, remindersOf } from '../account/renewal'

/// iOS's notification center, as far as this goes.
export interface Center {
  /// The ids of those still to come, and of those showing.
  scheduled(): Promise<string[]>
  shown(): Promise<string[]>
  schedule(reminder: Reminder): Promise<void>
  cancel(id: string): Promise<void>
  dismiss(id: string): Promise<void>
  now(): number
}

export const isReminder = (id: string): boolean => id.startsWith(REMINDER)

export class Reminders {
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly center: Center, private readonly held: () => Held) {}

  /// Make iOS's list the keys' own. One at a time, each by the keys as they are when it runs. Never rejects: the next call tries again.
  sync(): Promise<void> {
    return this.queue = this.queue.then(() => this.syncing()).catch(() => {})
  }

  private async syncing(): Promise<void> {
    const { center } = this
    const [scheduled, shown] = await Promise.all([center.scheduled(), center.shown()])
    const wanted = remindersOf(this.held())
    const gone = (id: string): boolean => isReminder(id) && !wanted.some(r => r.id === id)
    await Promise.all([...scheduled.filter(gone).map(id => center.cancel(id)), ...shown.filter(gone).map(id => center.dismiss(id))])
    // One whose time has passed was shown, or its key was enrolled by a version with none: the app is open now, and offers.
    for (const reminder of wanted) if (reminder.at > center.now() && !scheduled.includes(reminder.id)) await center.schedule(reminder)
  }
}
