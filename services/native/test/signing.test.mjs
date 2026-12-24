// Signed over-the-air updates (ov-2007): the app takes an update only when its
// manifest is signed by the key whose certificate app.json pins, and the host
// that serves updates holds no key, only what was signed elsewhere.
//
// The device's check is expo-updates' own (it reads app.json's
// `codeSigningCertificate` and `codeSigningMetadata` at build time);
// `verifyManifest` is that check written out, so these tests show what it
// refuses without a device.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { multipart, readMultipart } from '../local/protocol.mjs'
import { newestManifest } from '../local/server.mjs'
import { keyOutsideRepo } from '../local/sign.mjs'
import { ALG, KEYID, parseSignature, signManifest, signUpdate, updateFor, verifyManifest } from '../local/signing.mjs'

const app = resolve(import.meta.dirname, '..')
const scratch = () => mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-signing-'))

/// A key and a self-signed code-signing certificate, as
/// `expo-updates codesigning:generate` makes them.
function keyAndCertificate(extensions = ['keyUsage=critical,digitalSignature', 'extendedKeyUsage=critical,codeSigning']) {
  const dir = scratch()
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=Far Cooler updates (test)',
    '-keyout', join(dir, 'private-key.pem'), '-out', join(dir, 'certificate.pem'),
    ...extensions.flatMap(e => ['-addext', e]),
  ], { stdio: 'ignore' })
  return { privateKeyPem: readFileSync(join(dir, 'private-key.pem'), 'utf8'), certificatePem: readFileSync(join(dir, 'certificate.pem'), 'utf8') }
}

function exported(store, runtime, name) {
  const dir = join(store, runtime, name)
  mkdirSync(join(dir, '_expo/static/js/android'), { recursive: true })
  writeFileSync(join(dir, '_expo/static/js/android/index.hbc'), `bundle ${name}`)
  writeFileSync(join(dir, 'metadata.json'), JSON.stringify({ version: 0, bundler: 'metro', fileMetadata: { android: { bundle: '_expo/static/js/android/index.hbc', assets: [] } } }))
  writeFileSync(join(dir, 'published.json'), JSON.stringify({ id: `id-${name}`, createdAt: '2026-12-19T00:00:00.000Z', expoClient: {} }))
  return dir
}

/// What the server sends, as the app reads it.
const received = (store, runtime) => readMultipart(multipart(newestManifest(store, 'android', runtime)).body)

const owner = keyAndCertificate()

test('app.json pins a certificate with the keyid and algorithm releases sign with', () => {
  const updates = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8')).expo.updates
  assert.equal(updates.codeSigningCertificate, './certs/certificate.pem')
  assert.deepEqual(updates.codeSigningMetadata, { keyid: KEYID, alg: ALG })
})

test('takes an update signed by the pinned key, as the server sends it', () => {
  const store = scratch()
  signUpdate(exported(store, 'rt1', 'u1'), { runtime: 'rt1', origin: 'https://updates.example', privateKeyPem: owner.privateKeyPem })
  const manifest = verifyManifest({ ...received(store, 'rt1'), certificatePem: owner.certificatePem })
  assert.equal(manifest.id, 'id-u1')
  assert.equal(manifest.launchAsset.url, 'https://updates.example/native/store/rt1/u1/_expo/static/js/android/index.hbc')
})

test('refuses an update with no signature', () => {
  const store = scratch()
  signUpdate(exported(store, 'rt1', 'u1'), { runtime: 'rt1', origin: 'https://updates.example', privateKeyPem: null })
  const got = received(store, 'rt1')
  assert.equal(got.signature, null)
  assert.throws(() => verifyManifest({ ...got, certificatePem: owner.certificatePem }), /No expo-signature/)
})

test('refuses an update signed by any other key', () => {
  const store = scratch()
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' })
  signUpdate(exported(store, 'rt1', 'u1'), { runtime: 'rt1', origin: 'https://updates.example', privateKeyPem: other })
  assert.throws(() => verifyManifest({ ...received(store, 'rt1'), certificatePem: owner.certificatePem }), /signature was incorrect/)
})

test('refuses a manifest changed after signing: the host swaps the bundle it points at', () => {
  const store = scratch()
  const dir = exported(store, 'rt1', 'u1')
  signUpdate(dir, { runtime: 'rt1', origin: 'https://updates.example', privateKeyPem: owner.privateKeyPem })
  const path = join(dir, 'manifest-android.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  manifest.launchAsset.url = 'https://evil.example/bundle'
  writeFileSync(path, JSON.stringify(manifest))
  assert.throws(() => verifyManifest({ ...received(store, 'rt1'), certificatePem: owner.certificatePem }), /signature was incorrect/)
})

test('refuses an update for another build, however well signed', () => {
  const store = scratch()
  signUpdate(exported(store, 'rt2', 'u1'), { runtime: 'rt2', origin: 'https://updates.example', privateKeyPem: owner.privateKeyPem })
  const got = { ...received(store, 'rt2'), certificatePem: owner.certificatePem }
  assert.equal(updateFor({ ...got, runtime: 'rt2' }).id, 'id-u1')
  assert.throws(() => updateFor({ ...got, runtime: 'rt1' }), /for the build rt2, not rt1/)
})

// updateFor's rule, read in the package the app is built with.
test('expo-updates picks only an update for its own runtime to run', () => {
  const read = path => readFileSync(join(app, 'node_modules/expo-updates', path), 'utf8')
  assert.match(read('ios/EXUpdates/SelectionPolicy/LauncherSelectionPolicyFilterAware.swift'), /\.filter \{ runtimeVersion == \$0\.runtimeVersion && /)
  assert.match(read('android/src/main/java/expo/modules/updates/selectionpolicy/LauncherSelectionPolicyFilterAware.kt'), /\.filter \{ runtimeVersion == it\.runtimeVersion && /)
})

test('refuses a garbled signature, another keyid or another algorithm', () => {
  const body = JSON.stringify({ id: 'x' })
  const good = signManifest(body, owner.privateKeyPem)
  const { sig } = parseSignature(good)
  const certificatePem = owner.certificatePem
  assert.equal(verifyManifest({ body, signature: good, certificatePem }).id, 'x')
  assert.throws(() => verifyManifest({ body, signature: `sig="${Buffer.from('nope').toString('base64')}", keyid="main", alg="rsa-v1_5-sha256"`, certificatePem }), /signature was incorrect/)
  assert.throws(() => verifyManifest({ body, signature: 'sig=garbage', certificatePem }), /malformed/)
  assert.throws(() => verifyManifest({ body, signature: `sig="${sig}", keyid="other", alg="rsa-v1_5-sha256"`, certificatePem }), /keyid=other/)
  assert.throws(() => verifyManifest({ body, signature: `sig="${sig}", keyid="main", alg="ecdsa"`, certificatePem }), /algorithm/)
  // With no keyid the device takes `root`, which isn't the pinned one; with no algorithm, the only one it knows.
  assert.throws(() => verifyManifest({ body, signature: `sig="${sig}"`, certificatePem }), /not found in client/)
  assert.equal(verifyManifest({ body, signature: `sig="${sig}", keyid="main"`, certificatePem }).id, 'x')
})

// What README.md and verifyManifest say of the algorithm name (ov-2050), read in the package the app is built with.
test('expo-updates knows one algorithm name, refuses any other as it reads the header, and always verifies RSA with SHA-256', () => {
  const read = path => readFileSync(join(app, 'node_modules/expo-updates', path), 'utf8')
  const kotlin = 'android/src/main/java/expo/modules/updates/codesigning'
  const swift = 'ios/EXUpdates/CodeSigning'
  const names = source => source.match(/"[a-z0-9_]+-[a-z0-9_-]+"/g)
  assert.deepEqual(names(read(`${kotlin}/CodeSigningAlgorithm.kt`)), [`"${ALG}"`])
  assert.deepEqual(names(read(`${swift}/CodeSigningAlgorithm.swift`)), [`"${ALG}"`])
  assert.match(read(`${kotlin}/CodeSigningAlgorithm.kt`), /else -> throw Exception\("Invalid code signing algorithm name/)
  assert.match(read(`${swift}/CodeSigningAlgorithm.swift`), /else \{\s+throw CodeSigningError\.AlgorithmParseError/)
  assert.match(read(`${kotlin}/SignatureHeaderInfo.kt`), /CodeSigningAlgorithm\.parseFromString\(alg\)/)
  assert.match(read(`${swift}/SignatureHeaderInfo.swift`), /try CodeSigningAlgorithm\.parseFromString\(/)
  assert.match(read(`${kotlin}/CodeSigningConfiguration.kt`), /Signature\.getInstance\("SHA256withRSA"\)/)
  assert.match(read(`${swift}/CodeSigningConfiguration.swift`), /isValid = try self\.verifyRSASHA256SignedData/)
})

// expo-updates filters on `metadata`, by the server's `expo-manifest-filters` header, which nothing signs. A running
// update that fails a filter loses its newest-wins protection, so a key here (a channel, a branch) would let the
// server force a downgrade to any older signed update (N-9, ov-2026's report).
test('a signed manifest has an empty metadata, whatever the export says: a key there would let the server force a downgrade', () => {
  const store = scratch()
  const dir = exported(store, 'rt1', 'u1')
  for (const file of ['metadata.json', 'published.json']) {
    writeFileSync(join(dir, file), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, file), 'utf8')), metadata: { channel: 'canary' }, channel: 'canary' }))
  }
  signUpdate(dir, { runtime: 'rt1', origin: 'https://updates.example', privateKeyPem: owner.privateKeyPem })
  const manifest = verifyManifest({ ...received(store, 'rt1'), certificatePem: owner.certificatePem })
  assert.deepEqual(manifest.metadata, {})
})

test('a pinned certificate must be one issued for code signing', () => {
  const plain = keyAndCertificate(['keyUsage=critical,digitalSignature'])
  const body = JSON.stringify({ id: 'x' })
  assert.throws(() => verifyManifest({ body, signature: signManifest(body, plain.privateKeyPem), certificatePem: plain.certificatePem }), /code signing/)
})

test('the update server holds no key: it signs nothing and serves only what was signed', () => {
  const source = readFileSync(join(app, 'local/server.mjs'), 'utf8')
  const imports = source.split('\n').filter(l => l.startsWith('import ')).join('\n')
  assert.match(imports, /node:crypto/)
  assert.doesNotMatch(imports, /signing\.mjs|sign\.mjs|createPrivateKey|\bsign\b/)
  assert.doesNotMatch(source, /createPrivateKey|PRIVATE KEY|FC_UPDATE_SIGNING_KEY|'--key'/)
})

test('signing refuses a key kept inside the repository', () => {
  assert.throws(() => keyOutsideRepo(join(app, 'keys/private-key.pem')), /inside the git checkout/)
  const outside = join(scratch(), 'private-key.pem')
  writeFileSync(outside, owner.privateKeyPem)
  assert.equal(keyOutsideRepo(outside), outside)
})
