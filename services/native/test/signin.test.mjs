// Device sign-in (ov-1965) through the app's own code (src/signin), over a
// device module that answers as Credential Manager with Play services and
// the Android Keystore do, against the stand-in runner's rules
// (local/server.mjs, the runner's own: crates/daemon `step_up`).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { PACKAGE } from '../test-build.js'
import { CERT, b64url, phone } from './phone.mjs'
import { androidOrigin, makeRunner, passkeyLine as fenceLine, passkeyOrigins, sessionLine as fenceSessionLine, sha256 } from '../local/server.mjs'
import { refusal, sessionKey } from '../src/signin/device.ts'
import { signInWalk } from '../src/signin/walk.ts'
import { createRequest, fromB64, getRequest, passkeyLine, pointOf, rawSignature, sessionLine, toB64, toB64url } from '../src/signin/webauthn.ts'

const RP = 'app.canary.farcooler.com'
/// The stand-in runner, its routes as Device.tsx posts to them.
function runnerFor(origins) {
  const runner = makeRunner(RP, { origins })
  const routes = {
    '/passkey/register/options': () => runner.registerOptions(),
    '/passkey/register': b => runner.register(b),
    '/passkey/login/options': () => runner.loginOptions(),
    '/passkey/login': b => runner.login(b),
    '/session/enroll': b => runner.enrollSession(b),
    '/session/options': () => runner.sessionOptions(),
    '/session/login': b => runner.sessionLogin(b),
  }
  return { runner, post: async (path, body) => routes[path](JSON.parse(JSON.stringify(body))) }
}

test('a listed build signs in with its passkey, then its session key reconnects with no prompt', async () => {
  const device = phone()
  const { runner, post } = runnerFor(passkeyOrigins(RP, { hosts: {} }, [CERT]))
  const walked = await signInWalk({ device, alias: 'fc-session', post })
  assert.deepEqual(walked, { origin: androidOrigin(CERT), securityLevel: 'strongbox', reconnects: 2 })
  // Two prompts in all: the passkey made, and one verified sign-in that also
  // enrolled the key. The reconnects asked the passkey nothing.
  assert.deepEqual(device.asked.map(([what, o]) => [what, o.userVerification ?? o.authenticatorSelection.userVerification]), [['create', 'discouraged'], ['get', 'required']])
  assert.deepEqual(runner.log.map(l => l.what), ['passkey registered', 'passkey sign-in', 'session key enrolled', 'session key sign-in', 'session key sign-in'])
})

test('a build the host does not list is refused at its first assertion', async () => {
  // The shipped list names only Play's certificate, never the stand-in's (proto/android-apps.json).
  const { post } = runnerFor(passkeyOrigins(RP))
  await assert.rejects(signInWalk({ device: phone(), alias: 'a', post }), /came from android:apk-key-hash:/)
  // Listed, but another build's certificate.
  const listed = runnerFor(passkeyOrigins(RP, { hosts: {} }, [CERT]))
  await assert.rejects(signInWalk({ device: phone({ cert: CERT.replace(/^../, '00') }), alias: 'a', post: listed.post }), /came from android:apk-key-hash:/)
})

test('a login that verified nobody enrolls no session key, and a login enrolls only once', async () => {
  const { post } = runnerFor(passkeyOrigins(RP, { hosts: {} }, [CERT]))
  await assert.rejects(signInWalk({ device: phone({ verifies: false }), alias: 'a', post }), /verif/)

  const { runner, post: post2 } = runnerFor(passkeyOrigins(RP, { hosts: {} }, [CERT]))
  const device = phone()
  let enrolled
  await signInWalk({ device, alias: 'a', post: async (path, body) => (path === '/session/enroll' && (enrolled = body), post2(path, body)) })
  await assert.rejects(post2('/session/enroll', enrolled), /challenge/)
  // A reconnect signed by another key, or over a challenge used before, is refused.
  const key = sessionKey(device, 'a')
  const { challenge } = runner.sessionOptions()
  const signature = toB64(new Uint8Array(await sessionKey(device, 'other').sign(fromB64(challenge))))
  await assert.rejects(post2('/session/login', { line: key.line, challenge, signature }), /bad signature/)
  await assert.rejects(post2('/session/login', { line: key.line, challenge, signature }), /used challenge/)
})

test("an emulator's check: the Keystore key signs a challenge, checked against its own line, enrolling nothing", async () => {
  const device = phone()
  const { runner, post } = runnerFor(passkeyOrigins(RP))
  const key = sessionKey(device, 'fc-session')
  const { challenge } = await post('/session/options', {})
  const signature = toB64(new Uint8Array(await key.sign(fromB64(challenge))))
  assert.deepEqual(runner.sessionLogin({ line: key.line, challenge, signature }, false), { ok: true })
  // It enrolled nothing: the same key can't reconnect.
  const again = runner.sessionOptions().challenge
  await assert.rejects(post('/session/login', { line: key.line, challenge: again, signature: toB64(new Uint8Array(await key.sign(fromB64(again)))) }), /no such session key/)
})

test('client data in another order is refused, as sshd would refuse it', async () => {
  const device = phone()
  const get = device.passkeyGet
  device.passkeyGet = async json => {
    const answer = JSON.parse(await get(json))
    const data = JSON.parse(Buffer.from(answer.response.clientDataJSON, 'base64url'))
    // The same fields, origin first; signed over, so only the order is wrong.
    const reordered = { origin: data.origin, type: data.type, challenge: data.challenge }
    answer.response.clientDataJSON = b64url(JSON.stringify(reordered))
    return JSON.stringify(answer)
  }
  const { post } = runnerFor(passkeyOrigins(RP, { hosts: {} }, [CERT]))
  await assert.rejects(signInWalk({ device, alias: 'a', post }), /as sshd reads it/)
})

test("Credential Manager's refusals are the words fc-web and the screens read", async () => {
  assert.equal(refusal(new Error('ERR_PASSKEY: CreateCredentialCancellationException: the user cancelled')).message, 'declined')
  assert.equal(refusal(new Error('GetCredentialCancellationException: activity is cancelled by the user.')).message, 'declined')
  assert.equal(refusal(new Error('CreateCredentialNoCreateOptionException: createCredentialAsync no provider dependencies found')).message, 'no_provider')
  assert.equal(refusal(new Error('NoCredentialException: no credentials available')).message, 'no_provider')
  assert.equal(refusal(new Error('CreatePublicKeyCredentialDomException: androidx.credentials.TYPE_CREATE_PUBLIC_KEY_CREDENTIAL_DOM_EXCEPTION/androidx.credentials.TYPE_INVALID_STATE_ERROR')).message, 'exists')
  // A release build's, where R8 has renamed the exception classes: the type string alone (ov-2043).
  assert.equal(refusal(new Error('android.credentials.CreateCredentialException.TYPE_USER_CANCELED: User cancelled the selector')).message, 'declined')
  assert.equal(refusal(new Error('android.credentials.GetCredentialException.TYPE_USER_CANCELED: activity is cancelled by the user.')).message, 'declined')
  assert.equal(refusal(new Error('android.credentials.CreateCredentialException.TYPE_NO_CREATE_OPTIONS: No create options available.')).message, 'no_provider')
  assert.equal(refusal(new Error('android.credentials.GetCredentialException.TYPE_NO_CREDENTIAL: No credentials available')).message, 'no_provider')
  assert.equal(refusal(new Error('androidx.credentials.TYPE_CREATE_CREDENTIAL_PROVIDER_CONFIGURATION_EXCEPTION: no Play services')).message, 'no_provider')
  assert.equal(refusal(new Error('something else')).message, 'failed')
  // The spike emulator's answer, with no Play services, reaches the walk as no_provider.
  const { post } = runnerFor(passkeyOrigins(RP))
  await assert.rejects(signInWalk({ device: phone({ refuse: 'ERR_PASSKEY: CreateCredentialNoCreateOptionException: createCredentialAsync no provider dependencies found' }), alias: 'a', post }), /^Error: no_provider$/)
})

test("the requests are the web client's: ES256 alone, a discoverable credential, verification only when asked", () => {
  const made = JSON.parse(createRequest({ rpId: RP, userId: Buffer.from('owner'), name: 'o@example.com', challenge: Buffer.alloc(32, 1), exclude: [Buffer.from([9])] }))
  assert.deepEqual(made.pubKeyCredParams, [{ type: 'public-key', alg: -7 }])
  assert.deepEqual(made.authenticatorSelection, { residentKey: 'required', requireResidentKey: true, userVerification: 'discouraged' })
  assert.equal(made.rp.id, RP)
  assert.equal(made.attestation, 'none')
  assert.equal(made.user.id, 'b3duZXI')
  assert.deepEqual(made.excludeCredentials, [{ type: 'public-key', id: 'CQ' }])
  const get = JSON.parse(getRequest({ rpId: RP, challenge: Buffer.from([0xfb, 0xff]), allow: [Buffer.from([1, 2])], verify: true }))
  assert.deepEqual(get, { challenge: '-_8', rpId: RP, allowCredentials: [{ type: 'public-key', id: 'AQI' }], userVerification: 'required', timeout: 120_000 })
  assert.equal(JSON.parse(getRequest({ rpId: RP, challenge: Buffer.alloc(1) })).userVerification, 'discouraged')
})

test('base64 both ways, in both alphabets', () => {
  for (let n = 0; n < 40; n++) {
    const bytes = randomBytes(n)
    assert.equal(toB64url(bytes), bytes.toString('base64url'))
    assert.equal(toB64(bytes), bytes.toString('base64'))
    assert.deepEqual(Buffer.from(fromB64(bytes.toString('base64'))), bytes)
    assert.deepEqual(Buffer.from(fromB64(bytes.toString('base64url'))), bytes)
  }
  assert.throws(() => fromB64('a!b'), /base64/)
})

test("the Keystore's DER signature is r then s, as fc-web's session key signs", () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  // Enough signatures that some have a short r or s, or a sign byte.
  for (let i = 0; i < 300; i++) {
    const data = randomBytes(40)
    const raw = rawSignature(sign('sha256', data, privateKey))
    assert.equal(raw.length, 64)
    assert.ok(verify('sha256', data, { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw))
  }
  assert.throws(() => rawSignature(Buffer.from([0x30, 6, 2, 1, 7, 2, 1, 9, 0])), /DER/)
  assert.throws(() => rawSignature(Buffer.from([0x30, 5, 2, 0, 2, 1, 9])), /DER/)
})

test("the lines are the fence's, and OpenSSH reads them", t => {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const point = pointOf(spki)
  assert.equal(passkeyLine(spki, RP, ''), fenceLine(Buffer.from(point), RP))
  assert.equal(sessionLine(point), fenceSessionLine(Buffer.from(point)))
  assert.throws(() => pointOf(spki.subarray(1)), /P-256/)
  if (!existsSync('/usr/bin/ssh-keygen')) return t.skip('no ssh-keygen')
  const dir = mkdtempSync(join(tmpdir(), 'fc-lines-'))
  for (const [name, line, kind] of [['sk', passkeyLine(spki, RP, 'farcooler-app'), 'ECDSA-SK'], ['session', sessionLine(point), 'ECDSA']]) {
    writeFileSync(join(dir, name), `${line}\n`)
    const read = execFileSync('/usr/bin/ssh-keygen', ['-l', '-f', join(dir, name)], { encoding: 'utf8' })
    assert.match(read, new RegExp(`^256 SHA256:\\S+ .*\\(${kind}\\)`), read)
  }
  // Same point, same key: ssh-keygen's fingerprint is the session key's own.
  const der = createPublicKey({ key: spki, format: 'der', type: 'spki' }).export({ format: 'der', type: 'spki' })
  assert.deepEqual(Buffer.from(pointOf(der)), Buffer.from(point))
})

test('R8 keeps the Play services provider in every release build that takes fc-device', () => {
  const here = new URL('..', import.meta.url)
  const rules = readFileSync(new URL('modules/fc-device/android/consumer-rules.pro', here), 'utf8')
  assert.match(rules, /^-keep class androidx\.credentials\.playservices\.\*\* \{\n {2}\*;\n\}$/m)
  const gradle = readFileSync(new URL('modules/fc-device/android/build.gradle', here), 'utf8')
  assert.match(gradle, /consumerProguardFiles "consumer-rules\.pro"/)
  assert.match(gradle, /androidx\.credentials:credentials-play-services-auth:/)
  const app = JSON.parse(readFileSync(new URL('app.json', here), 'utf8'))
  const props = app.expo.plugins.find(p => Array.isArray(p) && p[0] === 'expo-build-properties')[1]
  assert.equal(props.android.enableMinifyInReleaseBuilds, true, 'R8 is on in the release build')
})

test("the session key's rules on Android (ov-2026, N-6): unlocked only, no software key outside a test build, one way to sign", () => {
  const kotlin = readFileSync(new URL('../modules/fc-device/android/src/main/java/dev/farcooler/device/FcDeviceModule.kt', import.meta.url), 'utf8')
  assert.match(kotlin, /SDK_INT >= 28\) \{\n[^}]*setUnlockedDeviceRequired\(true\)/)
  // The refusal comes before anything of the key is answered, and only the test build is let off.
  assert.match(kotlin, /if \(!hardware && appContext\.reactContext\?\.packageName != TEST_BUILD\) \{\n\s+store\.deleteEntry\(alias\)\n\s+throw CodedException\("ERR_NO_SECURE_KEY"/)
  assert.ok(kotlin.indexOf('ERR_NO_SECURE_KEY') < kotlin.indexOf('"publicKey" to'))
  assert.equal(/TEST_BUILD = "(.+)"/.exec(kotlin)[1], PACKAGE)
  assert.match(kotlin, /HARDWARE = setOf\("strongbox", "tee", "hardware"\)/)
  assert.doesNotMatch(kotlin, /Function\("sign"\)/)
  const swift = readFileSync(new URL('../modules/fc-device/ios/FcDeviceModule.swift', import.meta.url), 'utf8')
  assert.match(swift, /"ERR_NO_SECURE_KEY"/, "the iPhone's refusal has the same code")
})
