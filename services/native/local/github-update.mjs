#!/usr/bin/env node
// An app update signed in GitHub with the temporary key (ov-2159), until the
// owner's own key replaces it. .github/workflows/native-update.yml runs each verb below
// in the job named beside it. local/sign.mjs is how a release is signed after.
//
//   commit   (commit)  picks the commit: on main, CI green, temporary certificate
//   pack     (export)  puts the export in one file. The only verb that runs in a
//                      job where package code ran, and nothing it says is believed
//   check    (check)   refuses what mustn't be signed, and says on the run's page
//                      what the owner is asked to approve
//   sign     (sign)    after the approval: signs that one file, or nothing
//   upload   (sign)    puts it in the bucket (local/upload.mjs)
//   certificate        says which certificate a TestFlight build trusts
//
// What a job is told comes in environment variables. It uses Node alone and no
// package, because `sign` holds the key. The export ran hundreds of packages'
// code, so its file is a stranger's: `open` takes plain names and bytes from it,
// no links, and this file decides the folder's name, which orders the updates.

import { execFileSync } from 'node:child_process'
import { X509Certificate, createPrivateKey } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import certificates from '../update-certificate.js'
import { runtimeName } from './protocol.mjs'
import { sha256 } from './server.mjs'
import { checkDate, plain } from './sign.mjs'
import { buildManifest, signManifest, verifyManifest } from './signing.mjs'
import { served, upload } from './upload.mjs'

const APP = 'services/native'
const CERTIFICATE = `${APP}/certs/certificate.pem`
/// Only TestFlight has builds, so there is only an iPhone to update.
const PLATFORM = 'ios'
export const ORIGIN = new URL(JSON.parse(readFileSync(resolve(import.meta.dirname, '../app.json'), 'utf8')).expo.updates.url).origin
/// Both must be green on a commit, as before Canary publishes it (scripts/canary-gate.py).
/// Neither tests the app or what signs, so the workflow's `tests` job does, and `check` asks for its result.
const LANES = ['ci.yml', 'macos.yml']
/// Where an update's code comes from. A change elsewhere is counted for the owner, not listed.
const SOURCES = ['services/native', 'services/glacier-core', 'services/web/src/client', 'crates', 'proto', 'Cargo.toml', 'Cargo.lock', 'rust-toolchain']
/// What signs. It runs as main has it, not as the commit being sent, so it is held to CI and shown by itself.
const SIGNER = ['.github/workflows/native-update.yml', 'services/native/local', 'services/native/update-certificate.js', 'services/native/app.json']
/// testflight.yml's `record` job leaves an artifact of this name, once Apple has the build.
export const buildRecord = runtime => `testflight-${PLATFORM}-${runtime}`

const git = (repo, ...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 }).trim()
const holds = (repo, ...args) => { try { git(repo, ...args); return true } catch { return false } }

function need(env, name) {
  if (!env[name]) throw new Error(`${name} is not set`)
  return env[name]
}

/// GitHub's own answer, or an error: nothing here takes a missing one for a yes.
async function api(env, path) {
  const url = `${need(env, 'GITHUB_API_URL')}/repos/${need(env, 'GITHUB_REPOSITORY')}/${path}`
  for (let tries = 1; ; tries++) {
    let why
    try {
      const answer = await fetch(url, { headers: { authorization: `Bearer ${need(env, 'GITHUB_TOKEN')}`, accept: 'application/vnd.github+json' } })
      if (answer.ok) return await answer.json()
      why = `GitHub answers ${answer.status}`
      if (answer.status < 500 && answer.status !== 429) tries = 3
    } catch (error) { why = error.message }
    if (tries >= 3) throw new Error(`could not read ${path}: ${why}`)
    await new Promise(done => setTimeout(done, 1000 * tries))
  }
}

/// The certificate in `rev`, if it is the temporary one and still valid. Once the
/// owner's own is on main, this refuses every update: the key in GitHub is over.
function temporaryCertificate(repo, rev, now) {
  let pem
  try { pem = git(repo, 'show', `${rev}:${CERTIFICATE}`) } catch { throw new Error(`${rev} has no ${CERTIFICATE}, so no app built from it takes an update`) }
  return stillTemporary(pem, rev, now)
}

function stillTemporary(pem, rev, now) {
  if (!certificates.temporary(pem)) throw new Error(`the certificate in ${rev} is not the temporary one. Sign with local/sign.mjs, on the computer that holds its key`)
  const ends = new Date(new X509Certificate(pem).validTo)
  if (now > ends) throw new Error(`the temporary certificate ended on ${ends.toISOString()}: no phone takes an update signed for it`)
  return pem
}

export const describeCertificate = pem => {
  const { subject, fingerprint256, validTo } = new X509Certificate(pem)
  return `${plain(subject)}, until ${new Date(validTo).toISOString().slice(0, 10)}, SHA-256 ${fingerprint256}`
}

/// Whether CI passed `commit` on main: the newest run of each lane, completed and green.
async function green(env, commit) {
  for (const lane of LANES) {
    const { workflow_runs: runs } = await api(env, `actions/workflows/${lane}/runs?branch=main&event=push&head_sha=${commit}&per_page=100`)
    const newest = runs.filter(run => run.head_sha === commit).sort((a, b) => a.run_number - b.run_number).at(-1)
    if (newest?.status !== 'completed' || newest.conclusion !== 'success') return { ok: false, why: `${lane} ${newest ? `is ${plain(newest.conclusion ?? newest.status)}` : 'has not run'} for it` }
  }
  return { ok: true }
}

/// The newest commit on main that CI passed.
async function newestGreen(repo, env) {
  const passed = await Promise.all(LANES.map(async lane => new Set((await api(env, `actions/workflows/${lane}/runs?branch=main&event=push&status=success&per_page=100`)).workflow_runs.map(run => run.head_sha))))
  // A run list can be behind a newer run of the same commit, so each is asked about by name.
  for (const sha of git(repo, 'rev-list', '--first-parent', '-n', '1000', 'HEAD').split('\n').filter(sha => passed.every(lane => lane.has(sha))).slice(0, 5)) {
    if ((await green(env, sha)).ok) return sha
  }
  throw new Error('CI has passed no recent commit on main')
}

/// The commit to sign: the one asked for, or the newest on main that CI passed.
export async function pick(repo, env, now = new Date()) {
  temporaryCertificate(repo, 'HEAD', now)
  const newest = await newestGreen(repo, env)
  if (!holds(repo, 'diff', '--quiet', newest, 'HEAD', '--', ...SIGNER)) throw new Error(`main changed how updates are signed after ${newest}, the newest commit CI has passed. Wait for CI, then start again`)
  const asked = (env.COMMIT ?? '').trim()
  let commit
  if (asked) {
    if (!/^[0-9a-f]{7,40}$/.test(asked)) throw new Error('a commit is 7 to 40 of the letters and digits git names it by')
    try { commit = git(repo, 'rev-parse', '--verify', '--end-of-options', `${asked}^{commit}`) } catch { throw new Error(`there is no commit ${asked}`) }
    if (!holds(repo, 'merge-base', '--is-ancestor', commit, 'HEAD')) throw new Error(`${commit} is not on main`)
  } else {
    commit = newest
  }
  const { ok, why } = await green(env, commit)
  if (!ok) throw new Error(`CI is not green on ${commit}: ${why}`)
  sameCertificate(repo, commit, now)
  return commit
}

function sameCertificate(repo, commit, now) {
  const certificatePem = temporaryCertificate(repo, 'HEAD', now)
  if (temporaryCertificate(repo, commit, now) !== certificatePem) throw new Error(`${commit} has another certificate than main has now`)
  return certificatePem
}

const NAME = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/
const plainPath = path => NAME.test(path) && !path.split('/').some(part => part === '.' || part === '..')

/// The one update local/publish.mjs left in `store`, as one file's text.
export function pack(store) {
  const [runtime, ...others] = readdirSync(store)
  const names = readdirSync(join(store, runtime))
  if (others.length || names.length !== 1) throw new Error('the export left more than one update')
  const root = join(store, runtime, names[0])
  const files = {}
  for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) files[join(file.parentPath, file.name).slice(root.length + 1)] = readFileSync(join(file.parentPath, file.name)).toString('base64')
  }
  return JSON.stringify({ runtime, files })
}

/// Writes the packed export `text` under `work`, as <runtime>/<date>-<id>, and
/// builds the manifest to sign. Throws at anything an export doesn't have.
export function open(text, work, { origin, commit }) {
  const { runtime, files } = JSON.parse(text)
  if (!runtimeName(runtime)) throw new Error(`the export's runtime is not one: ${plain(runtime)}`)
  const paths = new Set(Object.keys(files))
  for (const path of paths) if (!plainPath(path)) throw new Error(`the export has a file named ${plain(path)}`)
  const read = name => JSON.parse(Buffer.from(files[name] ?? '', 'base64').toString('utf8'))
  const { id, createdAt } = read('published.json')
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new Error(`the export's id is not one: ${plain(id)}`)
  checkDate(createdAt, { now: new Date(8.64e15) }) // Its form alone, for the folder's name; the caller has the clock.
  const { bundle, assets } = read('metadata.json').fileMetadata?.[PLATFORM] ?? {}
  if (!bundle) throw new Error(`the export has no ${PLATFORM} build`)
  for (const path of [bundle, ...assets.map(asset => asset.path)]) if (!paths.has(path)) throw new Error(`the export names a file it doesn't have: ${plain(path)}`)
  const dir = join(work, runtime, `${createdAt.replace(/[:.]/g, '-')}-${id.slice(0, 8)}`)
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), Buffer.from(bytes, 'base64'), { flag: 'wx' })
  }
  const manifest = buildManifest(dir, PLATFORM, runtime, origin, commit)
  return { dir, runtime, manifest }
}

/// The newest TestFlight upload whose build has `runtime`. Its record is believed
/// only from a run of testflight.yml that the owner started on main and that
/// ended well: another workflow's code could leave an artifact of the same name.
async function uploadedBuild(env, runtime) {
  const { artifacts } = await api(env, `actions/artifacts?name=${buildRecord(runtime)}&per_page=100`)
  const owner = need(env, 'GITHUB_REPOSITORY').split('/')[0].toLowerCase()
  for (const found of artifacts.filter(a => a.name === buildRecord(runtime) && !a.expired).sort((a, b) => b.id - a.id)) {
    const run = await api(env, `actions/runs/${Number(found.workflow_run?.id)}`)
    if (run.path?.split('@')[0] === '.github/workflows/testflight.yml' && run.event === 'workflow_dispatch' && run.head_branch === 'main'
      && run.conclusion === 'success' && run.actor?.login?.toLowerCase() === owner) return { commit: run.head_sha, at: run.created_at, url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${run.id}` }
  }
  throw new Error(`no uploaded TestFlight build has the runtime ${runtime}, so no phone would take this update. Upload a build first`)
}

/// GitHub drops a page over 1 MiB, so one long subject could take the whole of it away.
const html = text => plain(text).slice(0, 200).replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`)
const log = (repo, ...args) => git(repo, 'log', '--no-show-signature', '--format=%h %s', ...args).split('\n').filter(Boolean)

/// What the owner reads before approving, in GitHub's Markdown.
function page({ repo, env, commit, manifest, runtime, hash, build, last, certificatePem }) {
  const from = last?.commit ?? build.commit
  const known = holds(repo, 'cat-file', '-e', `${from}^{commit}`)
  const back = known && !holds(repo, 'merge-base', '--is-ancestor', from, commit)
  const all = known ? log(repo, `${from}..${commit}`).length : 0
  const app = known ? log(repo, `${from}..${commit}`, '--', ...SOURCES) : []
  const signer = log(repo, `${known ? from : build.commit}..HEAD`, '--', ...SIGNER)
  const compare = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/compare/${from}...${commit}`
  return [
    '## Approve this app update?',
    '',
    'Only this section counts. Text under "Export the update" could be written by any package the app uses.',
    '',
    `<pre>${html(git(repo, 'log', '-1', '--no-show-signature', '--format=%s', commit))}</pre>`,
    '',
    '| | |',
    '|---|---|',
    `| Commit | \`${commit}\`, on main |`,
    '| Passed for it | CI and the Mac lane; in this run, the app\'s type check, the app\'s tests and the update server\'s tests |',
    `| Passed for what signs it, main at \`${git(repo, 'rev-parse', 'HEAD').slice(0, 9)}\` | the same: CI and the Mac lane since its last change, the rest in this run |`,
    `| Platform | ${PLATFORM} |`,
    `| Runtime | \`${runtime}\`, the same as [the TestFlight build of ${build.at.slice(0, 10)}](${build.url}) |`,
    `| Last update, as the update server tells it | ${last ? `${last.manifest.createdAt}, \`${last.commit ?? 'commit unknown'}\`` : 'none yet for this build'} |`,
    `| Exported | ${manifest.createdAt} |`,
    `| Export's SHA-256 | \`${hash}\` |`,
    `| Signed for | ${describeCertificate(certificatePem)} |`,
    '',
    `### Changed since ${last ? 'the last update' : 'the build'}`,
    '',
    ...(back ? ['**This goes back: the commit does not contain everything the phones have now.**', ''] : []),
    ...(!known ? [`**The commit phones have now, \`${plain(from)}\`, is not on main.** What changed can't be listed.`] : [
      app.length ? `<pre>${app.slice(0, 200).map(html).join('\n')}</pre>` : 'Nothing in the app\'s own folders.',
      '',
      `${app.length > 200 ? `The newest 200 of ${app.length}. ` : ''}${all - app.length} more changed only other folders. [Every change](${compare}).`,
    ]),
    '',
    `### Changed in how updates are signed${known ? '' : ', since the build'} (main at \`${git(repo, 'rev-parse', 'HEAD')}\`)`,
    '',
    signer.length ? `<pre>${signer.slice(0, 200).map(html).join('\n')}</pre>` : 'Nothing.',
    '',
  ].join('\n')
}

const inWork = async does => {
  const work = mkdtempSync(join(process.env.RUNNER_TEMP ?? process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-update-'))
  try { return await does(work) } finally { rmSync(work, { recursive: true, force: true }) }
}

/// Everything that can refuse the export in `env.EXPORT`, before the owner is asked.
export async function check(repo, env, { origin = ORIGIN, now = new Date() } = {}) {
  const commit = need(env, 'COMMIT')
  if (env.TESTS !== 'success') throw new Error(`the app's own checks did not pass, for ${commit} or for main, whose scripts sign it: ${plain(env.TESTS || 'no result')}`)
  const certificatePem = sameCertificate(repo, commit, now)
  const bytes = readFileSync(need(env, 'EXPORT'))
  const hash = sha256(bytes).toString('hex')
  const { runtime, manifest } = await inWork(work => open(bytes.toString('utf8'), work, { origin, commit }))
  const build = await uploadedBuild(env, runtime)
  const last = await lastServed({ origin, runtime, certificatePem })
  checkDate(manifest.createdAt, { now, last })
  return { hash, runtime, page: page({ repo, env, commit, manifest, runtime, hash, build, last, certificatePem }) }
}

/// The update phones are offered now, with the commit it says it is from.
async function lastServed({ origin, runtime, certificatePem }) {
  const manifest = await served({ origin, runtime, platform: PLATFORM, certificatePem })
  const commit = manifest?.extra?.commit
  return manifest && { manifest, createdAt: manifest.createdAt, commit: /^[0-9a-f]{40}$/.test(commit) ? commit : undefined }
}

/// Signs the file `check` read, into `env.OUT`, and answers the update's folder.
export async function sign(repo, env, { origin = ORIGIN, now = new Date() } = {}) {
  const bytes = readFileSync(need(env, 'EXPORT'))
  if (sha256(bytes).toString('hex') !== need(env, 'SHA256')) throw new Error('this is not the export that was checked; nothing was signed')
  // Main's as it is now, not as it was when the run started: the owner's own may have replaced it since.
  const { content } = await api(env, `contents/${CERTIFICATE}?ref=main`)
  const certificatePem = stillTemporary(Buffer.from(content, 'base64').toString('utf8'), 'main', now)
  const { dir, runtime, manifest } = open(bytes.toString('utf8'), need(env, 'OUT'), { origin, commit: need(env, 'COMMIT') })
  // Again: the approval may come days after the check, and after a newer update.
  checkDate(manifest.createdAt, { now, last: await lastServed({ origin, runtime, certificatePem }) })
  const body = JSON.stringify(manifest)
  let key
  if (!env.APP_UPDATE_KEY) throw new Error('there is no temporary key in the `update-signing` environment: the owner hasn\'t made it, or has deleted it. Nothing was signed')
  try { key = createPrivateKey(env.APP_UPDATE_KEY) } catch { throw new Error('APP_UPDATE_KEY is not a private key; nothing was signed') }
  const signature = signManifest(body, key)
  try { verifyManifest({ body, signature, certificatePem, now }) } catch { throw new Error('the key is not the one main\'s certificate is for; nothing was signed') }
  writeFileSync(join(dir, `manifest-${PLATFORM}.json`), body)
  writeFileSync(join(dir, `manifest-${PLATFORM}.sig`), signature)
  return dir
}

/// Runs one verb as its job does. `endpoint` is R2's, which a test stands in for.
export async function main(verb, env, { repo = git(import.meta.dirname, 'rev-parse', '--show-toplevel'), origin = ORIGIN, endpoint, now = new Date(), say = console.log } = {}) {
  const output = values => appendFileSync(need(env, 'GITHUB_OUTPUT'), Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(''))
  const summary = text => appendFileSync(need(env, 'GITHUB_STEP_SUMMARY'), `${text}\n`)
  if (verb === 'commit') {
    const commit = await pick(repo, env, now)
    output({ commit })
    say(`${commit} is on main and CI is green. The app's own checks are next`)
  } else if (verb === 'pack') {
    writeFileSync(need(env, 'EXPORT'), pack(need(env, 'STORE')), { flag: 'wx' })
  } else if (verb === 'check') {
    const { hash, runtime, page: text } = await check(repo, env, { origin, now })
    output({ sha256: hash, title: `${PLATFORM} update ${env.COMMIT.slice(0, 9)}, runtime ${runtime.slice(0, 8)}` })
    summary(text)
    // Not in the log too: the runner takes orders from lines there, and commit subjects are in it.
    say('the run\'s page says what would be signed')
  } else if (verb === 'sign') {
    const dir = await sign(repo, env, { origin, now })
    output({ dir })
    say(`signed ${dir}`)
  } else if (verb === 'upload') {
    const account = need(env, 'APP_UPDATE_R2_ACCOUNT_ID')
    if (!/^[0-9a-f]{32}$/.test(account)) throw new Error('APP_UPDATE_R2_ACCOUNT_ID is not a Cloudflare account ID')
    const certificatePem = temporaryCertificate(repo, 'HEAD', now)
    const said = []
    await upload({ dir: need(env, 'DIR'), certificatePem, endpoint: endpoint ?? `https://${account}.r2.cloudflarestorage.com`, key: { id: need(env, 'APP_UPDATE_R2_KEY_ID'), secret: need(env, 'APP_UPDATE_R2_SECRET') }, say: line => { said.push(line); say(line) } })
    summary(`${said.at(-1)}. A phone downloads it the next time the app opens, and runs it the time after.`)
  } else if (verb === 'certificate') {
    let pem
    try { pem = git(repo, 'show', `HEAD:${CERTIFICATE}`) } catch { /* none yet */ }
    summary(pem ? `This build takes updates signed for ${describeCertificate(pem)}.` : 'This build takes no updates: main has no update certificate.')
  } else {
    throw new Error('it is commit, pack, check, sign, upload or certificate')
  }
}

if (process.argv[1] === import.meta.filename) {
  // Out of this process's own environment, which `git` and `curl` are given.
  const env = { ...process.env }
  for (const name of ['APP_UPDATE_KEY', 'APP_UPDATE_R2_SECRET', 'GITHUB_TOKEN']) delete process.env[name]
  try {
    await main(process.argv[2], env)
  } catch (error) {
    // On the run's page, not only in a log.
    console.log(`::error::${plain(error.message)}`)
    process.exitCode = 1
  }
}
