/// Device sign-in's wire shapes (ov-1965, ov-1945's plan item 6): what
/// Credential Manager and iOS take and answer, as the bytes fc-web's sign-in takes
/// (crates/web `js.rs`: `assert` answers `{authenticatorData, clientDataJSON,
/// signature}`, and a session key's `sign` answers r then s), and the OpenSSH
/// lines the runner's fence writes for the passkey and the session key
/// (crates/web `passkey::public_line`, `session_key::public_line`).
///
/// The requests are the web client's own (services/web/src/client/device.ts):
/// ES256 alone, a discoverable credential, no attestation. Credential Manager
/// takes them as the WebAuthn JSON forms, every byte string base64url.
///
/// No React Native imports: the Node tests load this file as it is.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function encode(bytes: Uint8Array, url: boolean): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    const left = bytes.length - i
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!
    out += left > 1 ? ALPHABET[(n >> 6) & 63]! : url ? '' : '='
    out += left > 2 ? ALPHABET[n & 63]! : url ? '' : '='
  }
  return url ? out.replaceAll('+', '-').replaceAll('/', '_') : out
}

/// Base64url without padding, as WebAuthn's JSON writes bytes.
export const toB64url = (bytes: Uint8Array): string => encode(bytes, true)
/// Standard base64, padded, as an OpenSSH line and the device module write bytes.
export const toB64 = (bytes: Uint8Array): string => encode(bytes, false)

/// Either base64 alphabet, padded or not. Throws on anything else.
export function fromB64(text: string): Uint8Array {
  const clean = text.replaceAll('-', '+').replaceAll('_', '/').replace(/=+$/, '')
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) throw new Error('not base64')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let at = 0
  for (let i = 0; i < clean.length; i += 4) {
    const n = [0, 1, 2, 3].reduce((n, k) => (n << 6) | (i + k < clean.length ? ALPHABET.indexOf(clean[i + k]!) : 0), 0)
    out[at++] = n >> 16
    if (i + 2 < clean.length) out[at++] = (n >> 8) & 255
    if (i + 3 < clean.length) out[at++] = n & 255
  }
  return out
}

/// What `CreatePublicKeyCredentialRequest` takes to make the passkey: the web
/// client's options (device.ts `makePasskey`), PRF left out. Credential
/// Manager makes only discoverable credentials, which the runner wants.
export function createRequest(o: { rpId: string; userId: Uint8Array; name: string; challenge: Uint8Array; exclude?: Uint8Array[] }): string {
  return JSON.stringify({
    rp: { id: o.rpId, name: 'Far Cooler' },
    user: { id: toB64url(o.userId), name: o.name || 'Far Cooler', displayName: o.name || 'Far Cooler' },
    challenge: toB64url(o.challenge),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'discouraged' },
    attestation: 'none',
    excludeCredentials: (o.exclude ?? []).map(id => ({ type: 'public-key', id: toB64url(id) })),
    timeout: 120_000,
  })
}

/// What `GetPublicKeyCredentialOption` takes to sign `challenge`: the SSH
/// login's data, or a request's statement hash. `verify` asks the person's
/// face, fingerprint or PIN, as an enrollment's signature must carry
/// (crates/daemon `step_up::SIGNED_BY_LINE`).
export function getRequest(o: { rpId: string; challenge: Uint8Array; allow?: Uint8Array[]; verify?: boolean }): string {
  return JSON.stringify({
    challenge: toB64url(o.challenge),
    rpId: o.rpId,
    allowCredentials: (o.allow ?? []).map(id => ({ type: 'public-key', id: toB64url(id) })),
    userVerification: o.verify ? 'required' : 'discouraged',
    timeout: 120_000,
  })
}

/// The P-256 SPKI's fixed DER prefix (crates/web `passkey::P256_SPKI_PREFIX`).
const P256_SPKI_PREFIX = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00]

/// The uncompressed point out of a P-256 SPKI; throws for anything else.
export function pointOf(spki: Uint8Array): Uint8Array {
  const ok = spki.length === 91 && P256_SPKI_PREFIX.every((b, i) => spki[i] === b) && spki[26] === 0x04
  if (!ok) throw new Error('not a P-256 key')
  return spki.slice(26)
}

/// A CBOR map or array read off the front of `bytes`, and where it ended:
/// what an attestation object and a COSE key are written in (RFC 8949).
/// Definite lengths, and only the kinds those two use; throws on the rest.
export function readCbor(bytes: Uint8Array, start = 0): { value: unknown; end: number } {
  let at = start
  const take = (n: number): Uint8Array => {
    if (at + n > bytes.length) throw new Error('CBOR cut short')
    return bytes.subarray(at, (at += n))
  }
  const item = (depth: number): unknown => {
    if (depth > 4) throw new Error('CBOR too deep')
    const head = take(1)[0]!
    const kind = head >> 5
    let n = head & 31
    if (n > 26) throw new Error('CBOR length')
    if (n > 23) n = take(1 << (n - 24)).reduce((sum, b) => sum * 256 + b, 0)
    if (kind === 0) return n
    if (kind === 1) return -1 - n
    if (kind === 2) return take(n).slice()
    if (kind === 3) return String.fromCharCode(...take(n))
    if (kind === 4) {
      const list: unknown[] = []
      for (let i = 0; i < n; i++) list.push(item(depth + 1))
      return list
    }
    if (kind === 5) {
      const map = new Map<unknown, unknown>()
      for (let i = 0; i < n; i++) {
        const key = item(depth + 1)
        if (map.has(key)) throw new Error('CBOR key twice')
        map.set(key, item(depth + 1))
      }
      return map
    }
    throw new Error('CBOR kind')
  }
  const value = item(0)
  return { value, end: at }
}

/// The public key out of an attestation object, as an SPKI, ES256 or refused.
/// iOS gives a new passkey's key nowhere else (ov-2053). `id` is the
/// credential iOS said it made, which the object must name too.
export function attestedKey(attestationObject: Uint8Array, id: Uint8Array): Uint8Array {
  const { value: object, end } = readCbor(attestationObject)
  const auth = object instanceof Map ? object.get('authData') : null
  if (end !== attestationObject.length || !(auth instanceof Uint8Array)) throw new Error('no_passkey')
  // rpIdHash (32), flags (1), signCount (4), then the credential: AAGUID (16),
  // its id's length (2), its id, and its COSE key.
  const ATTESTED = 0x40
  if (auth.length < 55 || !(auth[32]! & ATTESTED)) throw new Error('no_passkey')
  const keyAt = 55 + ((auth[53]! << 8) | auth[54]!)
  const named = auth.subarray(55, keyAt)
  if (named.length !== id.length || !named.every((b, i) => b === id[i])) throw new Error('no_passkey')
  const { value: key } = readCbor(auth, keyAt)
  if (!(key instanceof Map)) throw new Error('no_passkey')
  // EC2, ES256, P-256 (RFC 9053).
  const [x, y] = [key.get(-2), key.get(-3)]
  if (key.get(1) !== 2 || key.get(3) !== -7 || key.get(-1) !== 1) throw new Error('no_passkey')
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) throw new Error('no_passkey')
  return Uint8Array.from([...P256_SPKI_PREFIX, 0x04, ...x, ...y])
}

/// The new passkey out of WebAuthn's registration JSON: its credential id and
/// its public key, ES256 or refused, as the web client refuses one.
export function madePasskey(json: string): { id: Uint8Array; spki: Uint8Array } {
  const made = JSON.parse(json)
  if (made?.response?.publicKey === undefined && made?.response?.attestationObject) {
    const id = fromB64(made.rawId ?? made.id)
    return { id, spki: attestedKey(fromB64(made.response.attestationObject), id) }
  }
  const spki = fromB64(made?.response?.publicKey ?? '')
  if (made?.response?.publicKeyAlgorithm !== -7) throw new Error('no_passkey')
  pointOf(spki)
  return { id: fromB64(made.rawId ?? made.id), spki }
}

/// What fc-web's `assert` answers, out of `authenticationResponseJson`.
export interface Assertion {
  id: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
  /// ES256's DER signature, as the browser's.
  signature: Uint8Array
  userHandle: Uint8Array | null
}

export function assertionOf(json: string): Assertion {
  const got = JSON.parse(json)
  const r = got?.response ?? {}
  if (!r.authenticatorData || !r.clientDataJSON || !r.signature) throw new Error('failed')
  return {
    id: fromB64(got.rawId ?? got.id),
    authenticatorData: fromB64(r.authenticatorData),
    clientDataJSON: fromB64(r.clientDataJSON),
    signature: fromB64(r.signature),
    userHandle: r.userHandle ? fromB64(r.userHandle) : null,
  }
}

/// The origin an assertion's client data names: `android:apk-key-hash:…`
/// from an Android app, which the runner takes only for an app the host
/// lists, and `https://<app host>` from an iPhone's.
export function originOf(clientDataJSON: Uint8Array): string {
  // Hermes may lack TextDecoder; client data is ASCII JSON.
  return String(JSON.parse(String.fromCharCode(...clientDataJSON)).origin ?? '')
}

/// A DER `Ecdsa-Sig-Value` as r then s, 32 bytes each: what WebCrypto's
/// ECDSA answers, so what fc-web's session key `sign` takes
/// (crates/web `session_key::signature_blob`). The Keystore answers DER.
export function rawSignature(der: Uint8Array): Uint8Array {
  const bad = () => new Error('not a DER ECDSA signature')
  if (der[0] !== 0x30 || der[1]! >= 0x80 || der[1] !== der.length - 2) throw bad()
  const out = new Uint8Array(64)
  let at = 2
  for (const half of [0, 32]) {
    if (der[at] !== 0x02) throw bad()
    const len = der[at + 1]!
    let value = der.slice(at + 2, at + 2 + len)
    if (len === 0 || len > 33 || value.length !== len) throw bad()
    while (value.length > 32 && value[0] === 0) value = value.slice(1)
    if (value.length > 32) throw bad()
    out.set(value, half + 32 - value.length)
    at += 2 + len
  }
  if (at !== der.length) throw bad()
  return out
}

function sshString(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + 4 + p.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    new DataView(out.buffer).setUint32(at, p.length)
    out.set(p, at + 4)
    at += 4 + p.length
  }
  return out
}

/// ASCII alone (key kinds and host names), so Hermes needs no TextEncoder.
function utf8(text: string): Uint8Array {
  if (!/^[\x20-\x7e]*$/.test(text)) throw new Error('not ASCII')
  return Uint8Array.from(text, c => c.charCodeAt(0))
}

/// The passkey's OpenSSH line, as crates/web `passkey::public_line` writes
/// it for an enrollment's Key A: an sk key whose application is the RP ID.
export function passkeyLine(spki: Uint8Array, rpId: string, comment: string): string {
  const kind = 'sk-ecdsa-sha2-nistp256@openssh.com'
  const blob = sshString([utf8(kind), utf8('nistp256'), pointOf(spki), utf8(rpId)])
  return `${kind} ${toB64(blob)}${comment ? ` ${comment}` : ''}`
}

/// The session key's OpenSSH line, as crates/web `session_key::public_line`
/// writes it from its point.
export function sessionLine(point: Uint8Array): string {
  if (point.length !== 65 || point[0] !== 0x04) throw new Error('not an uncompressed P-256 point')
  const kind = 'ecdsa-sha2-nistp256'
  return `${kind} ${toB64(sshString([utf8(kind), utf8('nistp256'), point]))}`
}
