// A slow Mac's module scan (ov-2307, scripts/scan-timeout.mjs), with no Mac: Expo's own command that writes the modules
// provider in every Apple build, told it is on one, with a scanner that stands in for expo-modules-macros' binary.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { allowSlowScan, LIMIT, scanner } from '../scripts/scan-timeout.mjs'

const app = resolve(import.meta.dirname, '..')
const modules = join(app, 'node_modules')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-scan-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const run = (program, args, options) => new Promise(done => execFile(program, args, options,
  (error, stdout, stderr) => done({ code: error ? error.code : 0, said: stdout + stderr })))
const program = (path, text) => { writeFileSync(path, text); chmodSync(path, 0o755) }

/// A copy of the installed autolinking, with Expo's 5 s or with ours.
function autolinking(name, slowAllowed) {
  const installed = resolve(dirname(scanner(app)), '../../..')
  const dir = join(scratch, name, 'expo-modules-autolinking')
  cpSync(installed, dir, { recursive: true })
  const file = join(dir, 'build/platforms/apple/moduleScanner.js')
  // Theirs again, should a build have run here.
  writeFileSync(file, readFileSync(file, 'utf8').replace(`timeout: ${LIMIT}\n`, 'timeout: 5000\n'))
  if (slowAllowed) allowSlowScan(file)
  return dir
}

const { SUPPORTED_SCAN_MODULES_SCHEMA_VERSION: schemaVersion } = createRequire(join(modules, 'expo-modules-macros/package.json'))('./build/types.js')
const found = (pkg, file, name) => ({ file: realpathSync(join(modules, pkg, file)), name, accessLevel: 'public', platforms: ['iOS', 'macOS'] })
const REPORT = { schemaVersion, warnings: [], modules: [
  found('expo-application', 'ios/ApplicationModule.swift', 'ApplicationModule'),
  found('expo-modules-core', 'ios/Core/Modules/CoreModule.swift', 'CoreModule'),
] }

// Node's own program, loaded first: this is a Mac, and its scanner is the stand-in.
const mac = join(scratch, 'mac.cjs')
writeFileSync(mac, `
const childProcess = require('node:child_process')
const real = childProcess.execFile
Object.defineProperty(process, 'platform', { value: 'darwin' })
childProcess.execFile = (file, ...rest) => real(file.endsWith('ExpoModulesMacros') ? process.env.SCANNER : file, ...rest)
`)

async function provider(name, slowAllowed, scan) {
  const dir = autolinking(name, slowAllowed)
  const binary = join(scratch, name, 'scanner'), target = join(scratch, name, 'ExpoModulesProvider.swift')
  program(binary, `#!${process.execPath}\n${scan}\n`)
  const ran = await run(process.execPath, ['--require', mac, join(dir, 'bin/expo-modules-autolinking.js'), 'generate-modules-provider',
    '--platform', 'apple', '--target-platform', 'ios', '--app-root', app, '--target', target, '--packages', 'expo-application', 'expo-modules-core'],
  { cwd: app, env: { ...process.env, NODE_PATH: modules, SCANNER: binary } })
  return { ...ran, written: existsSync(target) ? readFileSync(target, 'utf8') : '' }
}

const SLOW = `setTimeout(() => console.log(${JSON.stringify(JSON.stringify(REPORT))}), 6000)`
const MISSING = /error: Scanning for @ExpoModule classes didn't complete.*missing from the modules provider: expo-application, expo-modules-core\./

test('a scan that takes 6 s fails Expo\'s own limit, and builds with ours', async () => {
  const [theirs, ours] = await Promise.all([provider('theirs', false, SLOW), provider('ours', true, SLOW)])
  assert.equal(theirs.code, 1, theirs.said)
  assert.match(theirs.said, /timed out after 5000 ms/)
  assert.match(theirs.said, MISSING)
  assert.equal(ours.code, 0, ours.said)
  assert.doesNotMatch(ours.said, /Scanning for/)
  assert.match(ours.written, /ApplicationModule\.self/)
  assert.match(ours.written, /CoreModule\.self/)
})

test('a scan that fails still fails the build, naming the packages', async () => {
  const broken = await provider('broken', true, "console.error('no such luck'); process.exit(1)")
  assert.equal(broken.code, 1, broken.said)
  assert.match(broken.said, /scan-modules` failed: no such luck/)
  assert.match(broken.said, MISSING)
})

test('an Expo update that changes the limit is said, not passed over', () => {
  const file = join(scratch, 'moduleScanner.js')
  writeFileSync(file, 'await scanner.scanModules(roots, { timeout: budget })\n')
  assert.throws(() => allowSlowScan(file), /no longer limits its module scan/)
})

test('pods.mjs and the split view\'s trial allow the slow scan before `pod install`', async () => {
  const dir = join(scratch, 'build'), bin = join(dir, 'bin')
  const auto = join(dir, 'node_modules/expo-modules-autolinking')
  const file = join(auto, 'build/platforms/apple/moduleScanner.js')
  for (const path of ['scripts', 'bin', 'ios', 'modules/fc-split', 'node_modules/expo', dirname(file)]) mkdirSync(resolve(dir, path), { recursive: true })
  for (const path of ['scripts/pods.mjs', 'scripts/scan-timeout.mjs', 'scripts/split.sh', 'test-build.js']) copyFileSync(join(app, path), join(dir, path))
  for (const [path, text] of [['node_modules/expo/package.json', '{}'], [join(auto, 'package.json'), '{}'], ['Podfile.lock', 'COCOAPODS: 1.17.0\n'], ['ios/Podfile', '']]) writeFileSync(resolve(dir, path), text)
  // Stops the build at its pods, having said what the scan's limit was by then.
  program(join(bin, 'pod'), `#!/bin/sh\n[ "$1" = --version ] && exec echo 1.17.0\ngrep timeout: '${file}'\nexit 1\n`)
  program(join(bin, 'npx'), '#!/bin/sh\n')
  const env = { ...process.env, FC_TEST_BUILD: '', FC_MAC: '', PATH: `${bin}:${process.env.PATH}` }
  for (const [what, args] of [[process.execPath, ['scripts/pods.mjs', 'install']], ['bash', ['scripts/split.sh', 'ios', 'out']]]) {
    writeFileSync(file, 'timeout: 5000\n')
    const ran = await run(what, args, { cwd: dir, env })
    assert.equal(ran.code, 1, ran.said)
    assert.match(ran.said, new RegExp(`timeout: ${LIMIT}`), args.join(' '))
  }
})
