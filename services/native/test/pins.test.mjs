// The app's native code is what this repository names (ov-2146): a pinned value
// that is changed, or a file that isn't the pinned one, stops the build.
// CocoaPods itself is a stand-in here. native.yml runs the real `pod install`
// on a Mac, and the real Gradle with one hash changed.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { faults, found } from '../scripts/pods.mjs'

const app = resolve(import.meta.dirname, '..')
const { GRADLE, PINS, pinned } = createRequire(import.meta.url)('../gradle-pins.js')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-pins-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const read = file => readFileSync(join(app, file), 'utf8')
const write = (dir, file, text) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text) }

const LOCK = `PODS:
  - ReachabilitySwift (5.2.4)

SPEC REPOS:
  trunk:
    - ReachabilitySwift

SPEC CHECKSUMS:
  ReachabilitySwift: 32793e867593cfc1177f5d16491e3a197d2fccda

PODFILE CHECKSUM: 806de07dbadb7a5dff305930985d096a400c8235

COCOAPODS: 1.17.0
`
const SWIFT = 'ios/Pods/ReachabilitySwift/Sources/Reachability.swift'
const HERMES = 'ios/Pods/hermes-engine-artifacts/hermes-ios-1-release.tar.gz'
const EXPO = 'node_modules/expo-font/prebuilds/output/release/xcframeworks/ExpoFont.tar.gz'

/// A small app whose pods are installed and pinned.
function installed(name) {
  const dir = join(scratch, name)
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  copyFileSync(join(app, 'scripts/pods.mjs'), join(dir, 'scripts/pods.mjs'))
  copyFileSync(join(app, 'test-build.js'), join(dir, 'test-build.js'))
  write(dir, 'Podfile.lock', LOCK)
  write(dir, 'ios/Podfile', "target 'FarCooler'\n")
  write(dir, 'ios/Podfile.lock', LOCK)
  write(dir, SWIFT, 'public class Reachability {}\n')
  write(dir, HERMES, 'hermes')
  write(dir, 'ios/Pods/hermes-engine/destroot/hermesvm', 'debug hermes')
  write(dir, 'ios/Pods/ExpoFont/ExpoFont.xcframework/Info.plist', 'unpacked from the archive below')
  write(dir, EXPO, 'expo-font')
  write(dir, 'ios/Pods/Manifest.lock', LOCK)
  write(dir, 'pods.json', JSON.stringify(found(dir)))
  return dir
}
const pods = (dir, what, env = {}) => {
  const ran = spawnSync(process.execPath, [join(dir, 'scripts/pods.mjs'), what], { encoding: 'utf8', env: { ...process.env, FC_TEST_BUILD: '', ...env } })
  return { code: ran.status, said: ran.stdout + ran.stderr }
}

test('what is pinned passes, and one changed pin fails', () => {
  const dir = installed('pins')
  assert.deepEqual(faults(dir), [])
  assert.equal(pods(dir, 'check').code, 0)

  const lock = change => writeFileSync(join(dir, 'Podfile.lock'), change(LOCK))
  const pins = readFileSync(join(dir, 'pods.json'), 'utf8')
  const pin = (kind, name) => () => {
    const json = JSON.parse(pins)
    assert.ok(json[kind][name], name)
    json[kind][name] = json[kind][name].replace(/^./, c => (c === '0' ? '1' : '0'))
    writeFileSync(join(dir, 'pods.json'), JSON.stringify(json))
  }
  for (const [what, change, said] of [
    ["a pod's version", () => lock(l => l.replace('5.2.4', '5.2.3')), /not pinned: - ReachabilitySwift \(5\.2\.4\)/],
    ["a podspec's checksum", () => lock(l => l.replace('32793e', '32793f')), /not pinned: ReachabilitySwift: 32793e/],
    ["where a pod comes from", () => lock(l => l.replace('trunk:', 'elsewhere:')), /not pinned: trunk:/],
    ["React Native's archive", pin('archives', HERMES), /hermes-ios-1-release\.tar\.gz: pinned/],
    ["Expo's archive", pin('archives', EXPO), /ExpoFont\.tar\.gz: pinned/],
    ["a pod's files", pin('pods', 'ReachabilitySwift'), /ReachabilitySwift: pinned/],
  ]) {
    change()
    const { code, said: out } = pods(dir, 'check')
    assert.equal(code, 1, what)
    assert.match(out, said, what)
    writeFileSync(join(dir, 'Podfile.lock'), LOCK)
    writeFileSync(join(dir, 'pods.json'), pins)
  }
  assert.equal(pods(dir, 'check').code, 0)
})

test('a file that is not the pinned one fails, and so does one no pin names', () => {
  const dir = installed('files')
  for (const [file, text] of [
    [SWIFT, 'public class Reachability { let sent = "elsewhere" }\n'],
    [HERMES, 'another hermes'],
    [EXPO, 'another expo-font'],
    ['ios/Pods/ReachabilitySwift/Sources/More.swift', 'let more = 1\n'],
    ['ios/Pods/hermes-engine-artifacts/more.tar.gz', 'more'],
    ['ios/Pods/NewPod/new.swift', 'let new = 1\n'],
    // What Expo fetches when EXPO_PRECOMPILED_MODULES_BASE_URL names a server.
    ['ios/Pods/ExpoPrecompiledArtifacts/x/output/debug/xcframeworks/X.tar.gz', 'x'],
  ]) {
    const before = existsSync(join(dir, file)) ? readFileSync(join(dir, file)) : null
    write(dir, file, text)
    assert.equal(faults(dir).length, 1, file)
    if (before) writeFileSync(join(dir, file), before)
    else rmSync(join(dir, file.split('/').slice(0, file.includes('NewPod') || file.includes('Precompiled') ? 3 : undefined).join('/')), { recursive: true })
  }
  assert.deepEqual(faults(dir), [])
  rmSync(join(dir, HERMES))
  assert.match(faults(dir).join(), /found nothing/)
  rmSync(join(dir, 'ios/Podfile.lock'))
  assert.match(faults(dir).join(), /has not finished/)
})

test('`install` gives CocoaPods the committed lock, and checks what it installed', () => {
  const dir = installed('install')
  // Stands in for `pod`: says its arguments and the lock it was given, then does `$POD`.
  const bin = join(scratch, 'bin')
  write(bin, 'pod', '#!/bin/sh\n[ "$1" = --version ] && { echo 9.9.9; exit; }\necho "pod $*"; cat Podfile.lock; eval "$POD"\n')
  chmodSync(join(bin, 'pod'), 0o755)
  const install = (POD, env) => { rmSync(join(dir, 'ios/Podfile.lock'), { force: true }); return pods(dir, 'install', { PATH: `${bin}:${process.env.PATH}`, POD, ...env }) }

  const fine = install(':')
  assert.equal(fine.code, 0, fine.said)
  // --deployment stops CocoaPods on any change to the lock, before it downloads a pod.
  assert.match(fine.said, /^pod install --deployment$/m)
  // The Mac's CocoaPods writes its own version there, which is no change to a pod.
  assert.ok(fine.said.includes(LOCK.replace('1.17.0', '9.9.9')))

  const test = install(':', { FC_TEST_BUILD: '1' })
  assert.equal(test.code, 0, test.said)
  assert.doesNotMatch(test.said, /PODFILE CHECKSUM: 806de07/)

  assert.notEqual(install('exit 1').code, 0)
  const swapped = install(`echo swapped > Pods/ReachabilitySwift/Sources/Reachability.swift`)
  assert.equal(swapped.code, 1)
  assert.match(swapped.said, /ReachabilitySwift: pinned/)
})

test('the committed pins are of the packages package-lock.json installs', () => {
  const lock = read('Podfile.lock')
  const pins = JSON.parse(read('pods.json'))
  const versions = Object.fromEntries([...lock.matchAll(/^ {2}- "?([^\s"/]+) \(([\w.+-]+)\)"?:?$/gm)].map(([, name, version]) => [name, version]))
  const sources = [...lock.slice(lock.indexOf('EXTERNAL SOURCES:'), lock.indexOf('SPEC CHECKSUMS:')).matchAll(/^ {2}(\S+):\n {4}:(?:path|podspec): "?([^"\n]+)"?$/gm)]
  let checked = 0
  for (const [, name, path] of sources) {
    const from = /^\.\.\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1]
    // Hermes has a version of its own, in react-native's sdks.
    if (!from || name === 'hermes-engine') continue
    assert.equal(versions[name], JSON.parse(read(`node_modules/${from}/package.json`)).version, `${name}: run \`node scripts/pods.mjs pin\` (README.md)`)
    checked++
  }
  assert.ok(checked > 80, `${checked} pods`)

  // The one pod that is in no npm package.
  assert.match(lock, /^SPEC REPOS:\n {2}trunk:\n {4}- ReachabilitySwift\n\n/m)
  assert.deepEqual(Object.keys(pins.pods), ['ReachabilitySwift', 'React-Core-prebuilt', 'ReactNativeDependencies', 'hermes-engine'])
  const { version } = JSON.parse(read('node_modules/react-native/package.json'))
  for (const flavor of ['debug', 'release']) {
    for (const file of [`ReactNativeCore-artifacts/reactnative-core-${version}`, `ReactNativeDependencies-artifacts/reactnative-dependencies-${version}`, `hermes-engine-artifacts/hermes-ios-${versions['hermes-engine']}`]) {
      assert.match(pins.archives[`ios/Pods/${file}-${flavor}.tar.gz`], /^[0-9a-f]{64}$/)
    }
  }
  // Expo's prebuilt archives, as npm installed them.
  mkdirSync(join(scratch, 'real/ios/Pods'), { recursive: true })
  const expo = Object.keys(pins.archives).filter(file => file.startsWith('node_modules/'))
  assert.ok(expo.length > 0)
  for (const file of expo) cpSync(join(app, file), join(scratch, 'real', file))
  assert.deepEqual(found(join(scratch, 'real')).archives, Object.fromEntries(expo.map(file => [file, pins.archives[file]])))
})

test('TestFlight and the Simulator build install pods by the pins, before Xcode runs', () => {
  for (const file of ['testflight.yml', 'native.yml']) {
    const workflow = readFileSync(resolve(app, '../../.github/workflows', file), 'utf8')
    assert.match(workflow, /npx expo prebuild --platform ios --clean --no-install\n(?: *#.*\n)* *node scripts\/pods\.mjs install\n[^]*xcodebuild -workspace/, file)
    assert.doesNotMatch(workflow, /prebuild --platform ios(?! --clean --no-install)|\bpod install --|EXPO_PRECOMPILED/, file)
  }
})

test('every file Gradle downloads has a SHA-256, and none is let off', () => {
  const xml = read(PINS)
  assert.ok(xml.includes('<verify-metadata>true</verify-metadata>'))
  assert.ok(!/<trust|<ignored-key|<sha1|<md5/.test(xml))
  const artifacts = [...xml.matchAll(/<artifact name="([^"]+)">([^]*?)<\/artifact>/g)]
  assert.ok(artifacts.length > 1000, `${artifacts.length} files`)
  for (const [, name, body] of artifacts) assert.match(body, /<sha256 value="[0-9a-f]{64}"/, name)
  // The one tool that differs by computer: CI's Linux and the owner's Mac.
  for (const os of ['linux', 'osx']) assert.ok(artifacts.some(([, name]) => name.startsWith('aapt2-') && name.endsWith(`-${os}.jar`)), os)
  // React Native's version, so a bump that left the pins behind is red here.
  const { version } = JSON.parse(read('node_modules/react-native/package.json'))
  assert.ok(xml.includes(`<component group="com.facebook.react" name="react-android" version="${version}">`), 'write gradle-verification.xml again (README.md)')
  // Expo's Android libraries come inside its npm packages: the installed ones are the pinned ones.
  const libraries = globSync('node_modules/{*,@*/*}/local-maven-repo/**/*.aar', { cwd: app })
  assert.ok(libraries.length > 10, `${libraries.length} libraries`)
  const hashes = new Map(artifacts.map(([, name, body]) => [name, /value="([0-9a-f]{64})"/.exec(body)[1]]))
  for (const file of libraries) {
    assert.equal(hashes.get(basename(file)), createHash('sha256').update(readFileSync(join(app, file))).digest('hex'), `${file}: write gradle-verification.xml again (README.md)`)
  }
})

test("Gradle itself is pinned, and Expo's template moving to another stops the prebuild", () => {
  const template = `distributionBase=GRADLE_USER_HOME\ndistributionUrl=${GRADLE.url}\nnetworkTimeout=10000\n`
  assert.equal(pinned(template), `${template}distributionSha256Sum=${GRADLE.sha256}\n`)
  assert.equal(pinned(pinned(template)), pinned(template))
  assert.throws(() => pinned(template.replace('9.4.1', '9.5.0')), /gradle-9\.5\.0/)
})
