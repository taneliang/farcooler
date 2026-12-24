#!/usr/bin/env node
// Make and sign a release of the app's JavaScript (ov-2007, ov-2047), on the
// owner's machine that holds the update-signing key: one where no agents run,
// never the update host, CI or this repository. (Until that key exists, a
// temporary one signs in GitHub: local/github-update.mjs, ov-2159.)
//
//   node local/sign.mjs <commit> --key <private-key.pem> --origin <host URL>
//     [--platform android|ios] [--message "..."]
//
// It signs no export it is handed. It checks <commit> out afresh, and has
// local/publish.mjs export that in a process of its own, which gets a short
// list of environment variables, no terminal, and nothing about the key. Then
// it shows the commit, runtime, bundle hash and date, asks, asks for the key's
// passphrase, and signs the manifest it showed. The signed update goes in
// local/store/<runtime>/, for the host to be given as it is.
//
// <host URL> is where the app fetches from (app.json `updates.url`'s origin):
// the asset URLs are inside what is signed.
//
// releases.json, beside the key, lists what was signed. A release must be
// newer than the last one there for its runtime: the app takes only newer
// updates, so it would never run an older one.

import { execFileSync, spawn } from 'node:child_process'
import { createHash, createPrivateKey } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'

import { PLATFORMS } from './protocol.mjs'
import { STORE } from './server.mjs'
import { buildManifest, signManifest, verifyManifest } from './signing.mjs'

const APP = 'services/native'
const CERTIFICATE = `${APP}/certs/certificate.pem`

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

/// The key file's text, if it is one passphrase-encrypted PKCS#8 key and
/// nothing else. The older `Proc-Type: 4,ENCRYPTED` form is refused too: one
/// round of MD5 stands between its passphrase and a guesser.
export function encryptedKey(path) {
  const pem = readFileSync(path, 'utf8')
  const blocks = [...pem.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----/g)].map(m => m[1])
  if (blocks.length !== 1 || blocks[0] !== 'ENCRYPTED PRIVATE KEY') {
    throw new Error(`the signing key ${path} is not a passphrase-encrypted PKCS#8 key (BEGIN ENCRYPTED PRIVATE KEY); README.md, "The owner's one-time setup", says how to make one`)
  }
  return pem
}

/// Refuses a date that would strand the apps that take it (one in the future:
/// they refuse every later update) or that they would never take (one not
/// newer than the last release for the runtime).
export function checkDate(createdAt, { now = new Date(), last = null } = {}) {
  const at = new Date(createdAt)
  if (typeof createdAt !== 'string' || Number.isNaN(at.getTime()) || at.toISOString() !== createdAt) throw new Error(`the export's date is not an ISO time: ${plain(createdAt)}`)
  if (at > now) throw new Error(`the export is dated ${createdAt}, in the future (it is ${now.toISOString()})`)
  if (last && at <= new Date(last.createdAt)) throw new Error(`the export is dated ${createdAt}, no newer than the last release signed for this runtime (${last.createdAt}, ${last.commit}); is this machine's clock right?`)
}

const PASSED = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'RUSTUP_HOME', 'AR_wasm32_unknown_unknown',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS']
/// The export's environment: a named few, so neither the key's path nor a
/// build flag (FC_TEST_BUILD, EXPO_PUBLIC_*) gets in. Temporary files and
/// caches are its own, under `work`: Metro and Cargo would otherwise reuse
/// what another process of this user left in the shared ones.
export function exportEnv(work, env = process.env) {
  return {
    ...Object.fromEntries(PASSED.filter(name => env[name] !== undefined).map(name => [name, env[name]])),
    CI: '1', EXPO_NO_TELEMETRY: '1',
    TMPDIR: join(work, 'tmp'), CARGO_HOME: join(work, 'cargo'), FARCOOLER_TOOL_CACHE: join(work, 'tools'),
  }
}

/// Text from the export or a commit as the terminal may show it: no control
/// character that could redraw what the owner is about to approve.
export const plain = text => String(text).replace(/[\p{Cc}\p{Cf}]/gu, '?')

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/// `commit` alone, with the tags crates/web's build reads its channel from.
/// Fetched rather than linked (`git worktree`, `clone --shared`), so git
/// checks every object against its hash, and no hook or config comes along.
function checkOut(repo, commit, dir) {
  mkdirSync(dir)
  git(dir, 'init', '--quiet', '--template=')
  git(dir, 'fetch', '--quiet', '--no-tags', repo, commit, 'refs/tags/*:refs/tags/*')
  git(dir, 'checkout', '--quiet', '--detach', commit)
  if (git(dir, 'rev-parse', 'HEAD') !== commit || git(dir, 'status', '--porcelain')) throw new Error(`could not make a clean checkout of ${commit}`)
}

/// Runs the export in its own session: it has no terminal to read the
/// passphrase from, and nothing it started is left when it ends.
async function runExport(exporter, args, { env, say, signal }) {
  const child = spawn(process.execPath, [exporter, ...args], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const stop = () => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* all gone */ } }
  signal.addEventListener('abort', stop)
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', line => say(`  export: ${plain(line)}`))
  try {
    // `exit`, not `close`: something it left running could hold the pipes open.
    const code = await new Promise((done, fail) => { child.once('error', fail); child.once('exit', (c, s) => done(c ?? s)) })
    if (code !== 0) throw new Error(signal.aborted ? 'stopped' : `the export failed (${code})`)
  } finally {
    stop()
    signal.removeEventListener('abort', stop)
  }
}

/// The one update an export left in `store`: its folder and runtime.
function onlyUpdate(store) {
  const found = readdirSync(store).flatMap(runtime => readdirSync(join(store, runtime)).map(name => ({ runtime, name, dir: join(store, runtime, name) })))
  if (found.length !== 1) throw new Error(`the export left ${found.length} updates, not one`)
  for (const name of [found[0].runtime, found[0].name]) if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`the export left a folder named ${plain(name)}`)
  return found[0]
}

const hex = b64url => Buffer.from(b64url, 'base64url').toString('hex')

/// What the owner is shown before signing `manifest`.
export function describe({ manifest, commit, subject, onMain, platform, origin, last }) {
  const assets = createHash('sha256').update(manifest.assets.map(a => hex(a.hash)).sort().join('\n')).digest('hex')
  return [
    '',
    'This release is about to be signed:',
    `  commit    ${commit}`,
    `            ${plain(subject)}`,
    `            ${onMain ? 'on origin/main' : 'NOT on origin/main, as this checkout last fetched it'}`,
    `  platform  ${platform}`,
    `  runtime   ${manifest.runtimeVersion}`,
    `  bundle    SHA-256 ${hex(manifest.launchAsset.hash)}`,
    `  assets    ${manifest.assets.length} files, the core's wasm among them; SHA-256 of their hashes ${assets}`,
    `  date      ${manifest.createdAt}`,
    `  served at ${origin}`,
    `  last one  ${last ? `${last.createdAt}, ${last.commit}` : 'none recorded on this machine for this runtime'}`,
    '',
  ].join('\n')
}

/// Export `rev` of `repo` and sign it. `ask(question, { hidden, signal })` reaches the
/// owner. Answers the signed update's folder, or null when they said no.
export async function release({ repo, rev, keyPath, origin, platform = 'android', message = '', store = STORE, exporter = join(import.meta.dirname, 'publish.mjs'), ask, say = console.error, now = () => new Date(), signal = new AbortController().signal }) {
  if (!PLATFORMS.has(platform)) throw new Error(`--platform is one of ${[...PLATFORMS].join(', ')}`)
  if (!URL.canParse(origin) || new URL(origin).origin !== origin) throw new Error(`--origin is the update host alone, as https://updates.example: ${origin}`)
  const key = encryptedKey(keyOutsideRepo(keyPath))
  const ledger = join(dirname(resolve(keyPath)), 'releases.json')
  const releases = existsSync(ledger) ? JSON.parse(readFileSync(ledger, 'utf8')) : []

  const commit = git(repo, 'rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`)
  const subject = git(repo, 'log', '-1', '--format=%s', commit)
  let onMain = true
  try { git(repo, 'merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main') } catch { onMain = false }
  // Read from the commit, not from the checkout the export could write to.
  let certificatePem
  try { certificatePem = git(repo, 'show', `${commit}:${CERTIFICATE}`) } catch { throw new Error(`${commit} has no ${CERTIFICATE}, so no app built from it takes a signed update; commit the certificate first (README.md)`) }

  const work = mkdtempSync(join(process.env.FARCOOLER_BUILD_DIR ?? tmpdir(), 'fc-release-'))
  try {
    say(`exporting a clean checkout of ${commit} (packages, the core's wasm, the bundle); this takes a while`)
    const checkout = join(work, 'checkout')
    const staged = join(work, 'store')
    checkOut(repo, commit, checkout)
    for (const dir of ['tmp', 'store']) mkdirSync(join(work, dir))
    await runExport(exporter, ['--app', join(checkout, APP), '--store', staged, '--fresh', '--platform', platform, '--message', message, '--origin', origin], { env: exportEnv(work), say, signal })

    // The manifest is built here, once: what is shown is what is signed.
    const { dir, runtime, name } = onlyUpdate(staged)
    const manifest = buildManifest(dir, platform, runtime, origin)
    if (!manifest) throw new Error(`the export has no ${platform} build`)
    const body = JSON.stringify(manifest)
    const last = releases.filter(r => r.runtime === runtime).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)).at(-1) ?? null
    checkDate(manifest.createdAt, { now: now(), last })

    say(describe({ manifest, commit, subject, onMain, platform, origin, last }))
    let answer
    do answer = (await ask('Type "sign" to sign it, anything else to stop: ', { signal })).trim(); while (answer === '')
    if (answer !== 'sign') { say('nothing was signed'); return null }

    const signature = signManifest(body, await unlock(key, { ask, say, signal }))
    verifyManifest({ body, signature, certificatePem, now: now() })

    // Recorded first: a crash after this leaves a date too new, never one too old.
    releases.push({ runtime, platform, createdAt: manifest.createdAt, commit, id: manifest.id, bundle: hex(manifest.launchAsset.hash), signedAt: now().toISOString() })
    writeFileSync(`${ledger}.new`, JSON.stringify(releases, null, 2) + '\n', { mode: 0o600 })
    renameSync(`${ledger}.new`, ledger)
    writeFileSync(join(dir, `manifest-${platform}.json`), body)
    writeFileSync(join(dir, `manifest-${platform}.sig`), signature)
    const out = join(store, runtime, name)
    cpSync(dir, out, { recursive: true, errorOnExist: true, force: false })
    return { dir: out, commit, runtime, platform }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/// The private key, opened with the passphrase the owner types; three tries.
async function unlock(pem, { ask, say, signal }) {
  for (let tries = 1; ; tries++) {
    const passphrase = await ask("The key's passphrase: ", { hidden: true, signal })
    if (passphrase) {
      try { return createPrivateKey({ key: pem, passphrase }) } catch { /* the wrong one */ }
    }
    if (tries === 3) throw new Error('that passphrase does not open the key; nothing was signed')
    say('that passphrase does not open the key; try again')
  }
}

/// A question on the terminal; a hidden answer isn't shown as it is typed.
export function askTerminal(question, { hidden = false, signal = new AbortController().signal } = {}) {
  return new Promise((done, fail) => {
    if (hidden) process.stderr.write(question)
    const output = hidden ? new Writable({ write: (_chunk, _encoding, next) => next() }) : process.stderr
    const lines = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
    if (!hidden) { lines.setPrompt(question); lines.prompt() }
    let answer
    lines.once('line', line => { answer = line; lines.close() })
    lines.once('SIGINT', () => lines.close())
    signal.addEventListener('abort', () => lines.close())
    lines.once('close', () => {
      if (hidden || answer === undefined) process.stderr.write('\n')
      answer === undefined ? fail(new Error('stopped; nothing was signed')) : done(answer)
    })
  })
}

if (process.argv[1] === import.meta.filename) {
  const flag = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined }
  const rev = process.argv[2]
  const [key, origin] = [flag('--key'), flag('--origin')]
  if (!rev || rev.startsWith('--') || !key || !origin) {
    console.error('usage: node local/sign.mjs <commit> --key <private-key.pem> --origin <host URL> [--platform android|ios] [--message "..."]')
    process.exit(2)
  }
  const stop = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => stop.abort())
  try {
    if (!process.stdin.isTTY) throw new Error('signing asks questions, so it needs a terminal')
    const signed = await release({ repo: git(import.meta.dirname, 'rev-parse', '--show-toplevel'), rev, keyPath: key, origin: origin.replace(/\/$/, ''), platform: flag('--platform'), message: flag('--message'), ask: askTerminal, signal: stop.signal })
    if (signed) console.log(JSON.stringify({ ...signed, signed: true }))
    else process.exitCode = 1
  } catch (error) {
    console.error(`sign.mjs: ${error.message}`)
    process.exitCode = 1
  }
}
