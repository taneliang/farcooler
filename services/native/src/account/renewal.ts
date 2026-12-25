/// When a key is offered for renewal, and when the phone reminds (ov-2115).
///
/// A runner that knows the key is in this phone's hardware keeps it until it is
/// revoked (ov-2167), and then none of this is about it but the last point.
/// Any other takes a phone's key for seven days and seals notices to it for as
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

import { LASTS, type Phone, type Runner, type SessionRecord } from './phone'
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
  /// Whether that is its last two days. Otherwise it is offered only for its notifications.
  ends: boolean
  /// Why its runner's notifications can't say what they are about here, while notifications are on (ov-2160).
  lacks: Lacks | null
}

/// Why a runner's notifications can't say what they are about here: this phone's key for it is from before they could
/// (`old`), was enrolled without them (`without`), or has ended or was never made (`none`).
export type Lacks = 'old' | 'without' | 'none'

const lacksOf = (key: SessionRecord | undefined): Lacks | null => !key ? 'none' : key.notices ? null : key.notices === undefined ? 'old' : 'without'
const ending = (left: number): boolean => left > 0 && left <= OFFER_MS

/// The keys to offer at `now`, the nearest its end first.
export const offers = (held: Held, now: number): Offer[] =>
  held.map(({ runner, key }) => ({ runner, key, left: key.expiresAt - now, ends: true, lacks: null }))
    .filter(({ left }) => ending(left))
    .sort((a, b) => a.left - b.left)

type Reads = Pick<Phone, 'held' | 'runners' | 'opensNotices'>

/// The one offer to show at `now`, with every reason for it. `on`: notifications are on.
/// `older`: also offer a key only because it is older than notifications. Account lists those itself.
export const offerOf = (phone: Reads, now: number, on: boolean, older = true): Offer | null => {
  const reads = on && phone.opensNotices
  const [first] = offers(phone.held, now)
  if (first) return { ...first, lacks: reads ? lacksOf(first.key) : null }
  const old = reads && older && phone.held.find(({ key }) => lacksOf(key) === 'old' && key.expiresAt > now)
  return old ? { ...old, left: old.key.expiresAt - now, ends: false, lacks: 'old' } : null
}

/// A runner whose notifications can't say what they are about here, and why.
export interface Wordless {
  runner: Runner
  why: Lacks
  /// How long this phone's key for it has left, in its last two days.
  ends: number | null
}

export const wordless = (phone: Reads, now: number): Wordless[] => !phone.opensNotices ? [] : phone.runners.flatMap((runner): Wordless[] => {
  const key = phone.held.find(h => h.runner.id === runner.id && h.key.expiresAt > now)?.key
  const why = lacksOf(key)
  return why ? [{ runner, why, ends: key && ending(key.expiresAt - now) ? key.expiresAt - now : null }] : []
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

/// One for each key held that ends, and whose notices this phone reads.
export const remindersOf = (held: Held): Reminder[] =>
  held.filter(({ key }) => key.notices && key.expiresAt !== LASTS).map(({ runner, key }) => ({ id: REMINDER + key.fingerprint, at: key.expiresAt - REMIND_MS, ...saysReminder(runner.label) }))
