// The local test setup (local/server.mjs, ov-1945): the updates manifest it
// serves, and the stand-in runner's passkey and session-key checks, with a
// software authenticator playing the device.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { multipart } from '../local/protocol.mjs'
import { androidOrigin, newestManifest, passkeyOrigins, serve, sha256 } from '../local/server.mjs'
import { signUpdate } from '../local/signing.mjs'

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
  signUpdate(dir, { runtime, origin: 'http://10.0.2.2:8787', privateKeyPem: null })
}

test('serves the newest update for the runtime asked, with protocol 1 hashes', () => {
  const store = mkdtempSync(join(tmpdir(), 'fc-updates-'))
  publish(store, 'rt1', '2026-12-17T01', 'old')
  publish(store, 'rt1', '2026-12-17T02', 'new')
  publish(store, 'rt2', '2026-12-17T03', 'other runtime')
  const stored = newestManifest(store, 'android', 'rt1')
  assert.equal(stored.signature, null)
  const manifest = JSON.parse(stored.body)
  assert.equal(manifest.id, 'id-2026-12-17T02')
  assert.equal(manifest.runtimeVersion, 'rt1')
  assert.equal(manifest.launchAsset.hash, b64url(sha256(Buffer.from('new'))))
  assert.equal(manifest.launchAsset.key, createHash('md5').update('new').digest('hex'))
  assert.equal(manifest.launchAsset.url, 'http://10.0.2.2:8787/native/store/rt1/2026-12-17T02/_expo/static/js/android/index.hbc')
  assert.deepEqual(manifest.assets.map(a => [a.fileExtension, a.contentType]), [['.png', 'image/png']])
  assert.equal(newestManifest(store, 'android', 'rt9'), null)
  assert.equal(newestManifest(store, 'ios', 'rt1'), null)
  const { body, type } = multipart(stored)
  const boundary = type.split('boundary=')[1]
  assert.match(body, new RegExp(`^--${boundary}\r\nContent-Disposition: form-data; name="manifest"`))
  assert.ok(body.endsWith(`--${boundary}--\r\n`))
})

test('a platform or runtime header naming a path outside the store reads nothing', async () => {
  const base = mkdtempSync(join(tmpdir(), 'fc-updates-'))
  const store = join(base, 'store')
  publish(store, 'rt', 'u1', 'bundle')
  mkdirSync(join(base, 'outside'))
  writeFileSync(join(base, 'outside/creds.json'), JSON.stringify({ id: 'secret', private_key: 'leaked' }))
  // The reported request: the platform climbs out of the update folder.
  const climb = 'x/../../../../outside/creds'
  assert.equal(newestManifest(store, climb, 'rt'), null)
  assert.equal(newestManifest(store, 'android', '..'), null)
  assert.equal(newestManifest(store, 'android', '.'), null)
  assert.equal(newestManifest(store, 'android', '../outside'), null)
  assert.equal(newestManifest(store, 'android', 'rt/../rt'), null)
  assert.equal(newestManifest(store, 'web', 'rt'), null)
  assert.ok(newestManifest(store, 'android', 'rt'))

  const { server } = serve({ port: 0, store })
  await new Promise(done => server.once('listening', done))
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/manifest`
    const ask = headers => fetch(url, { headers: { 'expo-protocol-version': '1', ...headers } })
    for (const headers of [
      { 'expo-platform': climb, 'expo-runtime-version': 'rt' },
      { 'expo-platform': '../../outside/creds', 'expo-runtime-version': '..' },
      { 'expo-platform': 'android', 'expo-runtime-version': '..' },
    ]) {
      const res = await ask(headers)
      const text = await res.text()
      assert.ok([204, 400].includes(res.status), `${JSON.stringify(headers)} gave ${res.status}`)
      assert.ok(!text.includes('leaked'))
    }
    const ok = await ask({ 'expo-platform': 'android', 'expo-runtime-version': 'rt' })
    assert.equal(ok.status, 200)
    assert.match(await ok.text(), /id-u1/)
  } finally {
    server.close()
  }
})

// N-10 (ov-2050): its log has no credential.
test('listens on loopback alone: this computer\'s other addresses reach nothing', async t => {
  const { server } = serve({ port: 0, store: mkdtempSync(join(tmpdir(), 'fc-updates-')) })
  await new Promise(done => server.once('listening', done))
  t.after(() => server.close())
  const { address, port } = server.address()
  assert.equal(address, '127.0.0.1')
  assert.equal((await fetch(`http://127.0.0.1:${port}/log`)).status, 200)
  const others = Object.values(networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal)
  for (const other of others) await assert.rejects(fetch(`http://${other.address}:${port}/log`), other.address)
})

/// The stand-in runner's passkey and session-key rules are walked in
/// signin.test.mjs, through the app's own sign-in code.
test('takes an assertion from the page, and from an Android build only when listed', () => {
  const print = Array.from({ length: 32 }, (_, i) => i.toString(16).toUpperCase().padStart(2, '0')).join(':')
  assert.equal(androidOrigin(print), 'android:apk-key-hash:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8')
  assert.throws(() => androidOrigin(print.toLowerCase()), /fingerprint/)
  const host = 'app.canary.farcooler.com'
  assert.deepEqual(passkeyOrigins(host, { hosts: {} }), [`https://${host}`])
  assert.deepEqual(passkeyOrigins(host, { hosts: { [host]: [{ package: 'dev.farcooler.app', sha256_cert_fingerprints: [print] }] } }), [`https://${host}`, androidOrigin(print)])
  assert.deepEqual(passkeyOrigins(host, { hosts: {} }, [print]), [`https://${host}`, androidOrigin(print)])
  // The shipped list, as the runner reads it (crates/protocol android_apps).
  assert.equal(passkeyOrigins(host)[0], `https://${host}`)
})
