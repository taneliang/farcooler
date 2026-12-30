#!/usr/bin/env node
// Time from opening the app to a list (ov-2207): the runner's (`list`), and
// the kept one of the launch before (`rows`, src/kept/lists.ts).
// scripts/remote-walk.mjs's setup (a stub relay, WebRTC, a real sshd, a real
// workday core; headless Chrome for the hidden page, Node for Hermes), then a
// launch as iOS makes one after ending the app: the page loaded anew, the core's
// first words, a dial on the session key, Needs you live. A slowed network is
// a delay on every relay call and on the bytes between the runner's end of the
// data channel and its sshd, so WebRTC's own setup is not slowed and the figure
// is a lower bound.
//
// From services/native:
//   node --import ./test/ts-resolve.mjs --experimental-transform-types ../../reports/ov-2207/src/launch-time.mjs <export dir> \
//     --cli farcooler --workday-runner web_workday_runner
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'

import { passkeyOrigins } from '@farcooler/web-client/passkey-origins'
import { preparePins } from '@farcooler/web-client/pins'
import { userHandle } from '@farcooler/web-client/user-handle'
import { startRtc } from '../../../services/web/test/browser/rtc-stub.mjs'
import { CANARY } from '../../../services/native/src/account/channel.ts'
import { Phone } from '../../../services/native/src/account/phone.ts'
import { Relay } from '../../../services/native/src/account/relay.ts'
import { makeBridge } from '../../../services/native/src/core/bridge.ts'
import { readKept, restore, writeKept } from '../../../services/native/src/kept/lists.ts'
import { nativeGlacier } from '../../../services/native/src/glacier.ts'
import { remoteSource } from '../../../services/native/src/runner/remote.ts'
import { makePasskey, passkeyAssert } from '../../../services/native/src/signin/device.ts'
import { toB64url } from '../../../services/native/src/signin/webauthn.ts'
import { CERT, iphone, phone as android } from '../../../services/native/test/phone.mjs'
import { corePage } from '../../../services/native/scripts/walk-page.mjs'
import { makeScratch, startWorkday } from '../../../services/native/scripts/workday.mjs'

const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const dir = process.argv[2]
const cli = flag('--cli') && resolve(flag('--cli'))
const workdayRunner = flag('--workday-runner') && resolve(flag('--workday-runner'))
if (!dir || !cli || !workdayRunner) { console.error('usage: remote-walk.mjs <export dir> --cli farcooler --workday-runner BINARY [--platform ios|android] [--out FILE] [--chrome PATH]'); process.exit(2) }
const platform = flag('--platform', 'ios')
const out = flag('--out')

const scratch = makeScratch('fc-rm-')
const stopping = []
const failures = []
const check = (what, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`)
  if (!ok) failures.push(what)
}
const sleep = ms => new Promise(done => setTimeout(done, ms))
async function until(what, test, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const got = test()
    if (got) return got
    if (Date.now() > end) throw new Error(`${what}: not in ${ms} ms`)
    await sleep(50)
  }
}
const randomBytes = n => crypto.getRandomValues(new Uint8Array(n))
const ME = execFileSync('/usr/bin/id', ['-un'], { encoding: 'utf8' }).trim()
const ACCOUNT = 'acct-test'
const LABEL = 'studio'

/// A real sshd over the core's own authorized_keys, running the command the runner's fence wrote.
async function startSshd(core, env) {
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'host', '-f', join(core, 'host')])
  const port = await new Promise(done => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)) })
  })
  const pidFile = join(core, 'sshd.pid')
  writeFileSync(join(core, 'sshd_config'), [
    `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${join(core, 'host')}`, `AuthorizedKeysFile ${join(core, '.ssh', 'authorized_keys')}`, `PidFile ${pidFile}`,
    'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', `SetEnv HOME=${core} FARCOOLER_HOME=${env.FARCOOLER_HOME}`, 'LogLevel DEBUG1', '',
  ].join('\n'))
  const started = spawnSync('/usr/sbin/sshd', ['-f', join(core, 'sshd_config'), '-E', join(core, 'sshd.log')])
  if (started.status !== 0) throw new Error(`sshd did not start: ${started.stderr}`)
  const pid = await until('sshd', () => existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8').trim()), 10_000)
  // By pid: this computer may run other sshds.
  stopping.push(async () => { process.kill(pid) })
  return { port, hostKey: execFileSync('/usr/bin/ssh-keygen', ['-lf', join(core, 'host.pub')], { encoding: 'utf8' }).split(' ')[1] }
}

let cleaned = null
const cleanUp = () => (cleaned ??= (async () => {
  for (const stop of stopping.reverse()) await stop().catch(() => {})
  rmSync(scratch, { recursive: true, force: true })
})())
// A crash or a `timeout` leaves no Chrome, sshd or core behind.
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void cleanUp().then(() => process.exit(1)))
for (const event of ['uncaughtException', 'unhandledRejection']) process.once(event, e => { console.error(e); void cleanUp().then(() => process.exit(1)) })


/// Each way, on the slowed network. Set before each launch.
let oneWayMs = 0
/// A port in front of `port` that holds every chunk for `oneWayMs`, in order.
async function delayed(port) {
  const sockets = new Set()
  const hold = (from, to) => {
    let last = Promise.resolve()
    from.on('data', chunk => {
      const due = performance.now() + oneWayMs
      last = last.then(() => sleep(Math.max(0, due - performance.now()))).then(() => { to.write(chunk) })
    })
    from.on('close', () => to.destroy())
    from.on('error', () => to.destroy())
  }
  const server = createServer(socket => {
    const ahead = connect(port, '127.0.0.1')
    sockets.add(socket).add(ahead)
    hold(socket, ahead)
    hold(ahead, socket)
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  stopping.push(async () => { for (const socket of sockets) socket.destroy(); server.close() })
  return server.address().port
}
try {
  // ---- The runner, and what the owner's browser did there before: the passkey's line, and a signed statement of the pin.
  const { core, env, workspace, farcooler } = await startWorkday({ cli, workdayRunner, scratch, stopping, web: false })
  const { port, hostKey } = await startSshd(core, env)
  const keysFile = join(core, '.ssh', 'authorized_keys')
  const sessionLines = () => readFileSync(keysFile, 'utf8').split('\n').filter(line => line.includes('--session-key'))

  const device = platform === 'android' ? android() : iphone()
  const origins = platform === 'android' ? passkeyOrigins(CANARY.appHost, { hosts: { [CANARY.appHost]: [{ package: 'dev.farcooler.spike', sha256_cert_fingerprints: [CERT] }] } }) : undefined
  const touches = []
  const get = device.passkeyGet
  device.passkeyGet = json => { touches.push(JSON.parse(json).userVerification); return get(json) }
  let signs = 0
  const signBytes = device.signBytes
  device.signBytes = (alias, data) => { signs++; return signBytes(alias, data) }

  const passkey = await makePasskey(device, { rpId: CANARY.appHost, userId: await userHandle(ACCOUNT), name: 'owner', challenge: randomBytes(32) })
  const web = await import('../../../services/native/.fc-web/farcooler_web.js')
  await web.default({ module_or_path: Buffer.from((await import('../../../services/native/.fc-web/bytes.js')).default, 'base64') })
  const offer = web.makeOffer('Walk browser', ACCOUNT, passkey.line, web.newReplySecret())
  const enrolled = spawnSync(cli, ['enroll-browser', '--account', ACCOUNT, '--label', LABEL, '--user', ME, '--host-key', readFileSync(join(core, 'host.pub'), 'utf8').trim()], { input: `${offer}\nyes\n`, encoding: 'utf8', env, timeout: 30_000 })
  if (enrolled.status !== 0) throw new Error(`enroll-browser: ${enrolled.stderr}`)
  const command = /command="~\/\.local\/bin\/([\w-]+)/.exec(readFileSync(keysFile, 'utf8'))?.[1]
  mkdirSync(join(core, '.local', 'bin'), { recursive: true })
  symlinkSync(join(dirname(cli), 'farcoolerd'), join(core, '.local', 'bin', command))
  const statement = async (host_key, at) => {
    const id = passkey.id
    const prepared = await preparePins({ account: ACCOUNT, passkey: { id, spki: passkey.spki }, runners: [{ id: 'r1', label: LABEL, user: ME, host_key, token: '', why: '' }], pinnedAt: { [`r1 ${host_key}`]: at } }, CANARY.appHost, at)
    const signed = await passkeyAssert({ ...device, passkeyGet: get }, CANARY.appHost, id)(prepared.challenge)
    return { id: `s${at}`, credential: toB64url(id), statement: prepared.text, authenticatorData: toB64url(signed.authenticatorData), clientDataJSON: toB64url(signed.clientDataJSON), signature: toB64url(signed.signature) }
  }
  const pins = [await statement(hostKey, 1000)]

  // ---- The relay: its sign-in and pins here, its signaling and directory rtc-stub.mjs's.
  const rtc = await startRtc()
  stopping.push(() => rtc.close())
  const slow = await delayed(port)
  const reach = await rtc.runner(LABEL, slow)
  rtc.trust(passkey.line)
  const TOKENS = ['access-one-SECRET', 'access-two-SECRET']
  const REFRESH = ['refresh-one-SECRET', 'refresh-two-SECRET']
  let good = 0
  let expireOnce = true
  const asked = []
  const answer = (status, body) => ({ status, json: async () => body })
  const relayFetch = async (url, init) => {
    await sleep(2 * oneWayMs)
    const route = url.replace(`${CANARY.relay}/v1/`, '')
    asked.push(route)
    const body = init.body ? JSON.parse(init.body) : undefined
    const session = n => answer(200, { accessToken: TOKENS[n], refreshToken: REFRESH[n], userId: ACCOUNT, email: 'owner@example.com' })
    if (route === 'auth/token') return body.code === 'the-code' && body.verifier ? session(0) : answer(401, {})
    if (route === 'auth/refresh') return body.refreshToken === REFRESH[good] ? session(++good) : answer(401, {})
    if (route === 'auth/logout') return answer(200, { ok: true })
    if (init.headers.authorization !== `Bearer ${TOKENS[good]}`) return answer(401, {})
    // The first token ends on the way: the app gets another and goes on.
    if (route === 'directory/me' && expireOnce) { expireOnce = false; return answer(401, {}) }
    if (route === 'web/pins') return answer(200, { pins })
    const response = await rtc.fetch(new Request(`http://relay/api/relay/${route}`, { method: 'POST', body: init.body, headers: { 'content-type': 'application/json' } }), async () => new Response('{}', { status: 404 }))
    return answer(response.status, await response.json().catch(() => null))
  }

  // ---- The app's native half.
  const store = new Map()
  const kept = { get: key => store.get(key) || null, set: (key, value) => void store.set(key, value), remove: key => void store.delete(key) }
  let opened = null
  const relay = new Relay({
    kept, channel: CANARY, fetch: relayFetch, random: randomBytes,
    browse: async (url, redirect) => { opened = url; return `${redirect}?code=the-code&state=${new URL(url).searchParams.get('state')}` },
  })
  await relay.signIn()
  check('signed in to the account through the sheet, with PKCE', relay.account?.id === ACCOUNT && new URL(opened).searchParams.get('code_challenge_method') === 'S256')
  const phone = new Phone({ kept, device, call: relay.call, random: randomBytes, now: () => Date.now(), rpId: CANARY.appHost, origins }, relay.account)
  await phone.usePasskey()
  check('one touch of the passkey gave the runner and its pin', touches.length === 1 && phone.runners.length === 1 && phone.runners[0].host_key === hostKey, JSON.stringify(phone.runners))

  const names = ['answer', 'ready', 'failed', 'wireOpen', 'wireSend', 'wireClose', 'event', 'page', 'relay', 'passkeySign', 'sessionSign']
  const view = await corePage(dir, { names, chrome: flag('--chrome', process.env.CHROME ?? 'google-chrome'), scratch, stopping })
  const memory = { get: key => store.get(key) ?? null, set: (key, value) => void store.set(key, value), remove: key => void store.delete(key) }
  let bridge, host
  view.on(async (action, args) => {
    if (action === 'answer') return bridge.answer(args[0])
    if (action === 'ready') return bridge.ready(args[0])
    if (action === 'failed') return bridge.fail(args[0])
    if (action === 'event') { for (const listener of host.events) listener(args[0], args[1]); return }
    if (action === 'page') return
    return action === 'relay' ? await host.remote?.relay(args[0], JSON.parse(args[1])) ?? { status: 403, body: null }
      : action === 'passkeySign' ? await host.remote?.passkeySign(args[0], args[1]) ?? { error: 'refused' }
      : action === 'sessionSign' ? await host.remote?.sessionSign(args[0], args[1]) ?? { error: 'refused' } : null
  })
  /// One launch: the ms to the core's first words, and to Needs you live.
  let last = null
  const launch = async ask => {
    bridge = makeBridge((id, call, arg) => void view.inject(`window._domRefProxy.ask(${[id, call, arg].map(a => JSON.stringify(a)).join(',')})`))
    host = { at: null, remote: null, wires: { closeAll() {} }, events: new Set(), pages: new Set() }
    const began = performance.now()
    await view.send('Page.navigate', { url: view.url })
    await bridge.words()
    const core = performance.now() - began
    const source = remoteSource('r1', ask, {
      core: bridge, host, phone, device, call: relay.call, rpId: CANARY.appHost, label: 'Walk phone', memory,
      after: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
    })
    const glacier = nativeGlacier(source.transport)
    const lists = last && readKept(last)
    if (lists) restore(glacier.store, lists)
    const rows = glacier.store.read().server.need.byId.size ? performance.now() - began : null
    glacier.sync.want({ kind: 'needs' })
    await until('Needs you', () => glacier.store.read().topics.needs?.status === 'live', 90_000)
    const list = performance.now() - began
    if (ask) await until('the session key', () => phone.session('r1'), 30_000)
    last = writeKept({ v: 1, workspace: source.workspace, workspaces: source.workspaces, topics: { needs: { at: Date.now(), changes: glacier.store.held('needs') } } })
    source.dispose()
    glacier.dispose()
    return { core: Math.round(core), rows: rows === null ? null : Math.round(rows), list: Math.round(list) }
  }
  // The first connection, with the passkey, which enrolls the session key.
  await launch(true)
  for (const rtt of [0, 150, 400]) {
    oneWayMs = rtt / 2
    const runs = []
    for (let i = 0; i < 5; i++) runs.push(await launch(false))
    const median = key => runs.map(run => run[key]).sort((a, b) => a - b)[2]
    console.log(JSON.stringify({ rttMs: rtt, coreMs: median('core'), rowsMs: median('rows'), listMs: median('list'), all: runs.map(run => run.list) }))
  }
} finally {
  await cleanUp()
}
process.exit(0)
