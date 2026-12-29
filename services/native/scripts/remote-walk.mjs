#!/usr/bin/env node
// The native screens on a runner somewhere else (ov-2022), with no phone: the
// hidden DOM component's real page (`expo export`'s www.bundle) in headless
// Chrome, and the app's own native half in Node, as runner-walk.mjs has them.
// Between them and the runner is what a browser's walk has (services/web
// test/browser/rtc-stub.mjs, ov-1536): a stub relay that signals as the real
// one does, a WebRTC data channel, and a real sshd, which alone decides the
// logins. Behind sshd is the disposable workday core, whose own CLI enrolled
// the passkey, and which enrolls the session keys itself.
//
// The phone's module is the tests' stand-in (test/phone.mjs): an iPhone's by
// default, or `--platform android`, which needs a wasm and a runner built with
// its made-up certificate in proto/android-apps.json (reports/ov-2022).
//
//   (cd ../web && npm ci)
//   node --import ./test/ts-resolve.mjs --experimental-transform-types scripts/remote-walk.mjs <export dir> \
//     --cli farcooler --workday-runner web_workday_runner [--platform ios|android] [--out FILE] [--chrome PATH]
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'

import { passkeyOrigins } from '@farcooler/web-client/passkey-origins'
import { preparePins } from '@farcooler/web-client/pins'
import { userHandle } from '@farcooler/web-client/user-handle'
import { startRtc } from '../../web/test/browser/rtc-stub.mjs'
import { CANARY } from '../src/account/channel.ts'
import { Phone } from '../src/account/phone.ts'
import { Relay } from '../src/account/relay.ts'
import { makeBridge } from '../src/core/bridge.ts'
import { nativeGlacier } from '../src/glacier.ts'
import { bridgedPages, CHANGES_CALLS, pagePort, TERMINAL_CALLS } from '../src/runner/pages.ts'
import { remoteSource } from '../src/runner/remote.ts'
import { makePasskey, passkeyAssert, sessionKey } from '../src/signin/device.ts'
import { fingerprintOf } from '../src/signin/fingerprint.ts'
import { toB64url } from '../src/signin/webauthn.ts'
import { CERT, iphone, phone as android } from '../test/phone.mjs'
import { boardDrawer } from './draw-board.mjs'
import { corePage } from './walk-page.mjs'
import { makeScratch, startWorkday } from './workday.mjs'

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
/// sshd's key, by a name the core finds it under.
const HOST_KEY = 'ssh_host_ed25519_key'

/// A real sshd over the core's own authorized_keys, running the command the runner's fence wrote.
async function startSshd(core, env) {
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'host', '-f', join(core, HOST_KEY)])
  const port = await new Promise(done => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)) })
  })
  const pidFile = join(core, 'sshd.pid')
  writeFileSync(join(core, 'sshd_config'), [
    `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${join(core, HOST_KEY)}`, `AuthorizedKeysFile ${join(core, '.ssh', 'authorized_keys')}`, `PidFile ${pidFile}`,
    'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', `SetEnv HOME=${core} FARCOOLER_HOME=${env.FARCOOLER_HOME}`, 'LogLevel DEBUG1', '',
  ].join('\n'))
  const started = spawnSync('/usr/sbin/sshd', ['-f', join(core, 'sshd_config'), '-E', join(core, 'sshd.log')])
  if (started.status !== 0) throw new Error(`sshd did not start: ${started.stderr}`)
  const pid = await until('sshd', () => existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8').trim()), 10_000)
  // By pid: this computer may run other sshds.
  stopping.push(async () => { process.kill(pid) })
  return { port, hostKey: execFileSync('/usr/bin/ssh-keygen', ['-lf', join(core, `${HOST_KEY}.pub`)], { encoding: 'utf8' }).split(' ')[1] }
}

let cleaned = null
const cleanUp = () => (cleaned ??= (async () => {
  for (const stop of stopping.reverse()) await stop().catch(() => {})
  rmSync(scratch, { recursive: true, force: true })
})())
// A crash or a `timeout` leaves no Chrome, sshd or core behind.
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void cleanUp().then(() => process.exit(1)))
for (const event of ['uncaughtException', 'unhandledRejection']) process.once(event, e => { console.error(e); void cleanUp().then(() => process.exit(1)) })

const report = { platform, where: 'headless Chrome for the WebView, Node for Hermes, a stand-in phone module, a stub relay, WebRTC, a real sshd and a real workday core' }
try {
  // ---- The runner, and what the owner's browser did there before: the passkey's line, and a signed statement of the pin.
  const { core, env, workspace, farcooler } = await startWorkday({ cli, workdayRunner, scratch, stopping, web: false, hostKeys: join(scratch, 'core') })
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
  const rtc = await startRtc()
  stopping.push(() => rtc.close())
  const reach = await rtc.runner(LABEL, port)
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
  const view = await corePage(dir, { names, chrome: flag('--chrome', process.env.CHROME ?? 'google-chrome'), scratch, stopping })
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
  await view.send('Page.navigate', { url: view.url })
  const notes = []
  const memory = { get: key => store.get(key) ?? null, set: (key, value) => void store.set(key, value), remove: key => void store.delete(key) }
  const start = ask => remoteSource('r1', ask, {
    core: bridge, host, phone, device, call: relay.call, rpId: CANARY.appHost, label: 'Walk phone', memory,
    after: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
    log: (what, detail) => notes.push({ what, ...detail }),
  })
  let source = start(true)
  const glacier = nativeGlacier(source.transport)
  stopping.push(async () => { source.dispose(); glacier.dispose() })
  glacier.sync.want({ kind: 'needs' })
  const state = () => glacier.store.read()
  const settled = (what, which) => until(what, () => source.status.state === which, 45_000).catch(e => { throw new Error(`${e.message}; ${JSON.stringify({ status: source.status, notes, errors: view.errors })}`) })

  // ---- 1. Connected with one touch; a native screen has the runner's own data.
  const began = performance.now()
  await settled('the first connection', 'live')
  report.firstConnectMs = Math.round(performance.now() - began)
  check('the app dialed the runner over WebRTC and signed in with the passkey', touches.length === 2, `${report.firstConnectMs} ms, one touch, ${rtc.seen.offers} offer`)
  check('the person was verified', touches.every(uv => uv === 'required'))
  const ws = source.workspace
  check('the runner named its workspace', ws === workspace.id, ws)
  glacier.sync.want({ kind: 'board', workspace: ws })
  await until('Needs you live', () => state().topics.needs?.status === 'live')
  await until('the Board live', () => state().topics[`board:${ws}`]?.status === 'live')
  report.needs = [...state().server.need.byId.values()].map(need => need.title)
  report.tickets = [...state().server.ticket.byId.values()].map(ticket => ticket.title)
  check('native Needs you holds the runner\'s own items', report.needs.length > 0, JSON.stringify(report.needs))
  check('the native Board holds the runner\'s own tickets', report.tickets.length > 0, `${report.tickets.length} tickets`)
  const draw = await boardDrawer(scratch)
  const boardWords = JSON.parse(await bridge.boardWords())
  /// The runner's tickets that the Board screen draws, with the workspace App.tsx hands it.
  const drawn = () => { const text = draw(glacier, { workspace: source.workspace ?? 'none', words: boardWords }).split('\n'); return report.tickets.filter(title => text.includes(title)) }
  // The screen's first tab, down to the twenty lines a phone draws at once: the rest is under Backlog and Done, or a scroll away.
  report.drawn = drawn()
  check('the Board screen draws the runner\'s own tickets', report.drawn.length > 0, JSON.stringify(report.drawn))
  const key = JSON.parse(farcooler('--json', 'task', 'create', '--title', 'Reached from the phone?', '--workspace', workspace.id)).key
  farcooler('task', 'ask', key, '--body', 'Reached from the phone?', '--option', 'Yes', '--option', 'No')
  check('a question asked at the runner arrives while the screen is open', !!await until('the question', () => [...state().server.need.byId.values()].some(need => need.title.includes('Reached from the phone')), 20_000).catch(() => false))

  // A ticket's page (ov-2072): its record, and what its embedded pages ask, over the same session.
  const id = [...state().server.need.byId.values()].find(need => need.title.includes('Reached from the phone'))?.task
  glacier.sync.want({ kind: 'ticket', id })
  glacier.sync.want({ kind: 'agents', workspace: ws })
  const ticketPage = () => state().server.page.byId.get(id)
  check('a ticket\'s page has the runner\'s own record', (await until('the page', ticketPage))?.key === key && ticketPage().title === 'Reached from the phone?', JSON.stringify(ticketPage()))
  const agent = await until('an agent with a terminal', () => [...state().server.agent.byId.values()].find(each => each.terminal))
  const pages = bridgedPages({ call: bridge.call, events: host.pages, link: () => source.link, onLink: source.onStatus, closed: 'Gone.' })
  /// Opens the terminal's page anew: whether it lists its terminal, and hears it.
  const terminalHeard = async page => {
    const port = pagePort(pages, page, TERMINAL_CALLS, { terminal: agent.terminal })
    const heard = []
    const deaf = port.listen(each => heard.push(each))
    const listed = await port.ask('pageTerminals', '{}')
    const attached = await port.ask('pageAttach', JSON.stringify({ stream: '1' }))
    const bytes = await until('the terminal\'s output', () => heard.some(each => each.kind === 'output' && each.data), 15_000).catch(() => false)
    deaf()
    port.leave()
    return { ok: 'out' in listed && JSON.parse(listed.out)[0]?.id === agent.terminal && 'out' in attached && bytes, listed, attached, heard: heard.length }
  }
  const first = await terminalHeard('1')
  check('its terminal\'s page draws the runner\'s terminal', first.ok, first.ok ? `${first.heard} heard` : JSON.stringify(first))
  // The ticket ready for review, which has a worktree.
  const ready = [...state().server.need.byId.values()].find(need => need.title.startsWith('Ready for review'))?.task
  const review = await pagePort(pages, '2', CHANGES_CALLS, { workspace: ws, ticket: ready }).ask('pageReview', JSON.stringify({ request: JSON.stringify({ view: 'changes', marks: {} }) }))
  const read = 'out' in review ? JSON.parse(review.out) : null
  check('a reviewed ticket\'s Changes page reads the runner\'s changes', read?.files?.length > 0, JSON.stringify(read ?? review).slice(0, 300))

  // ---- 2. The runner enrolled the session key on that same touch.
  const session = await until('the session key', () => phone.session('r1'), 15_000).catch(() => null)
  check('that touch also enrolled the phone\'s session key', !!session && touches.length === 2 && sessionLines().length === 1 && sessionLines()[0].includes(session.line.split(' ')[1]), JSON.stringify(notes.filter(n => n.what === 'runner: session key')))
  if (platform === 'ios') {
    // What the runner seals this phone's notices to (ov-2075): the point of the key the phone made, by that session key.
    const noticeKeys = join(env.FARCOOLER_HOME, 'notice-keys.json')
    const sealsTo = session && existsSync(noticeKeys) ? JSON.parse(readFileSync(noticeKeys, 'utf8')).keys : null
    const made = session && device.notices.get(session.fingerprint)
    check('and the notice key the phone made for it', !!sealsTo && !!made && sealsTo[session.fingerprint] === device.pointOf(session.fingerprint), JSON.stringify(sealsTo))
  }
  if (session) report.sessionDays = Math.round((session.expiresAt - Date.now()) / 86_400_000 * 10) / 10

  // ---- 3. A dropped connection comes back by itself on that key, with no prompt.
  const drop = async which => {
    for (const socket of reach.sockets) socket.destroy()
    await until('the loss', () => source.status.state !== 'live', 20_000)
    if (which === 'live') check('the Board screen keeps the runner\'s tickets while it is lost', source.status.state !== 'live' && drawn().length >= report.drawn.length, `${source.status.state}, ${drawn().length} tickets`)
    const from = performance.now()
    await settled(`after a drop: ${which}`, which)
    return Math.round(performance.now() - from)
  }
  report.reconnectMs = await drop('live')
  check('a dropped connection came back on the session key, with no prompt', touches.length === 2 && signs >= 1, `${report.reconnectMs} ms`)
  await until('Needs you live again', () => state().topics.needs?.status === 'live')
  const again = await terminalHeard('3')
  check('a ticket\'s terminal page is heard again on the new session', again.ok, again.ok ? `${again.heard} heard` : JSON.stringify(again))

  // ---- 3b. The key renewed before its end (ov-2115): one press and one touch, a new connection in place of the one there is, and seven days more.
  const held = phone.session('r1')
  const lost = []
  const deaf = source.onStatus(() => { if (source.status.state !== 'live') lost.push(source.status) })
  const [touched, was] = [touches.length, source.link]
  await source.renew()
  const renewed = phone.session('r1')
  check('one press and one touch renewed the key', touches.length === touched + 1 && touches.at(-1) === 'required' && renewed.line !== held.line && renewed.expiresAt > held.expiresAt)
  check('the runner has the new key in the old one\'s place, for seven days by its own clock', sessionLines().length === 1 && sessionLines()[0].includes(renewed.line.split(' ')[1]) && Math.abs(renewed.expiresAt - Date.now() - 7 * 86_400_000) < 60_000, sessionLines()[0])
  if (platform === 'ios') check('and seals notices to the new notice key', JSON.parse(readFileSync(join(env.FARCOOLER_HOME, 'notice-keys.json'), 'utf8')).keys[renewed.fingerprint] === device.pointOf(renewed.fingerprint))
  // The runner closes the old key's connections: long enough for that to have reached this side.
  await sleep(1500)
  check('the screens moved to the new connection with none lost', source.status.state === 'live' && source.link !== was && !lost.length, JSON.stringify(lost))
  deaf()
  await until('Needs you live on it', () => state().topics.needs?.status === 'live')
  // Back on the new key alone. The app has no way to enroll a key from here; the runner's own refusal is crates/daemon session_keys_tests.rs's.
  await drop('live')
  check('the next connection is the new key\'s, with no prompt', touches.length === touched + 1)
  const self = await bridge.call('linkEnroll', JSON.stringify({ link: source.link, line: renewed.line, label: 'x', replaces: '', keyA: phone.passkey.line, hostKey, notifyKey: '' })).then(() => 'enrolled', e => e.message)
  check('a connection the key signed in enrolls nothing', self !== 'enrolled' && JSON.stringify(phone.session('r1')) === JSON.stringify(renewed), self)

  // ---- 4. A revoked key: the phone deletes it and waits; one press and one touch bring it back.
  writeFileSync(keysFile, readFileSync(keysFile, 'utf8').split('\n').filter(line => !line.includes('--session-key')).join('\n'))
  await drop('stopped')
  check('the runner refused the revoked key, and nothing prompted by itself', source.status.why === 'passkey_needed' && touches.length === touched + 1, source.status.why)
  check('the phone deleted that key', phone.session('r1') === null && !device.keys.size)
  source.again()
  await settled('the next sign-in', 'live')
  const next = await until('the next session key', () => phone.session('r1'), 15_000).catch(() => null)
  check('one press and one touch signed in and enrolled the next key', touches.length === touched + 2 && !!next && next.line !== renewed.line)

  // ---- 5. An ended key costs the same.
  const live = JSON.parse(store.get('fc.sessions'))
  live.keys.r1.expiresAt = Date.now() - 1
  store.set('fc.sessions', JSON.stringify(live))
  await drop('stopped')
  source.again()
  await settled('the sign-in after that', 'live')
  check('an ended key cost one verified touch', touches.length === touched + 3 && touches.every(uv => uv === 'required'))
  await until('its session key', () => phone.session('r1'), 15_000)

  // ---- 5b. The devices (ov-2206): another browser's passkey and a key of its own, both ended from the phone.
  const lostDevice = iphone()
  const lostPasskey = await makePasskey(lostDevice, { rpId: CANARY.appHost, userId: await userHandle(ACCOUNT), name: 'owner', challenge: randomBytes(32) })
  const added = spawnSync(cli, ['enroll-browser', '--account', ACCOUNT, '--label', LABEL, '--user', ME, '--host-key', readFileSync(join(core, `${HOST_KEY}.pub`), 'utf8').trim()], { input: `${web.makeOffer('Lost browser', ACCOUNT, lostPasskey.line, web.newReplySecret())}\nyes\n`, encoding: 'utf8', env, timeout: 30_000 })
  if (added.status !== 0) throw new Error(`enroll-browser: ${added.stderr}`)
  // Its session key, as this phone's own line with another key in it.
  const mineKey = phone.session('r1').line.split(' ')[1], mineLine = sessionLines().find(line => line.includes(mineKey))
  const lostLine = sessionKey(lostDevice, 'lost').line, lostKey = lostLine.split(' ')[1]
  const short = line => fingerprintOf(line).slice('SHA256:'.length)
  // Alone beside it: the ended key's line above is still there, as nothing took it off.
  writeFileSync(keysFile, readFileSync(keysFile, 'utf8').split('\n').filter(line => !line.includes('--session-key') || line === mineLine)
    .flatMap(line => line === mineLine ? [line, line.replace(mineKey, lostKey).replaceAll(short(phone.session('r1').line), short(lostLine))] : [line]).join('\n'))
  const listed = await source.devices.list()
  report.devices = listed.map(({ kind, name, mine, lastUsedAt }) => ({ kind, name, mine, used: lastUsedAt > 0 }))
  const lostRow = listed.find(row => row.name.startsWith('Lost browser')), lostKeyRow = listed.find(row => row.keys.length && !row.mine)
  check('the devices are the runner\'s, with this phone\'s own key and passkey marked, and when that signed in', listed.length === 4 && listed.filter(row => row.mine).length === 2 && listed.find(row => row.mine && !row.keys.length)?.lastUsedAt > 0 && lostRow?.kind === 'passkey', JSON.stringify(report.devices))
  const inFile = blob => readFileSync(keysFile, 'utf8').includes(blob)
  const beforeEnd = touches.length
  await source.devices.end(lostKeyRow)
  check('a key was revoked with no prompt, and this phone\'s stands', touches.length === beforeEnd && !inFile(lostKey) && inFile(mineKey))
  const declines = device.passkeyGet
  device.passkeyGet = async () => { throw new Error(platform === 'ios' ? 'ASAuthorizationError 1001: ' : 'GetCredentialCancellationException: ') }
  const declined = await source.devices.end(lostRow).then(() => 'removed', e => e.message)
  device.passkeyGet = declines
  check('a closed prompt removed nothing', declined === 'declined' && (await source.devices.list()).some(row => row.id === lostRow.id), declined)
  await source.devices.end(lostRow)
  const left = await source.devices.list()
  check('one verified touch removed the device, and nothing else', touches.length === beforeEnd + 1 && touches.at(-1) === 'required' && left.length === 2 && left.every(row => row.mine), JSON.stringify(left.map(row => row.name)))
  check('and the connection stands', source.status.state === 'live')

  // ---- 6. Another host key than the one pinned: nothing is signed for it.
  source.dispose()
  pins.push(await statement(`SHA256:${'A'.repeat(43)}`, 2000))
  await phone.refresh()
  const before = { touches: touches.length, signs }
  source = start(true)
  await settled('the refusal', 'stopped')
  check('a runner without the pinned host key got no signature', source.status.why === 'host_key_changed' && touches.length === before.touches && signs === before.signs, source.status.why)

  // ---- 7. Signed out: nothing is left.
  source.dispose()
  phone.forget()
  await relay.signOut()
  check('signing out deleted every notice key', !device.notices?.size)
  check('signing out deleted the key, the pins and the tokens', !device.keys.size && !relay.account && !['fc.account', 'fc.phone', 'fc.sessions'].some(name => store.get(name)))

  // ---- And all along.
  check('the page signaled, and asked for nothing else', [...signaled].every(route => route.startsWith('rtc/')) && signaled.has('rtc/open'), [...signaled].join(', '))
  check('no token was ever handed to the page', told.length > 20 && !told.some(text => /SECRET/.test(text ?? '')), `${told.length} messages`)
  check('the ended token was refreshed once', asked.filter(route => route === 'auth/refresh').length === 1)
  check('no page errors', view.errors.length === 0, view.errors.slice(0, 3).join('; '))
  report.touches = touches.length
  report.notes = notes
  console.log(JSON.stringify(report, null, 2))
  if (out) writeFileSync(out, JSON.stringify({ ...report, failures }, null, 2) + '\n')
} catch (e) {
  failures.push(String(e?.stack ?? e))
  console.error(e)
  const log = join(scratch, 'core', 'sshd.log')
  if (existsSync(log)) console.error(readFileSync(log, 'utf8').split('\n').filter(line => /key|auth|refus|error/i.test(line)).slice(-25).join('\n'))
} finally {
  await cleanUp()
}
if (failures.length) {
  console.error(`${failures.length} failed`)
  process.exit(1)
}
console.log('walked')
process.exit(0)
