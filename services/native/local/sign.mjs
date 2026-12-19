#!/usr/bin/env node
// Sign an exported update for release (ov-2007), on the machine that holds
// the update-signing key: never on the update host, in CI or in this
// repository. Writes each platform's manifest and its signature into the
// update's directory; the host is then given that directory as it is.
//
//   node local/sign.mjs <update dir> --key <private-key.pem> --origin <host URL> [--runtime <version>]
//
// <update dir> is what local/publish.mjs (or `expo export` plus published.json)
// made, under local/store/<runtime>/; the runtime defaults to its parent's name.
// <host URL> is where the app fetches from (app.json `updates.url`'s origin):
// the asset URLs are inside what is signed.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, resolve, sep } from 'node:path'

import { signUpdate } from './signing.mjs'

/// Refuses a key kept inside a git checkout, where one `git add` would publish it.
export function keyOutsideRepo(keyPath) {
  const path = resolve(keyPath)
  let dir = dirname(path)
  while (!existsSync(dir)) dir = dirname(dir)
  let top
  try {
    top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return path
  }
  throw new Error(`the signing key ${path} is inside the git checkout ${top}; keep it off the repository and the update host`)
}

if (process.argv[1] === import.meta.filename) {
  const flag = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined }
  const dir = process.argv[2] && !process.argv[2].startsWith('--') ? resolve(process.argv[2]) : undefined
  const key = flag('--key') ?? process.env.FC_UPDATE_SIGNING_KEY
  const origin = flag('--origin')
  if (!dir || !key || !origin) {
    console.error('usage: node local/sign.mjs <update dir> --key <private-key.pem> --origin <host URL> [--runtime <version>]')
    process.exit(2)
  }
  const runtime = flag('--runtime') ?? basename(dirname(dir))
  const platforms = signUpdate(dir, { runtime, origin: origin.replace(/\/$/, ''), privateKeyPem: readFileSync(keyOutsideRepo(key), 'utf8') })
  console.log(JSON.stringify({ dir: dir.split(sep).slice(-2).join('/'), runtime, platforms, signed: true }))
}
