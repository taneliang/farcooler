// What may leave as the real app (ov-2049). `expo prebuild` writes a project
// with no cleartext and an https update URL or fails, and the release script
// passes an APK only for a certificate proto/android-apps.json lists.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { certificates, refusals } from '../scripts/release-apk.mjs'
import { BUNDLE_ID } from '../scripts/testflight.mjs'

const app = resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const { androidFaults, iosFaults } = require('../release-profile.js')
const plist = require('@expo/plist').default
const xcode = require('xcode')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-release-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const exec = (file, args, opts) => new Promise(done => execFile(file, args, { maxBuffer: 1 << 26, ...opts }, (error, stdout, stderr) => done({ code: error ? error.code : 0, said: stdout + stderr })))

// The app's icon is the web client's, beside the app's directory (ov-2067).
const icon = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8')).expo.ios.icon
cpSync(resolve(app, icon), resolve(scratch, 'app', icon))

/// `expo prebuild` on a copy of the app, with app.json as `change` leaves it.
async function prebuild(name, change = () => {}, { flag, platform = 'android', certificate = true } = {}) {
  const dir = join(scratch, name)
  mkdirSync(join(dir, 'certs'), { recursive: true })
  for (const file of ['app.config.js', 'package.json', 'release-profile.js', 'notify-extension.js', 'keys-plugin.js', 'split-plugin.js', 'gradle-pins.js', 'gradle-verification.xml', 'test-build.js', 'update-certificate.js']) copyFileSync(join(app, file), join(dir, file))
  cpSync(join(app, 'src/icons'), join(dir, 'src/icons'), { recursive: true })
  cpSync(join(app, 'modules'), join(dir, 'modules'), { recursive: true })
  symlinkSync(join(app, 'node_modules'), join(dir, 'node_modules'))
  if (certificate) writeFileSync(join(dir, 'certs/certificate.pem'), 'not read by prebuild\n')
  const config = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8'))
  change(config.expo)
  writeFileSync(join(dir, 'app.json'), JSON.stringify(config))
  const { FC_TEST_BUILD: _, ...env } = process.env
  const ran = await exec('npx', ['expo', 'prebuild', '--platform', platform, '--no-install'], { cwd: dir, env: { ...env, CI: '1', ...(flag ? { FC_TEST_BUILD: flag } : {}) } })
  return { ...ran, dir, manifest: () => readFileSync(join(dir, 'android/app/src/main/AndroidManifest.xml'), 'utf8') }
}
const properties = expo => expo.plugins.find(p => p[0] === 'expo-build-properties')[1].android

test('a normal prebuild has no cleartext, an https update URL and no backup', async () => {
  const { code, said, manifest } = await prebuild('normal')
  assert.equal(code, 0, said)
  assert.match(manifest(), /android:usesCleartextTraffic="false"/)
  assert.match(manifest(), /android:allowBackup="false"/)
  assert.match(manifest(), /EXPO_UPDATE_URL" android:value="https:\/\//)
  assert.doesNotMatch(manifest(), /http:\/\/(?!schemas\.android\.com)/)
})

test("the launcher's icon is the app's own, in layers and whole (ov-2317)", async () => {
  const { code, said, dir, manifest } = await prebuild('icon')
  assert.equal(code, 0, said)
  assert.match(manifest(), /android:icon="@mipmap\/ic_launcher"/)
  const res = file => readFileSync(join(dir, 'android/app/src/main/res', file))
  assert.match(res('mipmap-anydpi-v26/ic_launcher.xml').toString(), /@color\/iconBackground[^]*@mipmap\/ic_launcher_foreground/)
  assert.match(res('values/colors.xml').toString(), /"iconBackground">#F9F0E6</)
  // What Expo's own template ships, which a build with no icon of its own shows.
  const { expo } = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8'))
  const bare = await prebuild('icon-bare', e => { delete e.android.icon; delete e.android.adaptiveIcon })
  assert.equal(bare.code, 0, bare.said)
  const placeholder = readFileSync(join(bare.dir, 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.webp'))
  assert.ok(!res('mipmap-xxxhdpi/ic_launcher.webp').equals(placeholder))
  assert.equal(expo.android.icon, expo.ios.icon, 'one master')
})

test('prebuild fails on cleartext, an http update URL or backups', async () => {
  const cases = [
    ['cleartext', expo => { properties(expo).usesCleartextTraffic = true }, /usesCleartextTraffic is not false/],
    ['unsaid', expo => { delete properties(expo).usesCleartextTraffic }, /usesCleartextTraffic is not false/],
    ['url', expo => { expo.updates.url = 'http://10.0.2.2:8787/api/manifest' }, /update URL is not https: http:\/\/10\.0\.2\.2/],
    ['backup', expo => { delete expo.android.allowBackup }, /allowBackup is not false/],
  ]
  for (const [i, ran] of (await Promise.all(cases.map(([name, change]) => prebuild(name, change)))).entries()) {
    assert.notEqual(ran.code, 0, cases[i][0])
    assert.match(ran.said, cases[i][2])
  }
})

test("a test build has the emulator's address and cleartext, and no backup either", async () => {
  const { code, said, manifest } = await prebuild('test', undefined, { flag: '1' })
  assert.equal(code, 0, said)
  assert.match(manifest(), /android:usesCleartextTraffic="true"/)
  assert.match(manifest(), /android:allowBackup="false"/)
  assert.match(manifest(), /EXPO_UPDATE_URL" android:value="http:\/\/10\.0\.2\.2:8787\/api\/manifest"/)
})

test('Gradle is given its pins, in the real app and in a test build (ov-2146)', async () => {
  const builds = await Promise.all([prebuild('pins'), prebuild('pins-test', undefined, { flag: '1' })])
  for (const { code, said, dir } of builds) {
    assert.equal(code, 0, said)
    const read = file => readFileSync(join(dir, 'android', file), 'utf8')
    assert.ok(read('gradle/verification-metadata.xml') === readFileSync(join(app, 'gradle-verification.xml'), 'utf8'))
    assert.match(read('gradle/wrapper/gradle-wrapper.properties'), /^distributionSha256Sum=[0-9a-f]{64}$/m)
    assert.match(read('gradle.properties'), /^org\.gradle\.java\.installations\.auto-download=false$/m)
  }
})

test('iOS is held to the same, and its test build let off', async () => {
  const ios = { platform: 'ios' }
  const local = expo => { expo.ios.infoPlist.NSAppTransportSecurity.NSAllowsLocalNetworking = true }
  const [normal, checks, cleartext] = await Promise.all([prebuild('ios', undefined, ios), prebuild('ios-test', undefined, { ...ios, flag: '1' }), prebuild('ios-cleartext', local, ios)])
  assert.equal(normal.code, 0, normal.said)
  assert.equal(checks.code, 0, checks.said)
  assert.notEqual(cleartext.code, 0)
  assert.match(cleartext.said, /NSAllowsLocalNetworking is on/)

  // The notification extension (ov-2075): a target of its own the app embeds and waits for, claiming one Keychain group.
  for (const [{ dir }, name, id] of [[normal, 'FarCooler', BUNDLE_ID], [checks, 'FarCoolerTest', 'dev.farcooler.spike.test']]) {
    const read = file => readFileSync(join(dir, 'ios', file), 'utf8')
    const entitlements = file => ({ ...plist.parse(read(file)) })
    const own = `$(AppIdentifierPrefix)${id}`
    // The app's own group first: what it keeps without naming one stays there.
    assert.deepEqual(entitlements(`${name}/${name}.entitlements`)['keychain-access-groups'], [own, `${own}.notices`])
    assert.deepEqual(entitlements('FarCoolerNotify/FarCoolerNotify.entitlements'), { 'keychain-access-groups': [`${own}.notices`] })
    const info = plist.parse(read('FarCoolerNotify/FarCoolerNotify-Info.plist'))
    assert.equal(info.NSExtension.NSExtensionPointIdentifier, 'com.apple.usernotifications.service')

    const project = xcode.project(join(dir, 'ios', `${name}.xcodeproj`, 'project.pbxproj')).parseSync()
    const { objects } = project.hash.project
    const [key, target] = Object.entries(objects.PBXNativeTarget).find(([, t]) => /FarCoolerNotify/.test(t.name))
    const app = Object.values(objects.PBXNativeTarget).find(t => t.name === name)
    assert.equal(target.productType, '"com.apple.product-type.app-extension"')
    assert.ok(app.dependencies.some(({ value }) => objects.PBXTargetDependency[value].target === key), 'built before the app')
    const phases = app.buildPhases.map(({ value }) => objects.PBXCopyFilesBuildPhase[value]).filter(Boolean)
    // 13 is the app's PlugIns folder.
    assert.ok(phases.some(p => p.dstSubfolderSpec === 13 && p.files.some(f => /FarCoolerNotify\.appex/.test(f.comment))), 'put in the app')
    const sources = target.buildPhases.map(({ value }) => objects.PBXSourcesBuildPhase[value]).find(Boolean).files.map(({ value }) => objects.PBXFileReference[objects.PBXBuildFile[value].fileRef].path.replaceAll('"', ''))
    assert.equal(sources.length, 3)
    for (const source of sources) assert.ok(existsSync(join(dir, 'ios', source)), source)
    for (const { value } of objects.XCConfigurationList[target.buildConfigurationList].buildConfigurations) {
      assert.equal(objects.XCBuildConfiguration[value].buildSettings.PRODUCT_BUNDLE_IDENTIFIER, `"${id}.notify"`)
    }
  }
})

test('the project files are read for every way cleartext gets in', () => {
  const manifest = (attributes, url = 'https://updates.example/m') => ({ manifest: { application: [{
    $: { 'android:name': '.MainApplication', 'android:usesCleartextTraffic': 'false', 'android:allowBackup': 'false', ...attributes },
    'meta-data': [{ $: { 'android:name': 'expo.modules.updates.EXPO_UPDATE_URL', 'android:value': url } }],
  }] } })
  assert.deepEqual(androidFaults(manifest({})), [])
  assert.equal(androidFaults(manifest({ 'android:networkSecurityConfig': '@xml/open' })).length, 1)
  assert.equal(androidFaults(manifest({}, 'https://')).length, 1)
  assert.equal(androidFaults(manifest({}, null)).length, 1)

  const { infoPlist } = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8')).expo.ios
  const updates = { EXUpdatesURL: 'https://updates.example/m' }
  assert.deepEqual(iosFaults(infoPlist, updates), [])
  assert.equal(iosFaults(infoPlist, { EXUpdatesURL: 'http://updates.example/m' }).length, 1)
  for (const ats of [{ NSAllowsArbitraryLoads: true }, { NSAllowsLocalNetworking: true }, { NSAllowsArbitraryLoadsInWebContent: true }, { NSExceptionDomains: { 'example.com': {} } }]) {
    assert.equal(iosFaults({ NSAppTransportSecurity: ats }, updates).length, 1, JSON.stringify(ats))
  }
})

const hex = byte => byte.repeat(32)
const print = byte => Array(32).fill(byte.toUpperCase()).join(':')
const PKG = 'dev.farcooler.spike'
const listing = (...prints) => ({ hosts: { 'app.farcooler.com': [], 'app.canary.farcooler.com': [{ package: PKG, sha256_cert_fingerprints: prints }] } })

test("every signer apksigner names is read, and the source stamp's isn't", () => {
  const line = (who, byte) => `${who} certificate SHA-256 digest: ${hex(byte)}\n${who} certificate SHA-1 digest: ${'ab'.repeat(20)}`
  for (const who of ['Signer #1', 'V2 Signer:', 'V3.0 Signer:', 'Signer (minSdkVersion=33, maxSdkVersion=2147483647)']) assert.deepEqual(certificates(line(who, 'ab')), [print('ab')])
  assert.deepEqual(certificates([line('V2 Signer:', 'ab'), line('V3.0 Signer:', 'ab'), line('Signer #2', 'cd'), line('Source Stamp Signer', 'ef')].join('\n')), [print('ab'), print('cd')])
})

test('only a listed certificate for that package may go out', () => {
  const list = listing(print('ab'))
  assert.deepEqual(refusals(PKG, [print('ab')], list), [])
  assert.match(refusals(PKG, [print('cd')], list)[0], /is not listed/)
  assert.match(refusals(PKG, [print('ab'), print('cd')], list)[0], /is not listed/, 'a second signer')
  assert.match(refusals('dev.farcooler.other', [print('ab')], list)[0], /is not listed/, "another package's certificate")
  assert.match(refusals(PKG, [], list)[0], /no signing certificate/)
  assert.match(refusals(PKG, [print('ab')], listing(print('ab'), 'AB:CD'))[0], /malformed/)
  const test = { hosts: { h: [{ package: `${PKG}.test`, sha256_cert_fingerprints: [print('ab')] }] } }
  assert.match(refusals(`${PKG}.test`, [print('ab')], test)[0], /test build/, 'even while a walk lists it')
})

test('the release script says no with its exit status', async () => {
  // Stand-ins for the SDK's tools; native.yml's Android job runs the real ones.
  const tool = (version, name, text) => {
    const dir = join(scratch, 'sdk/build-tools', version)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, name), `#!/bin/sh\n${text}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  tool('9.0.0', 'apksigner', 'exit 9')
  tool('36.0.0', 'apksigner', `case "$3" in *tampered*) exit 1;; esac; echo 'Signer #1 certificate SHA-256 digest: ${hex('ab')}'`)
  tool('36.0.0', 'aapt2', `echo ${PKG}`)
  const apps = join(scratch, 'apps.json')
  writeFileSync(apps, JSON.stringify(listing(print('ab'))))
  const release = (...args) => exec(process.execPath, [join(app, 'scripts/release-apk.mjs'), ...args], { env: { ...process.env, ANDROID_HOME: join(scratch, 'sdk') } })
  const [listed, shipped, tampered] = await Promise.all([release('app.apk', '--apps', apps), release('app.apk'), release('tampered.apk', '--apps', apps)])
  assert.equal(listed.code, 0, listed.said)
  assert.equal(shipped.code, 1)
  assert.match(shipped.said, /is not listed for dev\.farcooler\.spike in proto/)
  assert.equal(tampered.code, 1)
})

test('an update for the real app is published only for an https address', async () => {
  const { FC_TEST_BUILD: _, ...env } = process.env
  for (const args of [[], ['--origin', 'http://10.0.2.2:8787']]) {
    const { code, said } = await exec(process.execPath, [join(app, 'local/publish.mjs'), ...args], { env })
    assert.equal(code, 2)
    assert.match(said, /--origin https:/)
  }
})

// What TestFlight gets until the owner commits a certificate (ov-2067).
test('with no certificate the iPhone app is still fit for release, with updates off', async () => {
  const { code, said, dir } = await prebuild('ios-uncertified', undefined, { platform: 'ios', certificate: false })
  assert.equal(code, 0, said)
  const expo = readFileSync(join(dir, 'ios/FarCooler/Supporting/Expo.plist'), 'utf8')
  assert.match(expo, /<key>EXUpdatesEnabled<\/key>\s*<false\/>/)
  assert.match(expo, /<key>EXUpdatesURL<\/key>\s*<string>https:\/\//)
  const info = readFileSync(join(dir, 'ios/FarCooler/Info.plist'), 'utf8')
  assert.match(info, /<key>NSAllowsLocalNetworking<\/key>\s*<false\/>/)
  assert.match(info, /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/)
})
