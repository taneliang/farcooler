// The iPhone's sign-in (ov-2053): the app's code over a module that answers as
// Passkeys.swift does. signin.test.mjs holds what both phones share.

import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

import { makeRunner } from '../local/server.mjs'
import { refusal } from '../src/signin/device.ts'
import { signInWalk } from '../src/signin/walk.ts'
import { attestedKey, madePasskey, readCbor } from '../src/signin/webauthn.ts'
import { alone, readable } from '../src/test-setup/alone.ts'
import { attestationObject, b64url, iphone } from './phone.mjs'

const RP = 'app.canary.farcooler.com'
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test("an iPhone signs in from the app host's own origin, which the stand-in takes with no list", async () => {
  const runner = makeRunner(RP)
  const routes = {
    '/passkey/register/options': () => runner.registerOptions(), '/passkey/register': b => runner.register(b),
    '/passkey/login/options': () => runner.loginOptions(), '/passkey/login': b => runner.login(b),
    '/session/enroll': b => runner.enrollSession(b), '/session/options': () => runner.sessionOptions(), '/session/login': b => runner.sessionLogin(b),
  }
  const walked = await signInWalk({ device: iphone(), alias: 'a', post: async (path, body) => routes[path](JSON.parse(JSON.stringify(body))) })
  assert.deepEqual(walked, { origin: `https://${RP}`, securityLevel: 'secure-enclave', reconnects: 2 })
})

test('the check with no runner makes what the fixture holds, and stops at client data sshd would refuse', async () => {
  const { origin, sent } = await alone(iphone(), RP, 'fc-test-session')
  assert.equal(origin, `https://${RP}`)
  assert.deepEqual(sent.device.map(c => c.call), ['passkeyCreate', 'passkeyGet', 'sessionKey', 'signBytes'])
  const reordered = Buffer.from(JSON.stringify({ origin, type: 'webauthn.get', challenge: 'AA' })).toString('base64')
  assert.throws(() => readable({ ...sent.app, client_data_json: reordered }), /as sshd reads it/)
  const unverified = Buffer.from(sent.app.authenticator_data, 'base64')
  unverified[32] = 0x01
  assert.throws(() => readable({ ...sent.app, authenticator_data: unverified.toString('base64') }), /verify/)
})

test("a new passkey's key comes out of the attestation object, ES256 and for the id iOS named, or not at all", () => {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const id = randomBytes(20)
  const good = { rpId: RP, id, publicKey }
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const object = attestationObject(good)
  assert.deepEqual(Buffer.from(attestedKey(object, id)), spki)
  assert.deepEqual(Buffer.from(madePasskey(JSON.stringify({ id: b64url(id), response: { attestationObject: b64url(object) } })).spki), spki)

  assert.throws(() => attestedKey(object, randomBytes(20)), /no_passkey/)
  assert.throws(() => attestedKey(object, id.subarray(1)), /no_passkey/)
  // No credential inside; an algorithm that isn't ES256; bytes after the end.
  assert.throws(() => attestedKey(attestationObject({ ...good, flags: 0x1d }), id), /no_passkey/)
  assert.throws(() => attestedKey(attestationObject({ ...good, coseAlg: Buffer.from([0x27]) }), id), /no_passkey/)
  assert.throws(() => attestedKey(Buffer.concat([object, Buffer.alloc(1)]), id), /no_passkey/)
  // Cut anywhere, it throws and never answers a key.
  for (let n = 0; n < object.length; n++) assert.throws(() => attestedKey(object.subarray(0, n), id), `cut at ${n}`)
})

test('CBOR: RFC 8949 examples, and refusals', () => {
  const cbor = hex => readCbor(Buffer.from(hex, 'hex')).value
  assert.equal(cbor('1903e8'), 1000)
  assert.equal(cbor('1a000f4240'), 1000000)
  assert.equal(cbor('3903e7'), -1000)
  assert.equal(cbor('6449455446'), 'IETF')
  assert.deepEqual(cbor('8301820203820405'), [1, [2, 3], [4, 5]])
  assert.deepEqual(cbor('a201020304'), new Map([[1, 2], [3, 4]]))
  // 8-byte and indefinite lengths, a float, a key twice, and nesting without end.
  for (const bad of ['1b000000e8d4a51000', '9fff', 'f93c00', 'a201020103', '81'.repeat(9) + '01', '5affffffff00', '']) assert.throws(() => cbor(bad), /CBOR/, bad)
})

test("Apple's errors are read by number alone, and keep their words for the check to show", () => {
  const word = text => refusal(new Error(`Calling the 'passkeyGet' function has failed\n→ Caused by: ${text}`)).message
  assert.equal(word('ASAuthorizationError 1001: The operation couldn’t be completed.'), 'declined')
  assert.equal(word('ASAuthorizationError 1006: '), 'exists')
  assert.equal(word('ASAuthorizationError 1010: '), 'no_provider')
  // Its words name other refusals; the number decides.
  assert.equal(word('ASAuthorizationError 1004: already Cancellation no provider'), 'failed')
  assert.match(refusal(new Error('ASAuthorizationError 1004: not associated with domain')).cause.message, /not associated/)
})

test('a real iPhone never asks 127.0.0.1, which there is another app', () => {
  const note = read('src/test-setup/note.ts')
  assert.match(note, /COMPUTER = Platform\.OS !== 'ios' \|\| FcDevice\.simulator === true/)
  assert.ok(note.indexOf('if (!COMPUTER) throw') < note.indexOf('await fetch('))
  assert.match(onDevice(read('modules/fc-device/ios/FcDeviceModule.swift')), /Constant\("simulator"\) \{ \(\) -> Bool in\n\s+return false\n/)
  assert.equal(refusal(new Error('Checking for an earlier passkey needs iOS 17.4 or later')).message, 'failed')
})

test('the app asks for its hosts and nothing else, and a test build for canary alone', () => {
  const app = JSON.parse(read('app.json')).expo
  assert.deepEqual(app.ios.associatedDomains, ['webcredentials:app.canary.farcooler.com', 'webcredentials:app.farcooler.com'])
  const config = createRequire(import.meta.url)('../app.config.js')
  const flag = process.env.FC_TEST_BUILD
  try {
    process.env.FC_TEST_BUILD = '1'
    assert.deepEqual(config({ config: app }).ios.associatedDomains, ['webcredentials:app.canary.farcooler.com'])
  } finally {
    if (flag === undefined) delete process.env.FC_TEST_BUILD
    else process.env.FC_TEST_BUILD = flag
  }
})

/// The Swift with everything only a Simulator build compiles taken out.
function onDevice(swift) {
  let keep = true
  return swift.split('\n').filter(line => {
    const at = line.trim()
    if (at === '#if targetEnvironment(simulator)') keep = false
    else if (at === '#else' || at === '#endif') keep = true
    else return keep
    return false
  }).join('\n')
}

test("the session key's rules (ov-2026, N-6): no software key on a phone, unlocked only, one way to sign", () => {
  const swift = read('modules/fc-device/ios/FcDeviceModule.swift')
  assert.match(swift, /[^.]P256\.Signing\.PrivateKey\(\)/)
  assert.doesNotMatch(onDevice(swift), /[^.]P256\.Signing\.PrivateKey|rawRepresentation/)
  assert.match(onDevice(swift), /kSecAttrAccessibleWhenUnlockedThisDeviceOnly, \.privateKeyUsage/)
  assert.doesNotMatch(swift, /Function\("sign"\)/)
  assert.doesNotMatch(read('modules/fc-device/index.ts'), /\bsign\(/)
})
