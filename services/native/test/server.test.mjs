// The local test setup (local/server.mjs, ov-1945): the updates manifest it
// serves, and the stand-in runner's passkey and session-key checks, with a
// software authenticator playing the device.

import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { makeRunner, multipart, newestManifest, sha256 } from '../local/server.mjs'

const b64url = buf => Buffer.from(buf).toString('base64url')

function publish(store, runtime, name, bundle) {
  const dir = join(store, runtime, name)
  mkdirSync(join(dir, '_expo/static/js/android'), { recursive: true })
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, '_expo/static/js/android/index.hbc'), bundle)
  writeFileSync(join(dir, 'assets/abc'), 'png bytes')
  writeFileSync(join(dir, 'metadata.json'), JSON.stringify({
    version: 0, bundler: 'metro',
    fileMetadata: { android: { bundle: '_expo/static/js/android/index.hbc', assets: [{ path: 'assets/abc', ext: 'png' }] } },
  }))
  writeFileSync(join(dir, 'published.json'), JSON.stringify({ id: `id-${name}`, createdAt: '2026-12-17T00:00:00.000Z', expoClient: { name: 'Far Cooler' } }))
}

test('serves the newest update for the runtime asked, with protocol 1 hashes', () => {
  const store = mkdtempSync(join(tmpdir(), 'fc-updates-'))
  publish(store, 'rt1', '2026-12-17T01', 'old')
  publish(store, 'rt1', '2026-12-17T02', 'new')
  publish(store, 'rt2', '2026-12-17T03', 'other runtime')
  const manifest = newestManifest(store, 'android', 'rt1', 'http://10.0.2.2:8787')
  assert.equal(manifest.id, 'id-2026-12-17T02')
  assert.equal(manifest.runtimeVersion, 'rt1')
  assert.equal(manifest.launchAsset.hash, b64url(sha256(Buffer.from('new'))))
  assert.equal(manifest.launchAsset.key, createHash('md5').update('new').digest('hex'))
  assert.equal(manifest.launchAsset.url, 'http://10.0.2.2:8787/store/rt1/2026-12-17T02/_expo/static/js/android/index.hbc')
  assert.deepEqual(manifest.assets.map(a => [a.fileExtension, a.contentType]), [['.png', 'image/png']])
  assert.equal(newestManifest(store, 'android', 'rt9', 'http://x'), null)
  assert.equal(newestManifest(store, 'ios', 'rt1', 'http://x'), null)
  const { body, type } = multipart(manifest)
  const boundary = type.split('boundary=')[1]
  assert.match(body, new RegExp(`^--${boundary}\r\nContent-Disposition: form-data; name="manifest"`))
  assert.ok(body.endsWith(`--${boundary}--\r\n`))
})

/// A software authenticator: what Credential Manager's JSON would carry.
function authenticator(rpId, origin) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  const clientData = (type, challenge) => b64url(JSON.stringify({ type, challenge, origin }))
  return {
    create: options => ({
      id: 'cred-1', type: 'public-key',
      response: { clientDataJSON: clientData('webauthn.create', options.challenge), publicKey: b64url(spki), publicKeyAlgorithm: -7 },
    }),
    get: (options, flags = 0x05) => {
      const clientDataJSON = clientData('webauthn.get', options.challenge)
      const auth = Buffer.concat([sha256(Buffer.from(rpId)), Buffer.from([flags]), Buffer.alloc(4)])
      const signature = sign('sha256', Buffer.concat([auth, sha256(Buffer.from(clientDataJSON, 'base64url'))]), privateKey)
      return { id: 'cred-1', type: 'public-key', response: { clientDataJSON, authenticatorData: b64url(auth), signature: b64url(signature) } }
    },
  }
}

test('signs in with a passkey: ES256 only, each challenge once, user verified', () => {
  const runner = makeRunner('localhost')
  const device = authenticator('localhost', 'android:apk-key-hash:abc')
  const options = runner.registerOptions()
  assert.deepEqual(options.pubKeyCredParams, [{ type: 'public-key', alg: -7 }])
  assert.equal(runner.register(device.create(options)).origin, 'android:apk-key-hash:abc')
  assert.throws(() => runner.register(device.create(options)), /challenge/)

  const login = runner.loginOptions()
  assert.equal(runner.login(device.get(login)).ok, true)
  assert.throws(() => runner.login(device.get(login)), /challenge/)
  assert.throws(() => runner.login(device.get(runner.loginOptions(), 0x01)), /verified/)
  assert.throws(() => runner.login(authenticator('localhost', 'x').get(runner.loginOptions())), /signature/)
})

test('takes a session key only with its signature', () => {
  const runner = makeRunner('localhost')
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const signature = sign('sha256', Buffer.from('c1'), privateKey).toString('base64')
  assert.equal(runner.session({ publicKey: spki, signature, challenge: 'c1', securityLevel: 'tee' }).ok, true)
  assert.equal(runner.session({ publicKey: spki, signature, challenge: 'c2', securityLevel: 'tee' }).ok, false)
})
