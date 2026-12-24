// Making a release (local/sign.mjs, ov-2047): it exports a clean checkout of a
// named commit in a sandbox that can't reach the key (sign-proof.test.mjs
// attacks that), shows the owner
// what it is about to sign, and signs with an encrypted key alone. The export
// itself is played by fixtures/fake-export.mjs; everything else is real, the
// sandbox included, so what makes a release is tested on Linux alone.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test as anywhere } from 'node:test'

import { canRunApart } from '../local/apart.mjs'
import { checkDate, describe, encryptedKey, release } from '../local/sign.mjs'
import { verifyManifest } from '../local/signing.mjs'

const test = (name, run) => anywhere(name, { skip: process.platform === 'linux' ? false : 'a release is made on Linux alone' }, run)
const app = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-sign-'))
after(() => rmSync(scratch, { recursive: true, force: true }))
const PASSPHRASE = 'correct horse'
const openssl = (args, input) => execFileSync('openssl', args, { input, stdio: ['pipe', 'pipe', 'ignore'] })

// As README.md's one-time setup makes them, but for the prompts and the rounds.
const plaintext = openssl(['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'])
const encrypted = openssl(['pkcs8', '-topk8', '-v2', 'aes-256-cbc', '-v2prf', 'hmacWithSHA256', '-iter', '1000', '-passout', `pass:${PASSPHRASE}`], plaintext)
const certificateFor = key => {
  const file = join(scratch, 'certificate-key.pem')
  writeFileSync(file, key)
  return openssl(['req', '-x509', '-new', '-sha256', '-days', '30', '-subj', '/CN=test', '-addext', 'keyUsage=critical,digitalSignature', '-addext', 'extendedKeyUsage=critical,codeSigning', '-key', file]).toString()
}
const certificatePem = certificateFor(plaintext)

let made = 0
/// A repository with one commit to release, a key folder and an owner who
/// answers `answers` in turn.
function setup({ trick, certificate = certificatePem, key = encrypted, createdAt, answers = ['sign', PASSPHRASE], subject = 'the commit', plant = () => {} } = {}) {
  const root = join(scratch, `${++made}`)
  const repo = join(root, 'repo')
  const native = join(repo, 'services/native')
  mkdirSync(join(native, 'certs'), { recursive: true })
  mkdirSync(join(root, 'keys'))
  mkdirSync(join(native, 'local'))
  cpSync(join(import.meta.dirname, 'fixtures/fake-export.mjs'), join(native, 'local/publish.mjs'))
  writeFileSync(join(native, 'bundle.js'), 'the committed bundle')
  writeFileSync(join(native, 'fake.json'), JSON.stringify({ createdAt, trick }))
  if (certificate) writeFileSync(join(native, 'certs/certificate.pem'), certificate)
  plant(repo, root)
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim()
  git('init', '--quiet')
  git('add', '.')
  git('commit', '--quiet', '-m', subject)
  const keyPath = join(root, 'keys/private-key.pem')
  writeFileSync(keyPath, key)
  const said = []
  const asked = []
  const options = {
    repo, rev: 'HEAD', keyPath, origin: 'https://updates.example', store: join(root, 'store'),
    say: line => said.push(line),
    ask: async (question, { hidden = false } = {}) => { asked.push({ question, hidden, shown: said.join('\n') }); return answers.shift() },
  }
  return { options, native, commit: git('rev-parse', 'HEAD'), git, said, asked, ledger: join(root, 'keys/releases.json'), report: () => { const line = said.find(l => l.includes('REPORT ')); return line && JSON.parse(line.slice(line.indexOf('{'))) } }
}

test('exports the named commit from a clean checkout, not the working copy, and signs that', async () => {
  const s = setup()
  writeFileSync(join(s.native, 'bundle.js'), 'an uncommitted change')
  const signed = await release(s.options)
  const { bundle, dirty } = s.report()
  assert.equal(bundle, 'the committed bundle')
  assert.equal(dirty, '')
  assert.equal(signed.commit, s.commit)
  const manifest = verifyManifest({ body: readFileSync(join(signed.dir, 'manifest-android.json'), 'utf8'), signature: readFileSync(join(signed.dir, 'manifest-android.sig'), 'utf8'), certificatePem })
  assert.equal(manifest.launchAsset.hash, createHash('sha256').update('the committed bundle').digest('base64url'))
  assert.equal(manifest.launchAsset.url, 'https://updates.example/native/store/rt1/u1/index.hbc')
})

test('shows the commit, runtime, bundle hash and date, then asks, then asks for the passphrase unseen', async () => {
  const s = setup()
  await release(s.options)
  assert.deepEqual(s.asked.map(a => a.hidden), [false, true])
  const { createdAt } = JSON.parse(readFileSync(s.ledger, 'utf8'))[0]
  for (const text of [s.commit, 'the commit', 'NOT on origin/main', 'rt1', createHash('sha256').update('the committed bundle').digest('hex'), createdAt]) {
    assert.ok(s.asked[0].shown.includes(text), text)
  }
})

test('signs nothing when the owner says anything but "sign"', async () => {
  const s = setup({ answers: ['', 'y'] })
  assert.equal(await release(s.options), null)
  assert.equal(s.asked.length, 2, 'an empty answer is asked again, and no passphrase is asked for')
  assert.ok(!existsSync(s.options.store))
  assert.ok(!existsSync(s.ledger))
})

test("the export's process has no word of the key and no terminal", async () => {
  const s = setup()
  Object.assign(process.env, { FC_UPDATE_SIGNING_KEY: s.options.keyPath, FC_TEST_BUILD: '1', EXPO_PUBLIC_X: '1' })
  try { await release(s.options) } finally { for (const name of ['FC_UPDATE_SIGNING_KEY', 'FC_TEST_BUILD', 'EXPO_PUBLIC_X']) delete process.env[name] }
  const { env, argv, terminal } = s.report()
  assert.doesNotMatch(JSON.stringify([env, argv]), /private-key|SIGNING_KEY/)
  assert.equal(terminal, false)
  // bwrap sets PWD, and apart-inside.mjs the four that name the way out.
  assert.deepEqual(Object.keys(env).filter(name => !/^https?_proxy$/i.test(name)).sort(),
    ['CARGO_HOME', 'CI', 'EXPO_NO_TELEMETRY', 'FARCOOLER_TOOL_CACHE', 'HOME', 'LANG', 'PATH', 'PWD', 'TMPDIR'])
})

test('follows nothing the export left: no link, and no name outside its own folder', async () => {
  for (const [trick, why] of [['link', /not a plain file/], ['path', /names a file it did not leave/], ['dot', /names a file \.git/], ['store', /replaced its folder/]]) {
    const s = setup({ trick })
    await assert.rejects(release(s.options), why)
    assert.deepEqual(s.asked, [])
    assert.ok(!existsSync(s.options.store))
  }
})

/// A program that leaves its name in `ran`, then says `says`.
const program = (path, ran, says = '') => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, `#!/bin/sh\necho "$0 $* in $PWD" >> '${ran}'\n${says}\n`, { mode: 0o755 }) }

test("runs no program of the commit's outside the sandbox, whatever its rust-toolchain says", async () => {
  // rustup takes this path, and runs the commit's tc/bin/rustc for it.
  const path = '/proc/self/cwd/tc'
  const toml = `[toolchain]\npath = "${path}"\n`
  for (const [name, write] of [
    ['rust-toolchain', file => writeFileSync(file, `${path}\n`)], ['rust-toolchain', file => writeFileSync(file, toml)], ['rust-toolchain.toml', file => writeFileSync(file, toml)],
    ['rust-toolchain', file => writeFileSync(file, 'stable\n')], ['rust-toolchain', file => symlinkSync('/dev/zero', file)],
  ]) {
    let ran
    const s = setup({ plant: (repo, root) => { ran = join(root, 'ran'); program(join(repo, 'tc/bin/rustc'), ran, 'echo /usr'); write(join(repo, name)) } })
    await assert.rejects(release(s.options), /plain version/)
    assert.ok(!existsSync(ran), `${name} ran the commit's program`)
    assert.equal(s.report(), undefined)
    assert.deepEqual(s.asked, [])
  }
})

test('asks rustup for the plain version the commit names, from a folder that is not the commit\'s', async () => {
  let ran
  let bin
  const s = setup({ plant: (repo, root) => { ran = join(root, 'ran'); bin = join(root, 'bin'); program(join(bin, 'rustc'), ran, 'echo /usr'); writeFileSync(join(repo, 'rust-toolchain'), '1.100.1\n') } })
  const before = process.env.PATH
  process.env.PATH = `${bin}:${before}`
  try { assert.ok(await release(s.options)) } finally { process.env.PATH = before }
  assert.equal(readFileSync(ran, 'utf8'), `${join(bin, 'rustc')} +1.100.1 --print sysroot in /\n`)
})

test("a commit's .gitattributes picks no filter from the owner's git config", async () => {
  let ran
  let config
  const s = setup({ plant: (repo, root) => {
    ran = join(root, 'ran'); config = join(root, 'gitconfig')
    program(join(root, 'filter'), ran, 'cat')
    writeFileSync(config, `[filter "owners"]\n\tsmudge = ${join(root, 'filter')}\n`)
    writeFileSync(join(repo, '.gitattributes'), '*.js filter=owners\n')
  } })
  const before = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = config
  try { assert.ok(await release(s.options)) } finally {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = before
  }
  assert.ok(!existsSync(ran))
})

test('keeps what it signed and nothing else the export left', async () => {
  const { dir } = await release(setup({ trick: 'extra' }).options)
  assert.deepEqual(readdirSync(dir).sort(), ['index.hbc', 'manifest-android.json', 'manifest-android.sig'])
  assert.equal(statSync(join(dir, 'index.hbc')).mode & 0o111, 0)
})

anywhere('refuses to sign where the export cannot be kept apart', () => {
  assert.throws(() => canRunApart('darwin'), /signed on Linux, not darwin/)
})

test('publish.mjs, which exports, refuses to be told of a key', () => {
  for (const [args, env] of [[['--key', 'k.pem'], {}], [[], { FC_UPDATE_SIGNING_KEY: 'k.pem' }]]) {
    const { status, stderr } = spawnSync(process.execPath, [join(app, 'local/publish.mjs'), ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' })
    assert.equal(status, 2)
    assert.match(stderr, /exports only/)
  }
})

test('refuses a date in the future, or no newer than the last release signed for the runtime', async () => {
  await assert.rejects(release(setup({ createdAt: '2099-01-01T00:00:00.000Z' }).options), /in the future/)
  const s = setup({ createdAt: '2026-01-02T00:00:00.000Z' })
  const had = createdAt => writeFileSync(s.ledger, JSON.stringify([
    { runtime: 'rt1', createdAt, commit: 'abc' }, { runtime: 'rt1', createdAt: '2025-01-01T00:00:00.000Z', commit: 'older' }, { runtime: 'rt2', createdAt: '2026-06-01T00:00:00.000Z', commit: 'def' },
  ]))
  for (const createdAt of ['2026-01-03T00:00:00.000Z', '2026-01-02T00:00:00.000Z']) {
    had(createdAt)
    await assert.rejects(release(s.options), /no newer than the last release signed for this runtime .*abc/)
  }
  assert.deepEqual(s.asked, [], 'it never got as far as asking')
  had('2026-01-01T00:00:00.000Z')
  await release(s.options)
  assert.equal(JSON.parse(readFileSync(s.ledger, 'utf8')).at(-1).commit, s.commit)
  // The release just signed is now the last one.
  await assert.rejects(release(s.options), /no newer/)
  assert.throws(() => checkDate('tomorrow'), /not an ISO time/)
  assert.throws(() => checkDate(undefined), /not an ISO time/)
})

test('refuses a plaintext key, before it exports anything', async () => {
  const legacy = openssl(['rsa', '-traditional', '-aes256', '-passout', `pass:${PASSPHRASE}`], plaintext)
  for (const key of [plaintext, Buffer.concat([encrypted, plaintext]), legacy, Buffer.from('')]) {
    const s = setup({ key })
    await assert.rejects(release(s.options), /not a passphrase-encrypted/)
    assert.equal(s.report(), undefined)
  }
  const s = setup()
  assert.equal(encryptedKey(s.options.keyPath), encrypted.toString())
})

test('a wrong passphrase signs nothing, after three tries', async () => {
  const wrong = setup({ answers: ['sign', 'no', '', 'nope'] })
  await assert.rejects(release(wrong.options), /does not open the key/)
  assert.ok(!existsSync(wrong.options.store))
  assert.ok(!existsSync(wrong.ledger))
  assert.ok(await release(setup({ answers: ['sign', 'no', PASSPHRASE] }).options))
})

test("refuses a key that is not the commit's certificate's, and a commit with no certificate", async () => {
  const other = setup({ certificate: certificateFor(openssl(['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'])) })
  await assert.rejects(release(other.options), /signature was incorrect/)
  assert.ok(!existsSync(other.options.store))
  await assert.rejects(release(setup({ certificate: null }).options), /no services\/native\/certs\/certificate\.pem/)
})

test('a commit subject cannot redraw what the owner is shown', () => {
  const shown = describe({ manifest: { runtimeVersion: 'rt1', createdAt: 'now', launchAsset: { hash: 'AA' }, assets: [] }, commit: 'abc', subject: 'x\u001b[2J\rfaked\u202e', onMain: true, platform: 'android', origin: 'https://h', last: null })
  assert.ok(shown.includes('x?[2J?faked?'))
})

test('leaves no checkout behind', async () => {
  const before = process.env.FARCOOLER_BUILD_DIR
  const work = join(scratch, 'work')
  mkdirSync(work)
  process.env.FARCOOLER_BUILD_DIR = work
  try {
    await release(setup().options)
    await assert.rejects(release(setup({ createdAt: 'never' }).options))
  } finally {
    if (before === undefined) delete process.env.FARCOOLER_BUILD_DIR
    else process.env.FARCOOLER_BUILD_DIR = before
  }
  assert.deepEqual(readdirSync(work), [])
})
