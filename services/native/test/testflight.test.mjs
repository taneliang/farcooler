// The TestFlight lane (ov-2067) against a stand-in for App Store Connect, and
// its signing script against stand-ins for Apple's tools. What only Apple can
// say, that it signs and takes the app, is not shown here.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { BUNDLE_ID, certificateIn, check, claims, compare, exportOptions, guard, reader, signedFaults, summary, token } from '../scripts/testflight.mjs'

const app = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-testflight-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' })
const TEAM = 'TEAM123456'
const env = { APP_STORE_KEY_ID: 'KEYID12345', APP_STORE_ISSUER_ID: 'issuer-secret', APP_STORE_KEY_P8: Buffer.from(pem).toString('base64'), APPLE_TEAM_ID: TEAM }

/// A .p12 as Keychain Access exports one (RC2, SHA-1), or as OpenSSL 3 does.
function p12(name, days, legacy) {
  const at = file => join(scratch, `${name}.${file}`)
  const run = args => execFileSync('openssl', args, { stdio: 'ignore' })
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('key'), '-out', at('pem'), '-days', String(days), '-subj', `/CN=Apple Development: Private Person (ABC)/OU=${TEAM}`])
  run(['pkcs12', '-export', ...(legacy ? ['-legacy'] : []), '-inkey', at('key'), '-in', at('pem'), '-out', at('p12'), '-passout', 'pass:p12-secret'])
  return { IOS_CERTIFICATE: readFileSync(at('p12')).toString('base64'), IOS_CERTIFICATE_PASSWORD: 'p12-secret' }
}

const ready = {
  apps: [{ id: '1', attributes: { bundleId: `${BUNDLE_ID}.other` } }, { id: '2', attributes: { bundleId: BUNDLE_ID } }],
  users: [{ attributes: { username: 'private@example.com' } }],
  certificates: [],
  bundleIds: [{ id: 'b', attributes: { identifier: BUNDLE_ID } }],
  'bundleIds/b/bundleIdCapabilities': [{ attributes: { capabilityType: 'PUSH_NOTIFICATIONS' } }],
  'bundleIds/b/profiles': [],
  builds: ['999', '7000', '7000.2.1', '7000.10.1'].map(version => ({ attributes: { version } })),
  betaGroups: [{ attributes: { name: 'Private group', isInternalGroup: true, hasAccessToAllBuilds: true } }],
}
/// `answers` by path: a list is a 200, a number or [status, code] a refusal.
function apple(answers) {
  const asked = []
  return Object.assign(async (url, init) => {
    asked.push([String(url), init?.method ?? 'GET'])
    const { hostname, pathname } = new URL(url)
    if (hostname !== 'api.appstoreconnect.apple.com') return new Response('', { status: 404 })
    const answer = answers[pathname.slice('/v1/'.length)]
    const [status, code] = Array.isArray(answer) && typeof answer[0] !== 'number' ? [200] : [answer].flat()
    return Response.json(status === 200 ? { data: answer } : { errors: [{ code, detail: 'Private Person must act' }] }, { status })
  }, { asked })
}
const run = (answers, more = {}) => { const fetcher = apple({ ...ready, ...answers }); return check({ ...env, ...more }, { fetcher }).then(rows => ({ rows, fetcher, at: what => rows.find(r => r.what.startsWith(what)) })) }
const stops = rows => rows.filter(r => r.state === 'stop').map(r => r.what)

test('the token is ES256 over what App Store Connect asks for, from a .p8 or its base64', () => {
  for (const p8 of [env.APP_STORE_KEY_P8, pem]) {
    const [head, body, signature] = token({ ...env, APP_STORE_KEY_P8: p8 }, 1_000_000).split('.')
    assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: 'KEYID12345', typ: 'JWT' })
    assert.deepEqual(JSON.parse(Buffer.from(body, 'base64url')), { iss: 'issuer-secret', iat: 1000, exp: 1600, aud: 'appstoreconnect-v1' })
    assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key: createPublicKey(pem), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')))
  }
})

test('with everything in place nothing stops an upload, only GETs are sent, and nothing private is said', async () => {
  const { rows, fetcher, at } = await run({}, p12('modern', 30))
  assert.deepEqual(stops(rows), [])
  assert.equal(at('Highest build').says, '7000.10.1')
  assert.equal(at('Internal testing').state, 'ok')
  assert.match(at('Certificate').says, /^Apple Development\. In date until .*Not on Apple’s list/)
  assert.ok(fetcher.asked.length > 8 && fetcher.asked.every(([, method]) => method === 'GET'))
  const said = summary(rows)
  assert.match(said, /Ready to upload/)
  for (const secret of ['issuer-secret', 'KEYID12345', TEAM, 'p12-secret', 'Private', 'private@']) assert.ok(!said.includes(secret), secret)
})

test('the certificate is on Apple’s list by its serial number; an old export opens; a bad one stops nothing', async () => {
  const old = p12('old', 30, true)
  const serialNumber = certificateIn(old).serialNumber
  const { at } = await run({ certificates: [{ attributes: { serialNumber: serialNumber.toLowerCase() } }] }, old)
  assert.equal(at('Certificate').state, 'ok')
  const bad = await run({}, { ...old, IOS_CERTIFICATE_PASSWORD: 'wrong' })
  assert.match(bad.at('Certificate').says, /Can’t be opened/)
  assert.deepEqual(stops(bad.rows), [])
  const later = await check({ ...env, ...old }, { fetcher: apple(ready), now: Date.now() + 40 * 86_400_000 })
  assert.match(later.find(r => r.what.startsWith('Certificate')).says, /Expired on/)
})

test('each thing an upload needs stops it, and says what to do', async () => {
  const cases = [
    [{ apps: 401 }, {}, 'App Store Connect key', /revoked/],
    [{ apps: [403, 'FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED'] }, {}, 'App Store Connect key', /agreement/],
    [{}, { APP_STORE_KEY_P8: 'bm90IGEga2V5' }, 'App Store Connect key', /not a private key/],
    [{}, { APPLE_TEAM_ID: '' }, 'Secrets', /APPLE_TEAM_ID/],
    [{ bundleIds: [{ id: 'x', attributes: { identifier: `${BUNDLE_ID}.x` } }] }, {}, 'Bundle ID', /not registered/],
    [{ apps: ready.apps.slice(0, 1) }, {}, 'App record', /Only you can make it/],
  ]
  for (const [answers, more, what, says] of cases) {
    const { rows, at } = await run(answers, more)
    assert.deepEqual(stops(rows), [what])
    assert.match(at(what).says, says)
    assert.match(summary(rows), /Not ready to upload/)
    assert.ok(!summary(rows).includes('Private Person'))
  }
  const { at } = await run({ users: 403, betaGroups: [], 'bundleIds/b/bundleIdCapabilities': [], builds: 500 })
  assert.match(at('The key’s role').says, /probably not an Admin key/)
  assert.match(at('Internal testing').says, /No group/)
  assert.match(at('Capabilities').says, /Push Notifications/)
  assert.equal(at('Highest build').state, 'unknown')
})

test('a build number has to be above every one uploaded', async () => {
  assert.deepEqual(['10', '9.9.9', '9', '9.10', '9.2'].sort(compare), ['9', '9.2', '9.9.9', '9.10', '10'])
  const get = reader(env, apple(ready))
  await guard(get, '7000.10.2')
  await guard(get, '7001.1.1')
  for (const build of ['7000.10.1', '7000.9.9', '6999.99.1', '7000']) await assert.rejects(guard(get, build), /is not above 7000\.10\.1/)
  await assert.rejects(guard(get, '7; true'), /no build number/)
  await assert.rejects(guard(reader(env, apple({ ...ready, builds: 500 })), '9999'), /answered 500/)
})

test('the app is signed for the store, as itself, with what it claims, for internal testers', () => {
  const good = { 'application-identifier': `${TEAM}.${BUNDLE_ID}`, 'get-task-allow': false, ...claims() }
  assert.deepEqual(signedFaults(good, TEAM), [])
  assert.equal(signedFaults({ ...good, 'get-task-allow': true }, TEAM).length, 1)
  assert.equal(signedFaults({ ...good, 'application-identifier': 'OTHER.app' }, TEAM).length, 1)
  assert.match(signedFaults({ 'application-identifier': good['application-identifier'] }, TEAM).join(), /aps-environment/)
  assert.equal(exportOptions(TEAM).testFlightInternalTestingOnly, true)
})

test('a build with no committed certificate takes no updates, and one with it pins it', () => {
  const config = () => JSON.parse(execFileSync('npx', ['expo', 'config', '--json', '--type', 'public'], { cwd: app, encoding: 'utf8' })).updates
  const { enabled, codeSigningCertificate } = config()
  if (existsSync(join(app, 'certs/certificate.pem'))) assert.ok(codeSigningCertificate && enabled !== false)
  else assert.ok(!codeSigningCertificate && enabled === false)
})

// Apple's tools, as far as the script uses them. Each call is written down.
const TOOLS = {
  plutil: `import json, plistlib, sys
a = sys.argv[1:]
if a[0] == '-extract': print(plistlib.load(open(a[-1], 'rb'))[a[1]])
else: json.dump(plistlib.loads(sys.stdin.buffer.read()), open(a[a.index('-o') + 1], 'w'))`,
  codesign: `import os, plistlib, sys
a = sys.argv[1:]
if a[0] == '-d':
    e = plistlib.load(open(os.path.join(a[-1], 'signed'), 'rb'))
    e['application-identifier'] = os.environ['APPLE_TEAM_ID'] + '.' + os.environ['T_SIGNED_AS']
    sys.stdout.buffer.write(plistlib.dumps(e))
elif '--entitlements' in a: open(os.path.join(a[-1], 'signed'), 'wb').write(open(a[a.index('--entitlements') + 1], 'rb').read())`,
  xcodebuild: `import glob, os, shutil, sys
a = sys.argv[1:]
arg = lambda n: a[a.index(n) + 1]
assert os.path.exists(arg('-authenticationKeyPath'))
if os.environ.get('T_EXPORT'): print('error: ' + os.environ['T_EXPORT']); sys.exit(70)
stage = arg('-exportPath') + '/stage'
shutil.copytree(glob.glob(arg('-archivePath') + '/Products/Applications/*.app')[0], stage + '/Payload/FarCooler.app')
shutil.make_archive(arg('-exportPath') + '/FarCooler', 'zip', stage)
os.rename(arg('-exportPath') + '/FarCooler.zip', arg('-exportPath') + '/FarCooler.ipa')`,
  xcrun: `import os; print(os.environ.get('T_UPLOAD', 'No errors uploading'))`,
}

test('the signing script uploads the normal build once, and refuses everything else', { skip: spawnSync('unzip', ['-v']).status !== 0 }, () => {
  const bin = join(scratch, 'bin')
  mkdirSync(bin)
  for (const [name, code] of Object.entries(TOOLS)) {
    writeFileSync(join(bin, name), `#!/usr/bin/env python3\nimport os, sys\nopen(os.environ['T_CALLS'], 'a').write(' '.join(['${name}'] + sys.argv[1:]) + '\\n')\n${code}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  const stub = join(scratch, 'fetch.mjs')
  writeFileSync(stub, `const answers = ${JSON.stringify(ready)}\nglobalThis.fetch = async url => Response.json({ data: answers[new URL(url).pathname.slice(4)] })\n`)
  let n = 0
  const sign = ({ build = '7001.1.1', asked = build, bundle = BUNDLE_ID, js = 'the app', extra, link, ...more } = {}) => {
    const temp = join(scratch, `run-${n++}`)
    const at = join(temp, 'FarCooler.xcarchive/Products/Applications/FarCooler.app')
    mkdirSync(join(at, 'Frameworks/React.framework'), { recursive: true })
    if (extra) mkdirSync(join(at, extra))
    if (link) symlinkSync(link, join(at, 'Frameworks/Out.framework'))
    writeFileSync(join(at, 'main.jsbundle'), js)
    writeFileSync(join(at, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundleVersion</key><string>${build}</string></dict></plist>`)
    execFileSync('tar', ['-cf', join(temp, 'archive.tar'), '-C', temp, 'FarCooler.xcarchive'])
    rmSync(join(temp, 'FarCooler.xcarchive'), { recursive: true })
    const calls = join(temp, 'calls')
    writeFileSync(calls, '')
    const { status, stdout, stderr } = spawnSync(join(app, 'scripts/testflight-sign.sh'), [join(temp, 'archive.tar'), asked], { encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: temp, RUNNER_TEMP: temp, NODE_OPTIONS: `--import=${stub}`, T_CALLS: calls, T_SIGNED_AS: BUNDLE_ID, ...env, ...more } })
    // The key and everything made on the way are gone, whatever happened.
    assert.deepEqual(readdirSync(temp).sort(), ['archive.tar', 'calls'])
    const said = stdout + stderr
    for (const secret of ['PRIVATE KEY', 'issuer-secret']) assert.ok(!said.includes(secret))
    return { status, said, uploads: readFileSync(calls, 'utf8').split('\n').filter(l => l.startsWith('xcrun altool --upload-app')).length }
  }
  const good = sign()
  assert.equal(good.status, 0, good.said)
  assert.equal(good.uploads, 1)
  assert.match(good.said, /Build 7001\.1\.1 of .* is with Apple/)
  for (const [how, says] of [
    [{ js: 'farcooler-spike-test://' }, /test build/],
    [{ bundle: 'dev.farcooler.spike.test' }, /is not com\.farcooler/],
    [{ asked: '7002.1.1' }, /is not build 7002/],
    [{ build: '7000.10.1' }, /is not above/],
    [{ extra: 'PlugIns' }, /holds PlugIns/],
    [{ link: '../../../../..' }, /links outside/],
    [{ link: '/etc' }, /links outside/],
    [{ T_SIGNED_AS: 'other' }, /signed as another app/],
    [{ T_EXPORT: 'Cloud signing permission error' }, /not an Admin key/],
  ]) {
    const { status, said, uploads } = sign(how)
    assert.notEqual(status, 0, JSON.stringify(how))
    assert.match(said, says)
    assert.equal(uploads, 0, JSON.stringify(how))
  }
  // altool that says it failed, and ends with 0.
  const failed = sign({ T_UPLOAD: 'UPLOAD FAILED with 1 error' })
  assert.notEqual(failed.status, 0)
  assert.match(failed.said, /The upload failed/)
})
