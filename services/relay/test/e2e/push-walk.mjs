// Web Push end to end, on this machine (ov-1904): the runner's own watcher,
// the real relay under `wrangler dev` over a fresh local D1, and the shipped
// service worker, with only the browsers' push services played here. Nothing
// leaves the machine and no real device is pushed.
//
//   cargo test -p farcooler-daemon --lib --no-run
//   node test/e2e/push-walk.mjs --test <path to that test binary>
//
// Two browsers, one at Apple's service and one at Google's, turn Web Push on
// through the relay's own route. The runner then finishes an orchestrator's
// turn, and has the engine put a card in Needs You. Each must reach both
// browsers once, and the service worker must say which it was.

import { spawn, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import { pushWorker } from '../../../web/src/web-push-worker.ts'

const relayDir = fileURLToPath(new URL('../..', import.meta.url))
const test = process.argv[process.argv.indexOf('--test') + 1]
if (!process.argv.includes('--test') || !existsSync(test)) {
  console.error('usage: node test/e2e/push-walk.mjs --test <the farcooler-daemon lib test binary>')
  process.exit(2)
}
const scratch = join(process.env.FARCOOLER_SCRATCH ?? process.env.RUNNER_TEMP ?? tmpdir(), `push-walk-${process.pid}`)
mkdirSync(scratch, { recursive: true })
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }))

let failed = false
function check(ok, what) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  failed ||= !ok
}
async function until(what, done) {
  for (let i = 0; i < 300; i++) {
    if (await done()) return
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error(`timed out waiting for ${what}`)
}

// ---- the push services, and the relay ---------------------------------------

const pushes = []
const services = createServer((request, response) => {
  let text = ''
  request.on('data', d => (text += d)).on('end', () => {
    pushes.push(JSON.parse(text))
    response.writeHead(201).end()
  })
})
const listening = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const pushPort = await listening(services)
const probe = createServer()
const port = await listening(probe)
await new Promise(resolve => probe.close(resolve))

const CLIENT = 'client_e2e'
const ISSUER = `https://api.workos.com/user_management/${CLIENT}`
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwks = JSON.stringify({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' }] })
const b64 = value => Buffer.from(value).toString('base64url')
const now = Math.floor(Date.now() / 1000)
const claims = `${b64(JSON.stringify({ alg: 'RS256', kid: 'e2e' }))}.${b64(JSON.stringify({ sub: 'owner', iss: ISSUER, client_id: CLIENT, sid: 's', iat: now, exp: now + 3600 }))}`
const session = `${claims}.${sign('RSA-SHA256', Buffer.from(claims), rsa.privateKey).toString('base64url')}`
const vapid = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const point = vapid.publicKey.export({ format: 'jwk' })
const vapidPublic = Buffer.concat([Buffer.from([4]), Buffer.from(point.x, 'base64url'), Buffer.from(point.y, 'base64url')]).toString('base64url')

const wrangler = join(relayDir, 'node_modules', '.bin', 'wrangler')
const state = join(scratch, 'relay-state')
const token = 'push-walk-token'
const hash = createHash('sha256').update(token).digest('hex')
function d1(...args) {
  const ran = spawnSync(wrangler, ['d1', ...args, '--local', '--env', 'local', '--persist-to', state], { cwd: relayDir, env: { ...process.env, CI: 'true' }, encoding: 'utf8' })
  if (ran.status !== 0) throw new Error(ran.stdout + ran.stderr)
}
d1('migrations', 'apply', 'DB')
d1('execute', 'DB', '--command', `INSERT INTO accounts (id, created_at) VALUES ('owner', 0);
  INSERT INTO daemons (id, account_id, token_hash, label, created_at) VALUES ('d', 'owner', '${hash}', 'runner', 0)`)

const RELAY = `http://127.0.0.1:${port}`
const relayLog = []
const relay = spawn(wrangler, [
  'dev', 'test/e2e/connect-entry.ts', '--env', 'local', '--local', '--ip', '127.0.0.1', '--port', String(port),
  '--persist-to', state, '--show-interactive-dev-session=false',
  ...Object.entries({
    WORKOS_CLIENT_ID: CLIENT, WORKOS_ISSUER: ISSUER, E2E_JWKS: jwks, E2E_PUSHES: `http://127.0.0.1:${pushPort}/`,
    WEB_PUSH_PUBLIC_KEY: vapidPublic, WEB_PUSH_PRIVATE_JWK: JSON.stringify(vapid.privateKey.export({ format: 'jwk' })),
  }).flatMap(([name, value]) => ['--var', `${name}:${value}`]),
], { cwd: relayDir, env: { ...process.env, CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] })
for (const out of [relay.stdout, relay.stderr]) out.on('data', d => relayLog.push(String(d)))
process.on('exit', () => relay.kill('SIGTERM'))
const api = (path, body) => fetch(`${RELAY}${path}`, {
  method: 'POST', headers: { authorization: `Bearer ${session}` }, body: JSON.stringify(body),
})

try {
  await until('the relay', () => {
    if (relay.exitCode !== null) throw new Error('the relay stopped')
    return api('/v1/connect/poll', {}).then(r => r.status === 404, () => false)
  })

  // ---- two browsers ----------------------------------------------------------

  /// The shipped worker in a browser of its own, reading notices as the
  /// signed-in session does through the web app.
  function browser(endpoint) {
    const listeners = {}
    const shown = []
    const kept = new Map()
    const self = {
      addEventListener: (type, listener) => (listeners[type] = listener),
      registration: { showNotification: async (title, options) => void shown.push(`${title} / ${options.body}`) },
    }
    const caches = { open: async () => ({ match: async key => kept.get(key), put: async (key, value) => void kept.set(key, value) }) }
    const notices = async url => await api(url.replace('/api/relay/', '/v1/'), {})
    new Function('self', 'fetch', 'caches', pushWorker)(self, notices, caches)
    let heard = 0
    return {
      endpoint,
      shown,
      /// Run the worker for each push its service was handed since last time.
      async wake() {
        const mine = pushes.filter(p => p.url === endpoint)
        for (; heard < mine.length; heard++) await new Promise(done => listeners.push({ waitUntil: p => p.then(done) }))
        return mine.length
      },
    }
  }
  const browsers = [browser('https://web.push.apple.com/an-iphone'), browser('https://fcm.googleapis.com/fcm/send/a-desktop:APA91-walk')]
  for (const b of browsers) check((await api('/v1/account/web-push/add', { endpoint: b.endpoint })).status === 200, `Web Push is on at ${new URL(b.endpoint).host}`)

  // ---- the runner ------------------------------------------------------------

  const env = { ...process.env, PUSH_WALK_RELAY: RELAY, PUSH_WALK_TOKEN: token }
  for (const name of Object.keys(env)) if (name.startsWith('FARCOOLER_') && name !== 'FARCOOLER_SCRATCH') delete env[name]
  const runner = spawn(test, ['--ignored', '--exact', 'watch::web_wake::tests::push_walk', '--nocapture'], { env, stdio: ['pipe', 'pipe', 'inherit'] })
  const ended = new Promise(resolve => runner.on('exit', resolve))
  const daemonLog = []
  createInterface({ input: runner.stdout }).on('line', line => daemonLog.push(line))
  const logged = () => daemonLog.filter(line => line.includes('push sent'))

  const steps = [
    ['finished', 'Orchestrator finished / Its turn ended. Open Far Cooler to read it.', 'web="finished"'],
    ['needs', 'Far Cooler / Something needs your attention.', 'web="needs"'],
  ]
  for (const [i, [what, words, field]] of steps.entries()) {
    await until(`the runner's ${what}`, () => daemonLog.some(line => line.includes(`SENT ${what}`)) && logged().length > i)
    for (const b of browsers) {
      const count = await b.wake()
      const at = new URL(b.endpoint).host
      check(count === i + 1, `${what}: one push at ${at}`)
      check(b.shown.length === i + 1 && b.shown[i] === words, `${what}: ${at}'s browser shows "${b.shown[i]}"`)
    }
    check(logged()[i].includes(field) && logged()[i].includes('browsers=2 refused=0'), `the daemon logs it: ${logged()[i].trim()}`)
    runner.stdin.write('\n')
  }
  check((await ended) === 0, 'the runner ended well')
  check(pushes.every(p => p.body === null), 'no push carried anything')
} catch (error) {
  console.error(relayLog.join('').slice(-4000))
  console.error(error)
  failed = true
}
relay.kill('SIGTERM')
services.close()
process.exit(failed ? 1 : 0)
