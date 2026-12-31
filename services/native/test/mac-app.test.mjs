// The signed Mac app (ov-2264), with no Mac and no key of Apple's: what it claims, which profile will do, and the
// signing and opening scripts on stand-ins for macOS's tools. They are ours, so a green run here says the scripts refuse
// what they should, and nothing about macOS. mac-app.yml is the real one.

import assert from 'node:assert/strict'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { check, claims, extensionClaims, profileFaults, readProfile, ready, signedFaults, summary, updates } from '../scripts/mac-app.mjs'
import { clean, makeProfiles } from '../scripts/mac-profiles.mjs'
import { appcast, verdict } from '../scripts/mac-update-proof.mjs'
import { BUNDLE_ID, EXTENSION_ID, plist } from '../scripts/testflight.mjs'

const app = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-mac-app-'))
after(() => rmSync(scratch, { recursive: true, force: true }))
const TEAM = 'TEAM123456'
const PUSH = 'com.apple.developer.aps-environment', DOMAINS = 'com.apple.developer.associated-domains'

/// A certificate, its .p12 as the secret holds it, and what Apple's profiles are signed with here.
const openssl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'ignore'] })
function certificate(name, subject) {
  const [key, pem, p12] = ['key', 'pem', 'p12'].map(kind => join(scratch, `${name}.${kind}`))
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '90', '-subj', subject, '-keyout', key, '-out', pem)
  openssl('pkcs12', '-export', '-inkey', key, '-in', pem, '-out', p12, '-passout', 'pass:word')
  return { key, pem, p12: readFileSync(p12).toString('base64'), der: openssl('x509', '-in', pem, '-outform', 'DER') }
}
const mine = certificate('mine', '/CN=Developer ID Application: Private Person (TEAM123456)')
const other = certificate('other', '/CN=Developer ID Application: Private Person (TEAM123456)')

/// A profile as Apple's site gives it: a property list in a signature.
function profile(id, { der = mine.der, entitlements = {}, until = '2044-01-01T00:00:00Z', all = true } = {}) {
  const extension = id === EXTENSION_ID
  const allows = { 'com.apple.application-identifier': `${TEAM}.${id}`, 'application-identifier': `${TEAM}.${id}`, 'com.apple.developer.team-identifier': TEAM,
    'keychain-access-groups': [`${TEAM}.*`], ...(extension ? {} : { [PUSH]: 'production', [DOMAINS]: '*' }), ...entitlements }
  for (const [key, value] of Object.entries(allows)) if (value === null) delete allows[key]
  const text = plist({ Entitlements: allows, ...(all ? { ProvisionsAllDevices: true } : {}) })
    .replace(/<\/dict><\/plist>\n$/, `<key>ExpirationDate</key><date>${until}</date><key>DeveloperCertificates</key><array><data>${der.toString('base64')}</data></array></dict></plist>`)
  const file = join(scratch, 'profile.plist')
  writeFileSync(file, text)
  return openssl('cms', '-sign', '-nodetach', '-binary', '-in', file, '-signer', mine.pem, '-inkey', mine.key, '-outform', 'DER')
}

const appleKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' })
const env = {
  APP_STORE_KEY_ID: 'KEYID12345', APP_STORE_ISSUER_ID: 'issuer-secret', APP_STORE_KEY_P8: appleKey, APPLE_TEAM_ID: TEAM, MACOS_CERTIFICATE: mine.p12,
  MACOS_CERTIFICATE_PASSWORD: 'word', MACOS_SIGN_IDENTITY: 'Developer ID Application: Private Person (TEAM123456)', APPLE_ID: 'private@example.com', APPLE_APP_PASSWORD: 'app-password',
}
const given = (bytes, profileType = 'MAC_CATALYST_APP_DIRECT') => ({ attributes: { profileType, profileState: 'ACTIVE', createdDate: '2026-12-31', profileContent: bytes.toString('base64') } })
/// App Store Connect and the passkeys' host, as answers by path.
const answers = ({ forApp = [given(profile(BUNDLE_ID))], forNotify = [given(profile(EXTENSION_ID))], apps = [`${TEAM}.${BUNDLE_ID}`] } = {}) => ({
  bundleIds: [{ id: 'A', attributes: { identifier: BUNDLE_ID } }, { id: 'N', attributes: { identifier: EXTENSION_ID } }], 'bundleIds/A/profiles': forApp, 'bundleIds/N/profiles': forNotify, apps,
})
const fetcher = said => async (url, options) => {
  const { hostname, pathname } = new URL(url)
  assert.equal(options.method ?? 'GET', 'GET')
  return Response.json(hostname === 'api.appstoreconnect.apple.com' ? { data: said[pathname.slice(4)] } : { webcredentials: { apps: said.apps } })
}

test('what the Mac app claims is the iPhone app’s, by the Mac’s names', () => {
  const read = readProfile(profile(BUNDLE_ID))
  const claimed = claims(TEAM, read)
  assert.deepEqual(claimed, {
    'com.apple.application-identifier': `${TEAM}.${BUNDLE_ID}`, 'application-identifier': `${TEAM}.${BUNDLE_ID}`, 'com.apple.developer.team-identifier': TEAM,
    'keychain-access-groups': [`${TEAM}.${BUNDLE_ID}`, `${TEAM}.${BUNDLE_ID}.notices`], [PUSH]: 'production',
    [DOMAINS]: ['webcredentials:app.canary.farcooler.com', 'webcredentials:app.farcooler.com'], 'com.apple.security.device.camera': true,
  })
  // The extension is sandboxed, as macOS asks, and reads the notice keys alone.
  assert.deepEqual(extensionClaims(TEAM, readProfile(profile(EXTENSION_ID, { entitlements: { 'application-identifier': null } }))), {
    'com.apple.application-identifier': `${TEAM}.${EXTENSION_ID}`, 'com.apple.developer.team-identifier': TEAM,
    'keychain-access-groups': [`${TEAM}.${BUNDLE_ID}.notices`], 'com.apple.security.app-sandbox': true,
  })
  assert.deepEqual(signedFaults(claimed, claimed), [])
  assert.deepEqual(signedFaults({ ...claimed, [PUSH]: 'development', 'get-task-allow': true, [DOMAINS]: undefined }, claimed),
    [`${PUSH} is signed with another value`, `${DOMAINS} is signed with another value`, 'get-task-allow is not claimed'])
})

test('a profile that would have macOS stop the app is refused, in words', () => {
  const faults = (options, id = BUNDLE_ID, context = {}) => profileFaults(readProfile(profile(id, options)), { id, team: TEAM, extension: id === EXTENSION_ID, ...context }).join()
  assert.equal(faults(), '')
  assert.equal(faults({}, EXTENSION_ID), '')
  assert.match(faults({ entitlements: { 'application-identifier': `${TEAM}.other` } }), /not for com\.farcooler/)
  assert.match(faults({ entitlements: { 'com.apple.application-identifier': null, 'application-identifier': null } }), /not for com\.farcooler/)
  assert.match(faults({ all: false }), /not a Developer ID profile/)
  assert.match(faults({ until: '2020-01-01T00:00:00Z' }), /expired/)
  assert.match(faults({ entitlements: { 'keychain-access-groups': ['ANOTHER.*'] } }), /Keychain groups/)
  assert.match(faults({ entitlements: { [PUSH]: null } }), /doesn’t allow push/)
  assert.match(faults({ entitlements: { [DOMAINS]: null } }), /associated domain/)
})

test('the check says yes only when the app can be signed, and names no one', async () => {
  const run = async (said, more = {}) => { const rows = await check({ ...env, ...more }, { fetcher: fetcher(answers(said)) }); return { ok: ready(rows), text: summary(rows) } }
  const good = await run()
  assert.ok(good.ok, good.text)
  assert.match(good.text, /App Attest/)
  for (const [said, more, what] of [
    [{ forApp: [] }, {}, /None for com\.farcooler\.ios\.canary\. Make/],
    [{ forNotify: [given(profile(EXTENSION_ID), 'IOS_APP_STORE')] }, {}, /None for com\.farcooler\.ios\.canary\.notify/],
    [{ forApp: [given(profile(BUNDLE_ID, { der: other.der }))] }, {}, /another certificate/],
    [{ apps: [] }, {}, /doesn’t name this app/],
    [{}, { APPLE_ID: '' }, /Not set in the release environment: APPLE_ID/],
    [{}, { MACOS_CERTIFICATE_PASSWORD: 'wrong' }, /can’t be opened/],
  ]) {
    const { ok, text } = await run(said, more)
    assert.equal(ok, false)
    assert.match(text, what)
    for (const secret of ['Private Person', 'private@', 'KEYID12345', 'issuer-secret', TEAM]) assert.ok(!text.includes(secret), secret)
  }
  // An older profile with a fault doesn't hide a good one.
  assert.ok((await run({ forApp: [given(profile(BUNDLE_ID, { der: other.der })), given(profile(BUNDLE_ID))] })).ok)
})

/// Apple with a memory: what is made is there afterwards. `refuse` answers a request with an error, or throws.
function standIn({ certificates = [other.der, mine.der], refuse = () => null, ...said } = {}) {
  const has = answers({ forApp: [], forNotify: [], ...said }), made = [], asked = []
  has.certificates = certificates.map((der, n) => ({ id: `C${n}`, type: 'certificates', attributes: { certificateContent: der.toString('base64') } }))
  const fetcher = async (url, { method = 'GET', body } = {}) => {
    const { hostname, pathname, searchParams } = new URL(url), path = pathname.slice(4)
    if (hostname !== 'api.appstoreconnect.apple.com') return Response.json({ webcredentials: { apps: has.apps } })
    asked.push(`${method} ${path}`)
    const request = body && JSON.parse(body), refused = refuse(method, path, request)
    if (refused) return Response.json({ errors: refused.errors }, { status: refused.status })
    if (path === 'certificates') assert.equal(searchParams.get('filter[certificateType]'), 'DEVELOPER_ID_APPLICATION,DEVELOPER_ID_APPLICATION_G2')
    if (method === 'GET') return Response.json({ data: has[path] })
    // Nothing is sent to Apple but this.
    assert.equal(`${method} ${path}`, 'POST profiles')
    made.push(request)
    const bundle = has.bundleIds.find(b => b.id === request.data.relationships.bundleId.data.id)
    const one = given(profile(bundle.attributes.identifier), request.data.attributes.profileType)
    one.attributes.name = request.data.attributes.name
    has[`bundleIds/${bundle.id}/profiles`].push(one)
    return Response.json({ data: one }, { status: 201 })
  }
  const run = async (more = {}) => {
    const lines = []
    const ok = await makeProfiles({ ...env, ...more }, { fetcher, say: line => lines.push(line) }), text = lines.join('\n')
    for (const secret of ['Private Person', 'private@', 'KEYID12345', 'issuer-secret', TEAM, 'PRIVATE KEY', 'eyJ', 'app-password']) assert.ok(!text.includes(secret), `${secret} in ${text}`)
    for (const content of Object.values(has).flat().map(x => x.attributes?.profileContent).filter(Boolean)) assert.ok(!text.includes(content.slice(0, 40)))
    return { ok, text }
  }
  return { run, made, asked, fetcher }
}

test('both profiles are made once, for the certificate in the secret, and pass the check', async () => {
  const apple = standIn(), first = await apple.run()
  assert.ok(first.ok, first.text)
  assert.equal(first.text.match(/^Made “/gm).length, 2)
  // Every field, as Apple's reference for ProfileCreateRequest has them (reports/ov-2264/README.md).
  assert.deepEqual(apple.made.map(({ data: { attributes: { name, ...attributes }, ...data } }) => { assert.match(name, /^Far Cooler Mac (app|notify) \d{14}$/); return { ...data, attributes } }),
    ['A', 'N'].map(id => ({ type: 'profiles', attributes: { profileType: 'MAC_CATALYST_APP_DIRECT' }, relationships: { bundleId: { data: { type: 'bundleIds', id } }, certificates: { data: [{ type: 'certificates', id: 'C1' }] } } })))
  assert.ok(ready(await check(env, { fetcher: apple.fetcher })))
  const second = await apple.run()
  assert.ok(second.ok)
  assert.equal(second.text.match(/There is a good profile/g).length, 2)
  assert.equal(apple.made.length, 2)
})

test('only the profile that is missing is made', async () => {
  const apple = standIn({ forApp: [given(profile(BUNDLE_ID, { der: other.der })), given(profile(BUNDLE_ID), 'MAC_APP_DIRECT')] }), { ok, text } = await apple.run()
  assert.ok(ok, text)
  assert.deepEqual(apple.made.map(m => m.data.relationships.bundleId.data.id), ['N'])
})

test('a profile with a fault is named, and then nothing is made or deleted', async () => {
  const bad = given(profile(EXTENSION_ID, { der: other.der }))
  bad.attributes.name = 'Mac notices'
  const apple = standIn({ forNotify: [bad] }), { ok, text } = await apple.run()
  assert.equal(ok, false)
  assert.match(text, /::error::Nothing was made.*“Mac notices”, for com\.farcooler\.ios\.canary\.notify, is for another certificate.*Delete it at/)
  assert.ok(apple.asked.every(request => request.startsWith('GET ')), apple.asked.join())
})

test('with no certificate of Apple’s that matches, or no bundle ID, nothing is made', async () => {
  for (const [how, more, says] of [
    [{ certificates: [other.der] }, {}, /Apple lists no Developer ID Application certificate that matches/],
    [{ certificates: [] }, {}, /Apple lists no Developer ID Application certificate that matches/],
    [{}, { MACOS_CERTIFICATE_PASSWORD: 'wrong' }, /can’t be opened/],
    [{}, { APP_STORE_KEY_P8: 'not a key' }, /APP_STORE_KEY_P8 is not a private key/],
    [{}, { APPLE_TEAM_ID: '' }, /Not set in the release environment: APPLE_TEAM_ID/],
    [{ refuse: (_, path) => path === 'bundleIds' && { status: 200 } }, {}, /could not be had or read/],
  ]) {
    const apple = standIn(how), { ok, text } = await apple.run(more)
    assert.equal(ok, false)
    assert.match(text, says)
    assert.ok(apple.asked.every(request => request.startsWith('GET ')))
  }
  const apple = standIn(), gone = async (url, init) => new URL(url).pathname === '/v1/bundleIds' ? Response.json({ data: [] }) : apple.fetcher(url, init)
  const lines = []
  assert.equal(await makeProfiles(env, { fetcher: gone, say: line => lines.push(line) }), false)
  assert.match(lines.join(), /com\.farcooler\.ios\.canary is not registered/)
  assert.equal(apple.made.length, 0)
})

test('a refusal says the request, Apple’s status, code and words, and the way by hand', async () => {
  const words = { status: '403', code: 'FORBIDDEN_ERROR', title: 'Not allowed.', detail: `Private Person (${TEAM}), private@example.com, may not.\n::warning::x ${'Q'.repeat(60)}` }
  const post = standIn({ refuse: method => method === 'POST' && { status: 403, errors: [words] } }), refused = await post.run()
  assert.equal(refused.ok, false)
  assert.match(refused.text, /^::error::Apple refused POST \/v1\/profiles \(MAC_CATALYST_APP_DIRECT, for com\.farcooler\.ios\.canary\) with 403\. FORBIDDEN_ERROR: Not allowed\. \[hidden\].* may not\..*The owner can make the profile by hand/m)
  assert.doesNotMatch(refused.text, /::warning|QQQQ/)
  // It asks once: another type wouldn't change this answer.
  assert.equal(post.asked.filter(request => request.startsWith('POST')).length, 1)
  const list = await standIn({ refuse: (_, path) => path === 'certificates' && { status: 401, errors: [{ code: 'NOT_AUTHORIZED', title: 'No.' }] } }).run()
  assert.match(list.text, /Apple refused GET \/v1\/certificates with 401\. NOT_AUTHORIZED: No\..*by hand/)
  assert.match((await standIn({ refuse: method => method === 'POST' && { status: 500 } }).run()).text, /with 500\. It gave no reason/)
  const silent = standIn({ refuse: method => { if (method === 'POST') throw new TypeError('fetch failed') } })
  assert.match((await silent.run()).text, /may or may not be made\. Run this again/)
  assert.equal(silent.asked.filter(request => request.startsWith('POST')).length, 1)
})

test('the plain Mac type is asked for only when Apple refuses the Catalyst one as a type', async () => {
  const wrong = { status: 409, errors: [{ code: 'ENTITY_ERROR.ATTRIBUTE.INVALID', title: 'Wrong.', detail: 'Not this type', source: { pointer: '/data/attributes/profileType' } }] }
  const apple = standIn({ refuse: (method, _, body) => method === 'POST' && body.data.attributes.profileType === 'MAC_CATALYST_APP_DIRECT' && wrong }), { ok, text } = await apple.run()
  assert.ok(ok, text)
  assert.match(text, /with 409\. ENTITY_ERROR\.ATTRIBUTE\.INVALID: Wrong\. Not this type\. Trying MAC_APP_DIRECT/)
  assert.deepEqual(apple.made.map(m => m.data.attributes.profileType), ['MAC_APP_DIRECT', 'MAC_APP_DIRECT'])
  const both = standIn({ refuse: method => method === 'POST' && wrong })
  assert.equal((await both.run()).ok, false)
  assert.equal(both.asked.filter(request => request.startsWith('POST')).length, 2)
  assert.doesNotMatch(clean('a | `b`\r\n<c>'), /[|`<>\r\n]/)
})

test('the command ends with the check’s own table, whether or not it could make them', async () => {
  const run = async (name, forApp, forNotify) => {
    const stub = join(scratch, `${name}.mjs`), page = join(scratch, `${name}.md`)
    writeFileSync(stub, `const answers = ${JSON.stringify({ ...answers({ forApp, forNotify }), certificates: [] })}
globalThis.fetch = async url => { const { hostname, pathname } = new URL(url); return Response.json(hostname.startsWith('api.') ? { data: answers[pathname.slice(4)] } : { webcredentials: { apps: answers.apps } }) }\n`)
    const ran = await said(process.execPath, [`--import=${stub}`, join(app, 'scripts/mac-profiles.mjs')], { env: { PATH: process.env.PATH, FARCOOLER_SCRATCH: scratch, GITHUB_STEP_SUMMARY: page, ...env } })
    return { ...ran, page: readFileSync(page, 'utf8') }
  }
  const good = await run('there', [given(profile(BUNDLE_ID))], [given(profile(EXTENSION_ID))])
  const table = summary(await check(env, { fetcher: fetcher(answers()) }))
  assert.equal(good.status, 0, good.stdout + good.stderr)
  assert.ok(good.stdout.endsWith(table) && good.page.endsWith(table), good.stdout)
  const none = await run('none', [], [])
  assert.equal(none.status, 1)
  assert.match(none.stdout, /::error::Apple lists no[^]*\| ❌ \| Profile for the app \| None for/)
})

const said = (file, args, options) => new Promise(done => execFile(file, args, { encoding: 'utf8', ...options }, (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr })))

/// macOS's tools, as far as the scripts use them. Each call is written down.
const TOOLS = {
  plutil: `import json, plistlib
if a[0] == '-extract': print(plistlib.load(open(a[-1], 'rb'))[a[1]])
else: json.dump(plistlib.loads(sys.stdin.buffer.read()), open(a[a.index('-o') + 1], 'w'))`,
  codesign: `import plistlib
if os.environ.get('T_STEP') and a[-1].endswith(os.environ['T_STEP']) and '--sign' in a: print(os.environ['MACOS_SIGN_IDENTITY']); sys.exit(1)
if a[0] == '-d':
    e = plistlib.load(open(os.path.join(a[-1], 'Contents/signed'), 'rb'))
    if os.environ.get('T_LOST'): e.pop(os.environ['T_LOST'], None)
    sys.stdout.buffer.write(plistlib.dumps(e))
elif '--entitlements' in a: open(os.path.join(a[-1], 'Contents/signed'), 'wb').write(open(a[a.index('--entitlements') + 1], 'rb').read())`,
  lipo: `print(os.environ.get('T_ARCHS', 'arm64'))`,
  security: '',
  ditto: `import shutil
if '-x' in a: shutil.unpack_archive(a[-2], a[-1], 'zip')
else: shutil.make_archive(a[-1][:-4], 'zip', os.path.dirname(a[-2]), os.path.basename(a[-2]))`,
  xcrun: `
if a[0] == 'notarytool': print('  status: ' + os.environ.get('T_NOTARY', 'Accepted'))
if a[0] == 'stapler' and os.environ.get('T_STAPLE'): sys.exit(65)`,
  spctl: `print(os.environ.get('T_SPCTL', 'source=Notarized Developer ID') + ' origin=Private Person')`,
  open: `import subprocess
if not os.environ.get('T_STOPS'): subprocess.Popen([os.path.join(a[-1], 'Contents/MacOS/FarCooler')], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)`,
  screencapture: `open(a[-1], 'w').write('png')`,
  sleep: `import time; time.sleep(0.05)`,
}
const bin = join(scratch, 'bin')
mkdirSync(bin)
for (const [name, code] of Object.entries(TOOLS)) {
  writeFileSync(join(bin, name), `#!/usr/bin/env python3\nimport os, sys\na = sys.argv[1:]\nif os.environ.get('T_CALLS'): open(os.environ['T_CALLS'], 'a').write(' '.join(['${name}'] + a) + '\\n')\n${code}\n`)
  chmodSync(join(bin, name), 0o755)
}
const info = (id, build) => plist({ CFBundleIdentifier: id, CFBundleVersion: build, CFBundleExecutable: 'FarCooler' })

test('the signing script leaves one notarised app, and refuses every other', async () => {
  let n = 0
  const sign = async ({ build = '9000.1.1', asked = build, id = BUNDLE_ID, js = 'the app', extra, link, forApp, ...more } = {}) => {
    const temp = join(scratch, `sign-${n++}`), at = join(temp, 'FarCooler.app/Contents'), notify = join(at, 'PlugIns/FarCoolerNotify.appex/Contents')
    for (const dir of ['MacOS', 'Resources', 'Frameworks/React.framework', 'PlugIns/FarCoolerNotify.appex/Contents', ...(extra ? [extra] : [])]) mkdirSync(join(at, dir), { recursive: true })
    writeFileSync(join(at, 'MacOS/FarCooler'), '#!/bin/sh\n')
    writeFileSync(join(at, 'Resources/main.jsbundle'), js)
    writeFileSync(join(at, 'Info.plist'), info(id, build))
    writeFileSync(join(notify, 'Info.plist'), info(EXTENSION_ID, build))
    if (link) symlinkSync(link, join(at, 'Frameworks/Out.framework'))
    execFileSync('tar', ['-cf', join(temp, 'app.tar'), '-C', temp, 'FarCooler.app'])
    rmSync(join(temp, 'FarCooler.app'), { recursive: true })
    const stub = join(temp, 'fetch.mjs'), calls = join(temp, 'calls'), out = join(temp, 'out')
    writeFileSync(stub, `const answers = ${JSON.stringify(answers(forApp ? { forApp } : {}))}\nglobalThis.fetch = async url => Response.json({ data: answers[new URL(url).pathname.slice(4)] })\n`)
    writeFileSync(calls, '')
    const { status, stdout, stderr } = await said(join(app, 'scripts/mac-sign.sh'), [join(temp, 'app.tar'), asked, out], {
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: temp, RUNNER_TEMP: temp, NODE_OPTIONS: `--import=${stub}`, T_CALLS: calls, ...env, ...more } })
    // The certificate, the profiles and all else made on the way are gone, whatever happened.
    assert.deepEqual(readdirSync(temp).filter(name => !['app.tar', 'calls', 'fetch.mjs', 'out'].includes(name)), [])
    const words = stdout + stderr
    for (const secret of ['Private Person', 'private@', 'issuer-secret', 'app-password', 'KEYID12345', TEAM, 'PRIVATE KEY']) assert.ok(!words.includes(secret), `${secret} in ${words}`)
    return { status, said: words, calls: readFileSync(calls, 'utf8').split('\n'), zip: join(out, 'FarCooler-mac.zip') }
  }
  const good = await sign()
  assert.equal(good.status, 0, good.said)
  // Until the owner makes a lasting key, every build says its updates are off.
  assert.equal(updates(), null)
  assert.match(good.said, /updates are off/)
  const signed = good.calls.filter(call => /^codesign .*--sign /.test(call))
  assert.deepEqual(signed.map(call => call.split('/').at(-1)), ['React.framework', 'FarCoolerNotify.appex', 'FarCooler.app'])
  for (const call of signed) assert.match(call, /--options runtime --timestamp/)
  assert.ok(good.calls.findIndex(call => call.startsWith('xcrun stapler staple')) > good.calls.findIndex(call => call.startsWith('xcrun notarytool submit')))
  assert.ok(good.calls.some(call => call.startsWith('security delete-keychain')))
  const inside = spawnSync('python3', ['-c', 'import sys, zipfile; print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', good.zip], { encoding: 'utf8' }).stdout
  for (const file of ['embedded.provisionprofile', 'PlugIns/FarCoolerNotify.appex/Contents/embedded.provisionprofile']) assert.ok(inside.includes(`Far Cooler.app/Contents/${file}`), inside)

  const refuses = async ([how, says, notarised = false]) => {
    const { status, said, zip, calls } = await sign(how)
    assert.notEqual(status, 0, JSON.stringify(how))
    assert.match(said, says)
    assert.equal(existsSync(zip), false, JSON.stringify(how))
    assert.equal(calls.some(call => call.startsWith('xcrun notarytool submit')), notarised, JSON.stringify(how))
  }
  const cases = [
    [{ js: 'farcooler-spike-test://' }, /test build/],
    [{ id: 'dev.farcooler.spike.test' }, /is not com\.farcooler/],
    [{ asked: '9001.1.1' }, /is not build 9001/],
    [{ T_ARCHS: 'x86_64 arm64' }, /Apple silicon alone/],
    [{ extra: 'PlugIns/Other.appex' }, /PlugIns are not/],
    [{ extra: 'PlugIns/FarCoolerUpdater.bundle' }, /PlugIns are not/],
    [{ extra: 'XPCServices' }, /holds XPCServices/],
    [{ link: '/etc' }, /links outside/],
    [{ link: '../../../..' }, /links outside/],
    [{ forApp: [] }, /profile for com\.farcooler\.ios\.canary is not there/],
    [{ forApp: [given(profile(BUNDLE_ID, { der: other.der }))] }, /another certificate/],
    [{ T_LOST: PUSH }, new RegExp(`The app: ${PUSH.replaceAll('.', '\\.')} is missing`)],
    [{ T_LOST: 'com.apple.security.app-sandbox' }, /extension: com\.apple\.security\.app-sandbox is missing/],
    [{ T_STEP: 'React.framework' }, /Signing failed/],
    [{ T_NOTARY: 'Invalid' }, /did not notarise/, true],
    [{ T_STAPLE: '1' }, /could not be stapled/, true],
  ]
  // Four at a time: each starts Node a few times.
  await Promise.all([0, 1, 2, 3].map(async lane => { for (let at = lane; at < cases.length; at += 4) await refuses(cases[at]) }))
})

test('the opening script passes an app that stays open, and no other', () => {
  let n = 0
  const open = (more = {}, program = '#!/bin/sh\nexec python3 -c "import time; time.sleep(60)" "$0"\n') => {
    const dir = join(scratch, `open-${n++}`), at = join(dir, 'Far Cooler.app/Contents')
    mkdirSync(join(at, 'MacOS'), { recursive: true })
    writeFileSync(join(at, 'Info.plist'), info(BUNDLE_ID, '1'))
    writeFileSync(join(at, 'MacOS/FarCooler'), program)
    chmodSync(join(at, 'MacOS/FarCooler'), 0o755)
    // Python's zip keeps modes only this way.
    execFileSync('python3', ['-c', 'import shutil, sys; shutil.make_archive(sys.argv[1], "gztar", sys.argv[2], "Far Cooler.app")', join(dir, 'a'), dir])
    const tools = join(dir, 'bin')
    mkdirSync(tools)
    writeFileSync(join(tools, 'ditto'), '#!/bin/sh\nexec tar -xzf "$3" -C "$4"\n')
    chmodSync(join(tools, 'ditto'), 0o755)
    const ran = spawnSync(join(app, 'scripts/mac-open.sh'), [join(dir, 'a.tar.gz'), join(dir, 'out')], { encoding: 'utf8', env: { PATH: `${tools}:${bin}:${process.env.PATH}`, HOME: dir, RUNNER_TEMP: dir, ...more } })
    assert.doesNotMatch(ran.stdout + ran.stderr, /Private Person/)
    return { status: ran.status, said: ran.stdout + ran.stderr }
  }
  const good = open()
  assert.equal(good.status, 0, good.said)
  assert.match(good.said, /still running/)
  for (const [more, program, says] of [
    [{ T_STOPS: '1' }, undefined, /never started/],
    [{ T_SPCTL: 'source=Developer ID' }, undefined, /notarised app/],
    [{ T_STAPLE: '1' }, undefined, /not stapled/],
  ]) {
    const { status, said } = open(more, program)
    assert.notEqual(status, 0)
    assert.match(said, says)
  }
})

test('the update proof needs every part of it, a refused forgery too', () => {
  const good = { fetched: true, now: '2', opens: true }, spoiled = { fetched: true, now: '1' }
  assert.equal(verdict(good, spoiled).ok, true)
  for (const [a, b] of [[{ ...good, fetched: false }, spoiled], [{ ...good, now: '1' }, spoiled], [{ ...good, opens: false }, spoiled], [good, { ...spoiled, now: '2' }], [good, { ...spoiled, fetched: false }]]) assert.equal(verdict(a, b).ok, false)
  assert.match(appcast({ url: 'u', build: 2, length: 9, signature: 's' }), /<sparkle:version>2<\/sparkle:version>[^]*length="9"[^]*edSignature="s"/)
})

test('update settings are https and a whole key, or the build stops', () => {
  const file = join(scratch, 'updates.json'), key = Buffer.alloc(32, 7).toString('base64')
  const read = value => { writeFileSync(file, JSON.stringify(value)); return updates(file) }
  assert.deepEqual(read({ feed: 'https://example.com/a.xml', key }), { SUFeedURL: 'https://example.com/a.xml', SUPublicEDKey: key, SUEnableAutomaticChecks: true, SUAutomaticallyUpdate: false, SUShowReleaseNotes: false })
  for (const bad of [{ feed: 'http://example.com/a.xml', key }, { feed: 'https://example.com/a.xml', key: 'short' }, {}]) assert.throws(() => read(bad), /needs an https/)
})

test('the workflow is the owner’s alone, and signs nowhere that runs the app’s code', () => {
  const workflow = readFileSync(resolve(app, '../../.github/workflows/mac-app.yml'), 'utf8')
  const job = name => workflow.match(new RegExp(`\\n  ${name}:\\n((?:    .*\\n|\\n)+)`))[1]
  assert.match(workflow, /^on:\n  workflow_dispatch:\n(?!  \w)/m)
  for (const name of ['check', 'core', 'build', 'sign', 'open']) assert.match(job(name), /if: \$\{\{ github\.ref == 'refs\/heads\/main' && github\.actor == github\.repository_owner && /)
  for (const name of ['core', 'build', 'open']) assert.doesNotMatch(job(name), /secrets\.|environment:/)
  // Making a profile is one step's, which only its own action starts, and nothing else runs the file that can.
  assert.match(workflow, /options: \[check, profiles, build\]\n        default: check/)
  const steps = job('check').split('\n      - ')
  assert.deepEqual(steps.filter(step => /mac-(app|profiles)\.mjs/.test(step)).map(step => [step.match(/if: (.*)/)[1], step.match(/run: (.*)/)[1]]), [
    ["${{ inputs.action == 'profiles' }}", 'node services/native/scripts/mac-profiles.mjs'], ["${{ inputs.action != 'profiles' }}", 'node services/native/scripts/mac-app.mjs check']])
  for (const name of ['core', 'build', 'sign', 'open']) assert.match(job(name), /if: .* && inputs\.action == 'build' \}\}/)
  assert.equal(workflow.split('mac-profiles.mjs').length, 2)
  assert.doesNotMatch(readFileSync(join(app, 'scripts/mac-app.mjs'), 'utf8') + readFileSync(join(app, 'scripts/testflight.mjs'), 'utf8'), /mac-profiles\.mjs'|method:\s*'(POST|PATCH|DELETE)/)
  assert.doesNotMatch(job('sign'), /npm|npx|mac-open|pod /)
  for (const name of ['build', 'sign', 'open']) assert.match(job(name), /group: mac-app-macos/)
  assert.doesNotMatch(workflow, /actions\/cache|testflight-|background-macos/)
  // The download is left only once the app has opened.
  assert.ok(job('open').indexOf('mac-open.sh') < job('open').indexOf('name: Far Cooler for Mac'))
})

test('the Mac’s pods are pinned from the same packages as the iPhone’s', () => {
  const read = file => readFileSync(join(app, file), 'utf8')
  const versions = lock => Object.fromEntries([...lock.matchAll(/^ {2}- "?([^\s"/]+) \(([\w.+-]+)\)"?:?$/gm)].map(([, name, version]) => [name, version]))
  const [mac, phone] = ['mac/Podfile.lock', 'Podfile.lock'].map(file => versions(read(file)))
  // The Mac's are more, as React Native is compiled. What both have is the same version.
  const both = Object.keys(mac).filter(name => name in phone)
  assert.ok(both.length > 80, `${both.length}`)
  for (const name of both) assert.equal(mac[name], phone[name], `${name}: write mac/ again (README.md)`)
  const pins = JSON.parse(read('mac/pods.json'))
  assert.deepEqual(Object.keys(pins.pods).sort(), ['DoubleConversion', 'RCT-Folly', 'ReachabilitySwift', 'SocketRocket', 'boost', 'fast_float', 'fmt', 'glog', 'hermes-engine'])
  const { archives } = JSON.parse(read('pods.json'))
  for (const [file, hash] of Object.entries(pins.archives)) assert.equal(hash, archives[file], file)
  // glog's own podspec asks for the tag whose commit pods.mjs holds.
  const glog = read('node_modules/react-native/third-party-podspecs/glog.podspec')
  assert.match(glog, /spec\.version = '0\.3\.5'/)
  assert.match(read('scripts/pods.mjs'), /refs\/tags\/v0\.3\.5', commit: '[0-9a-f]{40}'/)
})

test('the app loads the updater the script puts in it, by one name', () => {
  const read = file => readFileSync(join(app, file), 'utf8')
  const swift = read('modules/fc-device/ios/MacUpdates.swift'), script = read('scripts/mac-updater.sh'), code = read('mac/updater/Updater.m')
  assert.match(swift, /appendingPathComponent\("FarCoolerUpdater\.bundle"\)/)
  assert.match(script, /PlugIns\/FarCoolerUpdater\.bundle/)
  assert.match(script, /<key>NSPrincipalClass<\/key><string>FarCoolerUpdater<\/string>/)
  assert.match(code, /@implementation FarCoolerUpdater /)
  for (const method of ['start', 'check']) { assert.ok(swift.includes(`NSSelectorFromString("${method}")`)); assert.ok(code.includes(`- (void)${method} {`)) }
  // The iPhone's build has none of it.
  assert.match(swift, /^import Foundation\n#if targetEnvironment\(macCatalyst\)[^]*#endif\n$/)
  const { keys } = createRequire(import.meta.url)('../keys-plugin.js')
  assert.match(keys('internal import Expo\nclass AppDelegate: ExpoAppDelegate {\n}\n'), /fcKeyCommand\(_ sender: UICommand\)/)
})
