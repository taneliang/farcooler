/// What the account and the connection say (ov-2022): one plain sentence for
/// each word the code under them answers. `saysWhy` gives an unknown word back
/// as it is, so the screens say `saysFailure` and `saysStatus` (ov-2075), which
/// never show one.

import type { Lacks } from './renewal'
import type { Standing } from '../notices/register'
import type { SourceStatus } from '../runner/source'
import { labelOf } from '../runner/link'
import { CANARY } from './channel'

/// The web page that saves a browser's runners for the app with one touch (services/web src/client/for-app.ts).
const SAVE = `open ${CANARY.appHost}/app in this phone’s browser`

const FAILED: Record<string, string> = {
  passkey_needed: 'This phone has no current key for the runner. Connect to use your passkey.',
  passkey_declined: 'The passkey prompt was closed. Connect to try again.',
  declined: 'You closed the prompt.',
  no_pin: 'This phone doesn’t have this runner’s key, so it won’t connect.',
  no_provider: `This phone has no passkey that saved your runners. To save them, ${SAVE}.`,
  no_secure_key: 'This phone has no secure hardware for the runner’s key, so each connection needs your passkey. Connect to use it.',
  key_locked: 'This phone is locked, so its key can’t be used.',
  host_key_changed: 'The runner’s key isn’t the one your passkey vouched for, so nothing was sent. If you reinstalled the runner, add it again on the web.',
  host_key_unknown: 'This phone doesn’t have this runner’s key, so it won’t connect.',
  key_rejected: 'The runner doesn’t accept this passkey.',
  not_enrolled: 'The runner doesn’t know this passkey. Let it in from a browser that’s already connected.',
  device_unlisted: 'This passkey isn’t one of the account’s devices. Sign in with it on the web first.',
  signed_out: 'You’ve been signed out. Sign in again.',
  lost: 'The connection to the runner was lost.',
  closed: 'The connection to the runner was lost.',
  runner_offline: 'The runner is offline.',
  runner_too_old: 'The runner needs an update.',
  no_sshd: 'The runner has no SSH server running.',
  no_path: 'No network path to the runner.',
  no_relay: 'No network path to the runner.',
  no_answer: 'The runner didn’t answer.',
  busy: 'The runner is busy.',
  signaling: 'Far Cooler’s relay couldn’t be reached.',
  unreachable: 'Far Cooler’s relay couldn’t be reached. Try again.',
  not_found: `No browser has saved your runners for the app yet. To save them, ${SAVE}.`,
  other_account: 'That passkey belongs to another Far Cooler account.',
  unverified: `Your passkey didn’t sign the saved runners, so none were added. To save them again, ${SAVE}.`,
  failed: 'That didn’t work. Try again.',
}

export const saysWhy = (word: string): string => Object.hasOwn(FAILED, word) ? FAILED[word]! : word

/// The same for a screen: a word with no sentence is said as `otherwise`.
export const saysFailure = (word: string, otherwise = FAILED.failed!): string => Object.hasOwn(FAILED, word) ? saysWhy(word) : otherwise

const NOT_CONNECTED = 'The connection to the runner failed.'
/// How the connection stands, in a line. With no runner the screens show the stand-in's.
export const saysStatus = (status: SourceStatus | null): string =>
  !status ? 'You’re seeing sample data. Sign in under Account to use your runner.'
    : status.state === 'live' ? `Connected. Workspaces: ${status.workspaces.map(labelOf).join(', ') || 'none'}.`
    : status.state === 'stopped' ? saysFailure(status.why, NOT_CONNECTED)
    : status.state === 'lost' ? `${saysFailure(status.why, NOT_CONNECTED)} Trying again in ${Math.round(status.retryMs / 1000)}\u00a0s.`
    : status.state === 'refused' ? 'That address didn’t work. Run farcooler web again and open the new one.'
    : status.state === 'dialing' ? `${status.why === undefined ? '' : `${saysFailure(status.why, NOT_CONNECTED)} `}Connecting…`
    : status.state === 'closed' ? 'Closed.'
    : 'Signing in…'

/// The same in a word or two, for a row that opens the page which says it in full (ov-2217).
export const saysBriefly = (status: SourceStatus | null): string =>
  !status ? 'Sample data'
    : status.state === 'live' ? 'Connected'
    : status.state === 'dialing' ? 'Connecting…'
    : status.state === 'signing-in' ? 'Signing in…'
    : status.state === 'lost' ? 'Not connected. Trying again…'
    : 'Not connected'

/// Beside that line, over a list read before (ov-2111); and once connected again, until it has been read anew.
export const STALE = 'What’s shown here may be out of date.'
export const UPDATING = 'Connected. Updating…'
/// The name, to a screen reader, of the mark over a list from before the app came to the front (ov-2365).
export const SIGN = 'Updating'
/// Over a list drawn from what the app kept (ov-2207): when it was read, and once the runner's has taken its place.
export const saysRead = (at: number, now: number): string => {
  const then = new Date(at)
  const time = then.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const day = then.toDateString() === new Date(now).toDateString() ? '' : `${then.toLocaleDateString([], { month: 'short', day: 'numeric' })} `
  return `Read ${day}at ${time}. It may be out of date.`
}
export const CURRENT = { says: 'Connected.', then: 'This list is up to date.' } as const
/// Why an answer can't be pressed on a list that isn't the runner's latest.
export const HELD = 'You can answer once the runner is connected.'
export const HELD_SEND = 'You can send once the runner is connected.'
/// On a message that waits for the connection, and goes by itself (ov-2239).
export const WAITING = 'Waiting for the connection. It will send by itself.'
export const HELD_UPDATING = 'You can answer once this list has been updated.'
/// The same two in the conversation, which is no list: a question's card there, and Send.
export const HELD_QUESTION_UPDATING = 'You can answer once this question has been updated.'
export const HELD_SEND_UPDATING = 'You can send once this conversation has been updated.'

/// What a phone that reads a runner's notices misses once its key ends (ov-2115): what still arrives says only the relay's fixed words.
const MISSED = 'notifications won’t say what needs you, and you won’t hear of landings, a red main or resumed work'

const HOUR = 3_600_000
const saysLeft = (ms: number): string => {
  const hours = Math.round(ms / HOUR)
  return ms < HOUR ? 'in less than an hour' : hours >= 48 ? 'in 2 days' : hours === 1 ? 'in an hour' : `in ${hours} hours`
}
const saysEnds = (runner: string, ms: number, notices: boolean): string =>
  `This phone’s key for ${runner} ends ${saysLeft(ms)}. After that, ${notices ? MISSED : 'connecting needs your passkey'}.`
/// The app's offer to renew its key for `runner`, which ends `ms` from now. `notices`: the runner seals notices to it.
export const saysOffer = (runner: string, ms: number, notices: boolean): string =>
  `${saysEnds(runner, ms, notices)} Your passkey renews it for seven days.`

const WORDLESS: Record<Lacks, string> = {
  old: 'this phone’s key for it is from before the app could show that. Your passkey renews the key, and new notifications then name what they’re about.',
  without: 'that couldn’t be set up when this phone’s key for it was made. Update the runner, then renew the key with your passkey.',
  none: 'this phone has no current key for it. Your passkey makes one.',
}
/// Why notifications from `runner` keep the relay's fixed words on this phone (ov-2160). `ends`: how long this phone's key for it
/// has left, when that is a reason to renew it too.
export const saysWordless = (runner: string, why: Lacks, ends: number | null = null): string =>
  `${ends === null ? '' : `${saysEnds(runner, ends, false)} `}Notifications from ${runner} can’t say what they’re about: ${WORDLESS[why]}`

/// The button that renews a key, or makes one where there is none to renew, and the same at work.
export const saysRenew = (makes: boolean, busy: boolean): string => makes ? busy ? 'Making…' : 'Make a Key' : busy ? 'Renewing…' : 'Renew'

/// Why a renewal didn't happen. The key this phone has, if any, still works. `makes`: there was none to renew.
export const saysNotRenewed = (word: string, makes = false): string => {
  const not = makes ? 'no key was made' : 'the key wasn’t renewed'
  return word === 'declined' || word === 'passkey_declined' ? `You closed the prompt, so ${not}.` : `${not[0]!.toUpperCase()}${not.slice(1)}. ${saysFailure(word)}`
}

/// The phone's own notification, a day before the end.
export const saysReminder = (runner: string): { title: string; body: string } => ({
  title: `This phone’s key for ${runner} ends tomorrow`,
  body: `After that, ${MISSED}. Open Far Cooler to renew it.`,
})

const NOTICES: Partial<Record<Standing, string>> = {
  ask: 'Get a notification when something needs you.',
  on: 'Notifications are on.',
  denied: 'Notifications are off for Far Cooler. Turn them on in Settings.',
  unavailable: 'Far Cooler’s relay can’t send notifications to the app yet.',
  failed: 'Notifications couldn’t be set up.',
}
const NOTICES_BRIEFLY: Partial<Record<Standing, string>> = { ask: 'Off', on: 'On', denied: 'Off', unavailable: 'Not available', failed: 'Off' }
/// The same in a word, at the end of the row the sentence is under.
export const saysNoticesBriefly = (standing: Standing): string => NOTICES_BRIEFLY[standing] ?? ''
/// How notifications stand, or null when there is nothing to say (ov-2075).
export const saysNotices = (standing: Standing): string | null => NOTICES[standing] ?? null
