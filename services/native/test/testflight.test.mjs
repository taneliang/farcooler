// The TestFlight lane (ov-2067) against a stand-in for App Store Connect, and
// its signing script against stand-ins for Apple's tools. What only Apple can
// say, that it signs and takes the app, is not shown here.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { BUNDLE_ID, certificateIn, check, claims, compare, EXTENSION_ID, extensionClaims, extensionFaults, exportOptions, guard, reader, signedFaults, summary, token, verdict } from '../scripts/testflight.mjs'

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
  bundleIds: [{ id: 'b', attributes: { identifier: BUNDLE_ID } }, { id: 'n', attributes: { identifier: EXTENSION_ID } }],
  'bundleIds/b/bundleIdCapabilities': ['PUSH_NOTIFICATIONS', 'ASSOCIATED_DOMAINS'].map(capabilityType => ({ attributes: { capabilityType } })),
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
    [{ users: 403 }, {}, 'The key’s role', /not an Admin key/],
    [{ 'bundleIds/b/bundleIdCapabilities': [] }, {}, 'Capabilities the app claims', /Push Notifications, Associated Domains/],
    // What passkeys on an iPhone need (ov-2053).
    [{ 'bundleIds/b/bundleIdCapabilities': [{ attributes: { capabilityType: 'PUSH_NOTIFICATIONS' } }] }, {}, 'Capabilities the app claims', /: Associated Domains$/],
  ]
  for (const [answers, more, what, says] of cases) {
    const { rows, at } = await run(answers, more)
    assert.deepEqual(stops(rows), [what])
    assert.match(at(what).says, says)
    assert.match(summary(rows), /Not ready to upload/)
    assert.ok(!summary(rows).includes('Private Person'))
  }
  const { rows, at } = await run({ betaGroups: [] })
  assert.match(at('Internal testing').says, /No group/)
  assert.equal(verdict(rows), 'ready')
})

test('what an upload needs and could not be read is never called ready', async () => {
  for (const [path, what] of [
    ['users', 'The key’s role'], ['bundleIds', 'Bundle ID'], ['bundleIds/b/bundleIdCapabilities', 'Capabilities the app claims'], ['builds', 'Highest build uploaded'],
  ]) for (const status of path === 'users' ? [500] : [403, 500]) {
    const { rows, at } = await run({ [path]: status })
    assert.equal(at(what).state, 'unknown', path)
    assert.deepEqual(stops(rows), [])
    assert.equal(verdict(rows), 'unknown')
    assert.match(summary(rows), /could not be told/)
    assert.doesNotMatch(summary(rows), /Ready to upload|Nothing below/)
    assert.ok(summary(rows).includes(`Not known: ${what}`))
  }
  // The first look at `apps` tries the key; the second is the app record's.
  let looks = 0
  const good = apple(ready), bad = apple({ apps: 403 })
  const record = await check(env, { fetcher: (url, init) => (new URL(url).pathname === '/v1/apps' && looks++ ? bad : good)(url, init) })
  assert.equal(record.find(r => r.what === 'App record').state, 'unknown')
  assert.equal(verdict(record), 'unknown')
  // A bundle ID that could not be read is not one that isn't there.
  const { at } = await run({ bundleIds: 403 })
  assert.match(at('Profile').says, /^Not looked at/)
  assert.match(at('Capabilities').says, /^Not looked at/)
  assert.match((await run({ bundleIds: [] })).at('Profile').says, /^None/)
  // Not needed to upload, so it stops nothing.
  assert.equal(verdict((await run({ 'bundleIds/b/profiles': 403, betaGroups: 403, certificates: 403 })).rows), 'ready')
})

test('the check ends with 0 only when an upload can work', () => {
  const exit = (name, answers) => {
    const stub = join(scratch, `${name}.mjs`)
    writeFileSync(stub, `const answers = ${JSON.stringify({ ...ready, ...answers })}
globalThis.fetch = async url => { const a = answers[new URL(url).pathname.slice(4)]; return typeof a === 'number' ? Response.json({}, { status: a }) : Response.json({ data: a ?? [] }) }\n`)
    return spawnSync(process.execPath, [`--import=${stub}`, join(app, 'scripts/testflight.mjs'), 'check'], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } }).status
  }
  assert.equal(exit('ready', {}), 0)
  assert.equal(exit('role', { users: 403 }), 1)
  assert.equal(exit('bundle', { bundleIds: 403 }), 1)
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
  const good = { 'application-identifier': `${TEAM}.${BUNDLE_ID}`, 'get-task-allow': false, ...claims(TEAM), 'aps-environment': 'production' }
  assert.deepEqual(signedFaults(good, TEAM), [])
  assert.equal(signedFaults({ ...good, 'get-task-allow': true }, TEAM).length, 1)
  assert.match(signedFaults({ ...good, 'aps-environment': 'development' }, TEAM).join(), /test servers/)
  assert.equal(signedFaults({ ...good, 'application-identifier': 'OTHER.app' }, TEAM).length, 1)
  assert.match(signedFaults({ 'application-identifier': good['application-identifier'] }, TEAM).join(), /keychain-access-groups.*aps-environment.*associated-domains/)
  assert.match(signedFaults({ ...good, 'keychain-access-groups': [`${TEAM}.*`] }, TEAM).join(), /other Keychain groups/)
  assert.equal(exportOptions(TEAM).testFlightInternalTestingOnly, true)
})

test('the notification extension is signed as itself and holds the notices\' Keychain group alone (ov-2075)', async () => {
  const good = { 'application-identifier': `${TEAM}.${EXTENSION_ID}`, 'com.apple.developer.team-identifier': TEAM, 'get-task-allow': false, 'beta-reports-active': true, ...extensionClaims(TEAM) }
  assert.deepEqual(extensionFaults(good, TEAM), [])
  assert.match(extensionFaults({ ...good, 'get-task-allow': true }, TEAM).join(), /for development/)
  assert.match(extensionFaults({ ...good, 'application-identifier': `${TEAM}.${BUNDLE_ID}` }, TEAM).join(), /as another app/)
  assert.match(extensionFaults({ ...good, 'keychain-access-groups': claims(TEAM)['keychain-access-groups'] }, TEAM).join(), /other Keychain groups/)
  assert.match(extensionFaults({ ...good, 'aps-environment': 'production' }, TEAM).join(), /aps-environment, which it does not claim/)
  // What prebuild writes (notify-extension.js), with the team filled in as Xcode does.
  const { appGroups, bundleId, extensionEntitlements } = createRequire(import.meta.url)('../notify-extension.js')
  assert.equal(bundleId(BUNDLE_ID), EXTENSION_ID)
  for (const [team, prefix] of [[undefined, undefined], [`${TEAM}\n`, `${TEAM}.`]]) {
    assert.deepEqual(claims(team)['keychain-access-groups'], appGroups(BUNDLE_ID, prefix))
    assert.deepEqual(extensionClaims(team), extensionEntitlements(BUNDLE_ID, prefix))
  }
  // Not registered yet is no fault: the upload has Apple do it.
  const { at, rows } = await run({ bundleIds: ready.bundleIds.slice(0, 1) })
  assert.match(at('Notification extension').says, /not registered yet/)
  assert.equal(verdict(rows), 'ready')
})

test('a build with no committed certificate takes no updates, and one with it pins it', () => {
  const config = () => JSON.parse(execFileSync('npx', ['expo', 'config', '--json', '--type', 'public'], { cwd: app, encoding: 'utf8' })).updates
  const { enabled, codeSigningCertificate } = config()
  if (existsSync(join(app, 'certs/certificate.pem'))) assert.ok(codeSigningCertificate && enabled !== false)
  else assert.ok(!codeSigningCertificate && enabled === false)
})

test('signing runs on an ordinary Mac, and the same way on xcode-27 if that one refuses the archive (ov-2163)', () => {
  const workflow = readFileSync(resolve(app, '../../.github/workflows/testflight.yml'), 'utf8')
  const job = name => workflow.match(new RegExp(`\\n  ${name}:\\n((?:    .*\\n|\\n)+)`))[1].trimEnd()
  const steps = name => job(name).split('\n    steps:\n')[1]
  assert.match(job('archive'), /^    runs-on: xcode-27$/m)
  assert.match(job('sign'), /^    runs-on: macos-latest$/m)
  assert.match(job('sign-again'), /^    runs-on: xcode-27$/m)
  assert.match(job('sign-again'), /if: .* && needs\.sign\.outputs\.refused == 'true' \}\}$/m)
  for (const name of ['sign', 'sign-again']) assert.match(job(name), /^    environment: release$/m)
  assert.equal(steps('sign').replace('          OTHER_MAC: xcode-27\n', ''), steps('sign-again'))
  assert.notEqual(steps('sign'), steps('sign-again'))
  // Only an upload is recorded, whichever job made it.
  assert.match(job('record'), /\(needs\.sign\.outputs\.uploaded == 'true' \|\| needs\.sign-again\.outputs\.uploaded == 'true'\) \}\}$/m)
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
    inner = a[-1].endswith('.appex')
    if not inner: e['aps-environment'] = 'production'
    if inner and os.environ.get('T_INNER'): e[os.environ['T_INNER']] = True
    e['application-identifier'] = os.environ['APPLE_TEAM_ID'] + '.' + os.environ['T_SIGNED_AS'] + ('.notify' if inner else '')
    sys.stdout.buffer.write(plistlib.dumps(e))
elif '--entitlements' in a: open(os.path.join(a[-1], 'signed'), 'wb').write(open(a[a.index('--entitlements') + 1], 'rb').read())`,
  xcodebuild: `import glob, os, shutil, sys
a = sys.argv[1:]
arg = lambda n: a[a.index(n) + 1]
assert os.path.exists(arg('-authenticationKeyPath'))
if os.environ.get('T_EXPORT'): print('error: ' + os.environ['T_EXPORT'] + ' (Private Person, TEAM123456)'); sys.exit(70)
stage = arg('-exportPath') + '/stage'
shutil.copytree(glob.glob(arg('-archivePath') + '/Products/Applications/*.app')[0], stage + '/Payload/FarCooler.app')
shutil.make_archive(arg('-exportPath') + '/FarCooler', 'zip', stage)
os.rename(arg('-exportPath') + '/FarCooler.zip', arg('-exportPath') + '/FarCooler.ipa')`,
  xcrun: `import os; print(os.environ.get('T_UPLOAD', 'No errors uploading'))
sys.exit(int(os.environ.get('T_UPLOAD_EXIT', '0')))`,
  sleep: '',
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
  const info = (bundle, build) => `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundleVersion</key><string>${build}</string></dict></plist>`
  const sign = ({ build = '7001.1.1', asked = build, bundle = BUNDLE_ID, js = 'the app', extra, link, notify = `${bundle}.notify`, notifyBuild = build, ...more } = {}) => {
    const temp = join(scratch, `run-${n++}`)
    const at = join(temp, 'FarCooler.xcarchive/Products/Applications/FarCooler.app')
    mkdirSync(join(at, 'Frameworks/React.framework'), { recursive: true })
    if (notify) {
      mkdirSync(join(at, 'PlugIns/FarCoolerNotify.appex'), { recursive: true })
      writeFileSync(join(at, 'PlugIns/FarCoolerNotify.appex/Info.plist'), info(notify, notifyBuild))
    }
    if (extra) mkdirSync(join(at, extra))
    if (link) symlinkSync(link, join(at, 'Frameworks/Out.framework'))
    writeFileSync(join(at, 'main.jsbundle'), js)
    writeFileSync(join(at, 'Info.plist'), info(bundle, build))
    execFileSync('tar', ['-cf', join(temp, 'archive.tar'), '-C', temp, 'FarCooler.xcarchive'])
    rmSync(join(temp, 'FarCooler.xcarchive'), { recursive: true })
    const [calls, output] = [join(temp, 'calls'), join(temp, 'output')]
    writeFileSync(calls, '')
    writeFileSync(output, '')
    const { status, stdout, stderr } = spawnSync(join(app, 'scripts/testflight-sign.sh'), [join(temp, 'archive.tar'), asked], { encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: temp, RUNNER_TEMP: temp, GITHUB_OUTPUT: output, NODE_OPTIONS: `--import=${stub}`, T_CALLS: calls, T_SIGNED_AS: BUNDLE_ID, ...env, ...more } })
    // The key and everything made on the way are gone, whatever happened.
    assert.deepEqual(readdirSync(temp).sort(), ['archive.tar', 'calls', 'output'])
    const said = stdout + stderr
    for (const secret of ['PRIVATE KEY', 'issuer-secret', 'KEYID12345', TEAM, 'Private Person', 'private@']) assert.ok(!said.includes(secret), `${secret} in ${said}`)
    return { status, said, output: readFileSync(output, 'utf8'), uploads: readFileSync(calls, 'utf8').split('\n').filter(l => l.startsWith('xcrun altool --upload-app')).length }
  }
  const good = sign()
  assert.equal(good.status, 0, good.said)
  assert.equal(good.uploads, 1)
  assert.equal(good.output, 'uploaded=true\n')
  assert.match(good.said, /Build 7001\.1\.1 of .* is with Apple/)
  // Secrets pasted with a newline after them, as the check takes them.
  const pasted = sign({ APP_STORE_KEY_ID: 'KEYID12345\n', APP_STORE_ISSUER_ID: 'issuer-secret\n', APPLE_TEAM_ID: `${TEAM}` })
  assert.equal(pasted.status, 0, pasted.said)
  for (const [how, says] of [
    [{ js: 'farcooler-spike-test://' }, /test build/],
    [{ bundle: 'dev.farcooler.spike.test' }, /is not com\.farcooler/],
    [{ asked: '7002.1.1' }, /is not build 7002/],
    [{ build: '7000.10.1' }, /is not above/],
    [{ extra: 'Watch' }, /holds Watch/],
    [{ extra: 'PlugIns/Other.appex' }, /holds another extension/],
    [{ extra: 'PlugIns/FarCoolerNotify.appex/Frameworks' }, /extension holds Frameworks/],
    [{ notify: null }, /has no notification extension/],
    [{ notify: `${BUNDLE_ID}.other` }, /extension is not com\.farcooler/],
    [{ notifyBuild: '1' }, /extension is not build 7001/],
    [{ T_INNER: 'aps-environment' }, /extension is signed with aps-environment/],
    [{ link: '../../../../..' }, /links outside/],
    [{ link: '/etc' }, /links outside/],
    [{ T_SIGNED_AS: 'other' }, /signed as another app/],
    [{ T_EXPORT: 'Cloud signing permission error' }, /not an Admin key/],
    [{ T_EXPORT: 'No profiles for x were found' }, /there is no profile for com\.farcooler[^]*failed three times/],
    [{ T_EXPORT: 'something new' }, /a reason this script doesn't know/],
  ]) {
    const { status, said, output, uploads } = sign(how)
    assert.notEqual(status, 0, JSON.stringify(how))
    assert.match(said, says)
    assert.equal(uploads, 0, JSON.stringify(how))
    assert.equal(output, '')
  }
  // An older Xcode that won't export the archive leaves it to xcode-27 (ov-2163).
  const refused = sign({ T_EXPORT: 'something new', OTHER_MAC: 'xcode-27' })
  assert.deepEqual([refused.status, refused.output, refused.uploads], [0, 'refused=true\n', 0], refused.said)
  assert.match(refused.said, /Nothing was uploaded[^]*on xcode-27/)
  // No other Mac mends the account, the network or a wrongly signed app, so those still fail.
  for (const how of [{ T_EXPORT: 'No profiles for x were found' }, { T_EXPORT: 'Cloud signing permission error' }, { T_EXPORT: 'network connection lost' },
    { T_SIGNED_AS: 'other' }, { T_INNER: 'aps-environment' }, { T_UPLOAD: 'UPLOAD FAILED' }]) {
    const { status, output } = sign({ ...how, OTHER_MAC: 'xcode-27' })
    assert.notEqual(status, 0, JSON.stringify(how))
    assert.equal(output, '')
  }
  // altool that says it failed, whatever it ends with, and one that says neither.
  for (const [how, says] of [
    [{ T_UPLOAD: 'UPLOAD FAILED with 1 error' }, /The upload failed/],
    [{ T_UPLOAD: '*** Error: Private Person must act. Redundant Binary Upload ERROR ITMS-90189' }, /already there[^]*error number: 90189[^]*The upload failed/],
    [{ T_UPLOAD: 'Private Person private@example.com failed', T_UPLOAD_EXIT: '1' }, /doesn't know[^]*The upload failed/],
    [{ T_UPLOAD: 'Upload limit reached (90382)', T_UPLOAD_EXIT: '1' }, /daily upload limit/],
    [{ T_UPLOAD: 'Private Person' }, /did not say whether it took the build/],
  ]) {
    const { status, said } = sign(how)
    assert.notEqual(status, 0, JSON.stringify(how))
    assert.match(said, says)
    assert.doesNotMatch(said, /is with Apple/)
  }
})
