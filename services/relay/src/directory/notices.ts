/// What a person is told when their account gains or loses a device key (ov-550,
/// ov-549 review M1).
///
/// The first device a person registers is trusted on first use, so a stolen
/// session that registers first becomes their trusted device. Nothing can
/// tell that apart from the real first device but the person, so every new
/// device and every removal is told to each browser and iPhone on the account
/// (`tellAll`), and the web's Account sheet lists the account's devices with a
/// Remove button (`devices/revoke`). The same notice makes a removal by a
/// stolen session visible, which used to be silent.
///
/// The notice is a hint, not the record: a stolen session can delete the
/// account's subscriptions before it acts, and then nobody hears. The record
/// is `directory/me`'s `createdAt` and `revokedAt` for every device key, which
/// no route deletes.
///
/// The words are fixed (ov-2130). The device's label was chosen by whoever
/// registered it, so a notice about a stranger's device never repeats it; the
/// Account sheet shows it. A notice that fails is dropped: the device is
/// registered either way.

import { sha256, type Env } from '../index'
import { withoutUnshown } from './common'

export const DEVICE_ADDED = {
  title: 'A device was added to your account',
  subtitle: 'If you didn’t add it, remove it on the web: Settings, then Account.',
}
export const DEVICE_REMOVED = {
  title: 'A device was removed from your account',
  subtitle: 'If you didn’t remove it, check your devices on the web: Settings, then Account.',
}

/// A runner's label as Sign Out Everywhere's answer lists it: no quote marks, lookalikes, bidi
/// controls or zero-width characters (`withoutUnshown`; the apostrophe stays,
/// since “Bob’s iPad” can't close the quotes), runs of space made one, cut to
/// 40 characters, and `a device` when nothing is left. `nameOf` drops the same
/// characters before a label is stored; this is for rows stored before it did
/// (ov-560 R1).
export function shownLabel(label: string): string {
  const plain = withoutUnshown(label).replace(/\s+/g, ' ').trim()
  const cut = [...plain].slice(0, 40).join('').trim()
  return cut || 'a device'
}

/// The secret an install of the app makes once and keeps through every
/// sign-out (ov-2150), hashed as it is kept; null for none, or one of the wrong shape.
export async function installHash(secret: unknown): Promise<string | null> {
  return typeof secret === 'string' && /^[A-Za-z0-9_-]{43}$/.test(secret) ? await sha256(secret) : null
}

/// Sign-out's half (ov-550 review L1): drop the push rows of the install that
/// is signing out, so a phone signed out and handed on stops hearing the
/// account's device notices.
///
/// Knowing the push token is no authority (ov-2150): a row goes only for
/// `account`, which the caller has proven, or for the install whose secret it
/// keeps. The retired apps' `devices` rows keep none, so theirs take the account.
export async function forgetInstall(env: Env, token: unknown, account: string | null, secret?: unknown): Promise<void> {
  if (typeof token !== 'string' || !token || token.length > 4096) return
  const hash = await installHash(secret)
  if (account === null && hash === null) return
  // A NULL equals nothing in SQL, so whichever is missing matches no row.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM devices WHERE push_token = ? AND account_id = ?').bind(token, account),
    env.DB.prepare('DELETE FROM app_push WHERE token = ? AND (account_id = ? OR secret_hash = ?)').bind(token, account, hash),
  ])
}
