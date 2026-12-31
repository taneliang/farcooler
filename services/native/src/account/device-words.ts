/// What the Account screen says of the devices that can reach a runner
/// (ov-2206): the web's Devices sheet's words (crates/client enroll_view.rs),
/// for a phone. A device's own name is whatever it gave itself.

import { type Kind, type Listed } from '../runner/devices'

const KINDS: Record<Kind, string> = { iphone: 'iPhone or iPad', android: 'Android device', browser: 'Browser', passkey: 'Passkey', computer: 'Computer' }

const DAY = 86_400_000
const unit = (n: number, name: string): string => `${n} ${name}${n === 1 ? '' : 's'}`
const span = (ms: number): string => {
  const minutes = Math.floor(ms / 60_000)
  return minutes < 120 ? unit(minutes, 'minute') : ms < 2 * DAY ? unit(Math.floor(minutes / 60), 'hour') : unit(Math.floor(ms / DAY), 'day')
}
const saysUsed = (at: number, now: number): string => at <= 0 ? 'No use noted yet' : now - at < 120_000 ? 'Last used just now' : `Last used ${span(now - at)} ago`
const saysEnds = (at: number, now: number): string => at - now < 60_000 ? 'Its key is ending' : `Its key ends in ${span(at - now)}`

/// The app enrolls its own key as a browser does until the runner has proof of its hardware, by one of these names (account/native.ts `label`).
const APPS = /^(iPhone|iPad|Mac|Android) app\b/
/// Under its name: what it is, when it was last used, and when its key ends.
export const saysRow = ({ kind, name, lastUsedAt, endsAt }: Listed, now: number): string =>
  [kind === 'browser' && APPS.test(name) ? 'App' : KINDS[kind], saysUsed(lastUsedAt, now), ...(endsAt === null ? [] : [saysEnds(endsAt, now)])].join(' · ')

export const saysMine = ({ keys }: Listed): string => keys.length ? 'This phone' : 'The passkey this phone signs in with'

export const DEVICES = {
  title: (runner: string): string => `Devices on ${runner}`,
  about: (runner: string): string => `These can open ${runner}. End the access of one you’ve lost or no longer use.`,
  reading: 'Reading the list…',
  away: (runner: string): string => `Connect to ${runner} to see its devices.`,
  /// Above the row a notification is about, and where there is none to show.
  added: 'The new key from your notification',
  gone: (runner: string): string => `The key from your notification isn’t on ${runner} any more.`,
  look: 'The notification doesn’t say which key is new. Look for one you don’t know.',
  again: 'Try Again',
}

const isDevice = (row: Listed): boolean => !row.keys.length
/// The button on a row, and the same at work. A key is revoked and a device removed, as on the web.
export const saysEnd = (row: Listed, busy = false): string => isDevice(row) ? busy ? 'Removing…' : 'Remove' : busy ? 'Revoking…' : 'Revoke'

/// The question before it, with what stops working.
export function asksEnd(row: Listed, runner: string): { title: string; text: string; primary: string } {
  const { kind, name } = row
  const stops = kind === 'passkey' ? `It can’t open ${runner} any more, and neither can any browser or phone that signs in with it. You’ll verify with this phone’s passkey.`
    : kind === 'computer' ? `It can’t open ${runner} any more, in Far Cooler or with the SSH key Far Cooler added for it. You’ll verify with this phone’s passkey.`
    : `It’s signed out of ${runner}, and its notifications stop saying what they’re about. To open ${runner} again it needs its passkey.`
  return { title: `${saysEnd(row)} ${name}?`, text: stops, primary: saysEnd(row) }
}

/// Once the runner has done it. `others`: this phone's other runners, which it isn't connected to and nothing was asked of.
export function saysEnded(row: Listed, runner: string, others: readonly string[]): string {
  const { name } = row
  const done = isDevice(row) ? `${name} can no longer open ${runner}.` : `${name} needs its passkey to open ${runner} again.`
  // A browser's key is one runner's, and ends by itself.
  return others.length && row.kind !== 'browser' ? `${done} It may still open ${others.join(', ')}: connect there, then end it there too.` : done
}

/// Why the runner's list couldn't be read, or a row wasn't ended.
export function saysNotEnded({ message, what }: { message: string; what?: string }, runner: string): string {
  if (message === 'declined' || message === 'passkey_declined') return `You closed the prompt, so nothing changed on ${runner}.`
  if (message === 'no_provider') return `This phone couldn’t use its passkey, so nothing changed on ${runner}.`
  if (message === 'runner_too_old') return `${runner} needs an update before it can do this.`
  if (what === 'not_admin' || what === 'not_yours') return `Only ${runner}’s owner or an admin can do this.`
  if (message === 'refused' || message === 'failed') return `${runner} didn’t make that change. Try again.`
  // Lost or silent while it was asked: it may have been done, and the list says so once it is read again.
  return `The connection to ${runner} dropped before it answered. Check the list once you’re connected again.`
}
export const saysUnread = (runner: string): string => `${runner}’s devices couldn’t be read.`
