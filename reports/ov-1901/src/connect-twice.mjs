// What happens when `farcooler runner connect` is run on a runner the account
// already has (ov-1901): the real CLI against the real relay, run locally as
// services/relay/test/e2e/connect-walk.mjs runs it.
//
//   node reports/ov-1901/src/connect-twice.mjs --cli <farcooler> [--out FILE]
//
// Needs services/relay/node_modules (`npm ci` there).
import { spawn, spawnSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const argv = process.argv.slice(2)
const flag = name => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)
const cli = resolve(flag('--cli'))
const relayDir = fileURLToPath(new URL('../../../services/relay', import.meta.url))
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? '/tmp', 'twice-'))
const home = mkdtempSync('/tmp/fct-')
const CLIENT = 'client_e2e'
const ISSUER = `https://api.workos.com/user_management/${CLIENT}`
const ALICE = 'e2e-alice'
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwks = JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' }] })
const b64 = value => Buffer.from(value).toString('base64url')
const now = Math.floor(Date.now() / 1000)
const head = b64(JSON.stringify({ alg: 'RS256', kid: 'e2e' }))
const claims = b64(JSON.stringify({ sub: ALICE, iss: ISSUER, client_id: CLIENT, sid: 's-alice', iat: now, exp: now + 3600 }))
const bearer = `${head}.${claims}.${sign('RSA-SHA256', Buffer.from(`${head}.${claims}`), privateKey).toString('base64url')}`

const port = await new Promise(done => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})
const RELAY = `http://127.0.0.1:${port}`
const wrangler = join(relayDir, 'node_modules', '.bin', 'wrangler')
const state = join(scratch, 'state')
const env = { ...process.env, CI: 'true' }
const migrated = spawnSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '--env', 'local', '--persist-to', state], { cwd: relayDir, env, encoding: 'utf8' })
if (migrated.status !== 0) throw new Error(migrated.stdout + migrated.stderr)
const relay = spawn(wrangler, ['dev', 'test/e2e/connect-entry.ts', '--env', 'local', '--local', '--ip', '127.0.0.1', '--port', String(port),
  '--persist-to', state, '--show-interactive-dev-session=false', '--local-upstream', `127.0.0.1:${port}`,
  '--var', `WORKOS_CLIENT_ID:${CLIENT}`, '--var', `WORKOS_ISSUER:${ISSUER}`, '--var', `E2E_JWKS:${jwks}`], { cwd: relayDir, env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
relay.stdout.on('data', d => (log += d))
relay.stderr.on('data', d => (log += d))

async function api(path, body) {
  const response = await fetch(`${RELAY}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) })
  return { status: response.status, body: await response.json().catch(() => null) }
}
const lines = []
const say = text => (lines.push(text), console.log(text))

async function connect() {
  const child = spawn(cli, ['runner', 'connect', '--relay', RELAY, '--name', 'carson'], { env: { ...process.env, HOME: home, FARCOOLER_HOME: join(home, 'fc') }, stdio: 'pipe' })
  let printed = ''
  let looked = null
  let asked = false
  child.stdout.on('data', d => (printed += d))
  child.stderr.on('data', async d => {
    printed += d
    const code = printed.match(/^ {4}([A-Z]{4}-[A-Z]{4})$/m)?.[1]
    if (code && !looked) {
      looked = api('/v1/connect/look', { code })
      await looked
      await api('/v1/connect/confirm', { code })
    }
    if (!asked && printed.includes('[y/N] ')) {
      asked = true
      printed += 'y\n'
      child.stdin.write('y\n')
    }
  })
  const status = await new Promise(done => child.on('exit', done))
  return { status, printed, looked: (await looked)?.body }
}

try {
  for (let i = 0; ; i++) {
    if (relay.exitCode !== null || i > 120) throw new Error(`the local relay did not start: ${log}`)
    if ((await fetch(`${RELAY}/v1/connect/poll`, { method: 'POST', body: '{}' }).then(r => r.status, () => 0)) === 404) break
    await new Promise(done => setTimeout(done, 500))
  }
  mkdirSync(join(home, 'fc'), { mode: 0o700 })
  const team = (await api('/v1/directory/me', {})).body.teams.find(t => t.personal).id
  const list = async () => (await api('/v1/directory/teams/runners', { team })).body.runners.map(r => ({ id: r.id, name: r.name }))

  const first = await connect()
  const after1 = await list()
  say(`FIRST CONNECT (exit ${first.status})\n${first.printed}`)
  const renamed = await api('/v1/account/web/runners/rename', { runner: after1[0].id, name: 'Carson (desk)' })
  const afterRename = await list()
  const second = await connect()
  const after2 = await list()
  say(`SECOND CONNECT, SAME RUNNER, SAME ACCOUNT (exit ${second.status})\n${second.printed}`)
  say(`WHAT THE PAGE WAS TOLD: first look ${Object.keys(first.looked).join(', ')}; second look ${Object.keys(second.looked).join(', ')}`)
  say(`THE ACCOUNT'S LIST: after the first ${JSON.stringify(after1.map(r => r.name))}; renamed (${renamed.status}) ${JSON.stringify(afterRename.map(r => r.name))}; after the second ${JSON.stringify(after2.map(r => r.name))}; same entry: ${after1[0].id === after2[0].id}`)
  const plain = text => text.replace(/[A-Z]{4}-[A-Z]{4}/g, 'CODE')
  say(`THE TWO TRANSCRIPTS DIFFER ONLY IN THE CODE: ${plain(first.printed) === plain(second.printed)}`)
  if (flag('--out')) writeFileSync(flag('--out'), lines.join('\n\n') + '\n')
} finally {
  relay.kill('SIGTERM')
  rmSync(home, { recursive: true, force: true })
  rmSync(scratch, { recursive: true, force: true })
}
