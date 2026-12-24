// An app update signed in GitHub (ov-2159), the whole of it: each verb
// .github/workflows/native-update.yml runs, given the environment variables that file
// gives it and no others, with a throwaway key made here. GitHub's API is played
// by a small server; the repository, the update host (workerd, as wrangler
// builds it) and the bucket's S3 API are real. What the phone makes of the
// answer is local/signing.mjs's rules, as in worker.test.mjs.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, before, test } from 'node:test'

import { buildRecord, main, open } from '../../native/local/github-update.mjs'
import { sha256 } from '../../native/local/server.mjs'
import { signManifest, updateFor } from '../../native/local/signing.mjs'
import { makeKey } from '../../native/local/temporary-key.mjs'
import { served } from '../../native/local/upload.mjs'
import { KEY, startHost } from './host.mjs'

const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-github-update-'))
const workflow = readFileSync(resolve(import.meta.dirname, '../../../.github/workflows/native-update.yml'), 'utf8')
const temporary = makeKey()
/// The owner's own key, as README.md's one-time setup names its certificate.
const permanent = (() => {
  const [key, certificate] = ['own.pem', 'own-certificate.pem'].map(name => join(scratch, name))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-subj', '/CN=Far Cooler updates', '-keyout', key, '-out', certificate,
    '-addext', 'keyUsage=critical,digitalSignature', '-addext', 'extendedKeyUsage=critical,codeSigning'], { stdio: 'ignore' })
  return { key: readFileSync(key, 'utf8'), certificate: readFileSync(certificate, 'utf8') }
})()

let mf, host, bucket, endpoint, github, api
before(async () => {
  ({ mf, host, bucket, endpoint } = await startHost(scratch))
  github = createServer((request, response) => {
    const answer = request.headers.authorization === 'Bearer t' ? answers(new URL(request.url, 'http://x')) : undefined
    response.writeHead(answer ? 200 : 404).end(JSON.stringify(answer ?? {}))
  }).listen(0, '127.0.0.1')
  await new Promise(done => github.once('listening', done))
  api = `http://127.0.0.1:${github.address().port}`
})
after(async () => {
  github?.close()
  await mf?.dispose()
  rmSync(scratch, { recursive: true, force: true })
})

/// What GitHub knows, by repository name, so each test has its own.
const known = new Map()
function answers({ pathname, searchParams }) {
  const [, , owner, name, , ...rest] = pathname.split('/')
  const at = known.get(`${owner}/${name}`)
  if (rest[0] === 'workflows') {
    const [sha, status] = ['head_sha', 'status'].map(key => searchParams.get(key))
    return { workflow_runs: at.ci[rest[1]].filter(run => (!sha || run.head_sha === sha) && (!status || run.conclusion === status)) }
  }
  if (pathname.endsWith('/contents/services/native/certs/certificate.pem') && searchParams.get('ref') === 'main') return { content: Buffer.from(at.git('show', 'main:services/native/certs/certificate.pem')).toString('base64') }
  if (rest[0] === 'artifacts') return { artifacts: at.artifacts.filter(a => a.name === searchParams.get('name')) }
  if (rest[0] === 'runs') return at.runs.find(run => run.id === Number(rest[1]))
}

let made = 0
/// A main with the app's certificate on it, an uploaded build of its first commit,
/// and the jobs of one run after another.
function setup({ certificate = temporary.certificate } = {}) {
  const n = ++made
  const runtime = sha256(`runtime ${n}`).toString('hex').slice(0, 40)
  const repo = join(scratch, `repo${n}`)
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim()
  const name = `Owner/r${n}`
  const at = { ci: { 'ci.yml': [], 'macos.yml': [] }, artifacts: [], runs: [] }
  known.set(name, at)
  const ran = (lane, sha, conclusion = 'success') => at.ci[lane].push({ head_sha: sha, status: conclusion ? 'completed' : 'in_progress', conclusion, run_number: at.ci[lane].length + 1 })
  /// A commit on main that changes `files`, and CI's verdict on it.
  const commit = (subject, files = { 'services/native/a.js': subject }, ci = 'success') => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(resolve(repo, path, '..'), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    git('add', '.')
    git('commit', '--quiet', '-m', subject)
    const sha = git('rev-parse', 'HEAD')
    for (const lane of ['ci.yml', 'macos.yml']) ran(lane, sha, ci)
    return sha
  }
  at.git = git
  mkdirSync(repo)
  git('init', '--quiet', '-b', 'main')
  const first = commit('the build', { 'services/native/certs/certificate.pem': certificate })
  const upload = { id: n * 100, path: '.github/workflows/testflight.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: first, conclusion: 'success', actor: { login: 'owner' }, created_at: '2026-12-25T00:00:00Z' }
  at.runs.push(upload)
  at.artifacts.push({ id: n, name: buildRecord(runtime), expired: false, workflow_run: { id: upload.id } })

  /// What local/publish.mjs leaves.
  const exported = (work, bundle, { createdAt = new Date().toISOString(), id = crypto.randomUUID(), of = runtime } = {}) => {
    const dir = join(work, 'store', of, 'as-the-export-named-it')
    mkdirSync(join(dir, '_expo/static/js/ios'), { recursive: true })
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, '_expo/static/js/ios/index.hbc'), bundle)
    writeFileSync(join(dir, 'assets/abc'), 'png bytes')
    writeFileSync(join(dir, 'metadata.json'), JSON.stringify({ fileMetadata: { ios: { bundle: '_expo/static/js/ios/index.hbc', assets: [{ path: 'assets/abc', ext: 'png' }] } } }))
    writeFileSync(join(dir, 'published.json'), JSON.stringify({ id, createdAt, expoClient: { name: 'Far Cooler' } }))
  }

  /// One run of the workflow, a job at a time. A step gets the variables the
  /// workflow names for it, and GitHub's own.
  let runs = 0
  const run = ({ secrets = {}, asked = '', tests = 'success' } = {}) => {
    const work = join(scratch, `run${n}-${++runs}`)
    mkdirSync(join(work, 'export'), { recursive: true })
    // Each job checks out main as it was when the run started, whatever lands after.
    const checkout = join(work, 'checkout')
    execFileSync('git', ['clone', '--quiet', '--branch', 'main', repo, checkout], { stdio: 'ignore' })
    const temp = path => path.replace('${{ runner.temp }}', work)
    const outputs = {}
    const said = []
    const page = join(work, 'summary.md')
    writeFileSync(page, '')
    const all = { APP_UPDATE_KEY: temporary.key, APP_UPDATE_R2_ACCOUNT_ID: 'a'.repeat(32), APP_UPDATE_R2_KEY_ID: KEY.id, APP_UPDATE_R2_SECRET: KEY.secret, ...secrets }
    const step = async verb => {
      const env = { GITHUB_API_URL: api, GITHUB_REPOSITORY: name, GITHUB_SERVER_URL: 'https://github.example', GITHUB_OUTPUT: join(work, 'output'), GITHUB_STEP_SUMMARY: page, RUNNER_TEMP: work }
      for (const [key, value] of Object.entries(stepEnv(verb))) {
        env[key] = temp(value).replace('${{ inputs.commit }}', asked).replace('${{ github.token }}', 't').replace('${{ needs.tests.result }}', tests)
          .replace(/\$\{\{ secrets\.(\w+) \}\}/, (_, secret) => all[secret] ?? '').replace(/\$\{\{ (?:needs|steps)\.(\w+)\.outputs\.(\w+) \}\}/, (_, from, key) => outputs[from]?.[key] ?? '')
      }
      writeFileSync(env.GITHUB_OUTPUT, '')
      await main(verb, env, { repo: checkout, origin: host, endpoint, say: line => said.push(line) })
      outputs[verb] = Object.fromEntries(readFileSync(env.GITHUB_OUTPUT, 'utf8').split('\n').filter(Boolean).map(line => line.split(/=(.*)/s)))
      return outputs[verb]
    }
    const handOver = () => execFileSync('mv', [join(work, 'export.json'), join(work, 'export/export.json')])
    return {
      work, step, outputs, said, file: join(work, 'export/export.json'), page: () => readFileSync(page, 'utf8'),
      /// Everything before the owner is asked.
      async ask(bundle, how) { await step('commit'); exported(work, bundle, how); await step('pack'); handOver(); await step('check') },
      /// Everything after.
      async approve() { await step('sign'); await step('upload') },
    }
  }
  /// What a phone does with what the host offers it: `pem` is what its build pins.
  const phone = (pem = certificate, asks = runtime) => served({ origin: host, runtime: asks, platform: 'ios', certificatePem: pem })
  return { repo, git, commit, run, phone, runtime, first, at, upload, ran }
}

/// The `env:` block of the workflow step that runs `verb`.
function stepEnv(verb) {
  const step = workflow.split(/\n {6}- /).find(text => new RegExp(`github-update\\.mjs ${verb}$`, 'm').test(text))
  assert.ok(step, `a step runs ${verb}`)
  return Object.fromEntries([...step.matchAll(/^ {10}([A-Z0-9_]+): (.*)$/gm)].map(m => [m[1], m[2]]))
}

test('an approved update is on the phone, and the page said what it was', async () => {
  const s = setup()
  const want = s.commit('Fix the <b>board</b>\u202e')
  s.commit('Only the site', { 'services/site/x': 'x' })
  const newest = s.commit('A later fix')
  const red = s.commit('Red', undefined, 'failure')

  // The newest that CI passed, not the red one after it.
  const run = s.run()
  await run.ask('bundle one')
  assert.equal(run.outputs.commit.commit, newest)
  assert.notEqual(run.outputs.commit.commit, red)
  const page = run.page()
  for (const text of [newest, '| Platform | ios |', s.runtime, 'none yet for this build', 'Only this section counts', 'Changed since the build', 'A later fix', 'Fix the &#60;b&#62;board&#60;/b&#62;?', '1 more changed only other folders', run.outputs.check.sha256, 'temporary']) assert.ok(page.includes(text), `${text} in ${page}`)
  assert.ok(!page.includes('Only the site') && !page.includes('Red'))
  assert.match(run.outputs.check.title, new RegExp(`^ios update ${newest.slice(0, 9)}, runtime ${s.runtime.slice(0, 8)}$`))
  assert.equal(await s.phone(), null, 'nothing is out before the approval')

  await run.approve()
  const manifest = await s.phone()
  assert.equal(manifest.extra.commit, newest)
  assert.deepEqual(manifest.metadata, {})
  assert.equal(Buffer.from(await (await fetch(manifest.launchAsset.url)).arrayBuffer()).toString(), 'bundle one')
  assert.ok(manifest.launchAsset.url.includes(`/${manifest.createdAt.replace(/[:.]/g, '-')}-`), 'the folder is named by its date, not by the export')

  // The next one says what changed since this one, and replaces it.
  const third = s.commit('The third fix')
  const next = s.run()
  await next.ask('bundle two')
  assert.match(next.page(), /Changed since the last update/)
  assert.ok(next.page().includes('The third fix') && !next.page().includes('A later fix'))
  await next.approve()
  assert.equal((await s.phone()).extra.commit, third)

  // Going back is the owner's to choose, and the page says so.
  const back = s.run({ asked: want })
  await back.ask('bundle one')
  assert.match(back.page(), /This goes back/)
})

test('refused before the approval: CI, main, the certificate', async () => {
  const s = setup()
  const running = s.commit('running', undefined, null)
  const halfway = s.commit('the Mac lane is red')
  s.ran('macos.yml', halfway, 'failure')
  s.git('checkout', '--quiet', '-b', 'side')
  const side = s.commit('not on main')
  s.git('checkout', '--quiet', 'main')
  for (const [asked, why] of [[running, /CI is not green.*ci\.yml is in_progress/], [halfway, /macos\.yml is failure/], [side, /not on main/], ['0123456789', /no commit/], ['main', /letters and digits/], ['$(id)', /letters and digits/]]) {
    await assert.rejects(s.run({ asked }).step('commit'), why, asked)
  }
  assert.equal((await s.run().step('commit')).commit, s.first)
  await assert.rejects(setup({ certificate: permanent.certificate }).run().step('commit'), /not the temporary one/)
  // The certificate changed since that commit.
  s.commit('another certificate', { 'services/native/certs/certificate.pem': makeKey().certificate })
  await assert.rejects(s.run({ asked: s.first }).step('commit'), /another certificate than main has now/)
})

test('the signing code on main waits for CI too, and the page shows its changes', async () => {
  const s = setup()
  const sneaked = s.commit('Tidy the signer', { 'services/native/local/signing.mjs': 'x' }, null)
  for (const asked of ['', s.first]) await assert.rejects(s.run({ asked }).step('commit'), /changed how updates are signed after .* Wait for CI/)
  for (const lane of ['ci.yml', 'macos.yml']) s.ran(lane, sneaked)
  // An older commit is sent by main's signer, so the page still says that it changed.
  const run = s.run({ asked: s.first })
  await run.ask('b')
  assert.match(run.page().split('### Changed in how updates are signed')[1], new RegExp(`main at \`${sneaked}[^]*Tidy the signer`))

  // The last update came from a commit that is gone: the signer's changes are still there, since the build.
  await run.approve()
  const dir = run.outputs.sign.dir
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest-ios.json'), 'utf8'))
  manifest.extra.commit = 'd'.repeat(40)
  const body = JSON.stringify(manifest)
  const at = dir.split('/').slice(-2).join('/')
  await bucket.put(`${at}/manifest-ios.json`, body)
  await bucket.put(`${at}/manifest-ios.sig`, signManifest(body, temporary.key))
  const next = s.run()
  await next.ask('c')
  assert.match(next.page(), /d{40}`, is not on main[^]*are signed, since the build[^]*Tidy the signer/)
})

test('no commit subject takes the page away or reaches the log', async () => {
  const s = setup()
  s.commit(`##[add-mask]ios ${'&'.repeat(100_000)}`)
  const run = s.run()
  await run.ask('b')
  assert.ok(run.page().length < 10_000 && run.page().includes(s.runtime))
  assert.ok(!run.said.join('\n').includes('add-mask'))
})

test("refused before the approval: the app's own checks red, or with no result", async () => {
  const s = setup()
  for (const tests of ['failure', 'cancelled', 'skipped', '']) {
    const run = s.run({ tests })
    await assert.rejects(run.ask('b'), error => error.message.includes(`own checks did not pass`) && error.message.endsWith(tests || 'no result'), tests)
    assert.equal(run.page(), '')
    assert.equal(run.outputs.check, undefined, 'the signing job is given no hash')
  }
  const run = s.run()
  await run.ask('b')
  assert.match(run.page(), /Passed for it \| CI and the Mac lane; in this run, the app's type check, the app's tests and the update server's tests/)
  assert.match(run.page(), new RegExp(`Passed for what signs it, main at \`${s.first.slice(0, 9)}\``))
})

test('refused before the approval: a runtime no uploaded build has', async () => {
  const s = setup()
  await assert.rejects(s.run().ask('b', { of: 'f'.repeat(40) }), /no uploaded TestFlight build has the runtime f{40}/)
  await s.run().ask('b')
  // Only testflight.yml's own record counts, from the owner's run on main that ended well.
  for (const wrong of [{ path: '.github/workflows/ci.yml' }, { event: 'push' }, { head_branch: 'x' }, { conclusion: 'failure' }, { conclusion: null }, { actor: { login: 'someone' } }]) {
    s.at.runs[0] = { ...s.upload, ...wrong }
    await assert.rejects(s.run().ask('b'), /no uploaded TestFlight build/, JSON.stringify(wrong))
  }
  s.at.runs[0] = s.upload
  s.at.artifacts[0].expired = true
  await assert.rejects(s.run().ask('b'), /no uploaded TestFlight build/)
})

test('refused before the approval: a date in the future, or older than the last update', async () => {
  const s = setup()
  const run = s.run()
  await run.ask('b')
  await run.approve()
  await assert.rejects(s.run().ask('b', { createdAt: '2026-01-01T00:00:00.000Z' }), /no newer/)
  await assert.rejects(s.run().ask('b', { createdAt: '2099-01-01T00:00:00.000Z' }), /in the future/)
})

test('the signing job signs only the file that was checked, with the key main trusts', async () => {
  const s = setup()
  const swapped = s.run()
  await swapped.ask('b')
  writeFileSync(swapped.file, readFileSync(swapped.file, 'utf8').replace(Buffer.from('b').toString('base64'), Buffer.from('c').toString('base64')))
  await assert.rejects(swapped.step('sign'), /not the export that was checked/)
  assert.ok(!existsSync(join(swapped.work, 'signed')))

  for (const [key, why] of [['', /no temporary key/], [permanent.key, /not the one main's certificate is for/], ['nonsense', /not a private key/]]) {
    const run = s.run({ secrets: { APP_UPDATE_KEY: key } })
    await run.ask('b')
    await assert.rejects(run.approve(), error => why.test(error.message) && !(key && error.message.includes(key)))
  }
  // Approved after a newer one went out.
  const old = s.run()
  await old.ask('old')
  const newer = s.run()
  await newer.ask('newer')
  await newer.approve()
  await assert.rejects(old.approve(), /no newer/)
  assert.equal((await bucket.list({ prefix: `${s.runtime}/`, delimiter: '/' })).delimitedPrefixes.length, 1)
})

test('takes no link, climbing name or missing file from an export', () => {
  const b64 = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64')
  const good = {
    'published.json': b64({ id: '00000000-0000-4000-8000-000000000000', createdAt: '2026-12-25T00:00:00.000Z' }),
    'metadata.json': b64({ fileMetadata: { ios: { bundle: 'i.hbc', assets: [] } } }),
    'i.hbc': b64('x'),
  }
  let n = 0
  const tries = (files, runtime = 'rt') => () => open(JSON.stringify({ runtime, files: { ...good, ...files } }), join(scratch, `open${++n}`), { origin: 'https://h', commit: 'c' })
  assert.equal(tries({})().manifest.launchAsset.url, 'https://h/native/store/rt/2026-12-25T00-00-00-000Z-00000000/i.hbc')
  for (const name of ['../x', '/etc/x', 'a/../../x', 'a//b', '..', 'a b', 'a\nb', '']) assert.throws(tries({ [name]: '' }), /the export has a file named/, name)
  for (const path of ['../../key', '/proc/self/environ', 'other']) {
    assert.throws(tries({ 'metadata.json': b64({ fileMetadata: { ios: { bundle: path, assets: [] } } }) }), /names a file it doesn't have/, path)
    assert.throws(tries({ 'metadata.json': b64({ fileMetadata: { ios: { bundle: 'i.hbc', assets: [{ path, ext: 'png' }] } } }) }), /names a file it doesn't have/, path)
  }
  assert.throws(tries({}, '../up'), /runtime is not one/)
  assert.throws(tries({ 'published.json': b64({ id: '../../../x', createdAt: '2026-12-25T00:00:00.000Z' }) }), /id is not one/)
  assert.throws(tries({ 'published.json': b64({ id: '00000000-0000-4000-8000-000000000000', createdAt: '9999' }) }), /not an ISO time/)
})

// Jan 6 (reports/ov-2159/README.md).
test("a build with the owner's own certificate refuses what the temporary key signed, and the workflow signs no more", async () => {
  const s = setup()
  const run = s.run()
  await run.ask('b')
  const waiting = s.run()
  await waiting.ask('c')
  await run.approve()
  assert.ok(await s.phone())
  // Even if the host offered it to the new build as its own.
  await assert.rejects(s.phone(permanent.certificate), /signature was incorrect/)
  // (Its runtime is another too: services/native/test/temporary-key.test.mjs.)

  s.commit('the owner\'s own certificate', { 'services/native/certs/certificate.pem': permanent.certificate })
  for (const asked of ['', s.first]) await assert.rejects(s.run({ asked }).step('commit'), /not the temporary one/)
  await assert.rejects(waiting.step('sign'), /not the temporary one/)
})

test('with the key deleted, a phone keeps the update it has and is offered no other', async () => {
  const s = setup()
  const run = s.run()
  await run.ask('b')
  await run.approve()
  const had = await s.phone()
  const stopped = s.run({ secrets: { APP_UPDATE_KEY: undefined } })
  await stopped.ask('c')
  await assert.rejects(stopped.approve(), /no temporary key/)
  assert.equal((await s.phone()).id, had.id)
})

test('a phone takes nothing signed for a temporary certificate that has ended', async () => {
  const s = setup()
  const run = s.run()
  await run.ask('b')
  await run.approve()
  const { body, signature } = JSON.parse(JSON.stringify({ body: readFileSync(join(run.outputs.sign.dir, 'manifest-ios.json'), 'utf8'), signature: readFileSync(join(run.outputs.sign.dir, 'manifest-ios.sig'), 'utf8') }))
  const at = days => ({ runtime: s.runtime, body, signature, certificatePem: temporary.certificate, now: new Date(Date.now() + days * 24 * 60 * 60 * 1000) })
  assert.ok(updateFor(at(29)))
  assert.throws(() => updateFor(at(31)), /not valid now/)
})

const jobsOf = text => Object.fromEntries(text.split(/^jobs:$/m)[1].split(/\n {2}(?=[a-z-]+:\n)/).slice(1).map(job => [job.split(':')[0], job]))
const jobs = jobsOf(workflow)

test("the commit and main's signer pass every check native.yml has, before the export and the approval", () => {
  // Each `run` with the folder it runs in, npm's own flags and retries aside.
  const checks = job => job.split(/\n {6}- /).slice(1).flatMap(step => {
    const folder = /^ {8}working-directory: (.*)$/m.exec(step)?.[1] ?? 'services/native'
    const script = /(?:^| {8})run: (?:\|\n((?: {10}.*(?:\n|$))+)|(.*))/m.exec(step)
    return (script?.[1] ?? script?.[2] ?? '').split('\n').map(line => line.trim()).filter(line => /^(npx tsc|npm test|node .*--check)/.test(line)).map(line => `${folder}: ${line}`)
  })
  const native = checks(jobsOf(readFileSync(resolve(import.meta.dirname, '../../../.github/workflows/native.yml'), 'utf8')).fingerprint)
  assert.equal(native.length, 4)
  assert.deepEqual(checks(jobs.tests), native)
  assert.match(jobs.tests, /part: \[commit, main\]/)
  assert.match(jobs.tests, /ref: \$\{\{ matrix\.part == 'commit' && needs\.commit\.outputs\.commit \|\| github\.sha \}\}/)
  // GitHub skips a job once one it needs isn't green, unless a job says otherwise.
  const needs = Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, /^ {4}needs: (.*)$/m.exec(job)?.[1]]))
  assert.deepEqual(needs, { commit: undefined, tests: 'commit', export: '[commit, tests]', check: '[commit, tests, export]', sign: '[commit, check]' })
  assert.doesNotMatch(workflow, /continue-on-error|always\(\)|cancelled\(\)|failure\(\)/)
})

// scripts/ci-secrets-lint.py and ci-lock-check.py hold the rest: the triggers, the owner, main, no package, no cache.
test('the key is in one step of one job, which waits for its environment, and the export has no secret', () => {
  assert.deepEqual(Object.keys(jobs), ['commit', 'tests', 'export', 'check', 'sign'])
  for (const [name, text] of Object.entries(jobs)) {
    assert.equal(/secrets\./.test(text), name === 'sign', name)
    assert.equal(/environment: update-signing/.test(text), name === 'sign', name)
    assert.equal(/npm|npx|rustup|publish\.mjs/.test(text), ['tests', 'export'].includes(name), name)
  }
  for (const job of [jobs.tests, jobs.export]) assert.doesNotMatch(job, /github\.token|actions: read/)
  assert.equal(workflow.match(/secrets\.APP_UPDATE_KEY/g).length, 1)
  assert.ok(!('APP_UPDATE_KEY' in stepEnv('upload')))
  // The build's record is made by a job after the one Apple took the build from.
  const testflight = readFileSync(resolve(import.meta.dirname, '../../../.github/workflows/testflight.yml'), 'utf8')
  assert.match(testflight, /\n {2}record:\n[\s\S]*needs: \[archive, sign\][\s\S]*name: testflight-ios-\$\{\{ needs\.archive\.outputs\.runtime \}\}/)
  assert.equal(buildRecord('x'), 'testflight-ios-x')
})
