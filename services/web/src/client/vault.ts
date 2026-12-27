/// This browser's grants survive storage eviction (ov-779, plan-763 slice 16).
///
/// Everything this browser keeps about itself lives in its site storage
/// (device.ts), which Safari wipes after seven days without a visit and anyone
/// can clear. Without this module that wipe costs a new passkey and a new
/// enrollment from the phone.
///
/// With it, the passkey gives the keys back. Every assertion asks the passkey
/// for its WebAuthn PRF output (`PRF_SALT`), which is the same for the same
/// passkey in any browser it syncs to, and never leaves this page. HKDF with
/// the label `farcooler-vault-v1` turns it into an AES-256-GCM key,
/// non-extractable, for a sealed copy of the device kept at the relay
/// (services/relay `src/web-vault.ts`): the passkey's public key, whether it
/// is registered, and the runners with their host keys. A copy sealed by an
/// earlier build may also hold a `node` member; it is read past and never
/// written again.
///
/// After a wipe, `restore` asks the passkey once, opens the copy, and the
/// browser is what it was: no new passkey, no code to scan. The relay holds
/// only ciphertext bound to the account and the credential id, so it can't
/// read a runner or forge a host key; it could withhold a copy, which costs an
/// enrollment, or hand back an older one.
///
/// A browser or authenticator without PRF gets no copy, and its storage is
/// marked persistent instead (app.ts). It still gets its runners and pins
/// back after a wipe, or on another browser with the same synced passkey,
/// from the statements its passkey signed (pins.ts, ov-1597): `restore`
/// takes either.
///
/// Both name the host keys runners were moved off (retired.ts, ov-2156), so an
/// older one beside them brings none of those back.

import type { Asked, Device, Granted } from './device'
import { admits, type PinFloor, type PinRecord, pinKey, provenKey, vouchedRunners } from './pins'
import { isRetired, latest, refused, type Retired, together } from './retired'

/// What the passkey's PRF is asked to evaluate. The browser hashes it with its
/// own WebAuthn prefix before the authenticator sees it.
export const PRF_SALT = new TextEncoder().encode('farcooler-web prf v1')

/// The `extensions` member of every `navigator.credentials.get` here.
export function prfExtension(): AuthenticationExtensionsClientInputs {
  return { prf: { eval: { first: PRF_SALT } } } as AuthenticationExtensionsClientInputs
}

/// A passkey's PRF output, and whether the authenticator verified the person
/// for it. An authenticator's PRF can differ with and without verification
/// (CTAP2 hmac-secret keeps two secrets), so an output is only used alongside
/// the flag it came with.
export interface Prf {
  output: Uint8Array
  uv: boolean
}

/// The PRF result of an assertion, or null when the browser or authenticator
/// gave none.
export function prfOf(credential: PublicKeyCredential): Prf | null {
  const results = (credential.getClientExtensionResults?.() as { prf?: { results?: { first?: BufferSource } } } | undefined)?.prf?.results
  const first = results?.first
  if (!first) return null
  const output = new Uint8Array(ArrayBuffer.isView(first) ? first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength) : first)
  if (output.length !== 32) return null
  const data = new Uint8Array((credential.response as AuthenticatorAssertionResponse).authenticatorData)
  // authenticatorData: 32 bytes of RP ID hash, then the flags byte; bit 2 is UV.
  return { output, uv: (data[32] & 0x04) !== 0 }
}

export interface Keys {
  /// The copy's key. It can't be exported.
  vaultKey: CryptoKey
}

export async function deriveKeys(prf: Uint8Array): Promise<Keys> {
  const base = await crypto.subtle.importKey('raw', prf as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveKey'])
  const params: HkdfParams = { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('farcooler-vault-v1') }
  const vaultKey = await crypto.subtle.deriveKey(params, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  return { vaultKey }
}

// MARK: The copy

/// What the sealed copy holds: enough to make the device again with the
/// passkey's help.
export interface Copy {
  v: 1
  /// The passkey's P-256 SPKI, which an assertion doesn't give.
  spki: string
  registered: boolean
  runners: Granted[]
  /// Host keys runners were moved off (retired.ts).
  retired?: Retired
  /// When each runner holding one of those again took it back, by `pinKey`.
  pinnedAt?: Record<string, number>
}

export function copyOf(device: Device): Copy {
  const runners = device.runners ?? []
  const back = runners.flatMap(r => {
    const key = pinKey(r.id, r.host_key)
    return device.retired && Object.hasOwn(device.retired, r.host_key) && device.pinnedAt?.[key] ? [[key, device.pinnedAt[key]] as const] : []
  })
  return {
    v: 1,
    spki: b64url(device.passkey?.spki ?? new Uint8Array()),
    registered: !!device.registered,
    runners,
    ...(device.retired && { retired: device.retired }),
    ...(back.length && { pinnedAt: Object.fromEntries(back) }),
  }
}

/// Binds a copy to its account and passkey: the relay can't hand one account's
/// copy, or one passkey's, to another.
function aad(account: string, credential: Uint8Array): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`farcooler-vault-v1\n${account}\n${b64url(credential)}`)
}

/// A fresh 12-byte nonce, then the ciphertext, as base64url.
export async function sealCopy(key: CryptoKey, account: string, credential: Uint8Array, copy: Copy): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plain = new TextEncoder().encode(JSON.stringify(copy))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(account, credential) }, key, plain))
  const out = new Uint8Array(iv.length + sealed.length)
  out.set(iv)
  out.set(sealed, iv.length)
  return b64url(out)
}

/// The copy, or null for one that doesn't open under this key, account and
/// passkey, or isn't a copy.
export async function openCopy(key: CryptoKey, account: string, credential: Uint8Array, sealed: string): Promise<Copy | null> {
  try {
    const bytes = fromB64url(sealed)
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: aad(account, credential) }, key, bytes.slice(12))
    const copy = JSON.parse(new TextDecoder().decode(plain)) as Copy & { node?: unknown }
    if (!isCopy(copy)) return null
    // An earlier build's copy may hold a `node` member nothing reads now.
    delete copy.node
    return copy
  } catch {
    return null
  }
}

function isCopy(copy: Copy): boolean {
  const text = (v: unknown) => typeof v === 'string'
  return (
    copy?.v === 1 &&
    text(copy.spki) &&
    typeof copy.registered === 'boolean' &&
    (copy.retired === undefined || isRetired(copy.retired)) &&
    (copy.pinnedAt === undefined || isRetired(copy.pinnedAt)) &&
    Array.isArray(copy.runners) &&
    copy.runners.every(r => r && text(r.id) && text(r.label) && text(r.user) && text(r.host_key) && text(r.token) && text(r.why))
  )
}

/// A digest of what the copy would hold, so an unchanged device isn't sealed
/// and sent again after every connection.
async function digest(device: Device): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(copyOf(device)))
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}

export async function needsSaving(device: Device): Promise<boolean> {
  return !!device.passkey && device.vaulted !== (await digest(device))
}

/// What became of one save: kept, or why not, in a word app.ts has a
/// sentence for (copy.ts `saveFailure`).
///
///   full         the account holds as many copies as the relay keeps, and
///                this passkey's isn't one of them
///   too_large    more runners than a copy holds
///   unreachable  the relay didn't answer, or asked for a pause
///   refused      anything else the relay turned down
export type Saved = 'saved' | 'full' | 'too_large' | 'unreachable' | 'refused'

/// Seal `device` and keep it at the relay, through `call` (`/api/relay`).
/// On 'saved', `device.vaulted` says what was kept and `device.vaultSealed`
/// which sealed string, and the caller saves the device. Anything else leaves
/// both alone, so the next chance tries again.
export async function saveCopy(call: VaultCall, key: CryptoKey, device: Device, uv: boolean, copy = copyOf(device), expected?: string | null): Promise<Saved | 'changed'> {
  const passkey = device.passkey
  if (!passkey) return 'refused'
  const kept = await digest(device)
  const sealed = await sealCopy(key, device.account, passkey.id, copy)
  const answer = await call('web/vault/save', { credential: b64url(passkey.id), uv, sealed, expected }).catch(() => null)
  if (answer?.status !== 200) {
    if (!answer || answer.status === 429 || answer.status >= 500) return 'unreachable'
    if (answer.status === 409 && answer.body?.error === 'changed') return 'changed'
    if (answer.status === 409 && answer.body?.error === 'full') return 'full'
    if (answer.status === 413) return 'too_large'
    return 'refused'
  }
  device.vaulted = kept
  device.vaultRunnerHashes = await runnerHashes(device.runners ?? [])
  device.vaultSealed = await sealedHash(sealed)
  return 'saved'
}

/// Read before writing, merge only authenticated runners, and retry a raced
/// write. Edited local entries replace shared grants; stale entries do not.
/// A touch with unchanged local data only writes to repair a missing,
/// unreadable, or incomplete copy.
export async function syncCopy(call: VaultCall, key: CryptoKey, device: Device, uv: boolean): Promise<Saved> {
  if (!device.passkey) return 'refused'
  for (let attempt = 0; attempt < 3; attempt++) {
    // Enrollment may change the live device while the relay is answering.
    // Only this snapshot may be marked saved when that write completes.
    const snapshot: Device = structuredClone(device)
    const read = await call('web/vault', {}).catch(() => null)
    if (read?.status !== 200 || !Array.isArray(read.body?.vaults)) return 'unreachable'
    const ours = (read.body.vaults as Vault[]).find(v => v.credential === b64url(snapshot.passkey!.id))
    const copy = ours && await openCopy(key, snapshot.account, snapshot.passkey!.id, ours.sealed)
    const changed = await needsSaving(snapshot)
    // A copy with another public key cannot describe this device.
    if (copy && copy.spki !== copyOf(snapshot).spki) return 'refused'
    const merged = copyOf(snapshot)
    const retired = together(snapshot.retired, copy?.retired)
    const times: Record<string, number> = Object.fromEntries(latest(copy?.pinnedAt, snapshot.pinnedAt))
    const gone = (r: Granted) => refused(retired, r.host_key, times[pinKey(r.id, r.host_key)] ?? 0)
    const hashes = await runnerHashes(merged.runners)
    let missingRunner = false
    if (copy) {
      const local = new Map(merged.runners.map(r => [r.id, r]))
      merged.runners = []
      for (const remote of copy.runners) {
        const here = local.get(remote.id)
        if (!here) merged.runners.push(remote)
        else {
          const differs = (await runnerHashes([remote]))[remote.id] !== hashes[here.id]
          // Without a baseline, differing grants cannot be ordered safely.
          // Refuse the save rather than roll back another browser's host pin.
          // A retired key loses to the other side, whichever changed.
          const retiredSide = gone(here) || gone(remote)
          if (changed && differs && !retiredSide && !snapshot.vaultRunnerHashes?.[here.id]) return 'refused'
          const locallyChanged = changed && snapshot.vaultRunnerHashes?.[here.id] !== hashes[here.id]
          merged.runners.push(retiredSide ? (gone(here) ? remote : here) : locallyChanged ? here : remote)
          local.delete(remote.id)
        }
      }
      missingRunner = local.size > 0
      merged.runners.push(...local.values())
      merged.registered ||= copy.registered
    }
    if (retired) merged.retired = retired
    merged.runners = merged.runners.filter(r => !gone(r))
    const back = Object.entries(times).filter(([key]) => merged.runners.some(r => key === pinKey(r.id, r.host_key) && retired && Object.hasOwn(retired, r.host_key)))
    if (back.length) merged.pinnedAt = Object.fromEntries(back)
    const remember = async () => {
      // Learn missing runners, but never replace an existing local host pin
      // merely because another browser changed the shared copy, unless that
      // pin's key is retired.
      const original = (snapshot.runners ?? []).filter(r => !gone(r))
      const imported = merged.runners.filter(r => !original.some(local => local.id === r.id))
      snapshot.runners = [...original, ...imported]
      snapshot.registered = merged.registered
      // The live device may have taken a key back while the relay answered.
      const known = latest(times, device.pinnedAt)
      const here = (device.runners ?? []).filter(r => !refused(retired, r.host_key, known.get(pinKey(r.id, r.host_key)) ?? 0))
      device.runners = [...here, ...imported.filter(r => !here.some(local => local.id === r.id))]
      if (retired) {
        snapshot.retired = retired
        device.retired = together(device.retired, retired)
        snapshot.pinnedAt = Object.fromEntries(latest(snapshot.pinnedAt, merged.pinnedAt))
        device.pinnedAt = Object.fromEntries(latest(device.pinnedAt, merged.pinnedAt))
      }
      device.registered ||= merged.registered
      device.vaulted = await digest(snapshot)
      device.vaultRunnerHashes = await runnerHashes(snapshot.runners)
      device.vaultSealed = snapshot.vaultSealed
    }
    if (copy && !changed && !missingRunner) {
      await remember()
      return 'saved'
    }
    const saved = await saveCopy(call, key, snapshot, uv, merged, ours?.sealed ?? null)
    if (saved === 'saved') await remember()
    if (saved !== 'changed') return saved
  }
  return 'unreachable'
}

async function runnerHashes(runners: Granted[]): Promise<Record<string, string>> {
  const hashes: Record<string, string> = Object.create(null)
  for (const r of runners) {
    const canonical = JSON.stringify([r.id, r.label, r.user, r.host_key, r.token, r.why, r.cause ?? null])
    hashes[r.id] = await sealedHash(canonical)
  }
  return hashes
}

export type VaultCall = (route: string, body: unknown) => Promise<{ status: number; body: any }>

async function sealedHash(sealed: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sealed))))
}

// MARK: One assertion's PRF output

/// What one assertion's PRF output may change on `device`.
///
///   - Nothing, without PRF, or with the other verification flag than the
///     one this device's output came with: an authenticator may give another
///     output with it, and another output is another vault key.
///   - The sealed copy's key, otherwise.
export type PrfUse = { use: boolean }

export function prfUse(device: Device, prf: Prf | null): PrfUse {
  return { use: !!prf && (device.prfUv === undefined || device.prfUv === prf.uv) }
}

// MARK: Restoring

/// One copy as the relay lists it.
export interface Vault {
  credential: string
  uv: boolean
  sealed: string
}

export interface RestoreDeps {
  /// One passkey touch: `navigator.credentials.get` naming `ids`, asking for
  /// PRF, with verification required when `uv`, over a random challenge of
  /// this page's, or a login's data (restore-login.ts). Throws `declined` or
  /// `failed`.
  ask: (ids: Uint8Array[], uv: boolean) => Promise<Asked>
  /// Where the passkey may sign, when it isn't pins.ts's own list.
  origins?: string[]
}

export type Restored =
  | { ok: true; device: Device; vaultKey: CryptoKey | null }
  | { ok: false; word: 'declined' | 'failed' | 'no_prf' | 'other_account' | 'not_found' | 'unopened' | 'unverified' }

/// Make this browser's device for `account` again, with one touch of the
/// passkey, from what the relay keeps for it: one of `vaults` (the sealed
/// copy, which needs the passkey's PRF output), or else its pin statements in
/// `pins` (pins.ts, ov-1597), which need only its signature. `handle` is the
/// account's passkey user handle (device.ts `userHandle`), and `rpId` this
/// build's.
///
/// A copy that opens is the device, with any runner the statements vouch for
/// that it lacks. Without one, the statements are the runners, each pin
/// checked against the passkey's own key.
export async function restore(deps: RestoreDeps, account: string, handle: Uint8Array, vaults: Vault[], pins: PinRecord[], rpId: string, floor?: PinFloor, known?: Retired): Promise<Restored> {
  // Verification is asked for only when every copy was sealed with it: a copy
  // sealed without it needs the output the authenticator gives without it.
  const uv = vaults.length > 0 && vaults.every(v => v.uv)
  const ids = new Map<string, Uint8Array>()
  for (const credential of [...vaults.map(v => v.credential), ...pins.map(p => p.credential)]) {
    try {
      ids.set(credential, fromB64url(credential))
    } catch {
      // Not an id the page can name.
    }
  }
  let answer: Asked
  try {
    answer = await deps.ask([...ids.values()], uv)
  } catch (e) {
    return { ok: false, word: (e as Error).message === 'declined' ? 'declined' : 'failed' }
  }
  if (answer.userHandle && b64url(answer.userHandle) !== b64url(handle)) return { ok: false, word: 'other_account' }
  const credential = b64url(answer.id)
  const vault = vaults.find(v => v.credential === credential)
  const statements = pins.filter(p => p.credential === credential)
  const keys = answer.prf ? await deriveKeys(answer.prf.output) : null

  let failure: 'no_prf' | 'unopened' | null = null
  if (vault) {
    const copy = keys && (await openCopy(keys.vaultKey, account, answer.id, vault.sealed))
    if (copy) {
      const device: Device = {
        account,
        passkey: { id: answer.id, spki: fromB64url(copy.spki) },
        prfUv: answer.prf!.uv,
        registered: copy.registered,
        runners: copy.runners,
      }
      device.vaulted = await digest(device)
      device.vaultRunnerHashes = await runnerHashes(device.runners ?? [])
      device.vaultSealed = await sealedHash(vault.sealed)
      // The copy is authenticated by its key, so its public key is the
      // passkey's. A runner the copy lacks, vouched for since (a browser
      // without PRF enrolled it), is added; a pin the copy holds is kept.
      const expect = { account, credential, spki: device.passkey!.spki, rpId, retired: together(known, copy.retired) }
      const vouched = await vouchedRunners(statements, { ...expect, floor })
      const times = await vouchedRunners(statements, expect)
      const retired = together(known, copy.retired, times?.retired)
      const at = (r: Granted) => times?.pinnedAt[pinKey(r.id, r.host_key)] ?? copy.pinnedAt?.[pinKey(r.id, r.host_key)] ?? 0
      // A key a later statement, or the copy, retires is left out of an older
      // copy (ov-2156), and it stays out after Sign Out, which clears the floor.
      if (retired) {
        device.retired = retired
        device.runners = device.runners!.filter(r => !refused(retired, r.host_key, at(r)))
        for (const r of device.runners) {
          if (Object.hasOwn(retired, r.host_key)) device.pinnedAt = { ...device.pinnedAt, [pinKey(r.id, r.host_key)]: at(r) }
        }
      }
      // An older copy than this browser has seen (ov-1952): a pin the floor
      // has moved past is left out, unless a statement vouches that key as
      // newer. The runner then costs an enrollment, not a rotated key's trust.
      if (floor) device.runners = device.runners!.filter(r => admits(floor, r.id, r.host_key, at(r)))
      for (const runner of vouched?.runners ?? []) {
        if (device.runners!.some(r => r.id === runner.id)) continue
        device.runners!.push(runner)
        const key = pinKey(runner.id, runner.host_key)
        device.pinnedAt = { ...device.pinnedAt, [key]: vouched!.pinnedAt[key] }
      }
      return { ok: true, device, vaultKey: keys.vaultKey }
    }
    failure = keys ? 'unopened' : 'no_prf'
  }

  if (!statements.length) return { ok: false, word: failure ?? 'not_found' }
  // The relay names the public key; the touch just made proves which is the
  // passkey's.
  const spki = await provenKey(statements, credential, rpId, answer.challenge, answer.assertion, deps.origins)
  const vouched = spki && (await vouchedRunners(statements, { account, credential, spki, rpId, floor, retired: known, origins: deps.origins }))
  if (!spki || !vouched) return { ok: false, word: failure ?? 'unverified' }
  const device: Device = {
    account,
    passkey: { id: answer.id, spki },
    runners: vouched.runners,
    pinnedAt: vouched.pinnedAt,
    ...(vouched.retired && { retired: vouched.retired }),
  }
  if (keys) device.prfUv = answer.prf!.uv
  // A copy this passkey couldn't open may be another browser's, sealed under
  // another PRF output: this browser leaves it be rather than overwrite it.
  return { ok: true, device, vaultKey: keys && !vault ? keys.vaultKey : null }
}

// MARK: Bytes

export function b64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/// Throws on anything but base64url.
export function fromB64url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('not base64url')
  const padded = text.replaceAll('-', '+').replaceAll('_', '/')
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
  return Uint8Array.from(binary, c => c.charCodeAt(0))
}
