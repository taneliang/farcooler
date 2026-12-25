// The device module as fc-device answers on a phone with Play services, for
// the sign-in tests (ov-1965): signin.test.mjs walks the app's code over it
// against the stand-in, and signin-fixture.test.mjs records what the app's
// code makes over it for the runner's own Rust to check.

import { createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

import { androidOrigin, sha256 } from '../local/server.mjs'

/// The made-up certificate this build is signed with.
export const CERT = Array.from({ length: 32 }, (_, i) => (i * 7 + 3).toString(16).toUpperCase().padStart(2, '0').slice(-2)).join(':')
/// CBOR's head, definite lengths: enough for an attestation object.
const cborHead = (kind, n) => Buffer.from(n < 24 ? [(kind << 5) | n] : n < 256 ? [(kind << 5) | 24, n] : [(kind << 5) | 25, n >> 8, n & 255])
const cborBytes = b => Buffer.concat([cborHead(2, b.length), b])
const cborText = t => Buffer.concat([cborHead(3, t.length), Buffer.from(t)])
export const b64url = buf => Buffer.from(buf).toString('base64url')

/// The device module, as fc-device answers on a phone with Play services:
/// Credential Manager's JSON, Play services' client data (its origin is the
/// app's certificate, its package after it), and Keystore keys that sign DER.
/// `keystore.locked`: the screen is locked, when the key still answers its public
/// half and signs nothing. `keystore.software`: there is no secure hardware, and
/// this is no test build.
export function phone({ cert = CERT, verifies = true, refuse } = {}) {
  const keystore = { locked: false, software: false }
  const passkeys = new Map()
  const keys = new Map()
  const asked = []
  const clientData = (type, challenge) => b64url(JSON.stringify({ type, challenge, origin: androidOrigin(cert), androidPackageName: 'dev.farcooler.spike' }))
  return {
    asked,
    keys,
    keystore,
    async passkeyCreate(json) {
      asked.push(['create', JSON.parse(json)])
      if (refuse) throw new Error(refuse)
      const o = JSON.parse(json)
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      const id = b64url(randomBytes(16))
      passkeys.set(id, { privateKey, rpId: o.rp.id, user: o.user.id })
      return JSON.stringify({
        id, rawId: id, type: 'public-key', authenticatorAttachment: 'platform',
        response: { clientDataJSON: clientData('webauthn.create', o.challenge), publicKey: b64url(publicKey.export({ format: 'der', type: 'spki' })), publicKeyAlgorithm: -7, transports: ['internal', 'hybrid'] },
      })
    },
    async passkeyGet(json) {
      const o = JSON.parse(json)
      asked.push(['get', o])
      const id = o.allowCredentials[0]?.id
      const passkey = passkeys.get(id)
      if (!passkey || passkey.rpId !== o.rpId) throw new Error('NoCredentialException: no credentials available')
      const flags = 0x01 | (verifies && o.userVerification !== 'discouraged' ? 0x04 : 0)
      const auth = Buffer.concat([sha256(Buffer.from(o.rpId)), Buffer.from([flags]), Buffer.alloc(4)])
      const clientDataJSON = clientData('webauthn.get', o.challenge)
      const signature = sign('sha256', Buffer.concat([auth, sha256(Buffer.from(clientDataJSON, 'base64url'))]), passkey.privateKey)
      return JSON.stringify({ id, rawId: id, type: 'public-key', response: { clientDataJSON, authenticatorData: b64url(auth), signature: b64url(signature), userHandle: passkey.user } })
    },
    sessionKey(alias) {
      if (keystore.software) {
        keys.delete(alias)
        throw Object.assign(new Error("Call to function 'FcDevice.sessionKey' has been rejected.\n→ Caused by: no secure hardware"), { code: 'ERR_NO_SECURE_KEY' })
      }
      if (!keys.has(alias)) keys.set(alias, generateKeyPairSync('ec', { namedCurve: 'P-256' }))
      return { publicKey: keys.get(alias).publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), securityLevel: 'strongbox', hardware: true, chain: 4, made: true }
    },
    signBytes(alias, data) {
      const key = keys.get(alias)
      if (!key) throw new Error(`No session key named ${alias}`)
      if (keystore.locked) throw new Error('InvalidKeyException: Device locked')
      return sign('sha256', Buffer.from(data, 'base64'), key.privateKey).toString('base64')
    },
    forgetSessionKey: alias => keys.delete(alias),
    /// What it was asked to prove, and what stops it (ov-2167). The proof itself is the platforms', and unread by the app.
    proving: { asked: [], refuse: null },
    async provePhoneKey(alias, account) {
      this.proving.asked.push([alias, account])
      if (!keys.has(alias)) throw new Error(`No session key named ${alias}`)
      if (this.proving.refuse) throw new Error(this.proving.refuse)
      return JSON.stringify({ platform: 'android', proof: [Buffer.from(alias).toString('base64')] })
    },
  }
}

/// An attestation object as iOS answers one when none is asked (`fmt: none`):
/// the new passkey's id and its COSE key inside the authenticator data.
export function attestationObject({ rpId, id, publicKey, flags = 0x5d, coseAlg = Buffer.from([0x26]) }) {
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const cose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03]), coseAlg, Buffer.from([0x20, 0x01, 0x21]), cborBytes(spki.subarray(27, 59)), Buffer.from([0x22]), cborBytes(spki.subarray(59))])
  const authData = Buffer.concat([sha256(Buffer.from(rpId)), Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), Buffer.from([id.length >> 8, id.length & 255]), id, cose])
  return Buffer.concat([Buffer.from([0xa3]), cborText('fmt'), cborText('none'), cborText('attStmt'), Buffer.from([0xa0]), cborText('authData'), cborBytes(authData)])
}

/// The device module, as Passkeys.swift answers on an iPhone: no `publicKey`,
/// the attestation object instead; client data with the app host's own origin;
/// a passkey kept in iCloud (backup flags 0x18), the person always verified;
/// and a Secure Enclave key. `refuse` is what every passkey call throws.
export function iphone({ refuse } = {}) {
  const inner = phone()
  const passkeys = new Map()
  const clientData = (type, challenge, rpId) => b64url(`{"type":"${type}","challenge":"${challenge}","origin":"https://${rpId}"}`)
  /// The notice keys (NoticeKeys.swift): each P-256, by the session key's fingerprint.
  const notices = new Map()
  return {
    ...inner,
    notices,
    makeNoticeKey(fingerprint, runner) {
      notices.set(fingerprint, { privateKey: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, runner })
      return this.pointOf(fingerprint)
    },
    /// The key's public point, uncompressed: the last 65 bytes of its SPKI.
    pointOf: fingerprint => b64url(createPublicKey(notices.get(fingerprint).privateKey).export({ format: 'der', type: 'spki' }).subarray(-65)),
    forgetNoticeKey: fingerprint => void notices.delete(fingerprint),
    forgetNoticeKeys: () => notices.clear(),
    async passkeyCreate(json) {
      if (refuse) throw new Error(refuse)
      const o = JSON.parse(json)
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      const raw = randomBytes(20)
      const id = b64url(raw)
      passkeys.set(id, { privateKey, rpId: o.rp.id, user: o.user.id })
      return JSON.stringify({ id, rawId: id, type: 'public-key', authenticatorAttachment: 'platform', response: { clientDataJSON: clientData('webauthn.create', o.challenge, o.rp.id), attestationObject: b64url(attestationObject({ rpId: o.rp.id, id: raw, publicKey })) } })
    },
    async passkeyGet(json) {
      if (refuse) throw new Error(refuse)
      const o = JSON.parse(json)
      const id = o.allowCredentials[0]?.id
      const passkey = passkeys.get(id)
      if (!passkey || passkey.rpId !== o.rpId) throw new Error('ASAuthorizationError 1001: ')
      const auth = Buffer.concat([sha256(Buffer.from(o.rpId)), Buffer.from([0x1d]), Buffer.alloc(4)])
      const clientDataJSON = clientData('webauthn.get', o.challenge, o.rpId)
      const signature = sign('sha256', Buffer.concat([auth, sha256(Buffer.from(clientDataJSON, 'base64url'))]), passkey.privateKey)
      return JSON.stringify({ id, rawId: id, type: 'public-key', authenticatorAttachment: 'platform', response: { clientDataJSON, authenticatorData: b64url(auth), signature: b64url(signature), userHandle: passkey.user } })
    },
    sessionKey: alias => ({ publicKey: inner.sessionKey(alias).publicKey, securityLevel: 'secure-enclave', hardware: true, made: true }),
  }
}
