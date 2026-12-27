/// What this browser keeps about itself, in IndexedDB, for ONE account.
///
/// - **The SSH key is a passkey** (ov-767, owner R-88): an ES256 credential the
///   authenticator holds (Touch ID, Windows Hello, a phone or a security key),
///   made for this build's app host as its RP ID. Its private half never
///   reaches this page or this profile's files. What is kept here is only how
///   to name it to the authenticator (its credential id) and its public key.
///   Signing in with it costs one touch, which then enrolls a session key.
/// - **A session key for each runner** (ov-1899): a non-extractable key that
///   signs in there with no touch for seven days (session-key.ts).
/// - **The account** that enrolled it. A different account signed in on this
///   browser never sees or uses the passkey or the runners: they are deleted,
///   and Sign Out deletes them too (ov-764 review). The passkey itself stays
///   in the authenticator, where only its owner can delete it.
/// - **A sealed copy** of the rest is kept at the relay where the passkey has
///   PRF, so clearing this storage costs a touch rather than an enrollment
///   (vault.ts, ov-779).
/// - **The open offer** survives a reload, so a phone that already scanned the
///   code can still be answered.
/// - **The granted runners**, each with the host key every connection pins.

import { type Assertion, type PinFloor, raised, verifyAssertion } from './pins'
import { type Ask, asking } from './passkey-ask'
import type { Retired } from './retired'
import { lastRefusal, noting } from './passkey-errors'
import type { KeyStore, SessionKey } from './session-key'
import { alsoAllowed, answeredBy, same, setAlsoAllowed, SwitchedPasskey } from './other-passkeys'
import { type Prf, prfExtension, prfOf } from './vault'

export interface Granted {
  id: string
  label: string
  user: string
  host_key: string
  /// Always empty: kept because stored and sealed grants carry it and the
  /// vault's runner hashes cover it (vault.ts `runnerHashes`).
  token: string
  /// Empty when this browser can dial it; `pending` or `address_only` if not.
  why: string
  /// The phone's reason for `pending`, or empty (crates/web `enroll::CAUSES`).
  /// Absent from runners stored before ov-828.
  cause?: string
}

export interface Passkey {
  /// The credential id, to name it in `allowCredentials`.
  id: Uint8Array
  /// Its public key as `getPublicKey()` gave it: a P-256 SPKI.
  spki: Uint8Array
}

export interface Device {
  /// The relay's `user.id` this device belongs to.
  account: string
  /// Absent until the person makes one, which needs a click (Safari).
  passkey?: Passkey
  /// Whether the passkey's PRF output this device uses came with the person
  /// verified. An output with the other flag may differ, so it isn't used.
  prfUv?: boolean
  /// What the relay's sealed copy last kept (vault.ts `needsSaving`).
  vaulted?: string
  /// Last observed local grants: distinguish an edit from a stale browser.
  vaultRunnerHashes?: Record<string, string>
  /// A SHA-256 of the last sealed string, retained for older clients.
  /// New clients check whether the shared copy opens instead (ov-1009).
  vaultSealed?: string
  /// Whether this passkey is registered with the account's device directory
  /// (ov-771).
  registered?: boolean
  /// The offer on screen, as its JSON, until a reply is taken or it expires.
  offer?: string
  /// When that offer went up, on this browser's clock (`Date.now()`).
  offerShownAt?: number
  runners?: Granted[]
  /// When this browser first kept each runner's host key (ms), by pins.ts
  /// `pinKey(id, host_key)`: what the passkey's pin statements carry, so the
  /// newest pin for a runner wins on another browser (ov-1597). Absent for
  /// pins kept before then.
  pinnedAt?: Record<string, number>
  /// Host keys its runners were moved off (retired.ts, ov-2156).
  retired?: Retired
}

const DB = 'farcooler'
const STORE = 'device'
const KEY = 'this'

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1)
    open.onupgradeneeded = () => open.result.createObjectStore(STORE)
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
}

async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = work(db.transaction(STORE, mode).objectStore(STORE))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } finally {
    db.close()
  }
}

export const readDevice = () => transact<Device | undefined>('readonly', store => store.get(KEY))
export const saveDevice = (device: Device) => {
  keepFloor(device)
  return transact('readwrite', store => store.put(device, KEY))
}

const FLOOR = (account: string) => `farcooler.pin-floor.${account}`

/// The newest pin this browser has held per runner for `account`, kept beside
/// the device so a relay can't roll a restore back to a rotated host key
/// (pins.ts `PinFloor`, ov-1952). Empty when none is kept.
export function readFloor(account: string): PinFloor {
  try {
    const kept = JSON.parse(localStorage.getItem(FLOOR(account)) ?? '{}')
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? Object.assign(Object.create(null), kept) : Object.create(null)
  } catch {
    return Object.create(null)
  }
}

function keepFloor(device: Device): void {
  try {
    localStorage.setItem(FLOOR(device.account), JSON.stringify(raised(readFloor(device.account), device)))
  } catch {
    // No storage to keep it in: nothing to hold a relay to.
  }
}
/// This browser's record and every session key it holds.
export const forgetDevice = () => transact('readwrite', store => store.clear())

const sessionKeyAt = (runner: string) => `session:${runner}`

/// Where this browser's session keys are kept: beside its record, so they go
/// together, and never in the sealed copy.
export const keyStore: KeyStore = Object.freeze({
  get: runner => transact<SessionKey | undefined>('readonly', store => store.get(sessionKeyAt(runner))),
  put: (runner, key) => transact('readwrite', store => store.put(key, sessionKeyAt(runner))),
  remove: runner => transact('readwrite', store => store.delete(sessionKeyAt(runner))),
} satisfies KeyStore)

/// Every session key kept here, by runner id, for Sign Out to end
/// (end-keys.ts): those of a runner no longer listed too.
export async function keptSessionKeys(): Promise<[string, SessionKey][]> {
  const prefix = sessionKeyAt('')
  const names = (await transact<IDBValidKey[]>('readonly', store => store.getAllKeys())).filter((name): name is string => typeof name === 'string' && name.startsWith(prefix))
  const keys = await Promise.all(names.map(name => transact<SessionKey | undefined>('readonly', store => store.get(name))))
  return names.flatMap((name, at) => keys[at] ? [[name.slice(prefix.length), keys[at]] as [string, SessionKey]] : [])
}

/// This browser's device for `account`, made the first time it is needed.
///
/// A device kept for any other account, or for none, is deleted first: its key
/// is enrolled on someone else's runners. So is one from before passkeys
/// (slice 1's WebCrypto Ed25519 key): `migrated` says so, and the page asks
/// for a passkey and a new enrollment. Its old line on a runner admits nobody
/// once the key is deleted, and can be removed from Far Cooler's device list.
///
/// A record that can't be read back at all (a slice-1 CryptoKey a newer
/// browser won't restore, say) is deleted too, rather than leaving the page
/// stuck on it: what it held can't be used anyway.
export async function loadDevice(account: string): Promise<{ device: Device; migrated: boolean }> {
  let kept: (Device & { ssh?: unknown }) | undefined
  try {
    kept = (await readDevice()) as (Device & { ssh?: unknown }) | undefined
  } catch {
    await forgetDevice()
    kept = undefined
  }
  if (kept && kept.account === account && !kept.ssh) return { device: kept, migrated: false }
  if (kept) await forgetDevice()
  const device: Device = { account }
  await saveDevice(device)
  return { device, migrated: kept?.account === account && !!kept.ssh }
}

/// Whether this browser can make and use a passkey at all.
export function canUsePasskeys(): boolean {
  return typeof PublicKeyCredential === 'function' && typeof navigator.credentials?.create === 'function'
}

/// WebAuthn's "the person said no, or the browser wouldn't ask": a dismissed
/// prompt, a timeout, or Safari without a click just before the call.
function declined(e: unknown): boolean {
  return e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'AbortError')
}

const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n))

export { userHandle } from './user-handle'

/// Make this browser's passkey, for `rpId` (crates/web's `rpId()`, this
/// build's app host, never `location`), under `user` (`userHandle`, worked
/// out beforehand so nothing is awaited between the click and the prompt). Call it from a click: Safari shows no
/// prompt otherwise. Throws `declined`, `exists` (above), or `no_passkey` when
/// the browser can't make an ES256 passkey or won't say its public key.
///
/// - `residentKey: 'required'`, so a later slice can find it without the
///   stored id (plan-763 slice 16).
/// - `userVerification: 'discouraged'`: one touch, no PIN or face (R-89). sshd
///   checks presence, which every assertion carries, not verification.
/// - ES256 only: the one algorithm OpenSSH's sk keys have.
/// - `prf`, so the passkey can give the keys back after this site's storage
///   is cleared (vault.ts, ov-779).
/// - `exclude`, the account's passkeys this page knows by id (the sealed
///   copies'). Under the same user handle, an authenticator that holds one of
///   them would otherwise replace it, and with a synced passkey that breaks
///   every other browser using it and each runner line enrolled for it
///   (ov-1596). Holding one, the browser refuses instead: `exists`. Pass none
///   only after the person has been told it replaces their passkey and asked.
export async function makePasskey(rpId: string, user: Uint8Array, email: string, exclude: Uint8Array[]): Promise<Passkey> {
  let credential: PublicKeyCredential
  try {
    credential = (await noting('create', () => navigator.credentials.create({
      publicKey: {
        rp: { id: rpId, name: 'Far Cooler' },
        user: { id: user as Uint8Array<ArrayBuffer>, name: email || 'Far Cooler', displayName: email || 'Far Cooler' },
        challenge: bytes(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'discouraged' },
        attestation: 'none',
        excludeCredentials: exclude.map(id => ({ type: 'public-key' as const, id: id as Uint8Array<ArrayBuffer> })),
        timeout: 120_000,
        // A security key answers PRF only for a credential made with it
        // (CTAP2 hmac-secret); a passkey manager ignores or grants it.
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
      },
    }))) as PublicKeyCredential
  } catch (e) {
    throw new Error(e instanceof DOMException && e.name === 'InvalidStateError' ? 'exists' : declined(e) ? 'declined' : 'no_passkey')
  }
  const response = credential?.response as AuthenticatorAttestationResponse | undefined
  const spki = response?.getPublicKey?.()
  if (!spki || response?.getPublicKeyAlgorithm?.() !== -7) throw new Error('no_passkey')
  return { id: new Uint8Array(credential.rawId), spki: new Uint8Array(spki) }
}

export interface Signed {
  authenticatorData: ArrayBuffer
  clientDataJSON: ArrayBuffer
  signature: ArrayBuffer
  /// The passkey's PRF output, asked for in the same touch (vault.ts), or
  /// null from a browser or authenticator without PRF.
  prf?: Prf | null
}

/// Ask the passkey to sign `challenge` (the SSH login's data; crates/web
/// encodes the answer as `webauthn-sk-ecdsa-sha2-nistp256@openssh.com`). One
/// touch. Throws `declined` when the person or the browser said no.
///
/// The same touch asks for the passkey's PRF output (ov-779), so keeping the
/// sealed copy current costs nothing extra. A prompt that was refused is asked
/// again without it (passkey-ask.ts, ov-1903).
///
/// With `verify`, the prompt prefers to verify the person (a face, fingerprint
/// or PIN): a sign-in to a runner, whose assertion also enrolls this browser's
/// session key there when it did (session-key.ts, ov-1968). An authenticator
/// that can't still answers with a touch. A PRF output it gives verified is
/// another output, which `notePrf` leaves alone on a device that seals with
/// the other.
export async function assertWith(passkey: Passkey, rpId: string, challenge: Uint8Array, verify = false): Promise<Signed> {
  let credential: PublicKeyCredential
  try {
    credential = (await asking(ask => navigator.credentials.get({
      publicKey: {
        challenge: challenge as Uint8Array<ArrayBuffer>,
        rpId,
        // After a refused prompt the next one names nothing, so the browser lists every Far Cooler
        // passkey its managers registered, not only the ids this page knows (other-passkeys.ts `open`).
        allowCredentials: alsoAllowed().open ? [] : [passkey, ...alsoAllowed().passkeys].map(p => ({ type: 'public-key' as const, id: p.id as Uint8Array<ArrayBuffer> })),
        userVerification: verify ? 'preferred' : ask.userVerification,
        timeout: 120_000,
        ...(ask.prf && { extensions: prfExtension() }),
      },
    }))) as PublicKeyCredential
  } catch (e) {
    // Only a refusal the person made opens the next prompt (the rule passkey-ask.ts uses): one with
    // no tap behind it and no wait is the browser wanting a tap, and says nothing about what was asked.
    const refusal = lastRefusal()
    if (declined(e) && refusal && (refusal.tapped || refusal.ms >= 1000)) setAlsoAllowed({ open: true })
    throw new Error(declined(e) ? 'declined' : 'failed')
  }
  const unlisted = alsoAllowed().open && !!credential.rawId && !same(new Uint8Array(credential.rawId), passkey.id) && !answeredBy(credential.rawId, passkey)
  setAlsoAllowed({ open: false })
  // An open prompt may be answered by a passkey that isn't one the account's runners admit.
  if (unlisted) throw new Error('failed')
  // Another of the account's passkeys answered: the SSH key offered was this
  // one's, so this signature can't log in (other-passkeys.ts, ov-1911).
  const other = answeredBy(credential.rawId, passkey)
  const response = credential.response as AuthenticatorAssertionResponse
  if (other) {
    // The relay named that key; only the passkey itself can sign this
    // challenge, which the relay never saw. A key it can't verify is refused,
    // never adopted.
    const signed = { authenticatorData: new Uint8Array(response.authenticatorData), clientDataJSON: new Uint8Array(response.clientDataJSON), signature: new Uint8Array(response.signature) }
    if (!(await verifyAssertion(other.spki, rpId, challenge, signed))) throw new Error('failed')
    throw new SwitchedPasskey(other)
  }
  return { authenticatorData: response.authenticatorData, clientDataJSON: response.clientDataJSON, signature: response.signature, prf: prfOf(credential) }
}

/// Ask for the passkey behind one of the relay's sealed copies or pin
/// statements (vault.ts `restore`), with its PRF output: one touch. `ids` are
/// the passkeys the account has those for, so the browser offers only those; `uv` asks for
/// verification, for a copy sealed with it. Call it from a click (Safari).
/// `signature` says a signature is enough, so a refused prompt may be asked
/// again without PRF. `login` makes it a login's touch too (restore-login.ts):
/// its data is signed in place of random bytes, and with `verify` the person
/// is verified where they can be, as for any sign-in (`assertWith`). Throws
/// `declined` or `failed`.
export async function askForCopy(rpId: string, ids: Uint8Array[], uv: boolean, signature = false, login?: { challenge: Uint8Array; verify: boolean }): Promise<Asked> {
  const challenge = (login?.challenge ?? bytes(32)) as Uint8Array<ArrayBuffer>
  const get = (ask: Ask) => navigator.credentials.get({
    publicKey: {
      challenge,
      rpId,
      allowCredentials: ids.map(id => ({ type: 'public-key' as const, id: id as Uint8Array<ArrayBuffer> })),
      userVerification: uv ? 'required' : login?.verify ? 'preferred' : ask.userVerification,
      timeout: 120_000,
      ...(ask.prf && { extensions: prfExtension() }),
    },
  })
  let credential: PublicKeyCredential
  try {
    credential = (await (signature && !uv ? asking(get) : noting(`uv ${uv ? 'required' : 'discouraged'}, PRF`, () => get({ prf: true, userVerification: 'discouraged' })))) as PublicKeyCredential // platform copy: how this browser's passkey prompt was asked, for Details (ov-1903)
  } catch (e) {
    throw new Error(declined(e) ? 'declined' : 'failed')
  }
  if (!credential) throw new Error('failed')
  const response = credential.response as AuthenticatorAssertionResponse
  const handle = response.userHandle
  return {
    id: new Uint8Array(credential.rawId),
    userHandle: handle ? new Uint8Array(handle) : null,
    prf: prfOf(credential),
    challenge,
    assertion: { authenticatorData: new Uint8Array(response.authenticatorData), clientDataJSON: new Uint8Array(response.clientDataJSON), signature: new Uint8Array(response.signature) },
  }
}

/// What `askForCopy` answers: which passkey, and its signature over
/// `challenge`, this page's random one or a login's, which proves its public key among those the
/// relay names (pins.ts `provenKey`).
export interface Asked {
  id: Uint8Array
  userHandle: Uint8Array | null
  prf: Prf | null
  challenge: Uint8Array
  assertion: Assertion
}

/// The passkey's signature over `challenge` with the person verified (a
/// fingerprint, face or PIN, not only a touch): what approving or removing a
/// device asks (ov-1490). No PRF here: a verified output can differ from the
/// one this browser's keys came from. Throws `declined` or `failed`.
export async function verifyWith(passkey: Passkey, rpId: string, challenge: Uint8Array): Promise<Signed> {
  try {
    const credential = (await noting('uv required', () => navigator.credentials.get({ // platform copy: how this browser's passkey prompt was asked, for Details (ov-1903)
      publicKey: {
        challenge: challenge as Uint8Array<ArrayBuffer>,
        rpId,
        allowCredentials: [{ type: 'public-key', id: passkey.id as Uint8Array<ArrayBuffer> }],
        userVerification: 'required',
        timeout: 120_000,
      },
    }))) as PublicKeyCredential
    const response = credential.response as AuthenticatorAssertionResponse
    return { authenticatorData: response.authenticatorData, clientDataJSON: response.clientDataJSON, signature: response.signature }
  } catch (e) {
    throw new Error(declined(e) ? 'declined' : 'failed')
  }
}
