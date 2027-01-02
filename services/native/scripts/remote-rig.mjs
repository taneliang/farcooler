// A runner somewhere else and the app's native half that reaches it, for the walks that need both: remote-walk.mjs
// (ov-2022), which says what each part is, and reopen-walk.mjs (ov-2365).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'

import { passkeyOrigins } from '@farcooler/web-client/passkey-origins'
import { preparePins } from '@farcooler/web-client/pins'
import { userHandle } from '@farcooler/web-client/user-handle'
import { startRtc } from '../../web/test/browser/rtc-stub.mjs'
import { CANARY } from '../src/account/channel.ts'
import { Phone } from '../src/account/phone.ts'
import { Relay } from '../src/account/relay.ts'
import { makeBridge } from '../src/core/bridge.ts'
import { remoteSource } from '../src/runner/remote.ts'
import { makePasskey, passkeyAssert } from '../src/signin/device.ts'
import { toB64url } from '../src/signin/webauthn.ts'
import { CERT, iphone, phone as android } from '../test/phone.mjs'
import { corePage } from './walk-page.mjs'
import { startWorkday } from './workday.mjs'

export const sleep = ms => new Promise(done => setTimeout(done, ms))
export async function until(what, test, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const got = test()
    if (got) return got
    if (Date.now() > end) throw new Error(`${what}: not in ${ms} ms`)
    await sleep(50)
  }
}
export const randomBytes = n => crypto.getRandomValues(new Uint8Array(n))
export const ME = execFileSync('/usr/bin/id', ['-un'], { encoding: 'utf8' }).trim()
export const ACCOUNT = 'acct-test'
export const LABEL = 'studio'
/// sshd's key, by a name the core finds it under.
export const HOST_KEY = 'ssh_host_ed25519_key'

/// A real sshd over the core's own authorized_keys, running the command the runner's fence wrote.
async function startSshd(core, env, stopping, alive) {
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'host', '-f', join(core, HOST_KEY)])
  const port = await new Promise(done => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)) })
  })
  const pidFile = join(core, 'sshd.pid')
  writeFileSync(join(core, 'sshd_config'), [
    `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${join(core, HOST_KEY)}`, `AuthorizedKeysFile ${join(core, '.ssh', 'authorized_keys')}`, `PidFile ${pidFile}`,
    'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', `SetEnv HOME=${core} FARCOOLER_HOME=${env.FARCOOLER_HOME}`, 'LogLevel DEBUG1',
    // As the owner's computer has it: sshd ends a client that answers nothing for so many seconds, so many times.
    ...(alive ? [`ClientAliveInterval ${alive.split('x')[0]}`, `ClientAliveCountMax ${alive.split('x')[1]}`] : []), '',
  ].join('\n'))
  const started = spawnSync('/usr/sbin/sshd', ['-f', join(core, 'sshd_config'), '-E', join(core, 'sshd.log')])
  if (started.status !== 0) throw new Error(`sshd did not start: ${started.stderr}`)
  const pid = await until('sshd', () => existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8').trim()), 10_000)
  // By pid: this computer may run other sshds.
  stopping.push(async () => { process.kill(pid) })
  return { port, hostKey: execFileSync('/usr/bin/ssh-keygen', ['-lf', join(core, `${HOST_KEY}.pub`)], { encoding: 'utf8' }).split(' ')[1] }
}

/// The runner, its relay, the phone and the page. `check` hears what the setup itself proves; what stops it all is pushed
/// onto `stopping`. `rtcWith` is the stub relay's options, `latency` what each call to the relay waits (ms, or a function of it), and
/// `presence` the app's coming and going; `before` has the page before it loads; `door` starts the
/// runner's own end of a session (crates/rtc's `door`) in place of the stub's.
export async function startRemote({ dir, cli, workdayRunner, platform, chrome, scratch, stopping, check, rtcWith = {}, latency = 0, presence, before, door, alive }) {
  // ---- The runner, and what the owner's browser did there before: the passkey's line, and a signed statement of the pin.
  const { core, env, workspace, farcooler } = await startWorkday({ cli, workdayRunner, scratch, stopping, web: false, hostKeys: join(scratch, 'core') })
  const { port, hostKey } = await startSshd(core, env, stopping, alive)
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
  const web = await import('../.fc-web/farcooler_web.js')
  await web.default({ module_or_path: Buffer.from((await import('../.fc-web/bytes.js')).default, 'base64') })
  const offer = web.makeOffer('Walk browser', ACCOUNT, passkey.line, web.newReplySecret())
  const enrolled = spawnSync(cli, ['enroll-browser', '--account', ACCOUNT, '--label', LABEL, '--user', ME, '--host-key', readFileSync(join(core, `${HOST_KEY}.pub`), 'utf8').trim()], { input: `${offer}\nyes\n`, encoding: 'utf8', env, timeout: 30_000 })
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
  const rtc = await startRtc(rtcWith)
  stopping.push(() => rtc.close())
  const reach = await rtc.runner(LABEL, port, { standIn: !door })
  await door?.(rtc.url, port, reach)
  rtc.trust(passkey.line)
  const TOKENS = ['access-one-SECRET', 'access-two-SECRET']
  const REFRESH = ['refresh-one-SECRET', 'refresh-two-SECRET']
  let good = 0
  let expireOnce = true
  const asked = []
  const answer = (status, body) => ({ status, json: async () => body })
  const relayFetch = async (url, init) => {
    const route = url.replace(`${CANARY.relay}/v1/`, '')
    asked.push(route)
    if (latency) await sleep(typeof latency === 'function' ? latency() : latency)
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

  const names = ['answer', 'ready', 'failed', 'wireOpen', 'wireSend', 'wireClose', 'event', 'page', 'relay', 'passkeySign', 'sessionSign', 'removalSign']
  const view = await corePage(dir, { names, chrome, scratch, stopping })
  /// Everything this side ever tells the page.
  const told = []
  const bridge = makeBridge((id, call, arg) => {
    told.push(arg)
    void view.inject(`window._domRefProxy.ask(${[id, call, arg].map(a => JSON.stringify(a)).join(',')})`)
  })
  const host = { at: null, remote: null, wires: { closeAll() {} }, events: new Set(), pages: new Set() }
  const signaled = new Set()
  view.on(async (action, args) => {
    if (action === 'answer') return bridge.answer(args[0])
    if (action === 'ready') return bridge.ready(args[0])
    if (action === 'failed') return bridge.fail(args[0])
    if (action === 'event') { for (const listener of host.events) listener(args[0], args[1]); return }
    if (action === 'page') { for (const listener of host.pages) listener(args[0], args[1]); return }
    // With no runner in use, refused, as CoreProvider.tsx does.
    const said = action === 'relay' ? (signaled.add(args[0]), await host.remote?.relay(args[0], JSON.parse(args[1])) ?? { status: 403, body: null })
      : action === 'passkeySign' ? await host.remote?.passkeySign(args[0], args[1]) ?? { error: 'refused' }
      : action === 'sessionSign' ? await host.remote?.sessionSign(args[0], args[1]) ?? { error: 'refused' }
      : action === 'removalSign' ? await host.remote?.removalSign(args[0], args[1]) ?? { error: 'refused' } : null
    told.push(JSON.stringify(said))
    return said
  })
  await before?.(view)
  await view.send('Page.navigate', { url: view.url })
  const notes = []
  const memory = { get: key => store.get(key) ?? null, set: (key, value) => void store.set(key, value), remove: key => void store.delete(key) }
  const start = ask => remoteSource('r1', ask, {
    core: bridge, host, phone, device, call: relay.call, rpId: CANARY.appHost, label: 'Walk phone', memory,
    presence, after: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
    log: (what, detail) => notes.push({ what, ...detail }),
  })
  return { core, env, workspace, farcooler, keysFile, sessionLines, device, touches, get, passkey, web, statement, pins, rtc, reach, asked, store, relay, phone, view, told, bridge, host, signaled, notes, start, hostKey, signs: () => signs }
}
