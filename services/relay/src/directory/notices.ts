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

import type { Env } from '../index'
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

/// Sign-out's half (ov-550 review L1): drop the push row of the install that
/// is signing out, so a phone signed out and handed on stops hearing the
/// account's device notices. Possession of the token is the authority, as it
/// is for the pulse token. True when a token was given.
export async function forgetInstall(env: Env, token: unknown): Promise<boolean> {
  if (typeof token !== 'string' || !token || token.length > 4096) return false
  await env.DB.batch(['DELETE FROM devices WHERE push_token = ?', 'DELETE FROM app_push WHERE token = ?'].map(sql => env.DB.prepare(sql).bind(token)))
  return true
}
