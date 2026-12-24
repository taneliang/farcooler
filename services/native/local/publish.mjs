#!/usr/bin/env node
// Export the app's JavaScript as an update (ov-1945): `expo export` for one
// platform, stored under the runtime version the installed build reports (its
// fingerprint), newest last. It never signs: its manifest is unsigned, and the
// app, which pins the signing certificate, refuses it. A release is made by
// local/sign.mjs (ov-2047), which runs the commit's own copy of this in a
// sandbox (local/apart.mjs), over a clean checkout, and signs what comes out.
//
//   node local/publish.mjs [--platform android] [--message "..."]
//     [--origin https://<update host>] [--app DIR] [--store DIR] [--fresh]
//
// --origin is where the app fetches the update's files. A test build's
// (FC_TEST_BUILD=1) defaults to this computer, as the emulator reaches it; the
// real app takes no cleartext (release-profile.js), so there it must be given.
//
// --app is another checkout's services/native, --store where the update goes.
// --fresh installs the packages and builds the core's wasm first, for a
// checkout that has neither.
//
// It waits its turn to export (scripts/one-export.mjs). FC_SHARE_EXPORT=1, for
// tests, lets a test build's update reuse the export of an unchanged tree; the
// real app's is always made afresh.

import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

import { expoExport, updateArgs } from '../scripts/one-export.mjs'
import testBuild from '../test-build.js'
import { STORE } from './server.mjs'
import { signUpdate } from './signing.mjs'

if (process.argv.includes('--key') || process.env.FC_UPDATE_SIGNING_KEY) {
  console.error('publish.mjs exports only and must not be told where the signing key is: drop --key and FC_UPDATE_SIGNING_KEY, and sign a release with local/sign.mjs')
  process.exit(2)
}
const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const app = resolve(flag('--app', resolve(import.meta.dirname, '..')))
const store = resolve(flag('--store', STORE))
const platform = flag('--platform', 'android')
const origin = flag('--origin', testBuild.on() ? testBuild.ORIGIN : '').replace(/\/$/, '')
if (!testBuild.on() && !origin.startsWith('https://')) {
  console.error('pass --origin https://<update host>: the real app fetches nothing in cleartext (or set FC_TEST_BUILD=1 for a test build)')
  process.exit(2)
}
const loud = { stdio: ['ignore', 'inherit', 'inherit'] }
const exec = (command, args, opts = {}) => execFileSync(command, args, { cwd: app, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts })
const run = (args, opts) => exec('npx', args, opts)
const out = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-export-'))

if (process.argv.includes('--fresh')) {
  exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], loud)
  const wasm = join(out, 'fc-web')
  // --bundle, unlike CI's check module, refuses a tree with changes and needs wasm-opt.
  exec(join(app, '../../crates/web/test-module.sh'), ['--bundle', wasm], loud)
  exec('node', ['scripts/core-module.mjs', '--from', wasm], loud)
}

const runtime = JSON.parse(run(['expo-updates', 'runtimeversion:resolve', '--platform', platform])).runtimeVersion
const expoClient = JSON.parse(run(['expo', 'config', '--json', '--type', 'public']))
const started = Date.now()
await expoExport(updateArgs(platform), join(out, 'update'), { app, share: testBuild.on() && process.env.FC_SHARE_EXPORT === '1' && !process.argv.includes('--fresh') })
const exported = Date.now() - started
if (process.argv.includes('--fresh')) {
  const core = readFileSync(join(app, '.fc-web/bytes.js'), 'utf8').match(/'([A-Za-z0-9+/=]+)'/)[1]
  const holds = readdirSync(join(out, 'update'), { recursive: true, withFileTypes: true }).some(f => f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(core))
  if (!holds) throw new Error("the export does not hold the core's wasm")
}
const id = randomUUID()
const createdAt = new Date().toISOString()
const dir = join(store, runtime, `${createdAt.replace(/[:.]/g, '-')}-${id.slice(0, 8)}`)
mkdirSync(dir, { recursive: true })
cpSync(join(out, 'update'), dir, { recursive: true })
writeFileSync(join(dir, 'published.json'), JSON.stringify({ id, createdAt, message: flag('--message', ''), expoClient }, null, 2))
rmSync(out, { recursive: true, force: true })
signUpdate(dir, { runtime, origin, privateKeyPem: null })
console.error('published unsigned: an app that pins the update certificate refuses it (local/sign.mjs makes a release)')
console.log(JSON.stringify({ id, runtime, platform, exportMs: exported, dir, signed: false }))
