// The Mac app (ov-2260), with no Mac: the project `expo prebuild` writes for it, the build command, and the run that
// opens it, on stand-ins for macOS's tools. They are ours, so this says that the run can tell an app that draws from
// one that doesn't, and nothing about macOS. native.yml's `mac` job is the real one.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { holds, keysIn, NAMES, OPENED, PARTS, SCREENS, sizeOf, table, WINDOWS } from '../scripts/mac-shoot.mjs'
import { slideAsked } from '../src/test-setup/slide-asked.ts'
import { boardRead, landingsRead, needsList, orchestratorThread } from '../src/fixture.ts'

const app = resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const { podfile, scene, screens, SETTINGS } = require('../mac-catalyst.js')
const xcode = require('xcode')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-mac-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const { FC_TEST_BUILD: _, FC_MAC: __, ...clean } = process.env
const exec = (file, args, opts) => new Promise(done => execFile(file, args, { maxBuffer: 1 << 26, ...opts }, (error, stdout, stderr) => done({ code: error ? error.code : 0, said: stdout + stderr })))
const program = (file, text) => { writeFileSync(file, text); chmodSync(file, 0o755) }

/// `expo prebuild` for iOS on a copy of the app.
async function prebuild(name, env) {
  const dir = join(scratch, name)
  mkdirSync(dir)
  for (const file of readdirSync(app).filter(file => /\.(js|json|xml)$/.test(file))) copyFileSync(join(app, file), join(dir, file))
  cpSync(join(app, 'modules'), join(dir, 'modules'), { recursive: true })
  symlinkSync(join(app, 'node_modules'), join(dir, 'node_modules'))
  const icon = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8')).expo.ios.icon
  cpSync(resolve(app, icon), resolve(dir, icon))
  const { code, said } = await exec('npx', ['expo', 'prebuild', '--platform', 'ios', '--no-install'], { cwd: dir, env: { ...clean, CI: '1', FC_TEST_BUILD: '1', ...env } })
  assert.equal(code, 0, said)
  const read = file => readFileSync(join(dir, 'ios', file), 'utf8')
  const project = xcode.project(join(dir, 'ios/FarCoolerTest.xcodeproj/project.pbxproj')).parseSync()
  const lists = project.pbxXCConfigurationList(), settings = id => lists[id].buildConfigurations.map(({ value }) => project.pbxXCBuildConfigurationSection()[value].buildSettings)
  const targets = Object.values(project.pbxNativeTargetSection()).filter(target => target.name)
  return { dir, read, whole: settings(project.getFirstProject().firstProject.buildConfigurationList), targets: targets.map(target => [target.name.replaceAll('"', ''), settings(target.buildConfigurationList)]) }
}

test('FC_MAC=1 writes the Mac\'s project, and without it nothing of the Mac\'s is there', async () => {
  const [mac, phone] = await Promise.all([prebuild('mac', { FC_MAC: '1' }), prebuild('phone', {})])
  const of = built => JSON.parse(built.read('Podfile.properties.json'))
  assert.equal(of(mac)['ios.buildReactNativeFromSource'], 'true')
  assert.equal(of(mac).EXPO_USE_PRECOMPILED_MODULES, 'false')
  assert.match(mac.read('Podfile'), /:mac_catalyst_enabled => true/)
  assert.equal(mac.read('MacCatalyst/RNSScreen.mm').split('!TARGET_OS_MACCATALYST').length, 4)
  // Both targets take them from the project, so neither may say otherwise.
  for (const settings of mac.whole) for (const [name, value] of Object.entries(SETTINGS)) assert.equal(settings[name], value, name)
  assert.deepEqual(mac.targets.map(([name]) => name), ['FarCoolerTest', 'FarCoolerNotify'])
  for (const [, configurations] of mac.targets) for (const settings of configurations) for (const name of Object.keys(SETTINGS)) assert.equal(settings[name], undefined)
  // The Mac's own idiom, on every target that says which devices it is for (ov-2280).
  const families = built => [...built.whole, ...built.targets.flatMap(([, own]) => own)].map(settings => settings.TARGETED_DEVICE_FAMILY).filter(Boolean)
  assert.ok(families(mac).length)
  assert.deepEqual([...new Set(families(mac))], ['"1,2,6"'])
  assert.ok(families(phone).every(family => !family.includes('6')))

  // The menu bar's name has its space (ov-2302); the project, and so the program and the bundle ID, keep theirs.
  const called = built => /<key>CFBundleName<\/key>\s*<string>([^<]*)<\/string>/.exec(built.read('FarCoolerTest/Info.plist'))[1]
  assert.deepEqual([called(mac), called(phone)], ['Far Cooler Test', '$(PRODUCT_NAME)'])

  // The window's least size and its place (ov-2263), and no second window: ⌘N has none to open.
  const delegate = built => built.read('FarCoolerTest/SceneDelegate.swift')
  const several = built => /<key>UIApplicationSupportsMultipleScenes<\/key>\s*<true\/>/.test(built.read('FarCoolerTest/Info.plist'))
  assert.match(delegate(mac), /minimumSize = CGSize\(width: 480, height: 500\)[\s\S]*requestGeometryUpdate/)
  assert.doesNotMatch(delegate(phone), /minimumSize/)
  assert.deepEqual([several(mac), several(phone)], [false, false])

  assert.notEqual(of(phone)['ios.buildReactNativeFromSource'], 'true')
  assert.equal(of(phone).EXPO_USE_PRECOMPILED_MODULES, 'true')
  assert.match(phone.read('Podfile'), /:mac_catalyst_enabled => false/)
  assert.equal(existsSync(join(phone.dir, 'ios/MacCatalyst')), false)
  for (const settings of [...phone.whole, ...phone.targets.flatMap(([, own]) => own)]) assert.equal(settings.SUPPORTS_MACCATALYST, undefined)
})

test('the iPhone\'s and Android\'s fingerprint has no file of the Mac\'s, so their builds take the updates they did', async () => {
  const { createFingerprintAsync } = require('@expo/fingerprint')
  for (const platform of ['ios', 'android']) {
    const { sources } = await createFingerprintAsync(app, { platforms: [platform], silent: true })
    assert.deepEqual(sources.map(source => source.filePath ?? '').filter(file => file.includes('mac-catalyst')), [])
  }
})

test('an edit whose text has changed upstream stops the prebuild and names it', () => {
  assert.throws(() => podfile('target do\nend\n'), /Expo's Podfile has ":mac_catalyst_enabled => false" 0 times, not 1/)
  assert.throws(() => scene('class SceneDelegate: ExpoAppSceneDelegate {\n  var mine = 1\n}\n'), /SceneDelegate\.swift is not the empty one/)
  assert.throws(() => screens('#if TARGET_OS_IOS\n'), /react-native-screens' ios\/RNSScreen\.mm has .* 0 times, not 3/)
})

test('the build command leaves the app where it says, and fails one with no JavaScript in it', async () => {
  const dir = join(scratch, 'build'), bin = join(dir, 'bin')
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  mkdirSync(bin)
  copyFileSync(join(app, 'scripts/mac.sh'), join(dir, 'scripts/mac.sh'))
  // The real one installs the pinned pods (pins.test.mjs).
  writeFileSync(join(dir, 'scripts/pods.mjs'), "if (process.env.FC_MAC !== '1' || process.argv[2] !== 'install') process.exit(9)\nconsole.log('pinned pods')\n")
  // And this one lets their scan be slow (scan-timeout.test.mjs).
  writeFileSync(join(dir, 'scripts/scan-timeout.mjs'), "console.log('slow scan allowed')\n")
  program(join(bin, 'pod'), '#!/bin/sh\necho "pods as they come: $1"\n')
  program(join(bin, 'npx'), '#!/bin/sh\n[ "$FC_MAC" = 1 ] || exit 9\nmkdir -p ios/App.xcworkspace\n')
  program(join(bin, 'xcodebuild'), `#!/bin/bash
echo "$@" > "$SAID"
while [ "$1" != -derivedDataPath ]; do shift; done
in=$2/Build/Products/Release-maccatalyst/App.app/Contents
mkdir -p "$in/Resources/www.bundle" "$in/PlugIns/FarCoolerNotify.appex"
[ -n "$BLANK" ] || touch "$in/Resources/main.jsbundle"
if [ -n "$BROKEN" ]; then
  printf '%s\\n' '/a/One.swift:2:3: error: no' '/a/One.swift:2:3: error: no' '/a/Two.mm:4:5: fatal error: gone' '** BUILD FAILED **'
  exit 65
fi
`)
  const run = (out, env) => exec('bash', [join(dir, 'scripts/mac.sh'), 'build', join(dir, out)], { env: { ...clean, PATH: `${bin}:${process.env.PATH}`, SAID: join(dir, 'said'), ...env } })
  const built = await run('out', {})
  assert.equal(built.code, 0, built.said)
  assert.ok(existsSync(join(built.said.trim().split('\n').at(-1), 'Contents/Resources/main.jsbundle')))
  const asked = readFileSync(join(dir, 'said'), 'utf8')
  assert.match(asked, /variant=Mac Catalyst .*CODE_SIGNING_ALLOWED=NO .*-IDEBuildingContinueBuildingAfterErrors=YES/)
  const broken = await run('broken', { BROKEN: '1' })
  assert.equal(broken.code, 1)
  assert.match(broken.said, /Files that failed:\n\/a\/One\.swift\n\/a\/Two\.mm\n/)
  const blank = await run('blank', { BLANK: '1' })
  assert.equal(blank.code, 1)
  assert.match(blank.said, /has no Contents\/Resources\/main\.jsbundle/)
  // The pinned pods and no others, but in the split view's trial, which has more. Never in the app the owner installs: its
  // PlistBuddy is not here, so that build stops after its pods.
  assert.match(built.said, /pinned pods/)
  assert.doesNotMatch(built.said, /as they come/)
  mkdirSync(join(dir, 'modules/fc-split'), { recursive: true })
  const trial = await run('trial', {})
  assert.equal(trial.code, 0, trial.said)
  assert.match(trial.said, /slow scan allowed\npods as they come: install/)
  assert.doesNotMatch(trial.said, /pinned pods/)
  const owners = await run('owners', { FC_MAC_BUILD: '7', FC_MAC_VERSION: '1.0.0' })
  assert.match(owners.said, /pinned pods/)
  assert.doesNotMatch(owners.said, /as they come/)
})

/// A row of each screen, as the app drew it from its stand-in data (Dec 30, in Chrome at the Mac's three widths).
const DRAWN = {
  orchestrator: ["ov-1951's agent asks: Allow ?  The builder wants to run the client crate's tests.", 'On the ticket'],
  needs: ['Ready for review: Passkey\u00a0refusals, +212 −40, 21m'],
  board: ['In progress', '10'],
  landings: ['Failed · ov-1958, Push: one notice per question, 5 review rounds', 'Failed'],
  home: ['Account, Sign in and\u00a0runners'],
}

/// What an unsigned app was refused, as CI's Mac said it (run 52918220370).
const REFUSED = {
  keychain: "Calling the 'setValueWithKeySync' function has failed → Caused by: A required entitlement is not present.",
  noticeKey: "Calling the 'makeNoticeKey' function has failed → Caused by: No notice key: The Keychain wasn’t readable (-34018)",
  pushToken: 'Notifications are not allowed for this application',
  plantedKey: "Calling the 'signBytes' function has failed → Caused by: The Keychain wasn’t readable (-34018)",
  sessionKey: "Calling the 'sessionKey' function has failed → Caused by: The Keychain wasn’t readable (-34018)",
  alone: "failed (Calling the 'passkeyCreate' function has failed → Caused by: ASAuthorizationError 1004: The operation couldn’t be completed. The calling process does not have an application identifier. Make sure it is properly configured.)",
}

/// The Mac app and macOS's tools, as far as scripts/mac-shoot.mjs uses them.
function standIns(name) {
  const dir = join(scratch, name), bin = join(dir, 'bin'), macos = join(dir, 'App.app/Contents/MacOS')
  for (const made of [bin, macos]) mkdirSync(made, { recursive: true })
  // The app answers its core and, on `device`, each check; what it shows is in a file for the window's reader.
  program(join(macos, 'App'), `#!/usr/bin/env node
const { writeFileSync } = require('fs')
const screen = process.argv[process.argv.indexOf('-fcRun') + 1]
const note = body => fetch('http://127.0.0.1:' + process.env.FC_MAC_PORT + '/note', { method: 'POST', body: JSON.stringify(body) })
const shows = JSON.parse(process.env.DRAWN)
// A blank list still has its identifier, and the ticket open beside it has its key.
const names = JSON.parse(process.env.NAMES)
const rows = process.env.BLANK === screen ? [screen + '-list', 'pane-thread', 'ov-1951 · Board: keep the tab across a reload'] : [...shows[screen] ?? ['device']]
if (screen === 'needs' && !process.env.UNNAMED) rows.push('Board: keep the tab across a reload')
if (process.env.STRAY === screen) rows.push('{"n":0}')
writeFileSync(process.env.SHOWN, JSON.stringify({ name: process.env.MISNAMED === screen ? 'Far Cooler Test' : names[screen] ?? 'Home', words: process.env.BARE === screen ? rows : [...rows, 'strip-ask'] }))
note({ what: 'core: start', ok: true }).then(async () => {
  if (screen !== 'device') return
  const refusals = JSON.parse(process.env.REFUSALS)
  const say = part => note({ what: 'device: ' + part, ok: !refusals[part], text: part === 'window' ? process.env.IDIOM ?? 'the Mac’s idiom' : refusals[part] ?? 'a | b' })
  const parts = process.env.PARTS.split(',')
  // As the app did: every check but the last twice over, and the last one late.
  for (const part of [...parts.slice(0, -1), ...parts.slice(0, -1)]) await say(part)
  setTimeout(() => say(parts.at(-1)), 700)
})
setInterval(() => {}, 1000)
`)
  program(join(bin, 'open'), '#!/bin/bash\napp=$3; while [ "$1" != --args ]; do shift; done; shift\n"$app/Contents/MacOS/App" "$@" > /dev/null 2>&1 &\n')
  program(join(bin, 'screencapture'), `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('fs')
const png = Buffer.alloc(24)
png.writeUInt32BE(Number(readFileSync(process.env.SHOWN + '.wide', 'utf8')), 16); png.writeUInt32BE(100, 20)
writeFileSync(process.argv.at(-1), png)
`)
  program(join(dir, 'window'), `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('fs')
const [what, , width, height] = process.argv.slice(2), wide = Math.min(Number(width), Number(process.env.WIDEST ?? 9999))
if (what === 'size') writeFileSync(process.env.SHOWN + '.wide', String(wide))
const shown = () => JSON.parse(readFileSync(process.env.SHOWN, 'utf8'))
const lines = what === 'blob' ? [{ blob: '0a1b' }] : what === 'read' ? [{ role: 'AXWindow', words: ['SceneWindow', shown().name] }, { role: 'AXGroup', words: shown().words }] : [what === 'size' ? { id: 7, width: wide, height: Number(height) } : { width: 1920 }]
console.log(lines.map(line => JSON.stringify(line)).join('\\n'))
`)
  program(join(bin, 'plutil'), '#!/bin/sh\necho dev.farcooler.spike.test\n')
  // The defaults as a file of lines; LEAKED is a key the app itself left there.
  program(join(bin, 'defaults'), `#!/bin/sh
[ "$2" = dev.farcooler.spike.test ] || exit 1
case $1 in
write) echo "$3 = {length = 2, bytes = 0x$5};" >> "$SHOWN.defaults" ;;
read) cat "$SHOWN.defaults"; [ -z "$LEAKED" ] || echo "\\"fc.session.se.$LEAKED\\" = 1;" ;;
delete) rm "$SHOWN.defaults" ;;
esac
`)
  program(join(bin, 'swiftc'), `#!/bin/sh\nfor last; do :; done\ncp "${join(dir, 'window')}" "$last"\n`)
  return { dir, bin }
}

/// scripts/mac.sh's `open` on the stand-ins, on a port of its own: this file runs in several worktrees at once (ov-2293).
/// The hands (mac-hands.test.mjs) are left out unless `hands` gives them time.
async function open(name, env = {}, hands = 0) {
  const { dir, bin } = standIns(name), out = join(dir, 'out')
  const seconds = JSON.stringify({ start: 20, drawn: 0.1, settle: 0, parts: 5, hand: 0, hands })
  const ran = await exec('bash', [join(app, 'scripts/mac.sh'), 'open', join(dir, 'App.app'), out], { env: { ...clean, HOME: dir, GITHUB_STEP_SUMMARY: '', PATH: `${bin}:${process.env.PATH}`, SHOWN: join(dir, 'shown'), DRAWN: JSON.stringify(DRAWN), REFUSALS: JSON.stringify(REFUSED), NAMES: JSON.stringify(NAMES), PARTS: PARTS.join(), FC_MAC_PORT: '0', FC_MAC_SECONDS: seconds, ...env } })
  return { ...ran, out, shots: existsSync(out) ? readdirSync(out).filter(file => /^mac-.*\.png$/.test(file)) : [] }
}

test('a port already held, or a server that never answers, fails the run in 30 s and says so', async () => {
  // Accepts and says nothing, as what held the port when a landing was turned down after 601 s.
  const deaf = createServer(() => {}).listen(0, '127.0.0.1')
  await once(deaf, 'listening')
  const silent = join(scratch, 'silent.mjs')
  writeFileSync(silent, `import { createServer } from 'node:net'
const server = createServer(() => {}).listen(0, '127.0.0.1', () => console.log('local test setup on 127.0.0.1:' + server.address().port + ', store none'))
`)
  const began = Date.now()
  try {
    const [held, mute] = await Promise.all([open('held', { FC_MAC_PORT: String(deaf.address().port) }), open('mute', { FC_MAC_SERVER: silent })])
    assert.ok(Date.now() - began < 30_000, `${Date.now() - began} ms`)
    assert.equal(held.code, 1, held.said)
    assert.match(held.said, new RegExp(`FAILED: the log server did not start on port ${deaf.address().port}: .*EADDRINUSE`))
    assert.equal(mute.code, 1, mute.said)
    assert.match(mute.said, /FAILED: waited 15 s for http:\/\/127\.0\.0\.1:\d+\/log, which never answered/)
  } finally {
    deaf.close()
  }
})

test('the run takes every picture, and fails a blank list, a narrow window and a silent part', async () => {
  const every = Object.keys(SCREENS).flatMap(screen => WINDOWS.map(([width]) => `mac-${screen}-${width}.png`)).sort()
  const [good, bad] = await Promise.all([
    open('good'),
    open('bad', { BLANK: 'needs', WIDEST: '1800', MISNAMED: 'board', BARE: 'landings', IDIOM: 'the pad idiom', PARTS: PARTS.filter(part => part !== 'camera').join() }),
  ])
  assert.equal(good.code, 0, good.said)
  assert.deepEqual(good.shots.sort(), every)
  assert.ok(!existsSync(join(scratch, 'good/shown.defaults')), 'the planted key is taken away again')
  // A refusal an unsigned app must get is an answer, and said to be expected.
  const parts = readFileSync(join(good.out, 'parts.md'), 'utf8')
  for (const part of Object.keys(REFUSED)) assert.match(parts, new RegExp(`\\| ${part} \\| refused, as unsigned \\|`))
  assert.equal(bad.code, 1)
  assert.deepEqual(bad.shots.sort(), every)
  for (const what of [/FAILED: needs at 900: nothing in the window/, /FAILED: home: the window is 1800 wide, not 1920/, /FAILED: camera never answered/, /FAILED: board at 900: the window is named .*Far Cooler Test, not Board/, /FAILED: landings at 900: there is no strip/, /FAILED: the app is not in the Mac's idiom/]) assert.match(bad.said, what)
  assert.doesNotMatch(bad.said, /FAILED: home at 900/)
  assert.doesNotMatch(good.said, /never answered/)
  // Anything else refused fails: another part, or the passkey for another reason.
  const other = await open('other', { UNNAMED: '1', STRAY: 'home', LEAKED: 'fc-test-session', REFUSALS: JSON.stringify({ ...REFUSED, camera: 'no camera', plantedKey: 'SIGNED with a session key that was only in the app’s defaults', alone: 'ASAuthorizationError 1004: the domain is not associated' }) })
  assert.equal(other.code, 1)
  for (const what of [/FAILED: camera was refused: no camera/, /FAILED: plantedKey was refused: SIGNED/, /FAILED: the session key fc-test-session is in the app's defaults/, /FAILED: alone was refused: .*not associated/, /FAILED: needs at 900: the opened ticket is not named/, /FAILED: home at 900: the slide check's line shows/]) assert.match(other.said, what)
  assert.doesNotMatch(other.said, /FAILED: keychain/)
})

test('the run tries the hands, and fails by name what an app does not do', async () => {
  const ran = await open('hands', {}, 30)
  assert.equal(ran.code, 1)
  assert.match(ran.said, /FAILED: hands: a right-click opens a row’s menu, in one column: /)
  assert.match(ran.said, /FAILED: hands: text pastes into a message: /)
  // Kept with the pictures, for whoever has no log of the run.
  assert.match(readFileSync(join(ran.out, 'wrong.txt'), 'utf8'), /^hands: a right-click opens a row’s menu, in one column: /m)
})

test('only a link to the slide check asks for it', () => {
  assert.equal(slideAsked('farcooler-spike-test://slide?run=1'), 'rest')
  assert.equal(slideAsked('farcooler-spike-test://slide-writing'), 'writing')
  for (const url of [null, '', 'farcooler-spike-test://needs?run=1', 'farcooler-spike-test://tabs', 'farcooler-spike-test://slides']) assert.equal(slideAsked(url), null, String(url))
})

test('the Mac\'s bars stay in their columns, and its group heads do not stick', () => {
  const source = file => readFileSync(join(app, file), 'utf8')
  assert.match(source('modules/fc-device/ios/TitleEdge.swift'), /#if targetEnvironment\(macCatalyst\)[\s\S]*preferredBehavioralStyle = \.pad[\s\S]*?#endif/)
  assert.match(source('src/screens/board-kit.tsx'), /stickyHeaderIndices=\{STICKS \? stuck : undefined\}/)
})

/// Yoga works a percentage flexBasis out once, so an answer kept its width as its card got narrower (ov-2288).
test('no answer is as wide as a percentage basis says', () => {
  const source = readFileSync(join(app, 'src/shared/Action.tsx'), 'utf8')
  assert.doesNotMatch(source, /flexBasis: '\d+%'/)
  assert.match(source, /whole: \{ width: '100%' \}/)
})

test('what Catalyst lacks is compiled out of the Mac app', () => {
  const swift = readFileSync(join(app, 'modules/fc-device/ios/FoldView.swift'), 'utf8')
  const mac = swift.replace(/^ *#if !targetEnvironment\(macCatalyst\)\n[\s\S]*?^ *#endif\n/gm, '').replace(/^ *\/\/.*\n/gm, '')
  assert.doesNotMatch(mac, /UIHingeInteraction|reservedRegions/)
  assert.match(mac, /onFold\(/)
})

/// The Swift that a Catalyst build compiles (`mac`), or an iPhone's, with no comments.
function compiled(swift, mac) {
  const is = { 'targetEnvironment(macCatalyst)': mac, '!targetEnvironment(macCatalyst)': !mac, 'targetEnvironment(simulator)': false, 'os(iOS)': true }
  const open = []
  const kept = swift.split('\n').filter(line => {
    const [, word, what] = /^\s*#(if|else|endif|elseif)\b\s*(.*)$/.exec(line) ?? []
    if (word === 'if') { assert.ok(what in is, `#if ${what}`); open.push(is[what]) }
    else if (word === 'else') open.push(!open.pop())
    else if (word === 'endif') open.pop()
    else { assert.equal(word, undefined, line); return open.every(Boolean) && !/^\s*\/\//.test(line) }
    return false
  })
  assert.equal(open.length, 0)
  return kept.join('\n')
}

/// On a Mac the app has no container, so its defaults are a file any program of the same person reads, and the enclave's
/// blob signs for whichever of them holds it (ov-2264).
test('the Mac keeps the session key in the Keychain alone, and the iPhone where it did', () => {
  const source = file => readFileSync(join(app, 'modules/fc-device/ios', file), 'utf8')
  const mac = compiled(source('SessionKeys.swift'), true), phone = compiled(source('SessionKeys.swift'), false)
  assert.doesNotMatch(mac, /UserDefaults|try\?/)
  for (const what of ['kSecUseDataProtectionKeychain: true', 'kSecAttrAccessGroup: try NoticeKeys.ownGroup()', 'kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly']) assert.ok(mac.includes(what), what)
  assert.doesNotMatch(phone, /SecItem/)
  assert.match(phone, /UserDefaults\.standard\.set\(blob, forKey: name\(alias\)\)/)
  // The module has no other way to a blob: each of the four that use one asks SessionKeys, and none swallows a refusal.
  for (const built of [true, false]) {
    const module = compiled(source('FcDeviceModule.swift'), built)
    assert.doesNotMatch(module, /UserDefaults|fc\.session|try\? SessionKeys/)
    assert.equal(module.match(/try SessionKeys\.find\(alias\)/g).length, 3)
    assert.equal(module.match(/try SessionKeys\.keep\(alias, key\.dataRepresentation\)/g).length, 1)
    assert.equal(module.match(/try SessionKeys\.forget\(alias\)/g).length, 1)
    assert.equal(module.match(/dataRepresentation/g).length, 4)
  }
})

test('what the run looks for is what the app has', () => {
  // Each screen's words are in its own rows alone: not in another's, an empty list, the tab bar, or what is open beside it.
  const beside = ['needs-list', 'board-list', 'landings-list', 'home-list', 'pane-thread', 'column-list', 'Home', 'Needs you', 'Board', 'Landings', 'Nothing opened', 'ov-1951', 'Board: keep the tab across a reload', 'Asks to run a command', 'Nothing new since the last landing.']
  for (const [screen, what] of Object.entries(SCREENS)) {
    assert.ok(holds([{ words: DRAWN[screen] }], what), screen)
    for (const [other, words] of Object.entries(DRAWN)) if (other !== screen) assert.equal(holds([{ words }], what), false, `${screen}'s in ${other}`)
    assert.equal(holds([{ words: beside }], what), false, screen)
  }
  // And the data and the app still have them.
  const now = Date.now(), has = (value, what) => assert.match(JSON.stringify(value), what)
  has(needsList(now).items.find(item => item.kind === 'review'), /"Ready for review".*"Passkey refusals"/)
  has(landingsRead(now), SCREENS.landings)
  has(orchestratorThread(), SCREENS.orchestrator)
  has(boardRead(now), /"in_progress"/)
  has(boardRead(now), /"Board: keep the tab across a reload"/)
  assert.ok(OPENED.test('Board: keep the tab across a reload'))
  const source = file => readFileSync(join(app, file), 'utf8')
  assert.match(source('src/wiring/screens/home.tsx'), SCREENS.home)
  // The key the run plants is the one the check asks for, and both runs and the iPhone's Swift name it alike.
  for (const file of ['src/test-setup/mac.ts', 'scripts/mac-shoot.mjs']) assert.match(source(file), /PLANTED = 'fc-test-planted'/)
  assert.match(source('modules/fc-device/ios/SessionKeys.swift'), /"fc\.session\.se\.\\\(alias\)"/)
  assert.deepEqual(keysIn('"fc.session.se.a-1" = {length = 2};\n    "fc.session.sw.b" = 1;\n    "fc.crashes" = 1;'), ['a-1', 'b'])
  assert.deepEqual([...source('src/test-setup/mac.ts').matchAll(/^  async (\w+)\(\) \{$/gm)].map(found => found[1]), PARTS.slice(0, -2))
  assert.match(source('src/test-setup/Device.tsx'), /\[\.\.\.Object\.keys\(MAC\), 'sessionKey', 'alone'\]/)
  assert.deepEqual(sizeOf(Buffer.concat([Buffer.alloc(16), Buffer.from([0, 0, 7, 128, 0, 0, 4, 0])])), [1920, 1024])
  assert.match(table([]), /\| window \| never \|/)
})
