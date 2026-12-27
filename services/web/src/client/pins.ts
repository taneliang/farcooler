/// The passkey vouches for each runner's host key (ov-1597, reports/ov-1589.md §3).
///
/// A synced passkey already signs in to every runner it was enrolled on, from
/// any browser that holds it. What a second browser lacks is the runner list
/// and each runner's host-key pin. The sealed copy (vault.ts) gives both back
/// where the passkey provider syncs PRF. This gives the pins back where it
/// doesn't, without trusting the relay for them:
///
/// - **At enrollment** the browser that compared codes has its passkey sign a
///   statement: `farcooler-pin-v1`, this build's RP ID, the account, the
///   passkey's credential id and public key, and each runner it can dial with
///   its host key. The touch is the click on They Match, and after
///   `farcooler join` it also asks for a session key there (`session`,
///   join-session.ts, ov-2036). The relay keeps the
///   statement and the passkey's assertion over it (services/relay
///   `src/web-pins.ts`).
/// - **On a browser with the same passkey** one touch, over a challenge this
///   page chose, proves which public key is the passkey's: a key the relay
///   supplies can't verify a fresh signature it never saw. Each statement is
///   then accepted only if that key signed it, for this build's RP ID and
///   origin, for this account and this credential. The newest pin per runner
///   wins.
///
/// What the relay can still do: withhold statements, which costs an enrollment.
/// It could also hand back an older statement or sealed copy, re-pinning a host
/// key rotated because it leaked (ov-1952, reports/ov-1927 W-3). So a browser
/// keeps a floor of the newest pin it has held per runner (`PinFloor`, beside
/// its device, in `localStorage`) and refuses any older pin for that runner: the
/// runner is left out, which costs an enrollment, instead of trusting the old
/// key. It can't forge or swap a pin. A browser whose site storage is gone
/// wholesale has no floor to hold the relay to.
///
/// A host key a runner was moved off is named in every statement signed since,
/// and refused from any of them (retired.ts, ov-2156): Sign Out clears the
/// floor, not the statements.
///
/// Phones still enroll every browser and runner the way they did, and this
/// adds no way to: a statement only repeats what a compared code already let
/// this passkey's browser keep.

import type { Device, Granted, Signed } from './device'
import { passkeyOrigins } from './passkey-origins'
import { isRetired, pinKey, refused, type Retired, together } from './retired'
import { b64url, fromB64url } from './vault'

export const PIN_VERSION = 'farcooler-pin-v1'

/// One runner's pin, as a statement carries it.
export interface Pin {
  id: string
  label: string
  user: string
  host_key: string
  /// When a browser first kept this host key for this runner (ms, its clock),
  /// or 0 when it can't say (one kept before ov-1597). The newest wins.
  at: number
}

export interface PinStatement {
  v: typeof PIN_VERSION
  rp: string
  account: string
  /// The signing passkey's credential id and P-256 SPKI, base64url.
  credential: string
  spki: string
  issued: number
  runners: Pin[]
  /// base64url SHA-256 of the session-key request the same touch signs for
  /// (join-session.ts), when there is one. Only the runner reads it.
  session?: string
  /// Host keys runners were moved off (retired.ts).
  retired?: Retired
}

/// One statement as the relay keeps and lists it: the exact text signed, and
/// the passkey's assertion over its SHA-256, all base64url but the text.
export interface PinRecord {
  /// The relay's name for it (base64url SHA-256 of `statement`).
  id: string
  credential: string
  statement: string
  authenticatorData: string
  clientDataJSON: string
  signature: string
}

/// A statement made, waiting for its touch.
export interface Prepared {
  statement: PinStatement
  text: string
  /// SHA-256 of `text`: the WebAuthn challenge.
  challenge: Uint8Array
}

/// The newest pin a browser has held for each runner, by runner id.
export type PinFloor = Record<string, { host_key: string; at: number }>

/// Whether a pin for `id` at `host_key`, kept at `at` (0 when unknown), is no
/// older than what `floor` has seen: the same host key, or a different one
/// pinned after the floor's.
export function admits(floor: PinFloor | undefined, id: string, host_key: string, at: number): boolean {
  const seen = floor && Object.hasOwn(floor, id) ? floor[id] : undefined
  return !seen || seen.host_key === host_key || at > seen.at
}

/// `floor` raised to every pin `device` holds, each at its `pinnedAt` time.
export function raised(floor: PinFloor | undefined, device: Device): PinFloor {
  const out: PinFloor = Object.assign(Object.create(null), floor)
  for (const r of device.runners ?? []) {
    const at = device.pinnedAt?.[pinKey(r.id, r.host_key)] ?? 0
    const seen = out[r.id]
    if (!seen || at > seen.at || (at === seen.at && seen.host_key === r.host_key)) out[r.id] = { host_key: r.host_key, at }
  }
  return out
}

export { pinKey }

/// The statement for every runner `device` can dial, signed with its passkey,
/// or null when there is nothing to vouch for. Prepared ahead of the click
/// that signs it, so nothing is awaited between the two (Safari).
/// `request` is a session-key request to sign with it (join-session.ts).
export async function preparePins(device: Device, rpId: string, now: number, request?: string): Promise<Prepared | null> {
  const passkey = device.passkey
  const runners = (device.runners ?? []).filter(r => r.why === '' && !refused(device.retired, r.host_key, device.pinnedAt?.[pinKey(r.id, r.host_key)] ?? 0))
  if (!passkey || !runners.length) return null
  const statement: PinStatement = {
    v: PIN_VERSION,
    rp: rpId,
    account: device.account,
    credential: b64url(passkey.id),
    spki: b64url(passkey.spki),
    issued: now,
    runners: runners.map(r => ({ id: r.id, label: r.label, user: r.user, host_key: r.host_key, at: device.pinnedAt?.[pinKey(r.id, r.host_key)] ?? 0 })),
    ...(request && { session: b64url(await sha256(new TextEncoder().encode(request))) }),
    ...(device.retired && { retired: device.retired }),
  }
  const text = JSON.stringify(statement)
  return { statement, text, challenge: await sha256(new TextEncoder().encode(text)) }
}

export type PinCall = (route: string, body?: unknown) => Promise<{ status: number; body: any }>

/// What became of keeping a signed statement at the relay.
export type PinsSaved = 'saved' | 'full' | 'unreachable' | 'refused'

/// Keep `prepared`, signed as `signed`, at the relay. Statements this one
/// covers are replaced: every one under the same passkey whose pins are all in
/// this one and no newer there, and any under it that doesn't verify. Others
/// (a runner another browser re-enrolled since) stay.
export async function savePins(call: PinCall, device: Device, rpId: string, prepared: Prepared, signed: Signed): Promise<PinsSaved> {
  const passkey = device.passkey
  if (!passkey) return 'refused'
  const credential = b64url(passkey.id)
  const listed = await listPins(call)
  const replaces: string[] = []
  for (const record of listed ?? []) {
    if (record.credential !== credential) continue
    const kept = await checkRecord(record, { account: device.account, credential, spki: passkey.spki, rpId })
    if (!kept || covers(prepared.statement, kept)) replaces.push(record.id)
  }
  const answer = await call('web/pins/save', {
    credential,
    statement: prepared.text,
    authenticatorData: b64url(new Uint8Array(signed.authenticatorData)),
    clientDataJSON: b64url(new Uint8Array(signed.clientDataJSON)),
    signature: b64url(new Uint8Array(signed.signature)),
    replaces,
  }).catch(() => null)
  if (answer?.status === 200) return 'saved'
  if (!answer || answer.status === 429 || answer.status >= 500) return 'unreachable'
  if (answer.status === 409 && answer.body?.error === 'full') return 'full'
  return 'refused'
}

/// Whether `newer` holds every pin of `older`, each at least as new or retired
/// since, and every key `older` retires.
function covers(newer: PinStatement, older: PinStatement): boolean {
  return (
    Object.entries(older.retired ?? {}).every(([key, at]) => (newer.retired?.[key] ?? -1) >= at) &&
    older.runners.every(old => refused(newer.retired, old.host_key, old.at) || newer.runners.some(pin => pin.id === old.id && pin.host_key === old.host_key && pin.at >= old.at))
  )
}

/// The account's statements as the relay lists them, or null when it can't say.
export async function listPins(call: PinCall): Promise<PinRecord[] | null> {
  const answer = await call('web/pins').catch(() => null)
  const pins = answer?.status === 200 ? answer.body?.pins : null
  if (!Array.isArray(pins)) return null
  const text = (v: unknown) => typeof v === 'string'
  return pins.filter(
    p => p && text(p.id) && text(p.credential) && text(p.statement) && text(p.authenticatorData) && text(p.clientDataJSON) && text(p.signature),
  )
}

// MARK: Checking

export interface Expect {
  account: string
  /// base64url.
  credential: string
  spki: Uint8Array
  rpId: string
  /// The newest pins this browser has held: older ones are left out.
  floor?: PinFloor
  /// Keys already known retired: left out, as those the statements retire are.
  retired?: Retired
  /// Where the passkey may have signed: `passkeyOrigins(rpId)` when not said.
  origins?: string[]
}

/// The statement `record` holds, only if the passkey `expect.spki` signed it,
/// for this RP ID and origin, this account and this credential. Null for
/// anything else: forged, swapped, another account's, another build's.
export async function checkRecord(record: PinRecord, expect: Expect): Promise<PinStatement | null> {
  let statement: PinStatement
  try {
    statement = JSON.parse(record.statement)
  } catch {
    return null
  }
  if (!isStatement(statement)) return null
  if (statement.rp !== expect.rpId || statement.account !== expect.account || statement.credential !== expect.credential || statement.spki !== b64url(expect.spki)) return null
  if (record.credential !== expect.credential) return null
  let signed: Assertion
  try {
    signed = { authenticatorData: fromB64url(record.authenticatorData), clientDataJSON: fromB64url(record.clientDataJSON), signature: fromB64url(record.signature) }
  } catch {
    return null
  }
  const challenge = await sha256(new TextEncoder().encode(record.statement))
  return (await verifyAssertion(expect.spki, expect.rpId, challenge, signed, expect.origins)) ? statement : null
}

function isStatement(s: PinStatement): boolean {
  const text = (v: unknown) => typeof v === 'string'
  const time = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
  return (
    s?.v === PIN_VERSION &&
    text(s.rp) &&
    text(s.account) &&
    text(s.credential) &&
    text(s.spki) &&
    time(s.issued) &&
    (s.retired === undefined || isRetired(s.retired)) &&
    Array.isArray(s.runners) &&
    s.runners.every(r => r && text(r.id) && r.id !== '' && text(r.label) && text(r.user) && text(r.host_key) && r.host_key !== '' && time(r.at))
  )
}

/// Of `records`, the public key under `credential` that also verifies a fresh
/// assertion, made over `challenge` (this page's, random) by the passkey that
/// browser just touched. The relay names the keys; only the passkey's own can
/// verify a signature over a challenge the relay never saw.
export async function provenKey(records: PinRecord[], credential: string, rpId: string, challenge: Uint8Array, fresh: Assertion, origins?: string[]): Promise<Uint8Array | null> {
  const tried = new Set<string>()
  for (const record of records) {
    if (record.credential !== credential) continue
    let spki: string
    try {
      spki = (JSON.parse(record.statement) as PinStatement).spki
    } catch {
      continue
    }
    if (typeof spki !== 'string' || tried.has(spki)) continue
    tried.add(spki)
    let key: Uint8Array
    try {
      key = fromB64url(spki)
    } catch {
      continue
    }
    if (await verifyAssertion(key, rpId, challenge, fresh, origins)) return key
  }
  return null
}

/// Every pin the statements under `expect.credential` vouch for, the newest per
/// runner (by `at`, then `issued`), as runners this browser can dial. The
/// token isn't read to dial any more (ov-1536), so it is empty. A key any of
/// them retires, or `expect` does, vouches for nothing.
export async function vouchedRunners(records: PinRecord[], expect: Expect): Promise<{ runners: Granted[]; pinnedAt: Record<string, number>; retired?: Retired } | null> {
  const statements: PinStatement[] = []
  for (const record of records) {
    if (record.credential !== expect.credential) continue
    const statement = await checkRecord(record, expect)
    if (statement) statements.push(statement)
  }
  if (!statements.length) return null
  const retired = together(expect.retired, ...statements.map(s => s.retired))
  const newest = new Map<string, { pin: Pin; issued: number }>()
  for (const statement of statements) {
    for (const pin of statement.runners) {
      if (refused(retired, pin.host_key, pin.at)) continue
      const held = newest.get(pin.id)
      if (!held || pin.at > held.pin.at || (pin.at === held.pin.at && statement.issued > held.issued)) newest.set(pin.id, { pin, issued: statement.issued })
    }
  }
  const runners: Granted[] = []
  const pinnedAt: Record<string, number> = Object.create(null)
  for (const { pin } of newest.values()) {
    if (!admits(expect.floor, pin.id, pin.host_key, pin.at)) continue
    runners.push({ id: pin.id, label: pin.label, user: pin.user, host_key: pin.host_key, token: '', why: '' })
    pinnedAt[pinKey(pin.id, pin.host_key)] = pin.at
  }
  return { runners, pinnedAt, ...(retired && { retired }) }
}

// MARK: The assertion

export interface Assertion {
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
  /// ES256's DER `Ecdsa-Sig-Value`.
  signature: Uint8Array
}

/// Whether `signed` is the passkey `spki`'s assertion over exactly `challenge`,
/// for `rpId` with a touch, in a top-level page of `https://` + `rpId` or an
/// Android build that host lists (passkey-origins.ts): the checks crates/web
/// `passkey.rs` makes of a login's, and the signature.
export async function verifyAssertion(spki: Uint8Array, rpId: string, challenge: Uint8Array, signed: Assertion, origins: string[] = passkeyOrigins(rpId)): Promise<boolean> {
  const auth = signed.authenticatorData
  if (auth.length < 37) return false
  if (!same(auth.subarray(0, 32), await sha256(new TextEncoder().encode(rpId)))) return false
  // Flags: bit 0 is user present.
  if ((auth[32] & 0x01) === 0) return false
  let client: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown; topOrigin?: unknown }
  try {
    client = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(signed.clientDataJSON))
  } catch {
    return false
  }
  if (client?.type !== 'webauthn.get' || client.challenge !== b64url(challenge) || typeof client.origin !== 'string' || !origins.includes(client.origin)) return false
  if (client.crossOrigin === true || client.topOrigin !== undefined) return false
  const raw = rawSignature(signed.signature)
  if (!raw) return false
  let key: CryptoKey
  try {
    key = await crypto.subtle.importKey('spki', spki as Uint8Array<ArrayBuffer>, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  } catch {
    return false
  }
  const message = new Uint8Array(auth.length + 32)
  message.set(auth)
  message.set(await sha256(signed.clientDataJSON), auth.length)
  return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw as Uint8Array<ArrayBuffer>, message)
}

/// r ‖ s, 32 bytes each, out of a DER `SEQUENCE { INTEGER r, INTEGER s }`:
/// short-form lengths only, minimal integers, nothing after. Null otherwise.
export function rawSignature(der: Uint8Array): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30 || der[1] !== der.length - 2) return null
  const out = new Uint8Array(64)
  let at = 2
  for (const half of [0, 32]) {
    if (der[at] !== 0x02) return null
    const n = der[at + 1]
    if (n < 1 || n > 33 || at + 2 + n > der.length) return null
    let value = der.subarray(at + 2, at + 2 + n)
    // A leading zero only in front of a byte with its top bit set.
    if (value[0] & 0x80) return null
    if (value.length > 1 && value[0] === 0 && !(value[1] & 0x80)) return null
    if (value[0] === 0 && value.length > 1) value = value.subarray(1)
    if (value.length > 32) return null
    out.set(value, half + 32 - value.length)
    at += 2 + n
  }
  return at === der.length ? out : null
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}
