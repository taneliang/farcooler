// The owner's commands for the temporary update key (local/temporary-key.mjs,
// ov-2159), with a stand-in for `gh` that keeps what GitHub would, and for R2.
// The key and certificate are real, made as the owner's will be.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createPrivateKey, X509Certificate } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { signManifest, verifyManifest } from '../local/signing.mjs'
import { main, makeKey } from '../local/temporary-key.mjs'
import certificates from '../update-certificate.js'

const app = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-temporary-key-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

// GitHub as `gh` shows it. State is a file; every call's arguments are written down.
const GH = `#!${process.execPath}
const fs = require('fs')
const [state, calls] = [process.env.T_GH + '/state.json', process.env.T_GH + '/calls']
const s = JSON.parse(fs.readFileSync(state, 'utf8'))
const a = process.argv.slice(2)
fs.appendFileSync(calls, JSON.stringify({ a, token: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? null }) + '\\n')
const input = () => fs.readFileSync(0, 'utf8')
const flag = name => a[a.indexOf(name) + 1]
const say = value => process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value))
const fail = why => { process.stderr.write(why); process.exit(1) }
const env = 'repos/Owner/app/environments/update-signing'
if (a[0] === 'auth') process.exit(s.signedIn ? 0 : (a[1] === 'login' && (s.signedIn = true), a[1] === 'login' ? 0 : 1))
else if (a[0] === 'repo') say('Owner/app\\n')
else if (a[0] === 'secret' && a[1] === 'set') s.secrets[a[2]] = input()
else if (a[0] === 'secret' && a[1] === 'delete') { if (s.stuck) fail('HTTP 500'); if (!(a[2] in s.secrets)) fail('HTTP 404'); delete s.secrets[a[2]] }
else if (a[0] === 'api') {
  const method = a.includes('--method') ? flag('--method') : 'GET'
  const path = a.find((x, i) => i > 0 && (x === 'user' || x.startsWith('repos/')))
  if (path === 'user') say({ login: s.login ?? 'owner', id: 7 })
  else if (path === env && method === 'PUT') { const b = JSON.parse(input()); s.env = { protection_rules: s.noReviewers ? [] : [{ type: 'required_reviewers', reviewers: b.reviewers.map(r => ({ type: r.type, reviewer: { id: r.id } })) }], deployment_branch_policy: b.deployment_branch_policy, can_admins_bypass: b.can_admins_bypass } }
  else if (path === env) s.env ? say(s.env) : fail('HTTP 404')
  else if (path === env + '/secrets') say({ secrets: Object.keys(s.secrets).map(name => ({ name })) })
  else if (path.startsWith(env + '/deployment-branch-policies')) {
    if (method === 'DELETE') s.branches = s.branches.filter(b => b.id !== Number(path.split('/').pop()))
    else if (method === 'POST') s.branches.push({ id: 9, name: 'main', type: 'branch' })
    else say({ branch_policies: s.branches })
  } else if (path.endsWith('/cancel')) s.cancelled.push(path)
  else if (path.includes('native-update.yml/runs')) say({ workflow_runs: s.runs })
  else fail('unexpected ' + path)
} else fail('unexpected ' + a)
fs.writeFileSync(state, JSON.stringify(s))
`

let made = 0
const guarded = { env: { protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { id: 7 } }] }], deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }, can_admins_bypass: false }, branches: [{ id: 1, name: 'main', type: 'branch' }] }
function owner(state = {}) {
  const dir = join(scratch, `${++made}`)
  mkdirSync(dir)
  writeFileSync(join(dir, 'gh'), GH)
  chmodSync(join(dir, 'gh'), 0o755)
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ signedIn: true, secrets: {}, branches: [], runs: [], cancelled: [], ...state }))
  writeFileSync(join(dir, 'calls'), '')
  const said = []
  const env = { PATH: `${dir}:${process.env.PATH}`, T_GH: dir, HOME: dir, TMPDIR: dir, GITHUB_TOKEN: 'the codespace\'s own' }
  return {
    dir, said, env,
    run: (verb, { answers = [], ...more } = {}) => main(verb, { env, say: line => said.push(line), ask: async () => answers.shift(), ...more }),
    state: () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')),
    calls: () => readFileSync(join(dir, 'calls'), 'utf8'),
  }
}

test('`environment` lets in main alone, after the owner approves, and says so only once GitHub does', async () => {
  const o = owner({ branches: [{ id: 3, name: 'v*', type: 'tag' }, { id: 4, name: 'main', type: 'tag' }] })
  await o.run('environment')
  assert.deepEqual(o.state().env, guarded.env)
  assert.deepEqual(o.state().branches, [{ id: 9, name: 'main', type: 'branch' }])
  assert.match(o.said.at(-1), /ready/)
  assert.match(o.calls(), /"token":null/)
  assert.doesNotMatch(o.calls(), /codespace/)
  await o.run('environment') // Again changes nothing.
  assert.equal(o.state().branches.length, 1)
  // GitHub leaves reviewers out where the plan has none.
  await assert.rejects(owner({ noReviewers: true }).run('environment'), /required reviewer is not owner/)
  await assert.rejects(owner({ login: 'someone' }).run('environment'), /does not own/)
})

test('`key` saves a key that signs for the certificate it shows, and neither shows nor writes the key', async () => {
  const o = owner(guarded)
  await o.run('key')
  const key = o.state().secrets.APP_UPDATE_KEY
  const certificatePem = o.said.find(line => line.includes('BEGIN CERTIFICATE'))
  const body = JSON.stringify({ id: 'x' })
  assert.equal(verifyManifest({ body, signature: signManifest(body, createPrivateKey(key)), certificatePem }).id, 'x')
  const { subject, validTo, fingerprint256 } = new X509Certificate(certificatePem)
  assert.equal(subject, 'CN=Far Cooler updates (temporary)')
  assert.ok(new Date(validTo) - Date.now() <= 30 * 24 * 60 * 60 * 1000)
  assert.ok(o.said.at(-1).includes(fingerprint256))

  const part = key.split('\n')[5]
  assert.ok(part.length > 40)
  assert.ok(!o.said.join('\n').includes(part), 'not shown')
  assert.ok(!o.calls().includes(part), 'not in an argument')
  // The stand-in's own state is GitHub's; nothing else has it.
  for (const file of readdirSync(o.dir).filter(name => name !== 'state.json')) assert.ok(!readFileSync(join(o.dir, file), 'utf8').includes(part), file)
})

test('`key` makes none where it would not be safe', async () => {
  const wrong = [
    [{}, /does not exist/],
    [{ ...guarded, branches: [] }, /not limited to the branch main/],
    [{ ...guarded, branches: [...guarded.branches, { id: 2, name: 'x', type: 'branch' }] }, /not limited/],
    [{ ...guarded, env: { ...guarded.env, deployment_branch_policy: null } }, /not limited/],
    [{ ...guarded, env: { ...guarded.env, can_admins_bypass: true } }, /can skip the approval/],
    [{ ...guarded, env: { ...guarded.env, protection_rules: [] } }, /required reviewer/],
    [{ ...guarded, env: { ...guarded.env, protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { id: 7 } }, { type: 'User', reviewer: { id: 8 } }] }] } }, /required reviewer/],
  ]
  for (const [state, why] of wrong) {
    const o = owner(state)
    await assert.rejects(o.run('key'), why)
    assert.deepEqual(o.state().secrets, {})
  }
  const agents = owner(guarded)
  agents.env.FARCOOLER_SCRATCH = '/x'
  for (const verb of ['environment', 'key', 'bucket']) await assert.rejects(agents.run(verb), /where agents run/)
  assert.equal(agents.calls(), '')

  const had = owner({ ...guarded, secrets: { APP_UPDATE_KEY: 'old' } })
  await had.run('key', { answers: ['y'] })
  assert.equal(had.state().secrets.APP_UPDATE_KEY, 'old')
  await had.run('key', { answers: ['replace'] })
  assert.match(had.state().secrets.APP_UPDATE_KEY, /BEGIN PRIVATE KEY/)
})

test('`bucket` saves a token for the updates\' bucket alone', async () => {
  let reach
  const r2 = createServer((request, response) => {
    const signed = /^AWS4-HMAC-SHA256 Credential=tokenid\//.test(request.headers.authorization)
    response.writeHead(signed && reach.includes(request.url.split('/')[1].split('?')[0]) ? 200 : 403).end()
  }).listen(0, '127.0.0.1')
  await new Promise(done => r2.once('listening', done))
  try {
    const endpoint = () => `http://127.0.0.1:${r2.address().port}`
    const answers = () => ['a'.repeat(32), 'tokenid', 'tokensecret']
    for (const [buckets, why] of [[[], /can't read the bucket farcooler-native-updates/], [['farcooler-native-updates', 'farcooler-updates'], /also reaches farcooler-updates/]]) {
      reach = buckets
      const o = owner(guarded)
      await assert.rejects(o.run('bucket', { answers: answers(), endpoint }), error => why.test(error.message) && !error.message.includes('tokensecret'))
      assert.deepEqual(o.state().secrets, {})
    }
    reach = ['farcooler-native-updates']
    const o = owner(guarded)
    await o.run('bucket', { answers: answers(), endpoint })
    assert.deepEqual(o.state().secrets, { APP_UPDATE_R2_ACCOUNT_ID: 'a'.repeat(32), APP_UPDATE_R2_KEY_ID: 'tokenid', APP_UPDATE_R2_SECRET: 'tokensecret' })
    assert.ok(!(o.said.join() + o.calls()).includes('tokensecret'))
  } finally { r2.close() }
})

test('`stop` deletes the key, then ends every run that could have it, from anywhere', async () => {
  const o = owner({ ...guarded, secrets: { APP_UPDATE_KEY: 'k', APP_UPDATE_R2_SECRET: 's' }, runs: [{ id: 1, status: 'completed' }, { id: 2, status: 'waiting' }, { id: 3, status: 'in_progress' }] })
  o.env.FARCOOLER_SCRATCH = '/x'
  await o.run('stop')
  assert.deepEqual(Object.keys(o.state().secrets), ['APP_UPDATE_R2_SECRET'])
  assert.deepEqual(o.state().cancelled, [2, 3].map(id => `repos/Owner/app/actions/runs/${id}/cancel`))
  await o.run('stop') // Already gone is as good.
  const stuck = owner({ ...guarded, stuck: true, secrets: { APP_UPDATE_KEY: 'k' } })
  await assert.rejects(stuck.run('stop'), /still there: HTTP 500/)
})

test('only the canary app pins the temporary certificate; any other build takes no updates', () => {
  const temporary = makeKey().certificate
  const dir = join(scratch, 'config')
  mkdirSync(join(dir, 'certs'), { recursive: true })
  for (const file of ['app.config.js', 'app.json', 'test-build.js', 'update-certificate.js']) cpSync(join(app, file), join(dir, file))
  const config = createRequire(import.meta.url)(join(dir, 'app.config.js'))
  const { expo } = JSON.parse(readFileSync(join(app, 'app.json'), 'utf8'))
  const updates = change => config({ config: { ...expo, ...change } }).updates
  const other = { ios: { ...expo.ios, bundleIdentifier: 'com.farcooler.ios' } }
  assert.equal(expo.ios.bundleIdentifier, certificates.CANARY)

  writeFileSync(join(dir, 'certs/certificate.pem'), temporary)
  assert.equal(updates().codeSigningCertificate, './certs/certificate.pem')
  assert.equal(updates().enabled, undefined)
  const without = updates(other)
  assert.equal(without.enabled, false)
  assert.ok(!('codeSigningCertificate' in without))
  const { FC_TEST_BUILD } = process.env
  process.env.FC_TEST_BUILD = '1'
  try { assert.equal(updates().enabled, false, 'nor a test build') } finally { FC_TEST_BUILD === undefined ? delete process.env.FC_TEST_BUILD : process.env.FC_TEST_BUILD = FC_TEST_BUILD }

  // Any other certificate is every app's, as before.
  writeFileSync(join(dir, 'certs/certificate.pem'), 'not a certificate')
  assert.ok(updates(other).codeSigningCertificate)
  assert.equal(existsSync(join(dir, 'certs/certificate.pem')), true)
})

// The phone picks among the updates it has by runtime alone, and keeps them through a new build. So a build with the
// owner's certificate must have another runtime, or an update the temporary key signed could still start (ov-2159).
test("another certificate is another runtime, so the owner's own build runs nothing the temporary key signed", () => {
  const dir = join(scratch, 'runtime')
  mkdirSync(join(dir, 'certs'), { recursive: true })
  for (const file of ['app.config.js', 'app.json', 'package.json', 'test-build.js', 'update-certificate.js', 'release-profile.js', 'notify-extension.js', 'keys-plugin.js', 'split-plugin.js', 'gradle-pins.js', 'gradle-verification.xml']) cpSync(join(app, file), join(dir, file))
  cpSync(join(app, 'modules'), join(dir, 'modules'), { recursive: true })
  symlinkSync(join(app, 'node_modules'), join(dir, 'node_modules'))
  const { FC_TEST_BUILD: _, ...env } = process.env
  const runtime = pem => {
    writeFileSync(join(dir, 'certs/certificate.pem'), pem)
    return JSON.parse(execFileSync('npx', ['expo-updates', 'runtimeversion:resolve', '--platform', 'ios'], { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).runtimeVersion
  }
  const [one, other] = [makeKey().certificate, makeKey().certificate]
  const first = runtime(one)
  assert.match(first, /^[0-9a-f]{40}$/)
  assert.notEqual(runtime(other), first)
  assert.equal(runtime(one), first)
})

// What a phone does once the key is gone or the certificate has ended (reports/ov-2159/README.md), read in the package the app is built with.
test('expo-updates checks the certificate when it takes an update, never when it starts one it has', () => {
  const at = join(app, 'node_modules/expo-updates/ios/EXUpdates')
  const swift = readdirSync(at, { recursive: true }).filter(name => name.endsWith('.swift'))
  const using = swift.filter(name => readFileSync(join(at, name), 'utf8').includes('.validateSignature('))
  assert.deepEqual(using, ['AppLoader/FileDownloader.swift'])
  assert.match(readFileSync(join(at, 'CodeSigning/CertificateChain.swift'), 'utf8'), /guard x509Certificate\.checkValidity\(\) else \{\s+throw CodeSigningError\.CertificateValidityError/)
  assert.doesNotMatch(readFileSync(join(at, 'CodeSigning/CodeSigningConfiguration.swift'), 'utf8').split('internal func createAcceptSignatureHeader')[0], /CertificateChain\(/)
})
