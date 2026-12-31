// The Mac app (ov-2260), with no Mac: the project `expo prebuild` writes for it, the build command, and the run that
// opens it, on stand-ins for macOS's tools. They are ours, so this says that the run can tell an app that draws from
// one that doesn't, and nothing about macOS. native.yml's `mac` job is the real one.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { holds, PARTS, SCREENS, sizeOf, table, WINDOWS } from '../scripts/mac-shoot.mjs'
import { boardRead, landingsRead, needsList, orchestratorThread } from '../src/fixture.ts'

const app = resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const { podfile, screens, SETTINGS } = require('../mac-catalyst.js')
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
  assert.throws(() => screens('#if TARGET_OS_IOS\n'), /react-native-screens' ios\/RNSScreen\.mm has .* 0 times, not 3/)
})

test('the build command leaves the app where it says, and fails one with no JavaScript in it', async () => {
  const dir = join(scratch, 'build'), bin = join(dir, 'bin')
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  mkdirSync(bin)
  copyFileSync(join(app, 'scripts/mac.sh'), join(dir, 'scripts/mac.sh'))
  program(join(bin, 'npx'), '#!/bin/sh\n[ "$FC_MAC" = 1 ] || exit 9\nmkdir -p ios/App.xcworkspace\n')
  program(join(bin, 'pod'), '#!/bin/sh\n[ "$(basename "$PWD")" = ios ]\n')
  program(join(bin, 'xcodebuild'), `#!/bin/bash
echo "$@" > "$SAID"
while [ "$1" != -derivedDataPath ]; do shift; done
in=$2/Build/Products/Release-maccatalyst/App.app/Contents
mkdir -p "$in/Resources/www.bundle" "$in/PlugIns/FarCoolerNotify.appex"
[ -n "$BLANK" ] || touch "$in/Resources/main.jsbundle"
`)
  const run = (out, env) => exec('bash', [join(dir, 'scripts/mac.sh'), 'build', join(dir, out)], { env: { ...clean, PATH: `${bin}:${process.env.PATH}`, SAID: join(dir, 'said'), ...env } })
  const built = await run('out', {})
  assert.equal(built.code, 0, built.said)
  assert.ok(existsSync(join(built.said.trim().split('\n').at(-1), 'Contents/Resources/main.jsbundle')))
  const asked = readFileSync(join(dir, 'said'), 'utf8')
  assert.match(asked, /variant=Mac Catalyst .*CODE_SIGNING_ALLOWED=NO/)
  const blank = await run('blank', { BLANK: '1' })
  assert.equal(blank.code, 1)
  assert.match(blank.said, /has no Contents\/Resources\/main\.jsbundle/)
})

/// The Mac app and macOS's tools, as far as scripts/mac-shoot.mjs uses them.
function standIns(name) {
  const dir = join(scratch, name), bin = join(dir, 'bin'), macos = join(dir, 'App.app/Contents/MacOS')
  for (const made of [bin, macos]) mkdirSync(made, { recursive: true })
  // The app answers its core and, on `device`, each check; what it shows is in a file for the window's reader.
  program(join(macos, 'App'), `#!/usr/bin/env node
const { writeFileSync } = require('fs')
const screen = process.argv[process.argv.indexOf('-fcRun') + 1]
const note = body => fetch('http://127.0.0.1:' + process.env.FC_MAC_PORT + '/note', { method: 'POST', body: JSON.stringify(body) })
const shows = { orchestrator: 'pane-thread', needs: 'ov-1951', board: 'board-list', landings: 'landings-list', home: 'home-list' }
writeFileSync(process.env.SHOWN, process.env.BLANK === screen ? 'nothing' : shows[screen] ?? 'device')
note({ what: 'core: start', ok: true }).then(async () => {
  if (screen === 'device') for (const part of process.env.PARTS.split(',')) await note({ what: 'device: ' + part, ok: part !== 'keychain', text: 'a | b' })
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
console.log(JSON.stringify(what === 'read' ? { role: 'AXGroup', words: [readFileSync(process.env.SHOWN, 'utf8')] } : what === 'size' ? { id: 7, width: wide, height: Number(height) } : { width: 1920 }))
`)
  program(join(bin, 'swiftc'), `#!/bin/sh\nfor last; do :; done\ncp "${join(dir, 'window')}" "$last"\n`)
  return { dir, bin }
}

test('the run takes every picture, and fails a blank screen, a narrow window and a silent part', async () => {
  const run = async (name, port, env = {}) => {
    const { dir, bin } = standIns(name), out = join(dir, 'out')
    const seconds = JSON.stringify({ start: 20, drawn: 0.1, settle: 0, parts: 5 })
    const ran = await exec('bash', [join(app, 'scripts/mac.sh'), 'open', join(dir, 'App.app'), out], { env: { ...clean, HOME: dir, GITHUB_STEP_SUMMARY: '', PATH: `${bin}:${process.env.PATH}`, SHOWN: join(dir, 'shown'), PARTS: PARTS.join(), FC_MAC_PORT: String(port), FC_MAC_SECONDS: seconds, ...env } })
    return { ...ran, out, shots: existsSync(out) ? readdirSync(out).filter(file => /^mac-.*\.png$/.test(file)) : [] }
  }
  const every = Object.keys(SCREENS).flatMap(screen => WINDOWS.map(([width]) => `mac-${screen}-${width}.png`)).sort()
  const [good, bad] = await Promise.all([
    run('good', 18941),
    run('bad', 18942, { BLANK: 'board', WIDEST: '1800', PARTS: PARTS.filter(part => part !== 'camera').join() }),
  ])
  assert.equal(good.code, 0, good.said)
  assert.deepEqual(good.shots.sort(), every)
  // A refusal is an answer: unsigned, the Keychain must refuse.
  assert.match(readFileSync(join(good.out, 'parts.md'), 'utf8'), /\| keychain \| refused \| a \\\| b \|/)
  assert.equal(bad.code, 1)
  assert.deepEqual(bad.shots.sort(), every)
  for (const what of [/FAILED: board at 900: nothing in the window/, /FAILED: home: the window is 1800 wide, not 1920/, /FAILED: camera never answered/]) assert.match(bad.said, what)
  assert.doesNotMatch(bad.said, /FAILED: needs at/)
})

test('what the run looks for is what the app has', () => {
  const words = value => [{ words: JSON.stringify(value).split('"') }]
  const now = Date.now()
  for (const [screen, data] of [['needs', needsList(now)], ['board', boardRead(now)], ['landings', landingsRead(now)], ['orchestrator', orchestratorThread()]]) assert.ok(holds(words(data), SCREENS[screen]), screen)
  // Never the tab bar's own words, which every screen has.
  for (const what of Object.values(SCREENS)) assert.equal(holds([{ words: ['Home', 'Needs you', 'Board', 'Landings', 'Nothing opened'] }], what), false)
  const source = file => readFileSync(join(app, file), 'utf8')
  assert.deepEqual([...source('src/test-setup/mac.ts').matchAll(/^  async (\w+)\(\) \{$/gm)].map(found => found[1]), PARTS.slice(0, -2))
  assert.match(source('src/test-setup/Device.tsx'), /\[\.\.\.Object\.keys\(MAC\), 'sessionKey', 'alone'\]/)
  assert.deepEqual(sizeOf(Buffer.concat([Buffer.alloc(16), Buffer.from([0, 0, 7, 128, 0, 0, 4, 0])])), [1920, 1024])
  assert.match(table([]), /\| window \| never \|/)
})
