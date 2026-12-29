/// The devices and browsers that can reach the runner in use, and ending that
/// (ov-2206): the web's Devices sheet (services/web src/client/devices.ts), for
/// one runner, as the app is connected to one at a time.
///
/// - **A phone** has a key that lasts until it is revoked (ov-2167), and is one
///   row for all the keys it has here. **A browser** has one for seven days.
///   Revoking takes no signature: whoever holds the key still has its passkey.
/// - **A device** is what the runner lets in: a passkey, or a computer's key.
///   Removing one ends its keys too, and the runner takes that only signed by
///   this phone's own passkey, with the person verified (signin/removal.ts).
/// - **This phone's own** are marked, and aren't ended from here. Signing out
///   lets go of its key, and the passkey it signs in with is what removes others.
///
/// Nothing is taken out of the list here: it is what the runner last answered.
///
/// No React Native here: the Node tests run this.

import { sha256 } from '@noble/hashes/sha2.js'

import type { LinkCalls } from './link'

/// fc-web's `devices` and `sessionKeys` rows (crates/web approve.rs, session_key.rs).
interface DeviceRow { clientId: string; label: string; here: boolean; passkey?: boolean; lastUsedAt: number }
interface KeyRow { clientId: string; fingerprint: string; label: string; device: string; expiresAt: number; createdAt: number; lastUsedAt: number; heldBy?: string; phone?: string }

export type Kind = 'iphone' | 'android' | 'browser' | 'passkey' | 'computer'
export interface Listed {
  id: string
  kind: Kind
  name: string
  /// This phone's own key, or the passkey it signs in with.
  mine: boolean
  /// Milliseconds since the epoch; 0 for none noted.
  lastUsedAt: number
  /// When its key ends by itself, or null for one that doesn't.
  endsAt: number | null
  clientId: string
  /// Its session keys, by fingerprint: none for a device.
  keys: readonly string[]
}

export interface Devices {
  /// Phones, then browsers, then what they were let in by. Rejects with `closed` while there is no connection.
  list(): Promise<Listed[]>
  /// End `row`: its keys revoked, or the device removed, which asks for the passkey. Resolves once the runner has done it.
  end(row: Listed): Promise<void>
}

/// How a new key's notice names it (crates/daemon notice_seal.rs `key_id`).
export const keyId = (key: string): string => [...sha256(new TextEncoder().encode(key)).slice(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('')
/// Whether `row` is what a notice's `key` names: a device by its id, or one of its keys.
export const isKey = (row: Listed, key: string): boolean => (row.keys.length ? row.keys : [row.clientId]).some(each => keyId(each) === key)

export function devicesOf({ core, link, keyA, mine, remove, now = Date.now }: {
  core: LinkCalls
  link(): number | null
  /// This phone's passkey, as the runner knows it, and its session key's fingerprint.
  keyA(): string
  mine(): string | null
  remove(link: number, clientId: string): Promise<void>
  now?(): number
}): Devices {
  const live = (): number => {
    const on = link()
    if (on === null) throw new Error('closed')
    return on
  }
  const at = (): { now: number; offset: number } => ({ now: now(), offset: -new Date(now()).getTimezoneOffset() })
  /// What to call each, so that no two read the same: the core's rule. This phone's has a mark of its own, so none is "this browser".
  const names = async (keys: readonly KeyRow[]): Promise<string[]> =>
    keys.length ? JSON.parse(await core.call('sessionKeyNames', JSON.stringify({ keys: keys.map(key => ({ ...key, here: false, runner: '' })), ...at() }))) as string[] : []

  return {
    async list() {
      const { devices, keys } = JSON.parse(await core.call('linkDevices', JSON.stringify({ link: live(), keyA: keyA() }))) as { devices: DeviceRow[]; keys: KeyRow[] }
      const own = mine()
      const phones = new Map<string, [KeyRow, ...KeyRow[]]>()
      const browsers: KeyRow[] = []
      for (const key of keys) {
        const id = `${key.clientId} ${key.phone ?? ''}`
        const phone = phones.get(id)
        if (!key.heldBy) browsers.push(key)
        else if (phone) phone.push(key)
        else phones.set(id, [key])
      }
      const [phoneNames, browserNames] = await Promise.all([names([...phones.values()].map(([first]) => first)), names(browsers)])
      return [
        ...[...phones].map(([id, held], i): Listed => ({
          id: `phone ${id}`, kind: held[0].heldBy === 'android' ? 'android' : 'iphone', name: phoneNames[i] ?? held[0].label, mine: held.some(key => key.fingerprint === own),
          lastUsedAt: Math.max(...held.map(key => key.lastUsedAt)), endsAt: null, clientId: held[0].clientId, keys: held.map(key => key.fingerprint),
        })),
        ...browsers.map((key, i): Listed => ({
          id: `key ${key.fingerprint}`, kind: 'browser', name: browserNames[i] ?? key.label, mine: key.fingerprint === own,
          lastUsedAt: key.lastUsedAt, endsAt: key.expiresAt, clientId: key.clientId, keys: [key.fingerprint],
        })),
        ...devices.map((device): Listed => ({
          id: `device ${device.clientId}`, kind: device.passkey ? 'passkey' : 'computer', name: device.label, mine: device.here,
          lastUsedAt: device.lastUsedAt, endsAt: null, clientId: device.clientId, keys: [],
        })),
      ]
    },
    async end(row) {
      const on = live()
      if (row.mine) throw new Error('refused')
      if (!row.keys.length) return await remove(on, row.clientId)
      for (const fingerprint of row.keys) {
        await core.call('linkRevoke', JSON.stringify({ link: on, clientId: row.clientId, fingerprint })).catch((e: Error & { code?: string }) => {
          // Someone else took it off since the list was read: it is gone, which was the point.
          if (e.code !== 'not-found') throw e
        })
      }
    },
  }
}
