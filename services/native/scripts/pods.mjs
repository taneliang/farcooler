#!/usr/bin/env node
// The iPhone app's native code is what this repository names (ov-2146).
//
//   pods.mjs install   `pod install` from the committed Podfile.lock, then check
//   pods.mjs check     exit 1 unless ios/ holds exactly what is pinned
//   pods.mjs pin       after a native package changes: `pod install` afresh, and write the pins
//
// Run it after `expo prebuild --platform ios --no-install`. Two files hold the pins:
//
// - Podfile.lock: every pod's version, where it comes from, and its podspec's
//   checksum. CocoaPods stops on a difference before it downloads a pod.
// - pods.json: the SHA-256 of each file CocoaPods can't vouch for. `archives` are
//   React Native's prebuilt archives (Maven checks them against a SHA-1 from the
//   server that has the file) and Expo's (inside npm packages, which
//   package-lock.json pins too). `pods` are the folders CocoaPods downloads:
//   it fetches React Native's archives a second time, and a git tag can be moved.
//
// Nothing downloaded has run by the time `check` reads it: the pods' own scripts run in xcodebuild.
// Node's own modules only.

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, lstatSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { on: testBuild } = createRequire(import.meta.url)('../test-build.js')

/// What `pod install` makes itself in ios/Pods.
const GENERATED = new Set(['Headers', 'Local Podspecs', 'Manifest.lock', 'Pods.xcodeproj', 'Target Support Files'])
/// Where Expo's packages keep their prebuilt archives, from the app's folder.
const EXPO = 'node_modules/{*,@*/*}/prebuilds/**/*.tar.gz'

const HELP = 'If a native package changed on purpose, see "The native code is pinned" in services/native/README.md.'

const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const byName = entries => Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)))

/// One hash for a folder: every file's path and SHA-256, and every link's target.
export function tree(root) {
  const lines = []
  const walk = at => {
    for (const name of readdirSync(join(root, at))) {
      const path = at ? `${at}/${name}` : name
      const full = join(root, path)
      const kind = lstatSync(full)
      if (kind.isDirectory()) walk(path)
      else lines.push(JSON.stringify(kind.isSymbolicLink() ? [path, 'link', readlinkSync(full)] : [path, sha256(full)]))
    }
  }
  walk('')
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex')
}

/// What is in ios/Pods and Expo's packages now, as pods.json has it.
export function found(app) {
  const pods = join(app, 'ios/Pods')
  const expo = globSync(EXPO, { cwd: app })
  // Unpacked from an archive in `archives`, so not hashed again.
  const unpacked = new Set(expo.map(file => basename(file, '.tar.gz')))
  const names = readdirSync(pods).filter(name => !GENERATED.has(name) && !unpacked.has(name))
  const holdsArchives = name => name.endsWith('-artifacts')
  const archives = names.filter(holdsArchives).flatMap(name => globSync(`${name}/**/*`, { cwd: pods, withFileTypes: true })
    .filter(entry => !entry.isDirectory()).map(entry => join(entry.parentPath, entry.name)))
  return {
    archives: byName([...archives, ...expo.map(file => join(app, file))].map(file => [file.slice(resolve(app).length + 1), sha256(file)])),
    pods: byName(names.filter(name => !holdsArchives(name)).map(name => [name, tree(join(pods, name))])),
  }
}

/// Podfile.lock without its last two facts: which CocoaPods wrote it, which is the
/// Mac's, and for a test build the Podfile's checksum, which names another app.
const comparable = lock => lock.replace(/^COCOAPODS: .*\n?/m, '').replace(testBuild() ? /^PODFILE CHECKSUM: .*\n/m : /(?!)/, '')

/// What differs from the pins, one line each. Nothing when the app may be built.
export function faults(app) {
  const wrong = []
  const [want, got] = [join(app, 'Podfile.lock'), join(app, 'ios/Podfile.lock')].map(file => existsSync(file) ? comparable(readFileSync(file, 'utf8')).split('\n') : null)
  if (!want) wrong.push('Podfile.lock is not committed')
  if (!got) wrong.push('ios/Podfile.lock is missing: `pod install` has not finished')
  if (!want || !got) return wrong
  const [expected, installed] = [new Set(want), new Set(got)]
  for (const line of want) if (!installed.has(line)) wrong.push(`Podfile.lock: not installed: ${line.trim()}`)
  for (const line of got) if (!expected.has(line)) wrong.push(`Podfile.lock: not pinned: ${line.trim()}`)
  if (!wrong.length && want.join('\n') !== got.join('\n')) wrong.push('Podfile.lock: the same lines, in another order')

  const pins = JSON.parse(readFileSync(join(app, 'pods.json'), 'utf8'))
  const now = found(app)
  for (const kind of ['archives', 'pods']) {
    for (const [name, hash] of Object.entries(pins[kind])) {
      if (now[kind][name] !== hash) wrong.push(`${name}: pinned ${hash}, found ${now[kind][name] ?? 'nothing'}`)
    }
    for (const [name, hash] of Object.entries(now[kind])) if (!(name in pins[kind])) wrong.push(`${name}: not pinned, found ${hash}`)
  }
  return wrong
}

/// CocoaPods has said why by the time this stops.
function pod(app, args) {
  const { status, error } = spawnSync('pod', ['install', ...args], { cwd: join(app, 'ios'), stdio: 'inherit' })
  if (status !== 0) {
    console.error(`\`pod install\` failed${error ? `: ${error.message}` : ''}. ${HELP}`)
    process.exit(1)
  }
}

/// The committed lock, as this Mac's CocoaPods and a test build's Podfile need it.
function lockFor(app) {
  const version = execFileSync('pod', ['--version'], { encoding: 'utf8', cwd: join(app, 'ios') }).trim()
  const lock = readFileSync(join(app, 'Podfile.lock'), 'utf8').replace(/^COCOAPODS: .*/m, `COCOAPODS: ${version}`)
  if (!testBuild()) return lock
  const podfile = createHash('sha1').update(readFileSync(join(app, 'ios/Podfile'))).digest('hex')
  return lock.replace(/^PODFILE CHECKSUM: .*/m, `PODFILE CHECKSUM: ${podfile}`)
}

function check(app) {
  const wrong = faults(app)
  if (wrong.length) {
    console.error(`The iPhone app's native code is not what this repository pins:\n${wrong.map(line => `  - ${line}`).join('\n')}\n${HELP}`)
    return 1
  }
  console.log('The iPhone app’s native code is what Podfile.lock and pods.json pin.')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = resolve(import.meta.dirname, '..')
  const what = process.argv[2]
  if (what === 'check') process.exitCode = check(app)
  else if (what === 'install') {
    writeFileSync(join(app, 'ios/Podfile.lock'), lockFor(app))
    pod(app, ['--deployment'])
    process.exitCode = check(app)
  } else if (what === 'pin') {
    if (testBuild()) throw new Error('Pin the real app: unset FC_TEST_BUILD and prebuild again.')
    rmSync(join(app, 'ios/Podfile.lock'), { force: true })
    rmSync(join(app, 'ios/Pods'), { recursive: true, force: true })
    pod(app, [])
    writeFileSync(join(app, 'Podfile.lock'), readFileSync(join(app, 'ios/Podfile.lock')))
    writeFileSync(join(app, 'pods.json'), `${JSON.stringify(found(app), null, 2)}\n`)
    console.log('Wrote Podfile.lock and pods.json. Read their diff: each line is code the app will run.')
  } else {
    console.error('pods.mjs install | check | pin')
    process.exitCode = 2
  }
}
