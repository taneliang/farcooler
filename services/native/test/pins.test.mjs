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

const sha1 = text => createHash('sha1').update(text).digest('hex')
const PODFILE = "target 'FarCooler' do\nend\n"
/// Podspecs as CocoaPods writes them, with Ruby's json since 2.8 and before it (ov-2164).
const YOGA = '{\n  "name": "Yoga",\n  "dependencies": {\n    "React-Core-prebuilt": []\n  },\n  "xcconfig": {}\n}\n'
const OLD_YOGA = YOGA.replace('[]', '[\n\n    ]').replace('{}', '{\n  }')
const LOCK = `PODS:
  - ReachabilitySwift (5.2.4)
  - Yoga (0.0.0):
    - React-Core-prebuilt

SPEC REPOS:
  trunk:
    - ReachabilitySwift

SPEC CHECKSUMS:
  ReachabilitySwift: 32793e867593cfc1177f5d16491e3a197d2fccda
  Yoga: ${sha1(YOGA)}

PODFILE CHECKSUM: ${sha1(PODFILE)}

COCOAPODS: 1.17.0
`
const SPEC = 'ios/Pods/Local Podspecs/Yoga.podspec.json'
const SWIFT = 'ios/Pods/ReachabilitySwift/Sources/Reachability.swift'
const HERMES = 'ios/Pods/hermes-engine-artifacts/hermes-ios-1-release.tar.gz'
const EXPO = 'node_modules/expo-font/prebuilds/output/release/xcframeworks/ExpoFont.tar.gz'

/// A small app whose pods are installed and pinned.
function installed(name) {
  const dir = join(scratch, name)
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  copyFileSync(join(app, 'scripts/pods.mjs'), join(dir, 'scripts/pods.mjs'))
  copyFileSync(join(app, 'test-build.js'), join(dir, 'test-build.js'))
  // This app has no Expo to patch (scan-timeout.test.mjs).
  write(dir, 'scripts/scan-timeout.mjs', 'export const scanner = () => null\nexport const allowSlowScan = () => {}\n')
  write(dir, 'Podfile.lock', LOCK)
  write(dir, 'ios/Podfile', PODFILE)
  write(dir, 'ios/Podfile.lock', LOCK)
  write(dir, SPEC, YOGA)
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
    ["a local podspec's checksum", () => lock(l => l.replace(sha1(YOGA), sha1('another'))), new RegExp(`not pinned: Yoga: ${sha1(YOGA)}`)],
    ["the Podfile's checksum", () => lock(l => l.replace(sha1(PODFILE), sha1('another'))), new RegExp(`not pinned: PODFILE CHECKSUM: ${sha1(PODFILE)}`)],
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

  // A test build's Podfile names another target, and CocoaPods gets that one's checksum.
  const testPodfile = PODFILE.replace('FarCooler', 'FarCoolerTest')
  write(dir, 'ios/Podfile', testPodfile)
  const test = install(':', { FC_TEST_BUILD: '1' })
  assert.equal(test.code, 0, test.said)
  assert.ok(test.said.includes(`PODFILE CHECKSUM: ${sha1(testPodfile)}`))
  // Anything else in it that changed is red here, before the real app's build is.
  const more = `${testPodfile}pod 'More'\n`
  write(dir, 'ios/Podfile', more)
  const stale = install(`grep -q "PODFILE CHECKSUM: ${sha1(more)}" Podfile.lock || exit 1`, { FC_TEST_BUILD: '1' })
  assert.equal(stale.code, 1)
  assert.ok(stale.said.includes(`PODFILE CHECKSUM: pinned ${sha1(PODFILE)}, found ${sha1(more.replace('Test', ''))}`), stale.said)
  write(dir, 'ios/Podfile', PODFILE)

  assert.notEqual(install('exit 1').code, 0)
  const swapped = install(`echo swapped > Pods/ReachabilitySwift/Sources/Reachability.swift`)
  assert.equal(swapped.code, 1)
  assert.match(swapped.said, /ReachabilitySwift: pinned/)
})

/// `pod install` as CocoaPods does it: writes Yoga's podspec, then refuses a lock
/// with another checksum if it is --deployment, and writes its own if not.
const cocoapods = yoga => `cat > "Pods/Local Podspecs/Yoga.podspec.json" <<'EOF'
${yoga}EOF
sum=${sha1(yoga)}
case "$*" in *--deployment*) grep -q "Yoga: $sum" Podfile.lock || { echo refused; exit 1; };; esac
sed "s/Yoga: [0-9a-f]*/Yoga: $sum/" Podfile.lock > new.lock; mv new.lock Podfile.lock`

function realistic(name) {
  const dir = installed(name)
  const bin = join(scratch, `${name}-bin`)
  write(bin, 'pod', '#!/bin/sh\n[ "$1" = --version ] && { echo 9.9.9; exit; }\necho "pod $*"; eval "$POD"\n')
  chmodSync(join(bin, 'pod'), 0o755)
  return { dir, run: (yoga, what = 'install', env = {}) => pods(dir, what, { PATH: `${bin}:${process.env.PATH}`, POD: cocoapods(yoga), ...env }) }
}
const installs = said => said.match(/^pod install.*$/gm)

test('a podspec has one checksum, whichever Ruby wrote it', () => {
  assert.notEqual(sha1(YOGA), sha1(OLD_YOGA))
  const { dir, run } = realistic('ruby')
  const now = run(YOGA)
  assert.equal(now.code, 0, now.said)
  assert.deepEqual(installs(now.said), ['pod install --deployment'])

  rmSync(join(dir, SPEC))
  const old = run(OLD_YOGA)
  assert.equal(old.code, 0, old.said)
  // Never without --deployment, so what isn't pinned is still refused.
  assert.deepEqual(installs(old.said), ['pod install --deployment', 'pod install --deployment'])

  // An older Ruby writes the same pins, too.
  writeFileSync(join(dir, 'Podfile.lock'), 'another lock\n')
  const pin = run(OLD_YOGA, 'pin', { POD: `mkdir -p "Pods/Local Podspecs"; cat > Podfile.lock <<'EOF'\n${LOCK}EOF\n${cocoapods(OLD_YOGA)}` })
  assert.equal(pin.code, 0, pin.said)
  assert.ok(readFileSync(join(dir, 'ios/Podfile.lock'), 'utf8').includes(sha1(OLD_YOGA)))
  assert.equal(readFileSync(join(dir, 'Podfile.lock'), 'utf8'), LOCK)
})

test('a podspec that changed is refused by either Ruby, and the log has the pins that would fix it', () => {
  const { dir, run } = realistic('refused')
  const changed = text => text.replace('"Yoga"', '"Yoga2"')
  const fault = `Yoga: pinned ${sha1(YOGA)}, found ${sha1(changed(YOGA))}`
  for (const yoga of [YOGA, OLD_YOGA]) {
    // The real app: said, and nothing installed without the pins.
    const real = run(changed(yoga))
    assert.equal(real.code, 1)
    assert.ok(real.said.includes(fault), real.said)
    assert.ok(installs(real.said).every(line => line.endsWith('--deployment')))
  }
  // A test build goes on, to say the rest as well: here a pod's files changed with it.
  write(dir, 'ios/Podfile', PODFILE.replace('FarCooler', 'FarCoolerTest'))
  write(dir, SWIFT, 'public class Reachability { let new = 1 }\n')
  const test = run(changed(OLD_YOGA), 'install', { FC_TEST_BUILD: '1' })
  assert.equal(test.code, 1)
  assert.ok(test.said.includes(fault), test.said)
  assert.equal(installs(test.said).at(-1), 'pod install')
  assert.match(test.said, /ReachabilitySwift: pinned/)
  // What it printed, applied, is the whole fix, for the real app as well.
  const patch = test.said.slice(test.said.indexOf('--- a/services/native/Podfile.lock'))
  const fixed = spawnSync('patch', ['-p3', '-d', dir], { input: patch, encoding: 'utf8' })
  assert.equal(fixed.status, 0, fixed.stdout + fixed.stderr + patch)
  assert.doesNotMatch(patch, /9\.9\.9|FarCoolerTest/)
  write(dir, 'ios/Podfile', PODFILE)
  const after = run(changed(YOGA))
  assert.equal(after.code, 0, after.said)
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
