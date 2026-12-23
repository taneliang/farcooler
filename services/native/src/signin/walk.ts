/// The device check's sign-in (ov-1965), against the local test setup's
/// stand-in runner (local/server.mjs), which holds the runner's own rules:
///
/// 1. The passkey is made for the RP ID the runner names, and its line is
///    the one the fence writes for it.
/// 2. It signs in, the person verified: from `android:apk-key-hash:…`, which
///    counts only for a certificate the runner lists, or on an iPhone from
///    the app host's own origin.
/// 3. That login enrolls the session key, as ov-1968's login proof
///    does on the runner, with no second prompt.
/// 4. The session key signs two reconnects with no prompt at all.
///
/// No React Native imports: the Node tests walk it over a fake module.

import { type DeviceModule, makePasskey, passkeyAssert, sessionKey } from './device'
import { type Assertion, fromB64, toB64, toB64url } from './webauthn'

export interface WalkDeps {
  device: DeviceModule
  alias: string
  post(path: string, body: unknown): Promise<any>
}

/// An assertion as WebAuthn's JSON, for the stand-in to check.
const wire = (a: Assertion) => ({
  id: toB64url(a.id),
  type: 'public-key',
  response: { authenticatorData: toB64url(a.authenticatorData), clientDataJSON: toB64url(a.clientDataJSON), signature: toB64url(a.signature) },
})

export async function signInWalk({ device, alias, post }: WalkDeps) {
  const options = await post('/passkey/register/options', {})
  const made = await makePasskey(device, { rpId: options.rpId, userId: fromB64(options.user.id), name: options.user.name, challenge: fromB64(options.challenge) })
  // iOS leaves the key inside the attestation object, which the stand-in doesn't read.
  const response = JSON.parse(made.json)
  Object.assign(response.response, { publicKey: toB64url(made.spki), publicKeyAlgorithm: -7 })
  await post('/passkey/register', { line: made.line, response })

  const assert = passkeyAssert(device, options.rpId, made.id)
  const login = await post('/passkey/login/options', {})
  const signed = await assert(fromB64(login.challenge), true)
  const { origin, verified } = await post('/passkey/login', wire(signed))
  if (!verified) throw new Error('the passkey did not verify the person')

  // A key from an earlier walk was enrolled by another passkey: start afresh.
  device.forgetSessionKey(alias)
  const key = sessionKey(device, alias)
  await post('/session/enroll', { line: key.line, login: wire(signed), securityLevel: key.securityLevel })
  let reconnects = 0
  for (; reconnects < 2; reconnects++) {
    const { challenge } = await post('/session/options', {})
    const signature = new Uint8Array(await key.sign(fromB64(challenge)))
    await post('/session/login', { line: key.line, challenge, signature: toB64(signature) })
  }
  return { origin: String(origin), securityLevel: key.securityLevel, reconnects }
}
