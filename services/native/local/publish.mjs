#!/usr/bin/env node
// Publish the app's JavaScript as an update to the local updates server
// (ov-1945): `expo export` for one platform, stored under the runtime version
// the installed build reports (its fingerprint), newest last. With a key it
// signs the manifest too (local/signing.mjs, ov-2007); without one the app,
// which pins the signing certificate, refuses the update.
//
//   node local/publish.mjs [--platform android] [--message "..."]
//     [--key <private-key.pem>] [--origin http://10.0.2.2:8787]
//
// The key may also come from FC_UPDATE_SIGNING_KEY. It must live outside
// this repository (local/sign.mjs refuses one inside).

import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

import { STORE } from './server.mjs'
import { keyOutsideRepo } from './sign.mjs'
import { signUpdate } from './signing.mjs'

const app = resolve(import.meta.dirname, '..')
const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const platform = flag('--platform', 'android')
const run = (args, opts = {}) => execFileSync('npx', args, { cwd: app, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts })

const resolved = JSON.parse(run(['expo-updates', 'runtimeversion:resolve', '--platform', platform]))
const runtime = resolved.runtimeVersion
const expoClient = JSON.parse(run(['expo', 'config', '--json', '--type', 'public']))
const out = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-export-'))
const started = Date.now()
run(['expo', 'export', '--platform', platform, '--output-dir', out], { stdio: ['ignore', 'inherit', 'inherit'] })
const exported = Date.now() - started
const id = randomUUID()
const createdAt = new Date().toISOString()
const dir = join(STORE, runtime, `${createdAt.replace(/[:.]/g, '-')}-${id.slice(0, 8)}`)
mkdirSync(dir, { recursive: true })
cpSync(out, dir, { recursive: true })
writeFileSync(join(dir, 'published.json'), JSON.stringify({ id, createdAt, message: flag('--message', ''), expoClient }, null, 2))
rmSync(out, { recursive: true, force: true })
const key = flag('--key', process.env.FC_UPDATE_SIGNING_KEY)
const origin = flag('--origin', 'http://10.0.2.2:8787').replace(/\/$/, '')
signUpdate(dir, { runtime, origin, privateKeyPem: key ? readFileSync(keyOutsideRepo(key), 'utf8') : null })
if (!key) console.error('published unsigned: an app that pins the update certificate will refuse it (pass --key)')
console.log(JSON.stringify({ id, runtime, platform, exportMs: exported, dir, signed: Boolean(key) }))
