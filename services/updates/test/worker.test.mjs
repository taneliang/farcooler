// The update host as it is deployed: wrangler's own bundle of it, running in
// workerd with a bucket of its own (ov-2106). The key is a throwaway, made here.
// Updates get into the bucket as the owner's will: signed, then put there by
// services/native/local/upload.mjs, over workerd's own copy of R2's S3 API,
// which checks the access key. What
// comes back over HTTP is judged by the app's rules (local/signing.mjs), which
// services/native/test/signing.test.mjs holds to the expo-updates it is built with.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'

import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

import { readMultipart } from '../../native/local/protocol.mjs'
import { sha256 } from '../../native/local/server.mjs'
import { signUpdate, updateFor } from '../../native/local/signing.mjs'
import { BUCKET, plan, upload } from '../../native/local/upload.mjs'
import worker from '../src/index.mjs'

const here = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-host-'))
const KEY = { id: 'throwawayid', secret: 'throwawaysecret' }

function keyAndCertificate(name) {
  const [key, certificate] = ['key', 'certificate'].map(what => join(scratch, `${name}-${what}.pem`))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=throwaway', '-keyout', key, '-out', certificate,
    '-addext', 'keyUsage=critical,digitalSignature', '-addext', 'extendedKeyUsage=critical,codeSigning'], { stdio: 'ignore' })
  return { privateKeyPem: readFileSync(key, 'utf8'), certificatePem: readFileSync(certificate, 'utf8') }
}
const owner = keyAndCertificate('owner')
const stranger = keyAndCertificate('stranger')

let mf, host, bucket, endpoint
before(async () => {
  execFileSync(process.execPath, [join(here, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', join(scratch, 'built')], { cwd: here, stdio: 'ignore', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
  mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, modulesRoot: join(scratch, 'built'), scriptPath: join(scratch, 'built/index.js'), compatibilityDate: '2026-01-15', host: '127.0.0.1', port: 0,
    r2Buckets: { UPDATES: { id: BUCKET, s3Credentials: { accessKeyId: KEY.id, secretAccessKey: KEY.secret } } },
  }))
  host = (await mf.ready).origin
  bucket = await mf.getR2Bucket('UPDATES')
  endpoint = `${host}/cdn-cgi/local/r2/s3`
})
after(async () => {
  await mf?.dispose()
  rmSync(scratch, { recursive: true, force: true })
})

/// A signed update as local/sign.mjs leaves it, in local/store/<runtime>/<name>.
function signed(runtime, name, { key = owner.privateKeyPem, platform = 'ios', bundle = `bundle of ${name}` } = {}) {
  const dir = join(scratch, 'store', runtime, name)
  const js = `_expo/static/js/${platform}/index.hbc`
  mkdirSync(join(dir, `_expo/static/js/${platform}`), { recursive: true })
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, js), bundle)
  writeFileSync(join(dir, 'assets/abc'), 'png bytes')
  writeFileSync(join(dir, 'metadata.json'), JSON.stringify({ fileMetadata: { [platform]: { bundle: js, assets: [{ path: 'assets/abc', ext: 'png' }] } } }))
  writeFileSync(join(dir, 'published.json'), JSON.stringify({ id: `id-${name}`, createdAt: '2026-12-23T00:00:00.000Z', expoClient: {} }))
  signUpdate(dir, { runtime, origin: host, privateKeyPem: key })
  return dir
}
const send = (dir, { key = KEY, say = () => {} } = {}) => upload({ dir, certificatePem: owner.certificatePem, endpoint, key, say })
/// Put in the bucket with none of upload.mjs's checks, as someone who holds the host could.
async function force(dir, { runtime, name, files = ['manifest-ios.json', 'manifest-ios.sig'] }) {
  for (const file of files) await bucket.put(`${runtime}/${name}/${file}`, readFileSync(join(dir, file)))
}

const ask = (runtime, platform = 'ios') => fetch(`${host}/native/manifest`, { headers: { 'expo-protocol-version': '1', 'expo-platform': platform, 'expo-runtime-version': runtime } })
/// What an iPhone build with `runtime`, pinning the owner's certificate, makes of the answer.
const app = async (runtime, asked = runtime) => updateFor({ runtime, ...readMultipart(await (await ask(asked)).text()), certificatePem: owner.certificatePem })

test('an update signed with the key and uploaded is served as it was signed, and the app takes it with every file', async () => {
  const dir = signed('rt1', '2026-12-23T01')
  const said = []
  await send(dir, { say: line => said.push(line) })
  const answer = await ask('rt1')
  assert.equal(answer.status, 200)
  assert.equal(answer.headers.get('expo-protocol-version'), '1')
  assert.equal(answer.headers.get('expo-sfv-version'), '0')
  assert.match(answer.headers.get('content-type'), /^multipart\/mixed; boundary=/)
  const got = readMultipart(await answer.text())
  assert.equal(got.body, readFileSync(join(dir, 'manifest-ios.json'), 'utf8'))
  assert.equal(got.signature, readFileSync(join(dir, 'manifest-ios.sig'), 'utf8'))
  const manifest = await app('rt1')
  assert.equal(manifest.id, 'id-2026-12-23T01')
  for (const asset of [manifest.launchAsset, ...manifest.assets]) {
    const file = await fetch(asset.url)
    assert.equal(file.status, 200)
    assert.equal(file.headers.get('content-type'), asset.contentType)
    assert.equal(sha256(Buffer.from(await file.arrayBuffer())).toString('base64url'), asset.hash)
  }
  // Only what the manifest names goes up, and the manifest itself last.
  const files = ['_expo/static/js/ios/index.hbc', 'assets/abc', 'manifest-ios.sig', 'manifest-ios.json']
  assert.deepEqual(said.slice(0, 4), files.map((f, i) => `${i + 1}/4 ${f}`))
  assert.deepEqual((await bucket.list({ prefix: 'rt1/' })).objects.map(o => o.key).sort(), files.map(f => `rt1/2026-12-23T01/${f}`).sort())
})

test('the newest whole update wins, for its own platform and runtime alone', async () => {
  await send(signed('rt2', '2026-12-23T01'))
  await send(signed('rt2', '2026-12-23T02'))
  await force(signed('rt2', '2026-12-23T03'), { runtime: 'rt2', name: '2026-12-23T03', files: ['manifest-ios.sig'] })
  assert.equal((await app('rt2')).id, 'id-2026-12-23T02')
  for (const [runtime, platform] of [['rt2', 'android'], ['rt', 'ios'], ['nothing', 'ios']]) {
    const none = await ask(runtime, platform)
    assert.equal(none.status, 204, `${runtime} ${platform}`)
    assert.equal(none.headers.get('expo-protocol-version'), '1')
  }
})

test('finds the newest past one page of the bucket\'s list', async () => {
  for (const name of ['u1', 'u2', 'u3', 'u4', 'u5']) await force(signed('many', name), { runtime: 'many', name })
  // R2 pages at 1,000 names. The same code, in Node, on the same bucket at two a page.
  let pages = 0
  const UPDATES = { get: key => bucket.get(key), list: options => { pages++; return bucket.list({ ...options, limit: 2 }) } }
  const answer = await worker.fetch(new Request(`${host}/native/manifest`, { headers: { 'expo-platform': 'ios', 'expo-runtime-version': 'many' } }), { UPDATES })
  assert.equal(JSON.parse(readMultipart(await answer.text()).body).id, 'id-u5')
  assert.equal(pages, 3)
})

test('the app refuses an update with no signature, and the host never offers one', async () => {
  const dir = signed('unsigned', 'u1', { key: null })
  await force(dir, { runtime: 'unsigned', name: 'u1', files: ['manifest-ios.json'] })
  assert.equal((await ask('unsigned')).status, 204)
  const body = readFileSync(join(dir, 'manifest-ios.json'), 'utf8')
  assert.throws(() => updateFor({ runtime: 'unsigned', body, signature: null, certificatePem: owner.certificatePem }), /No expo-signature/)
  await assert.rejects(send(dir), /No expo-signature/)
})

test('the app refuses an update the host serves with a wrong signature', async () => {
  const dir = signed('forged', 'u1', { key: stranger.privateKeyPem })
  await assert.rejects(send(dir), /signature was incorrect/)
  await force(dir, { runtime: 'forged', name: 'u1' })
  assert.equal((await ask('forged')).status, 200)
  await assert.rejects(app('forged'), /signature was incorrect/)

  // Signed by the owner, then changed on the host.
  const good = signed('changed', 'u1')
  await force(good, { runtime: 'changed', name: 'u1' })
  assert.equal((await app('changed')).id, 'id-u1')
  await bucket.put('changed/u1/manifest-ios.json', readFileSync(join(good, 'manifest-ios.json'), 'utf8').replace('id-u1', 'id-u2'))
  await assert.rejects(app('changed'), /signature was incorrect/)
})

test('the app refuses the owner\'s own update when the host offers it to another build', async () => {
  const dir = signed('buildA', 'u1')
  await force(dir, { runtime: 'buildA', name: 'u1' })
  assert.equal((await app('buildA')).id, 'id-u1')
  await force(dir, { runtime: 'buildB', name: 'u1' })
  await assert.rejects(app('buildB'), /for the build buildA, not buildB/)
})

test('a wrong access key uploads nothing', async () => {
  const dir = signed('locked', 'u1')
  // Even with a .curlrc that has curl print each request.
  writeFileSync(join(scratch, '.curlrc'), 'verbose\n')
  const { CURL_HOME } = process.env
  process.env.CURL_HOME = scratch
  try {
    await assert.rejects(send(dir, { key: { ...KEY, secret: 'anothersecret' } }), error => /403/.test(error.message) && !/anothersecret|throwawayid|AWS4/.test(error.message))
  } finally {
    if (CURL_HOME === undefined) delete process.env.CURL_HOME
    else process.env.CURL_HOME = CURL_HOME
  }
  await assert.rejects(send(dir, { key: { ...KEY, secret: 'x"\nurl = "http://x' } }), /not an R2 access key/)
  assert.deepEqual((await bucket.list({ prefix: 'locked/' })).objects, [])
})

test('upload refuses a file that is not the one signed, and one outside its folder', () => {
  const dir = signed('rt3', 'u1')
  writeFileSync(join(dir, 'assets/abc'), 'swapped')
  assert.throws(() => plan(dir, owner.certificatePem), /assets\/abc is not the file that was signed/)
  const moved = join(scratch, 'store/rt3/u2')
  execFileSync('cp', ['-r', dir, moved])
  assert.throws(() => plan(moved, owner.certificatePem), /outside its folder/)
  assert.throws(() => plan(join(scratch, 'store/rt3'), owner.certificatePem), /no manifest/)
})

test('answers nothing else: no name climbs, no list, no write', async () => {
  for (const headers of [{}, { 'expo-platform': 'ios' }, { 'expo-platform': 'web', 'expo-runtime-version': 'rt1' }, { 'expo-platform': 'ios', 'expo-runtime-version': '..' }, { 'expo-platform': 'ios', 'expo-runtime-version': 'rt1/2026-12-23T01' }, { 'expo-platform': 'ios/../x', 'expo-runtime-version': 'rt1' }]) {
    assert.equal((await fetch(`${host}/native/manifest`, { headers })).status, 400, JSON.stringify(headers))
  }
  for (const path of ['/', '/native', '/native/', '/native/store/', '/native/store/rt1/', '/canary/runner/arm64/latest']) assert.equal((await fetch(host + path)).status, 404, path)
  for (const method of ['PUT', 'POST', 'DELETE']) assert.equal((await fetch(`${host}/native/store/rt1/x`, { method })).status, 405, method)
  assert.equal(await bucket.head('rt1/x'), null)
  const head = await fetch(`${host}/native/store/rt1/2026-12-23T01/assets/abc`, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
})

test('holds no key, and takes one path of a host the runner feed is on', () => {
  const built = readFileSync(join(scratch, 'built/index.js'), 'utf8')
  assert.doesNotMatch(built, /createPrivateKey|PRIVATE KEY|importKey|crypto\.subtle/)
  const config = readFileSync(join(here, 'wrangler.toml'), 'utf8').replace(/^#.*$/gm, '')
  assert.match(config, /^routes = \[\{ pattern = "updates\.farcooler\.com\/native\/\*", zone_name = "farcooler\.com" \}\]$/m)
  assert.doesNotMatch(config, /custom_domain|\[vars\]|secret/i)
  assert.ok(config.includes(`bucket_name = "${BUCKET}"`))
  const { url } = JSON.parse(readFileSync(resolve(here, '../native/app.json'), 'utf8')).expo.updates
  assert.equal(url, 'https://updates.farcooler.com/native/manifest')
})
