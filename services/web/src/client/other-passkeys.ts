/// The account's other passkeys, named in the sign-in prompt (ov-1911).
///
/// A prompt that names one credential id makes iOS look for that id in the
/// passkey manager's list for this site. A manager that holds the account's
/// passkey under another id (the person made several, as every onboarding
/// does) has nothing to show, and iOS says "no passkeys saved" until the
/// person picks the manager by hand. So the prompt names every passkey the
/// account's runners admit that this page can name, and the manager shows the
/// one it has. Whichever answers is the one this browser uses from then on
/// (`adopt`): the SSH key was offered before the touch, so that sign-in ends
/// and the next one signs with the passkey that answered.
///
/// Who may log in does not change. A passkey is named here only if its public
/// key is on the account's device list as it stands (not revoked), which is
/// what the runner's fence is written from; the runner checks the signature
/// against the key offered, as before.

import type { Device, Passkey } from './device'
import { fromB64url } from './vault'
import type { PinRecord } from './pins'

/// Every passkey but this browser's own that a runner admits and a pin
/// statement names, by the account's device list (`directory/me`'s `devices`).
export function admittedOthers(pins: PinRecord[], devices: unknown, own: Passkey | undefined, lineOf: (spki: Uint8Array) => string): Passkey[] {
  if (!Array.isArray(devices)) return []
  const blobOf = (line: string) => line.trim().split(/\s+/)[1] ?? ''
  const admitted = new Set(
    devices.filter(d => typeof d?.keyA === 'string' && d.state !== 'revoked').map(d => blobOf(d.keyA as string)),
  )
  const seen = new Set<string>(own ? [btoa(String.fromCharCode(...own.id))] : [])
  const found: Passkey[] = []
  for (const record of pins) {
    try {
      const { credential, spki } = JSON.parse(record.statement) as { credential: string; spki: string }
      const id = fromB64url(credential)
      const key = btoa(String.fromCharCode(...id))
      if (seen.has(key)) continue
      const passkey = { id, spki: fromB64url(spki) }
      if (!admitted.has(blobOf(lineOf(passkey.spki)))) continue
      seen.add(key)
      found.push(passkey)
    } catch {
      // A statement this page can't read names nothing.
    }
  }
  return found
}

/// What the page names beside this browser's own passkey: set when the page
/// loads (app.ts), read by each sign-in (device.ts `assertWith`).
///
/// `open`: the last prompt was refused, so the next names no ids and lets the
/// browser list every Far Cooler passkey its managers hold. A manager whose
/// identity store lacks the id the page remembers (iOS says "no passkeys
/// saved" for it) may still hold another the account admits. Whatever answers
/// must still be one the account admits, and is verified like any other
/// (`answeredBy`, `verifyAssertion`); who may log in does not change.
export interface AlsoAllowed { passkeys: Passkey[]; open: boolean }

/// The state lives in sessionStorage (this tab's, gone with it), not in a
/// module-level binding: the page's state goes in one place (glacier-lint).
const SLOT = 'fc-also-allowed'
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

export function alsoAllowed(): AlsoAllowed {
  try {
    const raw = JSON.parse(sessionStorage.getItem(SLOT) ?? 'null') as { passkeys: { id: string; spki: string }[]; open: boolean } | null
    if (!raw) return { passkeys: [], open: false }
    const unb64 = (t: string) => Uint8Array.from(atob(t), c => c.charCodeAt(0))
    return { passkeys: raw.passkeys.map(p => ({ id: unb64(p.id), spki: unb64(p.spki) })), open: !!raw.open }
  } catch {
    return { passkeys: [], open: false }
  }
}

export function setAlsoAllowed(next: Partial<AlsoAllowed>): void {
  const now = { ...alsoAllowed(), ...next }
  try {
    sessionStorage.setItem(SLOT, JSON.stringify({ passkeys: now.passkeys.map(p => ({ id: b64(p.id), spki: b64(p.spki) })), open: now.open }))
  } catch {
    // No storage: the prompt names the passkey this browser remembers, as before.
  }
}

/// A sign-in was answered by another of the account's passkeys than the one
/// it offered the runner.
export class SwitchedPasskey extends Error {
  constructor(readonly passkey: Passkey) {
    super('passkey_switched')
  }
}

export const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i])

/// The passkey that answered, if it is one of the others.
export function answeredBy(rawId: ArrayBuffer, own: Passkey): Passkey | undefined {
  const id = new Uint8Array(rawId)
  return same(id, own.id) ? undefined : alsoAllowed().passkeys.find(p => same(p.id, id))
}

/// Use `passkey` from now on, and keep the one it replaces named. Its PRF
/// output is another passkey's, so the sealed copy's key is asked again.
export async function adopt(
  session: { device: Device; keyLine: string; vault?: unknown },
  passkey: Passkey,
  lineOf: (spki: Uint8Array) => string,
  save: (device: Device) => Promise<unknown>,
): Promise<void> {
  const old = session.device.passkey
  setAlsoAllowed({ passkeys: [...alsoAllowed().passkeys.filter(p => !same(p.id, passkey.id)), ...(old ? [old] : [])] })
  session.device.passkey = passkey
  session.device.prfUv = undefined
  session.keyLine = lineOf(passkey.spki)
  session.vault = undefined
  await save(session.device)
}
