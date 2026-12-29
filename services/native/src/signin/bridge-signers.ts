/// The signers, as the hidden page asks for them (ov-2022, ov-2026's C-5).
///
/// fc-web signs in from inside a WebView, and the keys are on this side: the
/// passkey behind the platform's sheet, the session key in the Keystore or the
/// Secure Enclave. So the page asks, by the number of a login this side opened,
/// and this side signs only what that login needs:
///
/// - **An SSH login, and nothing else.** The bytes must be exactly the request
///   an SSH client signs to log in (RFC 4252 section 7) as the login's own user
///   with the login's own key. Any other bytes are refused before a key or a
///   sheet is touched, so a page that went wrong can't have a statement, a
///   device change or another user's login signed.
/// - **Once each.** A login needs one signature of either kind.
/// - **The passkey only when the person asked.** A connection made again by
///   itself has the session key and no more; the sheet waits for a press.
/// - **One removal, by itself** (ov-2206). The passkey also signs for taking a
///   device off a runner, when the person said so: the statement for that
///   device on that runner, compared whole (removal.ts), once.
///
/// The words these answer are fc-web's and the screens'. No React Native
/// imports: the Node tests run this over a fake module.

import { sha256 } from '@noble/hashes/sha2.js'

import { type DeviceModule, passkeyAssert } from './device'
import { isRemoval, type Removal } from './removal'
import { fromB64, toB64, rawSignature } from './webauthn'

/// A signature or, never both, the word for why there is none.
export type Signature = { signature: string } | { error: string }
export type PasskeySignature = { authenticatorData: string; clientDataJSON: string; signature: string } | { error: string }

export interface Login {
  rpId: string
  /// The user the runner's line is for, as the pin statement names it, with
  /// the key the passkey would enroll (fingerprint.ts `loginName`): the page
  /// can't have a login signed that names a key of its own.
  user: string
  passkey: { id: Uint8Array; line: string }
  /// This phone's key for the runner, tried first.
  session?: { alias: string; line: string }
  /// Whether the person just pressed something that may show the sheet.
  ask: boolean
}

/// How a login went, for what to do with its keys after.
export interface Signed {
  /// The session key signed.
  session: boolean
  /// The session key was asked and couldn't: a locked phone's doesn't sign.
  locked: boolean
  /// The runner went on to the passkey. It takes the session key first, so unless that was `locked`, the runner refused it.
  passkey: boolean
  /// Why the passkey gave no signature.
  refused: string | null
}

export interface BridgeSigners {
  open(login: Login, events?: { sessionRefused?(): void }): { id: number; signed: Readonly<Signed>; close(): void }
  /// The page's `passkeySign`: the passkey's assertion over `data` (base64), the person verified.
  passkeySign(id: number, data: string): Promise<PasskeySignature>
  /// The page's `sessionSign`: the session key's signature over `data`, r then s.
  sessionSign(id: number, data: string): Promise<Signature>
  /// The person said to remove a device: the passkey `credential` may sign for that, until `close`. `refused` is why it gave no signature.
  openRemoval(removal: Removal & { rpId: string; credential: Uint8Array }): { id: number; readonly refused: string | null; close(): void }
  /// The page's `removalSign`: the passkey's assertion for a removal's `statement` (base64), the person verified.
  removalSign(id: number, statement: string): Promise<PasskeySignature>
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, c => c.charCodeAt(0))
const string = (bytes: Uint8Array): number[] => [bytes.length >>> 24, (bytes.length >>> 16) & 255, (bytes.length >>> 8) & 255, bytes.length & 255, ...bytes]
const USERAUTH_REQUEST = 50

/// Whether `data` is what an SSH client signs to log in as `user` with the key
/// of the OpenSSH line `line`: the session id, a hash of 32 to 64 bytes, and
/// then one fixed text, compared whole.
export function isLogin(data: Uint8Array, user: string, line: string): boolean {
  const [kind, blob] = line.split(' ')
  if (!kind || !blob || !user || data.length < 4) return false
  const session = ((data[0]! << 24) | (data[1]! << 16) | (data[2]! << 8) | data[3]!) >>> 0
  if (session < 32 || session > 64) return false
  const want = [
    USERAUTH_REQUEST, ...string(new TextEncoder().encode(user)), ...string(ascii('ssh-connection')), ...string(ascii('publickey')),
    1, ...string(ascii(kind)), ...string(fromB64(blob)),
  ]
  const rest = data.subarray(4 + session)
  return rest.length === want.length && want.every((byte, i) => rest[i] === byte)
}

export function bridgeSigners(device: DeviceModule): BridgeSigners {
  type Open = { login: Login; signed: Signed; sessionRefused?: () => void }
  const logins = new Map<number, Open>()
  type OpenRemoval = Removal & { rpId: string; credential: Uint8Array; used: boolean; refused: string | null }
  const removals = new Map<number, OpenRemoval>()
  const sign = async (rpId: string, credential: Uint8Array, challenge: Uint8Array): Promise<PasskeySignature> => {
    const made = await passkeyAssert(device, rpId, credential)(challenge, true)
    return { authenticatorData: toB64(made.authenticatorData), clientDataJSON: toB64(made.clientDataJSON), signature: toB64(made.signature) }
  }
  let next = 1
  const read = (data: unknown): Uint8Array | null => {
    try {
      return typeof data === 'string' ? fromB64(data) : null
    } catch {
      return null
    }
  }
  return {
    open(login, events = {}) {
      const id = next++
      const signed: Signed = { session: false, locked: false, passkey: false, refused: null }
      logins.set(id, { login, signed, sessionRefused: events.sessionRefused })
      return { id, signed, close: () => void logins.delete(id) }
    },
    async sessionSign(id, data) {
      const open = logins.get(id)
      const key = open?.login.session
      const bytes = read(data)
      if (!open || !key || open.signed.session || !bytes || !isLogin(bytes, open.login.user, key.line)) return { error: 'refused' }
      try {
        const raw = rawSignature(fromB64(device.signBytes(key.alias, toB64(bytes))))
        open.signed.session = true
        return { signature: toB64(raw) }
      } catch {
        // Not the runner's refusal: the key stays.
        open.signed.locked = true
        return { error: 'failed' }
      }
    },
    async passkeySign(id, data) {
      const open = logins.get(id)
      const bytes = read(data)
      if (!open || open.signed.passkey || !bytes || !isLogin(bytes, open.login.user, open.login.passkey.line)) return { error: 'refused' }
      const { signed, login } = open
      signed.passkey = true
      // sshd refuses a key it doesn't know before asking for its signature, so whether that one signed says nothing.
      if (login.session && !signed.locked) open.sessionRefused?.()
      if (!login.ask) return { error: (signed.refused = signed.locked ? 'key_locked' : 'passkey_needed') }
      try {
        return await sign(login.rpId, login.passkey.id, bytes)
      } catch (e) {
        return { error: (signed.refused = (e as Error).message) }
      }
    },
    openRemoval(removal) {
      const id = next++
      const open: OpenRemoval = { ...removal, used: false, refused: null }
      removals.set(id, open)
      return { id, get refused() { return open.refused }, close: () => void removals.delete(id) }
    },
    async removalSign(id, data) {
      const open = removals.get(id)
      const statement = read(data)
      if (!open || open.used || !statement || !isRemoval(statement, open)) return { error: 'refused' }
      open.used = true
      try {
        return await sign(open.rpId, open.credential, sha256(statement))
      } catch (e) {
        return { error: (open.refused = (e as Error).message) }
      }
    },
  }
}
