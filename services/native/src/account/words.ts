/// What the account and the connection say (ov-2022): one plain sentence for
/// each word the code under them answers. An unknown word is said as it is.

import type { Standing } from '../notices/register'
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

const NOTICES: Partial<Record<Standing, string>> = {
  ask: 'Get a notification when something needs you.',
  on: 'Notifications are on.',
  denied: 'Notifications are off for Far Cooler. Turn them on in Settings.',
  unavailable: 'Far Cooler’s relay can’t send notifications to the app yet.',
  failed: 'Notifications couldn’t be set up.',
}
/// How notifications stand, or null when there is nothing to say (ov-2075).
export const saysNotices = (standing: Standing): string | null => NOTICES[standing] ?? null
