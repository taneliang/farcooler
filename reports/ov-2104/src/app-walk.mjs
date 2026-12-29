#!/usr/bin/env node
// ov-2104: the owner's day in the iPhone app. ov-1923's nine flows, a second
// workspace, attaching a file, and coming back after seven days, in the app's
// own code against a real runner, at one size a run:
//
//   390      390 x 844
//   folded   iPhone Duo folded, 466 x 678 with the system's 84 pt column
//   open     iPhone Duo open, 669 x 951 with the same column
//
// The app is its own React Native tree through react-native-web (`expo export
// --platform web`, with metro.walk.js), in headless Chromium. It signs in,
// finds its runners, dials them over WebRTC and logs in to a real sshd as the
// iPhone app does. Behind sshd is the disposable workday runner. Three things
// are stand-ins, and the relay is a stub: the Keychain, the sign-in sheet, and
// the Secure Enclave with its passkey (services/native/test/phone.mjs).
//
// So not here: iOS itself, Apple's notifications, the real sign-in page, and
// what iOS does to an app in the background.
//
//   cd services/native
//   WALK_NATIVE=$PWD EXPO_OVERRIDE_METRO_CONFIG=$PWD/../../reports/ov-2104/src/metro.walk.js \
//     npx expo export --platform web --output-dir EXPORT --clear
//   env -u every FARCOOLER_* TMPDIR=<short> node --no-warnings --import ./test/ts-resolve.mjs --experimental-transform-types \
//     ../../reports/ov-2104/src/app-walk.mjs EXPORT --size 390 --out OUT --cli farcooler --workday-runner web_workday_runner
//
// Each act is a tap on what is on screen (Playwright refuses a covered or
// hidden one), typed words, or a step somewhere else: `safari` or `runner`.
// A wait that a tap starts is timed from the finger's touch, which the page itself
// notes, and nothing is done between the two: every wait a tap has is watched at
// once from then, and the one screenshot comes after them. A wait that follows no tap (a landing,
// a network that came back) is timed from what started it. Each is looked for
// about every 10 ms, and `already` marks one that was there before it began.
//
// OUT gets <size>-<flow>-<nn>-<step>.png and <size>-<part>.json. --only takes a
// pattern of flow keys, and --part names that run's file, so the slow flows
// (sleep, sleep-long, left, day, offline, renew, week) can run beside the rest.
//
// Before it: npm ci in services/web and services/native, the wasm module
// (crates/web/test-module.sh, then services/native/scripts/core-module.mjs),
// and cargo build of farcooler, farcoolerd and the example web_workday_runner,
// with FARCOOLER_CHANNEL=canary and nothing uncommitted (else they stamp local).
// It needs claude installed; its model is a stand-in, so nothing is paid for.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer as httpServer } from 'node:http'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { dirname, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(dirname(new URL(import.meta.url).pathname), '../../..')
const from = path => import(pathToFileURL(join(root, path)).href)
const flag = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined }
const dir = resolve(process.argv[2])
const cli = resolve(flag('--cli'))
const workdayRunner = resolve(flag('--workday-runner'))
const out = resolve(flag('--out'))
const size = flag('--size')
const only = new RegExp(`^(${flag('--only') ?? '.*'})$`)
const part = flag('--part') ?? 'all'
const SIZES = {
  390: { width: 390, height: 844, insets: { top: 47, bottom: 34, left: 0, right: 0 } },
  folded: { width: 466, height: 678, insets: { top: 0, bottom: 21, left: 0, right: 84 } },
  open: { width: 669, height: 951, insets: { top: 0, bottom: 21, left: 0, right: 84 } },
}
const S = SIZES[size]
if (!S) throw new Error('--size 390, folded or open')
mkdirSync(out, { recursive: true })

const { chromium } = createRequire(join(root, 'services/web/package.json'))('playwright-core')
const { preparePins } = await from('services/web/src/client/pins.ts')
const { userHandle } = await from('services/web/src/client/user-handle.ts')
const { startRtc } = await from('services/web/test/browser/rtc-stub.mjs')
const { claudeStandIn } = await from('reports/ov-1923/src/claude-stand-in.mjs')
const { CANARY } = await from('services/native/src/account/channel.ts')
const { makePasskey, passkeyAssert } = await from('services/native/src/signin/device.ts')
const { toB64url } = await from('services/native/src/signin/webauthn.ts')
const { iphone } = await from('services/native/test/phone.mjs')
const { makeScratch, startWorkday } = await from('services/native/scripts/workday.mjs')

const sleep = ms => new Promise(done => setTimeout(done, ms))
const ACCOUNT = 'acct-test'
const ME = execFileSync('/usr/bin/id', ['-un'], { encoding: 'utf8' }).trim()
const randomBytes = n => crypto.getRandomValues(new Uint8Array(n))
const scratch = makeScratch('fc-aw-')
const stopping = []
const flows = []

// ---- Two runners, each a workday core behind its own sshd.
// A terminal's live output comes from the farcoolerd beside the core's own program.
{
  const beside = join(dirname(workdayRunner), 'farcoolerd')
  if (!existsSync(beside)) symlinkSync(join(dirname(cli), 'farcoolerd'), beside)
}
// The orchestrator is the real claude against a stand-in model here (ov-2034), so nothing is paid for.
const claude = await claudeStandIn()
process.env.FARCOOLER_STAND_IN_AGENT = claude.standIn
process.env.CLAUDE_CONFIG_DIR = claude.config
async function startSshd(core, env) {
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'host', '-f', join(core, 'host')])
  const port = await new Promise(done => { const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)) }) })
  const pidFile = join(core, 'sshd.pid')
  writeFileSync(join(core, 'sshd_config'), [
    `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${join(core, 'host')}`, `AuthorizedKeysFile ${join(core, '.ssh', 'authorized_keys')}`, `PidFile ${pidFile}`,
    'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', `SetEnv HOME=${core} FARCOOLER_HOME=${env.FARCOOLER_HOME}`, '',
  ].join('\n'))
  const started = spawnSync('/usr/sbin/sshd', ['-f', join(core, 'sshd_config'), '-E', join(core, 'sshd.log')])
  if (started.status !== 0) throw new Error(`sshd did not start: ${started.stderr}`)
  // The file is there a moment before its number is, and pid 0 would be this walk's own process group.
  let pid = 0
  for (let i = 0; i < 100 && !pid; i++) { await sleep(100); pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : 0 }
  if (!pid) throw new Error('sshd wrote no pid')
  stopping.push(async () => { process.kill(pid) })
  return { port, hostKey: execFileSync('/usr/bin/ssh-keygen', ['-lf', join(core, 'host.pub')], { encoding: 'utf8' }).split(' ')[1] }
}
const rtc = await startRtc()
stopping.push(() => rtc.close())
async function runnerNamed(label, id) {
  const at = join(scratch, label)
  mkdirSync(at)
  const day = await startWorkday({ cli, workdayRunner, scratch: at, stopping, web: false })
  const sshd = await startSshd(day.core, day.env)
  const reach = await rtc.runner(label, sshd.port)
  return { id, label, ...day, ...sshd, reach }
}

const phone = iphone()
let prompts = 0
const passkeyGet = phone.passkeyGet
const passkey = await makePasskey(phone, { rpId: CANARY.appHost, userId: await userHandle(ACCOUNT), name: 'owner', challenge: randomBytes(32) })
rtc.trust(passkey.line)
const web = await from('services/native/.fc-web/farcooler_web.js')
await web.default({ module_or_path: Buffer.from((await from('services/native/.fc-web/bytes.js')).default, 'base64') })

/// What the owner's Safari does once for a runner: it is enrolled there, and the passkey signs its pin.
let pins = []
let pinnedAt = 1000
async function addInSafari(runners, runner) {
  const offer = web.makeOffer('Safari', ACCOUNT, passkey.line, web.newReplySecret())
  const enrolled = spawnSync(cli, ['enroll-browser', '--account', ACCOUNT, '--label', runner.label, '--user', ME, '--host-key', readFileSync(join(runner.core, 'host.pub'), 'utf8').trim()], { input: `${offer}\nyes\n`, encoding: 'utf8', env: runner.env, timeout: 30_000 })
  if (enrolled.status !== 0) throw new Error(`enroll-browser: ${enrolled.stderr}`)
  const command = /command="~\/\.local\/bin\/([\w-]+)/.exec(readFileSync(join(runner.core, '.ssh', 'authorized_keys'), 'utf8'))?.[1]
  mkdirSync(join(runner.core, '.local', 'bin'), { recursive: true })
  symlinkSync(join(dirname(cli), 'farcoolerd'), join(runner.core, '.local', 'bin', command))
  await save([...runners, runner])
}
async function save(runners) {
  const at = ++pinnedAt
  const prepared = await preparePins({ account: ACCOUNT, passkey: { id: passkey.id, spki: passkey.spki },
    runners: runners.map(r => ({ id: r.id, label: r.label, user: ME, host_key: r.hostKey, token: '', why: '' })), pinnedAt: Object.fromEntries(runners.map(r => [`${r.id} ${r.hostKey}`, at])) }, CANARY.appHost, at)
  const signed = await passkeyAssert({ ...phone, passkeyGet }, CANARY.appHost, passkey.id)(prepared.challenge)
  pins = [{ id: `s${at}`, credential: toB64url(passkey.id), statement: prepared.text, authenticatorData: toB64url(signed.authenticatorData), clientDataJSON: toB64url(signed.clientDataJSON), signature: toB64url(signed.signature) }]
}

// ---- The export, and the phone's module behind it.
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.ttf': 'font/ttf' }
const server = httpServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x')
  if (pathname.startsWith('/walk-device/')) {
    const name = pathname.slice('/walk-device/'.length)
    let body = ''
    for await (const part of req) body += part
    try {
      if (name === 'passkeyGet') prompts++
      const value = await phone[name](...JSON.parse(body))
      return void res.end(JSON.stringify({ value }))
    } catch (e) { return void res.end(JSON.stringify({ error: e.message, code: e.code })) }
  }
  let path = join(dir, decodeURIComponent(pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
stopping.push(async () => { server.closeAllConnections(); server.close() })
const front = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection', '--disable-web-security'] })
stopping.push(() => browser.close())
/// The network, as the phone has it: false is no relay at all.
let online = true
const errors = []
async function newPhone() {
  const context = await browser.newContext({ viewport: { width: S.width, height: S.height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  await context.exposeBinding('walkSheet', (_, url, redirect) => `${redirect}?code=the-code&state=${new URL(url).searchParams.get('state')}`)
  await context.route(`${CANARY.relay}/**`, async route => {
    if (!online) return route.abort('internetdisconnected')
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/v1/', '')
    const answer = (status, body) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) }).catch(() => {})
    if (path === 'auth/token' || path === 'auth/refresh') return answer(200, { accessToken: 'access', refreshToken: 'refresh', userId: ACCOUNT, email: 'owner@example.com' })
    if (path === 'auth/logout') return answer(200, { ok: true })
    if (path === 'web/pins') return answer(200, { pins })
    const said = await rtc.fetch(new Request(`http://relay/api/relay/${path}`, { method: 'POST', body: request.postData() ?? '{}', headers: { 'content-type': 'application/json' } }), async () => new Response('{}', { status: 404 }))
    return answer(said.status, await said.json().catch(() => null))
  })
  await context.addInitScript(() => addEventListener('touchstart', () => { window.walkTouch = Date.now() }, { capture: true, passive: true }))
  const page = await context.newPage()
  page.on('pageerror', e => errors.push(e.message))
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: S.insets })
  return page
}
let page = null
const docked = size === 'open'
const main = () => page.locator('[data-testid="g-page"]')
const pane = () => page.locator('[data-testid="g-pane"]')
const seen = loc => loc.locator('visible=true').first()
const text = words => seen(main().getByText(words))
/// By its whole name: a question's row holds its answers' words too.
const button = name => seen(main().getByRole('button', { name, exact: true }))

/// Something a tap should bring about: a place on the page, or a question to ask of it.
const see = (label, what, timeout = 30_000) => ({ label, timeout, there: () => (typeof what === 'function' ? what() : what.isVisible()).catch(() => false) })
/// When it was there, by this computer's clock, which the page's touch is noted by too.
const seenAt = async ({ there, timeout }) => {
  for (const end = Date.now() + timeout; ;) {
    if (await there()) return Date.now()
    if (Date.now() > end) throw new Error(`not in ${timeout / 1000} s`)
    await sleep(10)
  }
}
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 44)
class Flow {
  constructor(name, key) {
    Object.assign(this, { name, key, steps: [], notes: [], taps: 0, typed: 0, safari: 0, runner: 0, sheet: 0, prompts: 0, from: prompts, longestMs: 0 })
    flows.push(this)
    console.log(`\n=== ${name} (${size})`)
  }
  async shot(label) {
    const file = `${size}-${this.key}-${String(this.steps.length).padStart(2, '0')}-${slug(label)}.png`
    await page.screenshot({ path: join(out, file) }).catch(() => {})
    return file
  }
  record(kind, label, ms, error, more = {}) {
    const step = { n: this.steps.length + 1, kind, label, ms, ok: !error, error: error || undefined, ...more }
    this.steps.push(step)
    if (kind === 'wait') this.longestMs = Math.max(this.longestMs, ms)
    else if (!error) this[{ tap: 'taps', type: 'typed' }[kind] ?? kind]++
    console.log(`  ${step.n}. ${kind} ${label} (${ms} ms${more.since ? ` since the ${more.since}` : ''}${more.already ? ', already there' : ''})${error ? ` FAILED: ${error}` : ''}`)
    if (error) this.note('dead-end', `${label}: ${error}`)
    return step
  }
  async step(kind, label, run, { shot = true, timeout = 12_000 } = {}) {
    const t = performance.now()
    let error = ''
    try { await Promise.race([run(), sleep(timeout + 1000).then(() => { throw new Error(`not in ${timeout / 1000} s`) })]) } catch (e) { error = String(e.message).split('\n')[0] }
    const step = this.record(kind, label, Math.round(performance.now() - t), error)
    if (shot) { if (kind === 'tap') await sleep(350); step.shot = await this.shot(label) }
    return !error
  }
  /// A tap, and what it should bring about, each timed from the touch. `sheet` is what the sign-in sheet asks in between.
  async tap(label, loc, waits = [], sheet) {
    const press = () => loc.tap({ timeout: 10_000 })
    if (!waits.length) return this.step('tap', label, press)
    const already = await Promise.all(waits.map(w => w.there()))
    const t = Date.now()
    let error = ''
    // Watched while the tap is still being made, so its own last moments aren't missed.
    const watching = waits.map(w => seenAt(w).then(at => ({ at }), e => ({ at: Date.now(), error: e.message })))
    try { await press() } catch (e) { error = String(e.message).split('\n')[0] }
    const tapMs = Date.now() - t
    const saw = await Promise.all(watching)
    const touch = await page.evaluate(() => window.walkTouch ?? 0)
    if (!error && touch < t) error = 'the page felt no touch'
    this.record('tap', label, tapMs, error)
    if (sheet) this.record('sheet', sheet, 0, '')
    let step
    waits.forEach((w, i) => { step = this.record('wait', w.label, Math.max(0, saw[i].at - touch), saw[i].error, { since: 'tap', already: already[i] || undefined }) })
    await sleep(350)
    step.shot = await this.shot(step.label)
    return !error
  }
  type(label, loc, words) { return this.step('type', label, () => loc.fill(words, { timeout: 10_000 })) }
  /// A wait that no tap started.
  async wait(label, what, timeout) {
    const w = see(label, what, timeout)
    const t = Date.now()
    const already = await w.there()
    const saw = already ? { at: Date.now() } : await seenAt(w).then(at => ({ at }), e => ({ at: Date.now(), error: e.message }))
    const step = this.record('wait', label, saw.at - t, saw.error, { already: already || undefined })
    step.shot = await this.shot(label)
  }
  away(kind, label, run = async () => {}) { return this.step(kind, label, run, { shot: false, timeout: 60_000 }) }
  /// Something that has to be so (ov-2111): the walk fails where it isn't.
  check(label, ok, saw = '') {
    this.note(ok ? 'observe' : 'dead-end', `${ok ? 'yes' : 'NO'}: ${label}${saw && ` (${saw})`}`)
    if (!ok) process.exitCode = 1
  }
  /// The connection's line in `where`: its sentence, Connect or none, whether what is under it is called old, and no spinner.
  async says(name, where, sentence, { connect, stale }) {
    const line = seen(where.getByTestId('connection'))
    await line.waitFor({ timeout: 5000 }).catch(() => {})
    const said = await words(line)
    // Watched for a while: a dial that follows a failed one must not bring a spinner back.
    let spun = 0
    for (let i = 0; i < 20; i++) { spun = Math.max(spun, await spinners(where)); await sleep(100) }
    this.check(`${name} says why, with ${connect ? '' : 'no '}Connect`, sentence.test(said) && await seen(where.getByTestId('connection-again')).isVisible() === connect, said)
    this.check(`${name} ${stale ? 'calls its list old' : 'has no list to call old'}`, await seen(where.getByTestId('connection-stale')).isVisible() === stale)
    this.check(`${name} has no spinner`, spun === 0, `${spun}`)
  }
  note(kind, words) { this.notes.push({ kind, words, at: this.steps.length }); console.log(`  [${kind}] ${words}`) }
  end() {
    this.prompts = prompts - this.from
    delete this.from
    console.log(`  = ${this.taps} taps, ${this.typed} typed, ${this.safari} Safari, ${this.runner} runner, ${this.sheet} sheet, ${this.prompts} prompts, longest wait ${this.longestMs} ms`)
    writeFileSync(join(out, `${size}-${part}.json`), JSON.stringify({ size, ...S, flows, errors }, null, 1) + '\n')
  }
}
const nav = id => page.getByTestId(`nav-${id}`)
/// Everything on the page a finger can press, for "there is no way to".
const offered = async (where = main()) => [...new Set((await where.locator('[role="button"], [role="tab"], [role="menuitem"], a, input, textarea').locator('visible=true').evaluateAll(es => es.map(e => (e.getAttribute('aria-label') || e.innerText || e.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 70)))).filter(Boolean))]
const words = async (where = main()) => (await where.innerText().catch(() => '')).replace(/\s*\n\s*/g, ' | ').slice(0, 500)
const spinners = where => where.locator('[role="progressbar"]').locator('visible=true').count()
const badge = async () => Number(/, (\d+)$/.exec(await nav('Needs').getAttribute('aria-label') ?? '')?.[1] ?? 0)
const go = async (f, id, label, waits = []) => {
  if (id === 'orchestrator' && docked) {
    f.note('observe', 'the orchestrator is beside the page: no tap')
    for (const w of waits) await f.wait(w.label, w.there, w.timeout)
    return
  }
  await f.tap(label ?? `${id} in the tab bar`, nav(id), waits)
}
// A photo and files, by the app's own pickers: the system's are the browser's file chooser here.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
/// Attaches a photo and three files at one message box, takes one out, is refused one, and sends: ov-2112's acceptance, end to end.
async function attachAndSend(f, where, box, said) {
  const chip = name => seen(where.getByText(name, { exact: true }))
  // A photo is a small picture, by its name to a screen reader alone (ov-2205).
  const small = name => seen(where.getByRole('img', { name, exact: true }))
  const choose = async (what, files, waits) => {
    await f.tap('Attach files', seen(page.getByTestId(`${box}-attach`)))
    page.once('filechooser', chooser => void chooser.setFiles(files))
    await f.tap(what, seen(page.getByRole('menuitem', { name: what })), waits)
  }
  const [shot, notes, extra] = [`${box}-shot.png`, `${box}-notes.md`, `${box}-extra.txt`]
  // More than one of the bridge's pieces, and no two alike.
  const bytes = Buffer.from(Array.from({ length: 150_000 }, (_, i) => `${i} ${box}`).join('\n'))
  await f.type('a message', seen(page.getByTestId(`${box}-box`)), said)
  await choose('Choose photos', [{ name: shot, mimeType: 'image/png', buffer: PNG }], [see('the photo, small', small(shot))])
  await choose('Choose files', [{ name: notes, mimeType: 'text/markdown', buffer: bytes }, { name: extra, mimeType: 'text/plain', buffer: Buffer.from('extra') }], [see('the files, by name', chip(extra))])
  await f.tap(`Remove ${extra}`, seen(where.getByRole('button', { name: `Remove ${extra}` })), [see('it gone', async () => !await chip(extra).isVisible())])
  // Most of this wait is Playwright handing the browser 16 MB: the app reads none of it.
  await choose('Choose files', [{ name: 'recording.mov', mimeType: 'video/quicktime', buffer: Buffer.alloc(16 * 1024 * 1024 + 1) }], [see('why it was refused', seen(where.getByText(/That file is too large to send/)))])
  const kept = await seen(page.getByTestId(`${box}-box`)).inputValue()
  f.note(kept === said && await small(shot).isVisible() && await chip(notes).isVisible() ? 'observe' : 'dead-end', `after the refusal the box holds “${kept}”, and the others wait`)
  const had = claude.pictures.length
  await f.tap('Send', seen(page.getByTestId(`${box}-send`)), [
    see('the box empty again', async () => await seen(page.getByTestId(`${box}-box`)).inputValue() === '' && !await chip(notes).isVisible(), 60_000),
    see('its agent to hear it', async () => claude.heard(said), 60_000),
  ])
  const at = claude.texts.join('\n').match(new RegExp(`/\\S*${notes}`))?.[0]
  const same = !!at && existsSync(at) && readFileSync(at).equals(bytes)
  f.note(same && claude.pictures.length > had ? 'observe' : 'dead-end', `the agent’s message had ${claude.pictures.length - had} picture(s), and ${notes} is ${same ? 'on the runner, byte for byte' : `not the same at ${at}`}`)
}
const launch = f => f.step('tap', 'open the app', async () => { await page.goto(`${front}/`); await nav('Needs').waitFor({ timeout: 40_000 }) }, { timeout: 45_000 })
/// The app's own screens to a runner of the account, from Home's list. Connecting lands on Needs you (ov-2117).
async function toRunner(f, label) {
  await go(f, 'Home', 'Home in the tab bar')
  await f.tap('Account', button(/^Account/), [see(`${label} in the list`, page.getByTestId(`account-runner-${label}`), 15_000)])
  await f.tap(`${label} in the list`, page.getByTestId(`account-runner-${label}`), [see(`${label}'s Needs you`, async () => { const said = await words(); return said.startsWith('Needs you') && !/Reading what/.test(said) }, 45_000)])
  f.note('observe', `it lands on: ${await words()}`)
}
const run = async (name, key, work) => {
  if (!only.test(key) && key !== 'sign-in') return
  const f = new Flow(name, key)
  try { await work(f) } catch (e) { f.note('error', String(e.stack ?? e).slice(0, 600)) }
  f.end()
}
let cleaned = null
const cleanUp = () => (cleaned ??= (async () => {
  for (const stop of stopping.reverse()) await stop().catch(() => {})
  rmSync(scratch, { recursive: true, force: true })
})())
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void cleanUp().then(() => process.exit(1)))

try {
  const studio = await runnerNamed('studio', 'r1')
  const cliAt = (runner, ...args) => { try { return runner.farcooler(...args) } catch (e) { console.log(`farcooler ${args.join(' ')}: ${e.stderr ?? e.message}`); return '' } }
  const make = (title, status, { worktree, repo, workspace } = {}) => {
    const key = JSON.parse(cliAt(studio, '--json', 'task', 'create', '--title', title, '--workspace', workspace ?? studio.workspace.id, ...(worktree ? ['--worktree', worktree] : [])) || '{}').key
    if (key && status) cliAt(studio, 'task', 'set', key, '--status', status)
    return key
  }
  const ask = (key, body, ...options) => cliAt(studio, 'task', 'ask', key, '--body', body, ...options.flatMap(o => ['--option', o]))
  make('Name the landing row by its ticket', 'in_review', { worktree: 'Review checkout' })
  make('Show the branch above the files', 'in_review', { worktree: 'Review checkout' })
  make('Fix flaky reconnect after sleep', 'todo')
  ask(make('Pick the words for the runner sheet', 'todo'), 'Call them Browsers or Devices?', 'Browsers', 'Devices')
  // A second repository, whose workspace is also called Main, as each of the owner's four is.
  const second = join(studio.core, 'side-project')
  mkdirSync(second)
  for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'test@localhost'], ['config', 'user.name', 'Workday Fixture'], ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'Base', '--allow-empty']]) execFileSync('git', args, { cwd: second })
  cliAt(studio, 'repo', 'register', second)
  const spaces = JSON.parse(cliAt(studio, '--json', 'workspace', 'list')).workspaces
  const side = spaces.find(w => w.id !== studio.workspace.id)
  console.log(`workspaces: ${spaces.map(w => `${w.name} (${w.task_prefix})`).join(', ')}`)
  const sideKey = make('Side project: choose a license', 'todo', { workspace: side.id })
  ask(sideKey, 'MIT or Apache for the side project?', 'MIT', 'Apache')
  cliAt(studio, 'worktree', 'create', '--branch', 'side-work', '--no-terminal', side.repository, 'Side checkout')
  const sideBusy = make('Side project: tidy the readme', 'in_progress', { workspace: side.id, worktree: 'Side checkout' })
  cliAt(studio, 'terminal', 'create', 'Side checkout', '--preset', 'claude', '--task', sideBusy)
  // The same, in the first workspace: what the second's page is compared with.
  cliAt(studio, 'worktree', 'create', '--branch', 'main-work', '--no-terminal', studio.workspace.repository, 'Main checkout')
  const mainBusy = make('Tidy the main readme', 'in_progress', { worktree: 'Main checkout' })
  cliAt(studio, 'terminal', 'create', 'Main checkout', '--preset', 'claude', '--task', mainBusy)
  ask(sideBusy, 'Keep the badges in the readme?', 'Keep', 'Drop')

  // ---------------------------------------------------------------- Sign in and connect
  await run('Sign in, before Safari has saved the runners', 'sign-in-unsaved', async f => {
    page = await newPhone()
    await launch(f)
    f.check('it opens on signing in', await seen(page.getByTestId('account-sign-in')).isVisible(), await words())
    await f.tap('Sign In', page.getByTestId('account-sign-in'), [see('signed in', page.getByTestId('account-passkey'))], 'sign in on the account’s page in the sheet')
    await f.tap('Use Your Passkey', page.getByTestId('account-passkey'), [see('what it says', page.getByTestId('account-said'))])
    f.note('dead-end', `it says: “${await page.getByTestId('account-said').innerText()}” and offers ${JSON.stringify(await offered())}`)
    await page.context().close()
  })
  await addInSafari([], studio)
  page = await newPhone()
  await run('Sign in and connect', 'sign-in', async f => {
    await launch(f)
    await f.tap('Sign In', page.getByTestId('account-sign-in'), [see('signed in', page.getByTestId('account-passkey'))], 'sign in on the account’s page in the sheet')
    await f.tap('Use Your Passkey', page.getByTestId('account-passkey'), [see('the runners', page.getByTestId('account-runner-studio'))])
    await f.tap('studio', page.getByTestId('account-runner-studio'), [see('what needs me', text(/Run the deployment checks/), 45_000)])
    f.check('connecting lands on Needs you', (await words()).startsWith('Needs you'), await words())
  })

  // ---------------------------------------------------------------- See what needs me and answer it
  await run('See what needs me and answer it', 'needs', async f => {
    await go(f, 'Board')
    f.taps = 0 // from any screen
    const before = await badge()
    await go(f, 'Needs')
    const item = main().locator('visible=true').getByText('Call them Browsers or Devices?').first()
    await f.tap('open “Call them Browsers or Devices?”', item)
    await f.tap('answer “Browsers”', button('Browsers'), [
      see('it to leave the list', async () => !await item.isVisible(), 15_000),
      see('the count to follow', async () => await badge() === before - 1, 10_000),
    ])
    f.note('observe', `the badge went ${before} to ${await badge()}`)
  })

  // ---------------------------------------------------------------- Talk to the orchestrator, and attach a file
  await run('Talk to the orchestrator', 'orchestrator', async f => {
    const box = seen(pane().locator('textarea'))
    await go(f, 'orchestrator', 'Orchestrator in the tab bar', [see('its box', box)])
    f.note('observe', `the pane: ${await words(pane())}`)
    const said = 'What needs me today?'
    // The stand-in model says "ok" to everything, so a reply is one more of them.
    const replies = pane().getByText('ok', { exact: true })
    const had = await replies.count()
    await f.type('a message', box, said)
    await f.tap('Send', seen(pane().getByRole('button', { name: /^Send/ })), [
      see('it in the thread', () => page.evaluate(said => [...document.querySelectorAll('[data-testid="g-pane"] *')].some(e => e.tagName !== 'TEXTAREA' && !e.children.length && e.textContent === said), said), 60_000),
      see('a reply', async () => await replies.count() > had, 60_000),
    ])
    f.note('observe', `its model heard it: ${claude.heard(said)}`)
  })
  await run('Attach a file to a message', 'attach', async f => {
    await go(f, 'orchestrator', 'Orchestrator in the tab bar')
    await attachAndSend(f, pane(), 'pane', 'The Board after a landing')
    // A ticket's box takes them too, while an agent works on it.
    await go(f, 'Board')
    await f.tap('the busy ticket', text('Tidy the main readme'), [see('its box', seen(page.getByTestId('ticket-box')))])
    await attachAndSend(f, main(), 'ticket', 'The readme as it is')
  })

  // ---------------------------------------------------------------- Follow a ticket from start to landing
  await run('Follow a ticket: start an agent', 'follow-start', async f => {
    await go(f, 'Board')
    f.note('observe', `the Board offers ${JSON.stringify((await offered()).slice(0, 20))}`)
    await f.tap('the ticket', text('Fix flaky reconnect after sleep'), [see('its page', page.getByTestId('ticket-tab-terminal').locator('visible=true').first())])
    await f.tap('Terminal', seen(page.getByTestId('ticket-tab-terminal')))
    await f.tap('Start agent', button(/^Start agent/), [see('its running terminal', seen(main().locator('.xterm')), 60_000)])
    await sleep(3000)
    await f.shot('the terminal, a moment later')
    f.note('observe', `the ticket: ${await words()}`)
    await f.tap('Activity', seen(page.getByTestId('ticket-tab-activity')))
    await sleep(2000)
    f.note('observe', `Activity: ${await words()}`)
    await f.type('a message to its agent', seen(page.getByTestId('ticket-box')), 'Name the file you change')
    f.note('observe', `the box offers ${JSON.stringify(await offered())}`)
  })
  await run('Follow a ticket: read its progress', 'follow-read', async f => {
    await go(f, 'Board')
    await f.tap('the ticket in review', text('Name the landing row by its ticket'))
    for (const tab of ['brief', 'changes', 'activity']) await f.tap(tab, seen(page.getByTestId(`ticket-tab-${tab}`)))
  })
  await run('Follow a ticket: watch it land', 'follow-land', async f => {
    await go(f, 'Landings')
    writeFileSync(join(studio.core, 'open-landing'), '')
    await f.wait('the landing to appear', text(/Tests/))
    f.note('observe', `the row: ${await words()}`)
    writeFileSync(join(studio.core, 'advance-landing'), '')
    await f.wait('it to move to CI', () => main().getByText('CI', { exact: true }).first().evaluate(e => !!e.previousElementSibling.firstElementChild)) // its mark is half full
    await f.tap('the landing', seen(main().getByRole('button')))
    f.note('observe', `open: ${await words()}`)
  })

  // ---------------------------------------------------------------- Review a change
  await run('Review a change', 'review', async f => {
    await go(f, 'Needs')
    f.taps = 0 // from Needs you, as ov-2032 counts
    await f.tap('open its “Ready for review”', text(/Ready for review: Name the landing row/))
    await f.tap('Review Changes', button(/^Review Changes/), [see('the diff', seen(main().getByText('Verified deployment plan')))])
    f.note('observe', `the review offers ${JSON.stringify(await offered())} ${JSON.stringify(await main().locator('button').locator('visible=true').allInnerTexts())}`)
    await f.tap('Approve', button('Approve'), [see('approved', text(/^Approved\./))])
    f.note('observe', await text(/^Approved\./).innerText())
  })
  await run('Review a change: ask for changes', 'review-back', async f => {
    await go(f, 'Needs')
    f.taps = 0
    await f.tap('open its “Ready for review”', text(/Ready for review: Show the branch/))
    await f.tap('Review Changes', button(/^Review Changes/), [see('the diff', seen(main().getByText('Verified deployment plan')))])
    await f.tap('Request changes', button('Request changes'))
    await f.type('what should change', seen(main().getByLabel('What should change')), 'Name the phone in the plan.')
    await f.tap('send it', button(/^(Add to the ticket|Send to the agent)/), [see('what became of it', text(/^(Sent to|Added to) /), 40_000)])
    f.note('observe', await text(/^(Sent to|Added to) /).innerText())
  })

  // ---------------------------------------------------------------- A second workspace
  await run('A second workspace', 'workspace', async f => {
    await go(f, 'Needs')
    f.note('observe', `Needs you: ${await words()}`)
    await f.tap('open the other workspace’s question', text(/MIT or Apache/))
    await f.tap('answer “MIT”', button('MIT'))
    await f.tap('open the other question', text(/Keep the badges/))
    await f.shot('its question')
    // Its ticket, by the link in the open item.
    await f.tap('its ticket', text(/Side project: tidy the readme/))
    await sleep(2500)
    f.note('observe', `its ticket: ${await words()}`)
    if (await seen(page.getByTestId('ticket-tab-terminal')).isVisible().catch(() => false)) {
      await f.tap('Terminal', seen(page.getByTestId('ticket-tab-terminal')))
      await sleep(2500)
      f.note('observe', `its Terminal tab, with an agent running there: ${await words()}`)
      await f.shot('its terminal tab')
    }
    if (await button('Start agent').isVisible().catch(() => false)) {
      const started = () => (cliAt(studio, 'task', 'show', sideBusy).match(/Claude Code started/g) ?? []).length
      const had = started()
      await f.tap('Start agent, though one is running', button('Start agent'))
      await sleep(6000)
      f.note(started() > had ? 'dead-end' : 'observe', `the ticket’s record had ${had} agents started, then ${started()}; its page: ${(await words()).slice(0, 300)}`)
    }
    await go(f, 'Board')
    await f.tap('the first workspace’s busy ticket, to compare', text('Tidy the main readme'))
    await f.tap('Terminal', seen(page.getByTestId('ticket-tab-terminal')))
    await sleep(2500)
    f.note('observe', `the same kind of agent, in the first workspace: ${await words()}`)
    // From the first workspace's Board to the second's (ov-2113).
    const name = where => page.getByTestId(`${where}-workspace`).locator('visible=true').first()
    /// Its words, without the icon's character on the line after.
    const named = async where => (await name(where).innerText()).split('\n')[0].trim()
    const theirs = text('Side project: tidy the readme')
    const ours = text('Tidy the main readme')
    const expect = (what, ok) => f.note(ok ? 'observe' : 'dead-end', `${ok ? 'yes' : 'NO'}: ${what}`)
    const boxOf = () => seen(pane().locator('textarea'))
    await go(f, 'Board', undefined, [see('the first workspace’s Board', ours)])
    const first = await named('board')
    const before = f.taps
    await f.tap(`the workspace’s name, “${first}”`, name('board'), [see('the list', page.getByTestId(`workspace-${side.id}`))])
    const listed = (await page.locator('[data-testid^="workspace-"]').locator('visible=true').allInnerTexts()).map(t => t.split('\n')[0].trim())
    expect(`the list tells them apart: ${JSON.stringify(listed)}`, listed.length === spaces.length && new Set(listed).size === listed.length)
    await f.tap('the second workspace', page.getByTestId(`workspace-${side.id}`), [see('its Board', theirs)])
    expect(`its Board in ${f.taps - before} taps, without the first’s tickets, under “${await named('board')}”`, f.taps - before === 2 && !await ours.isVisible() && await named('board') !== first)
    const second = await named('board')
    await go(f, 'orchestrator', 'Orchestrator in the tab bar', [see('its orchestrator’s pane', name('pane'))])
    expect(`the orchestrator is the same workspace’s: “${await named('pane')}”`, await named('pane') === second)
    f.note('observe', `the pane: ${await words(pane())}`)
    // From the pane's own name and back: the Board follows.
    await f.tap('the workspace’s name, on the orchestrator', name('pane'), [see('the list', page.getByTestId(`workspace-${studio.workspace.id}`))])
    await f.tap('the first workspace', page.getByTestId(`workspace-${studio.workspace.id}`), [see('its message box', boxOf())])
    await go(f, 'Board', undefined, [see('the first’s Board again', ours)])
    // Remembered, through the app starting again.
    await f.tap('the workspace’s name', name('board'))
    await f.tap('the second workspace', page.getByTestId(`workspace-${side.id}`), [see('its Board', theirs)])
    await launch(f)
    await go(f, 'Board', undefined, [see('the second’s Board, after the app started again', theirs, 45_000)])
    await go(f, 'Home', 'Home in the tab bar')
    await f.tap('the runner', button(/^studio/), [see('its workspaces', text(/^Connected\. Workspaces/))])
    const said = await text(/^Connected\. Workspaces/).innerText()
    expect(`the runner’s page says ${said}`, !/Main, Main/.test(said))
    // The flows after this one read the first workspace's.
    await go(f, 'Board')
    await f.tap('the workspace’s name', name('board'))
    await f.tap('the first workspace', page.getByTestId(`workspace-${studio.workspace.id}`), [see('its Board', ours)])
  })

  // ---------------------------------------------------------------- Add a runner, and another device
  await run('Add a runner', 'add-runner', async f => {
    await go(f, 'Home', 'Home in the tab bar')
    await f.tap('Account', button(/^Account/))
    await sleep(500)
    f.note('dead-end', `nothing here adds one: ${JSON.stringify(await offered())}`)
    const box = await runnerNamed('build-box', 'r2')
    await f.away('safari', 'Add a New Runner in Safari, and copy its command')
    await f.away('runner', 'run farcooler join at build-box, and compare the codes', () => addInSafari([studio], box))
    await toRunner(f, 'build-box')
    await go(f, 'Board', undefined, [see('its Board', text(/Deployment decision/))])
    f.note('observe', `then: ${await words()}`)
  })
  await run('Go back to the first runner', 'switch', async f => { await toRunner(f, 'studio') })
  await run('Add a browser (let another device in)', 'add-device', async f => {
    await go(f, 'Home', 'Home in the tab bar')
    const more = await offered()
    await f.tap('Account', button(/^Account/))
    await sleep(500)
    f.note('dead-end', `More offers ${JSON.stringify(more)}; Account offers ${JSON.stringify(await offered())}`)
  })

  // ---------------------------------------------------------------- Come back
  // Why there is no connection, by where the last try stopped: the loss, or a dial with no network.
  const GONE = /^(The connection to the runner|No network path to the runner|Far Cooler’s relay|The runner)[^|]*(Trying again in \d+\ss\.|Connecting…)/
  const ENDED = /^This phone has no current key for the runner\. Connect to use your passkey\./
  const unsent = () => text(/^That answer didn’t reach the runner/)
  for (const [name, key, away] of [['Come back after sleep (20 s)', 'sleep', 20_000], ['Come back after a longer sleep (75 s)', 'sleep-long', 75_000]]) {
    await run(name, key, async f => {
      if (key === 'sleep') {
        // Read while there is a connection, so that each has a list to keep.
        await go(f, 'Board', undefined, [see('its list', text('Tidy the main readme'))])
        await go(f, 'Landings')
        await go(f, 'orchestrator')
        await sleep(1500)
      }
      await go(f, 'Needs')
      f.taps = 0
      const before = await badge()
      online = false
      for (const socket of studio.reach.sockets) socket.destroy()
      ask(make(`Asked while the phone slept, ${key}`, 'todo'), `Ship it, ${key}?`, 'Ship', 'Wait')
      await sleep(away / 2)
      const wait = await words()
      f.note('observe', `with no connection, Needs you says: ${wait}`)
      await f.shot('asleep, on Needs you')
      await f.says('Needs you', main(), GONE, { connect: false, stale: true })
      if (key === 'sleep') {
        // Answer something with no connection.
        const last = button(/^(Hold|Keep|Drop|Run checks)$/)
        const label = await last.innerText().catch(() => null)
        if (label) {
          await last.tap().catch(() => {})
          await sleep(1500)
          f.note('observe', `answered “${label}” with no connection: ${await words()}`)
          await f.shot('answered with no connection')
          f.check('it says the answer didn’t reach the runner', await unsent().isVisible())
        }
        // The other screens, each with what it had read; then Needs you again. A tap is made as it would be with a connection.
        await nav('Board').tap()
        await f.says('the Board', main(), GONE, { connect: false, stale: true })
        await f.shot('asleep, on the Board')
        await text('Tidy the main readme').tap()
        await f.says('a ticket never read', main(), GONE, { connect: false, stale: false })
        await f.shot('asleep, on a ticket')
        await nav('Landings').tap()
        await f.says('Landings', main(), GONE, { connect: false, stale: true })
        await f.shot('asleep, on Landings')
        if (!docked) await nav('orchestrator').tap()
        await f.says('the orchestrator', pane(), GONE, { connect: false, stale: true })
        await f.shot('asleep, on the orchestrator')
        await nav('Needs').tap()
      }
      await sleep(away / 2)
      online = true
      await f.wait('connected and the new question listed, with no tap', text(`Ship it, ${key}?`), 45_000)
      f.note('observe', `the badge went ${before} to ${await badge()}; page: ${await words()}`)
      await sleep(500)
      f.check('connected again, no line and nothing of the answer that didn’t go', !await seen(page.getByTestId('connection')).isVisible() && !await unsent().isVisible())
    })
  }
  await run('Lose the connection on a ticket', 'lost-ticket', async f => {
    const diff = seen(main().getByText('Verified deployment plan'))
    await go(f, 'Board')
    await f.tap('a ticket in review', text('Show the branch above the files'), [see('its page', seen(page.getByTestId('ticket-tab-changes')))])
    await f.tap('Changes', seen(page.getByTestId('ticket-tab-changes')), [see('the diff', diff)])
    online = false
    for (const socket of studio.reach.sockets) socket.destroy()
    await sleep(1000)
    await f.says('the ticket', main(), GONE, { connect: false, stale: true })
    f.check('the changes already read stay', await diff.isVisible())
    await f.shot('its changes with no connection')
    online = true
    await f.wait('connected again, with no tap', async () => !await seen(page.getByTestId('connection')).isVisible(), 45_000)
    await f.wait('the diff, read again', diff)
  })
  await run('Leave a screen for longer than a topic lingers (30 s), with no connection', 'left', async f => {
    const row = text('Tidy the main readme')
    const title = text('Show the branch above the files')
    await go(f, 'Board', undefined, [see('its list', row)])
    await f.tap('a ticket', title, [see('its page', seen(page.getByTestId('ticket-tab-changes')))])
    await sleep(1500)
    await go(f, 'Needs')
    online = false
    for (const socket of studio.reach.sockets) socket.destroy()
    await sleep(35_000)
    await go(f, 'Board')
    // The tab goes back to where it was, which may be the ticket.
    if (await seen(page.getByTestId('ticket-tab-changes')).isVisible()) await nav('Board').tap()
    await f.says('the Board, 35 s later', main(), GONE, { connect: false, stale: true })
    f.check('its list stays', await row.isVisible())
    await f.shot('the Board, left for 35 s with no connection')
    await title.tap()
    await f.says('the ticket, 35 s later', main(), GONE, { connect: false, stale: true })
    f.check('its page stays', await seen(page.getByTestId('ticket-tab-changes')).isVisible())
    await f.shot('a ticket, left for 35 s with no connection')
    online = true
    await f.wait('connected again, with no tap', async () => !await seen(page.getByTestId('connection')).isVisible(), 45_000)
  })
  await run('Come back after a day away', 'day', async f => {
    await sleep(500)
    await launch(f)
    await f.wait('what needs me', text(/Run the deployment checks/), 45_000)
    f.check('1 tap, and it opens on Needs you', f.taps === 1 && (await words()).startsWith('Needs you'), `${f.taps}: ${await words()}`)
    f.note('observe', `prompts ${prompts - f.from}`)
  })
  await run('Come back with no network', 'offline', async f => {
    online = false
    for (const socket of studio.reach.sockets) socket.destroy()
    await launch(f)
    await sleep(3000)
    f.note('observe', `it opens on: ${await words()}`)
    await go(f, 'Needs')
    await sleep(4000)
    await f.shot('Needs you with no network')
    await f.says('Needs you', main(), GONE, { connect: false, stale: false })
    for (const [id, name] of [['Board', 'the Board'], ['Landings', 'Landings'], ['orchestrator', 'the orchestrator']]) {
      if (id !== 'orchestrator' || !docked) await nav(id).tap()
      await f.says(name, id === 'orchestrator' ? pane() : main(), GONE, { connect: false, stale: false })
      await f.shot(`${name} with no network`)
    }
    await nav('Needs').tap()
    online = true
    await f.wait('the list, once the network is back', text(/Run the deployment checks/), 45_000)
  })
  // ov-2115: the phone's note of the key's end is moved to 30 hours from now, since the runner's clock can't be.
  await run('Renew the key before its end', 'renew', async f => {
    const lines = () => readFileSync(join(studio.core, '.ssh', 'authorized_keys'), 'utf8').split('\n').filter(line => line.includes('--session-key'))
    const before = lines()
    await page.evaluate(() => { const at = 'secure:fc.sessions'; const all = JSON.parse(localStorage.getItem(at)); for (const key of Object.values(all.keys)) key.expiresAt = Date.now() + 30 * 3_600_000; localStorage.setItem(at, JSON.stringify(all)) })
    await launch(f)
    const offer = () => seen(main().getByTestId('key-offer'))
    await f.wait('the offer, where the app opens', offer())
    f.note('observe', `it says: “${await words(offer())}”`)
    await go(f, 'Needs', undefined, [see('the offer on Needs you', offer()), see('the list under it', text(/Run the deployment checks/), 45_000)])
    await f.tap('Renew', button('Renew'), [see('the offer gone', async () => await main().getByTestId('key-offer').locator('visible=true').count() === 0)])
    await sleep(2000)
    await f.shot('Needs you, renewed')
    const kept = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('secure:fc.sessions')).keys))
    const days = (kept[0].expiresAt - Date.now()) / 86_400_000
    f.note(lines().length === before.length && lines()[0] !== before[0] && days > 6.9 && days <= 7 ? 'observe' : 'error', `the runner has ${lines().length} key, ${lines()[0] === before[0] ? 'the old one' : 'a new one'}; the phone's ends in ${days.toFixed(2)} days`)
  })
  /// The key's seven days are over: on the phone's note and, as sshd takes it, on the runner.
  const expire = async () => {
    await page.evaluate(() => { const at = 'secure:fc.sessions'; const all = JSON.parse(localStorage.getItem(at)); for (const key of Object.values(all.keys)) key.expiresAt = Date.now() - 1000; localStorage.setItem(at, JSON.stringify(all)) })
    const file = join(studio.core, '.ssh', 'authorized_keys')
    writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter(line => !line.includes('--session-key')).join('\n'))
  }
  await run('Come back after seven days: each screen', 'week-screens', async f => {
    await expire()
    await launch(f)
    await sleep(1000)
    f.note('observe', `it opens on: ${await words()}; badge ${await badge()}`)
    for (const [id, name] of [['Needs', 'Needs you'], ['Landings', 'Landings'], ['orchestrator', 'the orchestrator'], ['Board', 'the Board']]) {
      await go(f, id)
      await f.says(name, id === 'orchestrator' ? pane() : main(), ENDED, { connect: true, stale: false })
      await f.shot(name)
    }
    // Connect on the Board leaves the owner there.
    await f.tap('Connect, on the Board', seen(main().getByTestId('connection-again')), [see('the Board’s list, where they were', text('Tidy the main readme'), 45_000)])
    f.check('no line once connected', !await seen(page.getByTestId('connection')).isVisible())
  })
  await run('Come back after seven days', 'week', async f => {
    // The new key is kept a moment after the list is there.
    await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('secure:fc.sessions') ?? '{}').keys ?? {}).some(key => key.expiresAt > Date.now()), undefined, { timeout: 20_000 }).catch(() => {})
    await expire()
    await launch(f)
    await f.wait('Connect, on what it opens on', seen(main().getByTestId('connection-again')), 30_000)
    await f.tap('Connect', seen(main().getByTestId('connection-again')), [see('what needs me', text(/Run the deployment checks/), 45_000)])
    f.check('2 taps and 1 prompt', f.taps === 2 && prompts - f.from === 1, `${f.taps} and ${prompts - f.from}`)
  })
  console.log(`\npage errors: ${errors.length}${errors.length ? ` ${[...new Set(errors)].slice(0, 5).join(' / ')}` : ''}`)
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  await cleanUp()
}
process.exit(process.exitCode ?? 0)
