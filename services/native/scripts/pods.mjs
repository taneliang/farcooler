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
//   checksum. CocoaPods stops on a difference before it downloads a pod. The
//   checksums are of one spelling of each podspec, the same on every computer
//   (`spellings` below, ov-2164).
// - pods.json: the SHA-256 of each file CocoaPods can't vouch for. `archives` are
//   React Native's prebuilt archives (Maven checks them against a SHA-1 from the
//   server that has the file) and Expo's (inside npm packages, which
//   package-lock.json pins too). `pods` are the folders CocoaPods downloads:
//   it fetches React Native's archives a second time, and a git tag can be moved.
//
// Nothing downloaded has run by the time `check` reads it: the pods' own scripts run in xcodebuild.
//
// With FC_MAC=1 it is the Mac app's (mac-catalyst.js, ov-2264): other pods, most of them compiled here, so the two files
// are mac/Podfile.lock and mac/pods.json. One of those pods does run first. glog's `configure` writes five headers for
// the computer it is on, which no pin can name (`WRITTEN`), so its tag must still be the commit pinned here before
// anything is installed.
//
// Node's own modules only.

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { on: testBuild } = createRequire(import.meta.url)('../test-build.js')

const MAC = process.env.FC_MAC === '1'
const APP = MAC ? 'The Mac app' : 'The iPhone app'
/// The two files that hold the pins, from the app's folder.
const [LOCK, PINS] = ['Podfile.lock', 'pods.json'].map(name => MAC ? `mac/${name}` : name)
/// What a pod's own script writes for the computer it is on.
const WRITTEN = { glog: ['src/config.h', ...['logging', 'raw_logging', 'stl_logging', 'vlog_is_on'].map(name => `src/glog/${name}.h`)] }
/// The one pod whose downloaded script runs in `pod install`.
const GLOG = { git: 'https://github.com/google/glog', tag: 'refs/tags/v0.3.5', commit: 'a6a166db069520dbbd653c97c2e5b12e08a8bb26' }

/// What `pod install` makes itself in ios/Pods.
const GENERATED = new Set(['Headers', 'Local Podspecs', 'Manifest.lock', 'Pods.xcodeproj', 'Target Support Files'])
/// Where Expo's packages keep their prebuilt archives, from the app's folder.
const EXPO = 'node_modules/{*,@*/*}/prebuilds/**/*.tar.gz'

const HELP = 'If a native package changed on purpose, see "The native code is pinned" in services/native/README.md.'

const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const byName = entries => Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)))

/// One hash for a folder: every file's path and SHA-256, and every link's target. Not of the files in `but`.
export function tree(root, but = []) {
  const lines = []
  const walk = at => {
    for (const name of readdirSync(join(root, at))) {
      const path = at ? `${at}/${name}` : name
      const full = join(root, path)
      const kind = lstatSync(full)
      if (kind.isDirectory()) walk(path)
      else if (but.includes(path)) continue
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
    pods: byName(names.filter(name => !holdsArchives(name)).map(name => [name, tree(join(pods, name), WRITTEN[name])])),
  }
}

const sha1 = text => createHash('sha1').update(text).digest('hex')

/// The checksums that depend on the computer or the build, by name: what CocoaPods
/// computes `here`, and what the pin is of (`pinned`).
///
/// - A podspec's checksum is the SHA-1 of the JSON that CocoaPods writes of it, and
///   Ruby's json changed how it writes an empty list: `[]` since 2.8 (Ruby 3.4), and
///   brackets with blank lines between them before. The pin is of `[]`. JSON has no
///   bare newline inside a string, so nothing else can match.
/// - A test build's Podfile names another target. The pin is of the real app's.
function spellings(app) {
  const all = new Map()
  const add = (name, text, same) => all.set(name, { here: sha1(text), pinned: sha1(same) })
  const specs = join(app, 'ios/Pods/Local Podspecs')
  for (const file of existsSync(specs) ? readdirSync(specs) : []) {
    if (!file.endsWith('.podspec.json')) continue
    const text = readFileSync(join(specs, file), 'utf8')
    add(basename(file, '.podspec.json'), text, text.replace(/\[\s*\n\s*\]/g, '[]').replace(/\{\s*\n\s*\}/g, '{}'))
  }
  const podfile = readFileSync(join(app, 'ios/Podfile'), 'utf8')
  add(PODFILE, podfile, testBuild() ? real(podfile) : podfile)
  return all
}
const PODFILE = 'PODFILE CHECKSUM'
/// A test build's Podfile as the real app's.
export const real = podfile => podfile.replace(/^target '(\w+)Test' do$/m, "target '$1' do")

/// `lock` with each checksum in `spellings` put in the other spelling. One that is in neither stays.
function respell(app, lock, from, to) {
  const other = new Map([...spellings(app).values()].map(sum => [sum[from], sum[to]]))
  return lock.replace(/\b[0-9a-f]{40}\b/g, sum => other.get(sum) ?? sum)
}
const VERSION = /^COCOAPODS: .*/m
/// The lock CocoaPods wrote, as it would be committed.
const written = app => respell(app, readFileSync(join(app, 'ios/Podfile.lock'), 'utf8'), 'here', 'pinned')

/// What differs from the pins, one line each. Nothing when the app may be built.
export function faults(app) {
  const wrong = []
  if (!existsSync(join(app, LOCK))) wrong.push(`${LOCK} is not committed`)
  if (!existsSync(join(app, 'ios/Podfile.lock'))) wrong.push('ios/Podfile.lock is missing: `pod install` has not finished')
  if (wrong.length) return wrong
  // All but which CocoaPods wrote it: that is the Mac's.
  const [want, got] = [readFileSync(join(app, LOCK), 'utf8'), written(app)].map(lock => lock.replace(VERSION, '').split('\n'))
  const [expected, installed] = [new Set(want), new Set(got)]
  for (const line of want) if (!installed.has(line)) wrong.push(`Podfile.lock: not installed: ${line.trim()}`)
  for (const line of got) if (!expected.has(line)) wrong.push(`Podfile.lock: not pinned: ${line.trim()}`)
  if (!wrong.length && want.join('\n') !== got.join('\n')) wrong.push('Podfile.lock: the same lines, in another order')
  return [...wrong, ...fileFaults(app, ['archives', 'pods'])]
}

function fileFaults(app, kinds) {
  const wrong = []
  const pins = JSON.parse(readFileSync(join(app, PINS), 'utf8'))
  const now = found(app)
  for (const kind of kinds) {
    for (const [name, hash] of Object.entries(pins[kind])) {
      if (now[kind][name] !== hash) wrong.push(`${name}: pinned ${hash}, found ${now[kind][name] ?? 'nothing'}`)
    }
    for (const [name, hash] of Object.entries(now[kind])) if (!(name in pins[kind])) wrong.push(`${name}: not pinned, found ${hash}`)
  }
  return wrong
}

/// Whether it worked. CocoaPods has said why if not.
function pod(app, args) {
  const { status, error } = spawnSync('pod', ['install', ...args], { cwd: join(app, 'ios'), stdio: 'inherit' })
  if (status !== 0) console.error(`\`pod install\` failed${error ? `: ${error.message}` : ''}. ${HELP}`)
  return status === 0
}

/// `pod install` that stops on any change to the committed lock.
function locked(app) {
  const version = execFileSync('pod', ['--version'], { encoding: 'utf8', cwd: join(app, 'ios') }).trim()
  const lock = readFileSync(join(app, LOCK), 'utf8').replace(VERSION, `COCOAPODS: ${version}`)
  const give = () => {
    const given = respell(app, lock, 'pinned', 'here')
    writeFileSync(join(app, 'ios/Podfile.lock'), given)
    return given
  }
  const first = give()
  if (pod(app, ['--deployment'])) return true
  // CocoaPods has only now written the podspecs, and an older Ruby spells them its
  // own way. Those that are the pinned ones pass under this computer's checksums,
  // and any other still stops it.
  if (give() === first) return false
  console.error("This computer's Ruby writes podspecs in another style. Trying again with its checksums for the pinned ones.")
  return pod(app, ['--deployment'])
}

/// After CocoaPods refused the lock: each checksum and archive it has read by then that isn't the pinned one.
function refused(app) {
  const pins = Object.fromEntries([...readFileSync(join(app, LOCK), 'utf8').matchAll(/^ *"?([^":\n]+)"?: ([0-9a-f]{40})$/gm)].map(([, name, sum]) => [name, sum]))
  const wrong = [...spellings(app)].filter(([name, sum]) => pins[name] !== sum.pinned)
    .map(([name, sum]) => `Podfile.lock: ${name}: pinned ${pins[name] ?? 'nowhere'}, found ${sum.pinned}`)
  return existsSync(join(app, 'ios/Pods')) ? [...wrong, ...fileFaults(app, ['archives'])] : wrong
}

const list = lines => lines.map(line => `  - ${line}`).join('\n')

/// The change that would make the pins what is installed, for `git apply` or by hand.
function patch(app) {
  const lock = readFileSync(join(app, LOCK), 'utf8')
  const now = { [LOCK]: written(app).replace(VERSION, VERSION.exec(lock)?.[0] ?? ''), [PINS]: pinsFile(app) }
  return Object.entries(now).map(([name, input]) =>
    spawnSync('diff', ['-u', '-L', `a/services/native/${name}`, '-L', `b/services/native/${name}`, join(app, name), '-'], { input, encoding: 'utf8' }).stdout).join('')
}
const pinsFile = app => `${JSON.stringify(found(app), null, 2)}\n`

function check(app) {
  const wrong = faults(app)
  if (!wrong.length) {
    console.log(`${APP}’s native code is what ${LOCK} and ${PINS} pin.`)
    return 0
  }
  console.error(`${APP}'s native code is not what this repository pins:\n${list(wrong)}\n${HELP}`)
  if ([LOCK, 'ios/Podfile.lock'].every(file => existsSync(join(app, file)))) {
    console.error(`If every line above is a change you meant, this is the change to the pins:\n${patch(app)}`)
  }
  return 1
}

/// Whether glog's tag is the pinned commit, asked of its server before its `configure` can run.
function sameGlog() {
  const { status, stdout } = spawnSync('git', ['ls-remote', GLOG.git, GLOG.tag, `${GLOG.tag}^{}`], { encoding: 'utf8' })
  // An annotated tag has a second line, the commit it is of.
  const found = status === 0 ? stdout.trim().split('\n').at(-1).split('\t')[0] : ''
  if (found !== GLOG.commit) console.error(`${GLOG.git} ${GLOG.tag}: pinned ${GLOG.commit}, found ${found || 'no answer'}. Nothing was installed.`)
  return found === GLOG.commit
}

function install(app) {
  if (MAC && !sameGlog()) return 1
  if (locked(app)) return check(app)
  const wrong = refused(app)
  if (wrong.length) console.error(`What CocoaPods had read by then that is not pinned:\n${list(wrong)}`)
  // The real app stops here, with nothing downloaded for a pod that isn't pinned. A
  // test build is given to no one and is red already, so it installs what the
  // packages ask for, to print every pin at once.
  if (testBuild()) {
    console.error('Installing without the pins, only to print what they would be. This step fails whatever comes of it.')
    if (pod(app, [])) check(app)
  }
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = resolve(import.meta.dirname, '..')
  const what = process.argv[2]
  // Both `pod install`s scan for Expo's modules, and so does the build after them (scan-timeout.mjs).
  if (what === 'install' || what === 'pin') {
    const { allowSlowScan, scanner } = await import('./scan-timeout.mjs')
    allowSlowScan(scanner(app))
  }
  if (what === 'check') process.exitCode = check(app)
  else if (what === 'install') process.exitCode = install(app)
  else if (what === 'pin') {
    if (testBuild()) throw new Error('Pin the real app: unset FC_TEST_BUILD and prebuild again.')
    rmSync(join(app, 'ios/Podfile.lock'), { force: true })
    rmSync(join(app, 'ios/Pods'), { recursive: true, force: true })
    if ((MAC && !sameGlog()) || !pod(app, [])) process.exit(1)
    mkdirSync(join(app, dirname(LOCK)), { recursive: true })
    writeFileSync(join(app, LOCK), written(app))
    writeFileSync(join(app, PINS), pinsFile(app))
    console.log(`Wrote ${LOCK} and ${PINS}. Read their diff: each line is code the app will run.`)
  } else {
    console.error('pods.mjs install | check | pin')
    process.exitCode = 2
  }
}
