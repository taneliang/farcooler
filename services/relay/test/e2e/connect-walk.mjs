// `farcooler runner connect` end to end (ov-1612): the real CLI against the
// real relay, run locally by `wrangler dev` over a fresh local D1 with every
// migration applied. The walk plays the signed-in browser by calling look and
// confirm with sessions it signs itself (`connect-entry.ts` serves its key in
// place of WorkOS's), and plays the person at the runner by answering the
// terminal's question.
//
//   node test/e2e/connect-walk.mjs --cli <path to the farcooler binary>
//
// It checks, in order:
//   1. a plain connect: the code is printed and isn't in the link; look names
//      the runner; Connect Runner; the terminal names the account and asks; y
//      saves a token the relay takes; the CLI says how to add a browser and
//      why; the runner's files and authorized_keys are byte for byte what
//      they were, and the account's list holds the runner with only its owner;
//   2. an n at the question lists nothing;
//   3. --yes connects without asking, into whichever account confirmed;
//   4. a plain connect of that runner, confirmed by someone else, is refused
//      and moves nothing;
//   5. --claim takes it back.
// And after 1 (ov-1907): a runner already in the account stops before it makes
// a code, saying how to open it in another browser; --again connects it anyway,
// keeping the name it was given on Account.

import { spawn, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const relayDir = fileURLToPath(new URL('../..', import.meta.url))
const argv = process.argv.slice(2)
const cli = argv[argv.indexOf('--cli') + 1]
if (!argv.includes('--cli') || !cli || !existsSync(cli)) {
  console.error('usage: node test/e2e/connect-walk.mjs --cli <path to farcooler>')
  process.exit(2)
}
const scratch = join(process.env.FARCOOLER_SCRATCH ?? process.env.RUNNER_TEMP ?? tmpdir(), `connect-walk-${process.pid}`)
rmSync(scratch, { recursive: true, force: true })
mkdirSync(scratch, { recursive: true })

const failures = []
function check(ok, what) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}

// ---- the relay -------------------------------------------------------------

const CLIENT = 'client_e2e'
const ISSUER = `https://api.workos.com/user_management/${CLIENT}`
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwks = JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' }] })
const b64 = value => Buffer.from(value).toString('base64url')
function session(user) {
  const now = Math.floor(Date.now() / 1000)
  const head = b64(JSON.stringify({ alg: 'RS256', kid: 'e2e' }))
  const body = b64(JSON.stringify({ sub: user, iss: ISSUER, client_id: CLIENT, sid: `s-${user}`, iat: now, exp: now + 3600 }))
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`
}

const freePort = () =>
  new Promise(resolve => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

const wrangler = join(relayDir, 'node_modules', '.bin', 'wrangler')
const state = join(scratch, 'relay-state')
const migrated = spawnSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '--env', 'local', '--persist-to', state], {
  cwd: relayDir,
  env: { ...process.env, CI: 'true' },
  encoding: 'utf8',
})
if (migrated.status !== 0) {
  console.error(migrated.stdout, migrated.stderr)
  process.exit(1)
}

const port = await freePort()
const RELAY = `http://127.0.0.1:${port}`
const relayLog = []
const relay = spawn(
  wrangler,
  [
    'dev', 'test/e2e/connect-entry.ts', '--env', 'local', '--local', '--ip', '127.0.0.1', '--port', String(port),
    '--persist-to', state, '--show-interactive-dev-session=false', '--local-upstream', `127.0.0.1:${port}`,
    '--var', `WORKOS_CLIENT_ID:${CLIENT}`, '--var', `WORKOS_ISSUER:${ISSUER}`, '--var', `E2E_JWKS:${jwks}`,
  ],
  { cwd: relayDir, env: { ...process.env, CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] },
)
relay.stdout.on('data', d => relayLog.push(String(d)))
relay.stderr.on('data', d => relayLog.push(String(d)))
const stopRelay = () => relay.kill('SIGTERM')
process.on('exit', stopRelay)

async function api(path, body, user) {
  const headers = { 'content-type': 'application/json' }
  if (user) headers.authorization = `Bearer ${session(user)}`
  const response = await fetch(`${RELAY}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
  return { status: response.status, body: await response.json().catch(() => null) }
}

for (let i = 0; ; i++) {
  if (relay.exitCode !== null || i > 120) {
    console.error(relayLog.join(''))
    throw new Error('the local relay did not start')
  }
  const up = await fetch(`${RELAY}/v1/connect/poll`, { method: 'POST', body: '{}' }).then(r => r.status, () => 0)
  if (up === 404) break
  await new Promise(resolve => setTimeout(resolve, 500))
}

// ---- the runner ------------------------------------------------------------

/// Runner homes go under a SHORT directory: a runtime root is refused when its
/// socket's path would pass the platform's limit, and the scratch path is
/// long. Removed when the walk ends.
const homes = mkdtempSync(join(process.env.RUNNER_TEMP ?? '/tmp', 'fcw-'))
process.on('exit', () => rmSync(homes, { recursive: true, force: true }))

/// A runner of its own: its own home, runtime directory and authorized_keys.
function runnerHome(name) {
  const home = join(homes, name)
  mkdirSync(join(home, '.ssh'), { recursive: true, mode: 0o700 })
  writeFileSync(join(home, '.ssh', 'authorized_keys'), 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEXISTINGKEYEXISTINGKEYEXISTINGKEYEXIST someone@laptop\n')
  mkdirSync(join(home, 'fc'), { mode: 0o700 })
  const env = { ...process.env, HOME: home, FARCOOLER_HOME: join(home, 'fc') }
  // Its install id and runner key, made before anything is compared.
  const made = spawnSync(cli, ['runner', 'sign-registration', '--account', 'nobody', '--team', 'none', '--relay', RELAY], { env, encoding: 'utf8' })
  if (made.status !== 0) throw new Error(`sign-registration: ${made.stderr}`)
  return { home, env }
}

/// Every file under `dir`, with its bytes' hash.
function snapshot(dir) {
  const files = {}
  const walk = at => {
    for (const entry of readdirSync(at)) {
      const path = join(at, entry)
      if (statSync(path).isDirectory()) walk(path)
      else files[relative(dir, path)] = createHash('sha256').update(readFileSync(path)).digest('hex')
    }
  }
  walk(dir)
  return files
}

/// Run `farcooler runner connect` in `runner`'s home. `browser(code)` plays
/// the signed-in browser once the code is printed; `answer` is typed at the
/// question, if one is asked.
async function connect(runner, args, browser, answer = 'y') {
  const child = spawn(cli, ['runner', 'connect', '--relay', RELAY, '--name', 'studio', ...args], { env: runner.env, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  let browsed = false
  let asked = false
  child.stdout.on('data', d => (out += d))
  child.stderr.on('data', async d => {
    err += d
    const code = err.match(/^ {4}([BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4})$/m)?.[1]
    if (code && !browsed) {
      browsed = true
      await browser(code, err)
    }
    if (!asked && err.includes('[y/N] ')) {
      asked = true
      child.stdin.write(`${answer}\n`)
    }
  })
  const status = await new Promise(resolve => child.on('exit', resolve))
  return { status, out, err, asked }
}

const ALICE = 'e2e-alice'
const MALLORY = 'e2e-mallory'
const teamOf = async user => (await api('/v1/directory/me', {}, user)).body.teams.find(t => t.personal).id
const listed = async user => (await api('/v1/directory/teams/runners', { team: await teamOf(user) }, user)).body.runners

/// The browser: look, then Connect Runner, as `user`.
const confirmAs = user => async code => {
  const looked = await api('/v1/connect/look', { code }, user)
  check(looked.status === 200 && looked.body.name === 'studio', `look names the runner (${looked.status})`)
  const confirmed = await api('/v1/connect/confirm', { code }, user)
  check(confirmed.status === 200, `Connect Runner as ${user} (${confirmed.status})`)
}

try {
  // 1. A plain connect, answered y.
  const one = runnerHome('one')
  const before = { files: snapshot(join(one.home, 'fc')), keys: readFileSync(join(one.home, '.ssh', 'authorized_keys'), 'utf8') }
  const first = await connect(one, [], async (code, printed) => {
    check(!printed.includes(`connect?code`) && !printed.includes(`/connect/${code}`), 'the link never carries the code')
    check(/https:\/\/[^\s]+\/connect\n/.test(printed), 'the /connect page is printed')
    await confirmAs(ALICE)(code)
  })
  check(first.status === 0, `connect exits 0 (${first.status}): ${first.err.slice(-300)}`)
  check(first.asked && first.err.includes(`Connect studio to that account? [y/N]`), 'the terminal asks before finishing')
  check(first.err.includes(`${ALICE} confirmed it.`), 'the question names the account that confirmed')
  check(first.out.includes('Connected. studio is in') && first.out.includes('choose studio') && first.out.includes('Connecting lets no browser in'), 'it says how to open it in a browser, and why')
  const after = snapshot(join(one.home, 'fc'))
  const added = Object.keys(after).filter(f => !(f in before.files))
  const changed = Object.keys(before.files).filter(f => before.files[f] !== after[f])
  check(changed.length === 0, `no file the runner had changed (${changed.join(', ')})`)
  check(added.length === 1, `one file added, the pairing (${added.join(', ')})`)
  check(readFileSync(join(one.home, '.ssh', 'authorized_keys'), 'utf8') === before.keys, 'authorized_keys is byte for byte the same')
  const pairing = JSON.parse(readFileSync(join(one.home, 'fc', added[0]), 'utf8'))
  check(pairing.relay === RELAY && /^[0-9a-f]{64}$/.test(pairing.token), 'the token is saved as the pairing')
  const beat = await fetch(`${RELAY}/v1/heartbeat`, { method: 'POST', headers: { authorization: `Bearer ${pairing.token}` }, body: JSON.stringify({ install: 'x', every: 300 }) })
  check(beat.status === 200, `the relay takes the saved token (${beat.status})`)
  const mine = await listed(ALICE)
  check(mine.length === 1 && mine[0].name === 'studio' && mine[0].access.length === 1 && mine[0].access[0].role === 'owner', 'the account lists it, with only its owner')

  // Connected again: it stops before making a code.
  let browsed = false
  const twice = await connect(one, [], async () => (browsed = true))
  check(twice.status === 0 && !browsed && !twice.err.includes('type this code'), `a second connect makes no code (${twice.status}): ${twice.err.slice(-200)}`)
  check(twice.out.includes(`studio is already in the account ${ALICE}, so there's nothing to connect.`) && twice.out.includes('choose studio') && twice.out.includes('runner connect --again'), `it says why and what to do: ${twice.out}`)

  // --again goes on, and the look says the account has it.
  let inAccount = null
  const anyway = await connect(one, ['--again'], async code => {
    inAccount = (await api('/v1/connect/look', { code }, ALICE)).body.inAccount
    await api('/v1/connect/confirm', { code }, ALICE)
  })
  check(anyway.status === 0 && inAccount?.name === 'studio', `--again connects, and /connect hears it is listed (${anyway.status}, ${JSON.stringify(inAccount)})`)
  check((await listed(ALICE)).length === 1, 'still listed once')

  // 2. n at the question lists nothing.
  const two = runnerHome('two')
  const declined = await connect(two, [], confirmAs(ALICE), 'n')
  check(declined.status !== 0 && declined.err.includes('Nothing was connected.'), `n connects nothing (${declined.status})`)
  check((await listed(ALICE)).length === 1, 'n lists nothing')

  // 3. --yes, confirmed by Mallory: connected without a question.
  const yes = await connect(two, ['--yes'], confirmAs(MALLORY))
  check(yes.status === 0 && !yes.asked, `--yes connects without asking (${yes.status}): ${yes.err.slice(-200)}`)
  check((await listed(MALLORY)).length === 1, "it's in the account that confirmed")

  // 4. A connect of Mallory's runner, confirmed by Alice: refused. Without
  // --again it wouldn't get that far, since its own account lists it.
  const plain = await connect(two, ['--yes', '--again'], confirmAs(ALICE))
  check(plain.status !== 0 && plain.err.includes('Another account has studio') && plain.err.includes('--claim'), `a plain connect never moves it (${plain.status})`)
  check((await listed(MALLORY)).length === 1 && (await listed(ALICE)).length === 1, 'nothing moved')

  // 5. --claim takes it back.
  const claimed = await connect(two, ['--claim'], confirmAs(ALICE))
  check(claimed.status === 0 && claimed.err.includes('Move studio to that account?'), `--claim takes it back (${claimed.status}): ${claimed.err.slice(-200)}`)
  check((await listed(MALLORY)).length === 0 && (await listed(ALICE)).length === 2, "it's Alice's now, and Mallory's no more")
} finally {
  stopRelay()
}

if (failures.length) {
  console.error(`\n${failures.length} failed`)
  process.exit(1)
}
console.log('\nconnect walk: all passed')
