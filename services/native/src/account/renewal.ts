/// When a key is offered for renewal, and when the phone reminds (ov-2115).
///
/// A runner takes a phone's key for seven days and seals notices to it for as
/// long, by its own clock (crates/fence `SESSION_KEY_LIFE_SECS`). Nothing here
/// extends one: renewing is the passkey enrolling the next (runner/remote.ts).
///
/// - **In a key's last two days** the app offers to renew it, wherever its
///   screens show the offer (screens/KeyOffer.tsx), whichever runner is in use.
/// - **A day before its end** the phone shows one notification of its own
///   (notices/reminders.ts), for a key whose notices this phone reads: with any
///   other key there is nothing in them to miss.
/// - **A key from before the app read notices** (ov-2160) has none sealed to it,
///   so every notification keeps the relay's fixed words. The same renewal ends
///   that, so it is offered at any age, once notifications are on. One that was
///   renewed and still has none isn't offered again: Account goes on saying so.
///
/// No React Native here: the Node tests run this.

import type { Phone, Runner, SessionRecord } from './phone'
import { saysReminder } from './words'

const DAY = 86_400_000
export const OFFER_MS = 2 * DAY
export const REMIND_MS = DAY

export type Held = Pick<Phone, 'held'>['held']

export interface Offer {
  runner: Runner
  key: SessionRecord
  /// How long the key has left.
  left: number
  /// Why it is offered: its end is near, or nothing is sealed to it.
  why: 'ends' | 'notices'
}

/// The keys to offer at `now`, the nearest its end first.
export const offers = (held: Held, now: number): Offer[] =>
  held.map(({ runner, key }) => ({ runner, key, left: key.expiresAt - now, why: 'ends' as const }))
    .filter(({ left }) => left > 0 && left <= OFFER_MS)
    .sort((a, b) => a.left - b.left)

type Reads = Pick<Phone, 'held' | 'runners' | 'opensNotices'>

/// The one offer to show at `now`. `on`: notifications are on, and the screen doesn't say what they lack itself.
export const offerOf = (phone: Reads, now: number, on: boolean): Offer | null => {
  const [ending] = offers(phone.held, now)
  if (ending || !on || !phone.opensNotices) return ending ?? null
  const old = phone.held.find(({ key }) => key.notices === undefined && key.expiresAt > now)
  return old ? { ...old, left: old.key.expiresAt - now, why: 'notices' } : null
}

/// A runner whose notifications can't say what they are about here, and why: this phone's key for it is from before
/// they could (`old`), was enrolled without them (`without`), or has ended or was never made (`none`).
export interface Wordless {
  runner: Runner
  why: 'old' | 'without' | 'none'
}

export const wordless = (phone: Reads, now: number): Wordless[] => !phone.opensNotices ? [] : phone.runners.flatMap((runner): Wordless[] => {
  const key = phone.held.find(h => h.runner.id === runner.id && h.key.expiresAt > now)?.key
  return key?.notices ? [] : [{ runner, why: !key ? 'none' : key.notices === undefined ? 'old' : 'without' }]
})

export interface Reminder {
  /// By the key's fingerprint, so a renewed key's is another.
  id: string
  /// When to show it, in milliseconds since the epoch.
  at: number
  title: string
  body: string
}

export const REMINDER = 'fc.key-ends:'

/// One for each key held whose notices this phone reads.
export const remindersOf = (held: Held): Reminder[] =>
  held.filter(({ key }) => key.notices).map(({ runner, key }) => ({ id: REMINDER + key.fingerprint, at: key.expiresAt - REMIND_MS, ...saysReminder(runner.label) }))
