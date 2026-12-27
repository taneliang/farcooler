// The built client shell in headless Chromium, under the CSP production sends,
// with its SSH key a passkey held by Chromium's virtual authenticator (ov-764,
// ov-767), in front of real sshds. The parts that walk the whole app use it:
// enroll, revoke, join, terminals, runners and workday. `appWalk` fails a part
// on any CSP violation, CSP report or page error.
//
// It serves dist/ (build.sh's output, with the real wasm) through
// shell-server.ts, which uses the Worker's own header and asset code, at
// https://<the build's app host>/ — routed inside the browser, so nothing goes
// over the network. The page has to be on that exact host: the bundle makes
// and uses its passkey for it, and a browser allows that only from there.
//
// The page dials as it does in production: a WebRTC data channel, signaled
// through a stub relay, to a runner end that splices it to a REAL sshd
// (rtc-stub.mjs, ov-1536; only sshd verifies a passkey's webauthn-sk
// signature). Behind sshd is crates/web's fake daemon (--fake-daemon) or the
// disposable workday runner (--workday-runner and --workday-cli, the farcooler
// beside its farcoolerd).
//
// It holds one walk's state, so one part in a process may use it.
//
//   [--dist dist] [--shots DIR] [--tunnel-delay MS] [--cpu-throttle N] [--max-sessions N]

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

import { trace, traced, tracePeers, traceWorkers } from './dial-trace.mjs'
import { openScreen, terminalRows } from './frame-steps.mjs'
import { startJoinStub } from './join-stub.mjs'
import { finish, flag, shots as shotsDir } from './journey.mjs'
import { alone, connectIfAsked, throughTheDoors } from './walk-parts.mjs'
import { startRtc } from './rtc-stub.mjs'
import { filledButtons } from './shell-audit.mjs'

const dist = resolve(flag('--dist') ?? 'dist')
export const fakeDaemon = flag('--fake-daemon') && resolve(flag('--fake-daemon'))
// Use two actual Rust runner services and tmux, behind the same data channel.
const workdayRunner = flag('--workday-runner') && resolve(flag('--workday-runner'))
export const workdayCli = flag('--workday-cli') && resolve(flag('--workday-cli'))
if (!fakeDaemon && !workdayRunner) throw new Error('--fake-daemon BINARY, or --workday-runner BINARY and --workday-cli farcooler, is required')
if (workdayRunner && !workdayCli) throw new Error('--workday-runner requires --workday-cli')
// For a person judging the screens: each one at a desktop and a phone width.
const door = flag('--door') && resolve(flag('--door'))
export const shots = shotsDir()
// Slow the page's CPU by this factor (Chromium's own throttling), to run the
// walk on a slow machine. A slow link is --tunnel-delay, which CI uses.
export const throttle = Number(flag('--cpu-throttle') ?? 1)
// Delay each message to and from sshd by this many ms each way, for a slow network.
export const delay = Number(flag('--tunnel-delay') ?? 0)
// The scratch sshd's MaxSessions. Below 10, the walk is the low-limit check
// alone (ov-846): panes learn the limit from the first refusal.
export const maxSessions = Number(flag('--max-sessions') ?? 10)

export const failures = []
// Every screen the walk shows holds at most one filled button (ov-1510). With
// a screenshot directory, each is also saved at phone, tablet and desktop
// widths in both themes, checked the same way at each.
export const oneFilled = async (page, name) => {
  const filled = await filledButtons(page)
  if (filled.length > 1) failures.push(`${name} shows ${filled.length} filled buttons: ${JSON.stringify(filled)}`)
}
// `focus` is a selector to keep in view at every width, for a sheet that
// scrolls on a phone.
export const shoot = async (page, name, focus) => {
  await oneFilled(page, name)
  if (!shots) return
  const size = page.viewportSize()
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const [width, height] of [[1280, 800], [768, 1024], [320, 640]]) {
      await page.setViewportSize({ width, height })
      await page.waitForTimeout(300)
      if (focus) await page.locator(focus).evaluate(el => el.scrollIntoView({ block: 'center' }))
      await oneFilled(page, `${name} at ${width} ${scheme}`)
      await page.screenshot({ path: join(shots, `${name}-${scheme}-${width}.png`) })
    }
  }
  await page.emulateMedia({ colorScheme: null })
  await page.setViewportSize(size)
}

// The app host this bundle signs for: crates/web's rpId(), from the channel
// stamped into it (Channel::app_host). A local build is canary's.
export const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
export const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
export const origin = `https://${HOST}`
// Another child of the parent domain, which must not be able to use the
// passkey (ov-767 acceptance 2).
export const SIBLING = HOST === 'app.farcooler.com' ? 'www.farcooler.com' : 'canary.farcooler.com'

const scratch = mkdtempSync(join(tmpdir(), 'fc-app-'))
// Only the socket's spelling needs shortening on macOS. The runtime and its
// output live in scratch; the short alias is removed with the test.
const alias = workdayRunner && join(scratch, 'sshd-build-box/state/farcoolerd.sock').length > 103
  ? join('/tmp', `fc-${randomUUID().slice(0, 8)}`) : null
if (alias) symlinkSync(scratch, alias, 'dir')
const bundled = join(scratch, 'shell-server.mjs')
await build({ entryPoints: ['test/browser/shell-server.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'error' })
const { shellHandler } = await import(pathToFileURL(bundled).href)

export const reports = { csp: [] }
const read = path => {
  try {
    return readFileSync(join(dist, path))
  } catch {
    return null
  }
}
let meDelay = 0
/// Hold the next `directory/me` for `ms`, for the slow-start step.
export const holdAccount = ms => (meDelay = ms)
const handle = shellHandler(read, reports, { meDelay: () => meDelay })
/// The relay's join, ceremony-reply and runner-list routes, for the join and revoke parts.
let joinStub = null
let joining = false
/// Signaling, and the runner end of each data channel.
const rtc = await startRtc({ delay })
export const CONNECTED = /^Connected directly$/

/// Answer a routed request with the Worker's own handler.
async function serve(route) {
  const request = route.request()
  const method = request.method()
  const body = method === 'GET' || method === 'HEAD' ? undefined : (request.postDataBuffer() ?? undefined)
  const asked = new Request(request.url(), { method, headers: request.headers(), body })
  let response = await rtc.fetch(asked, async r => (joinStub && (await joinStub.page(r.clone()))) || (await handle(r)))
  // Chromium takes a fulfilled redirect to the network, where these hosts
  // don't resolve, so the one redirect the shell makes (Sign Out's 303) is
  // followed here.
  if (response.status === 303) response = await handle(new Request(new URL(response.headers.get('location'), request.url()), { headers: request.headers() }))
  const headers = {}
  response.headers.forEach((value, key) => (headers[key] = value))
  let bytes = Buffer.from(await response.arrayBuffer())
  // A fulfilled body reaches the page as given, never decoded, so the
  // Worker's brotli (each .wasm, served with content-encoding: br) is
  // undone here, where a network stack would.
  if (headers['content-encoding'] === 'br') {
    bytes = brotliDecompressSync(bytes)
    delete headers['content-encoding']
    delete headers['content-length']
  }
  await route.fulfill({ status: response.status, headers, body: bytes })
}

// The runner: a real sshd on a loopback port, whose one Key A line is written
// once the page's offer names its passkey, in front of the fake daemon.
export const me = execFileSync('/usr/bin/id', ['-un']).toString().trim()
/// `--door` (crates/rtc's `door` example): the runner's real end of the data
/// channel in the stand-in's place. It reaches sshd through a proxy here, so a
/// walk can still count its connections and drop them.
const doors = []
async function realDoor(name, port) {
  const sockets = new Set()
  const proxy = createServer(from => {
    const to = createConnection({ host: '127.0.0.1', port })
    sockets.add(from)
    for (const [a, b] of [[from, to], [to, from]]) {
      a.pipe(b)
      a.on('error', () => b.destroy())
      a.on('close', () => b.destroy())
    }
    from.on('close', () => sockets.delete(from))
  }).listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const reach = await rtc.runner(name, port, { standIn: false })
  const online = new Promise(done => reach.online.push(done))
  const child = spawn(door, [rtc.url, String(proxy.address().port)], { stdio: ['pipe', 'ignore', 'inherit'] })
  child.stdin.end(`${reach.token}\n`)
  doors.push({ child, proxy })
  await online
  return { sockets }
}
/// A scratch sshd in front of the fake daemon, named `name` (its one ask says
/// so), on its own loopback port. The walk uses one; the every-runner step
/// (ov-861) uses a second.
async function startRunner(name) {
  if (!existsSync('/usr/sbin/sshd')) throw new Error('no /usr/sbin/sshd here, so the passkey login cannot be checked')
  const dir = join(scratch, name === 'studio' ? 'sshd' : `sshd-${name}`)
  execFileSync('/bin/mkdir', [dir])
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'host', '-f', join(dir, 'host')])
  const hostKey = execFileSync('/usr/bin/ssh-keygen', ['-lf', join(dir, 'host.pub')]).toString().split(' ')[1]
  const port = await new Promise(done => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => done(port))
    })
  })
  const keys = workdayRunner ? join(dir, '.ssh', 'authorized_keys') : join(dir, 'authorized_keys')
  const runtime = join(alias ?? scratch, name === 'studio' ? 'sshd' : `sshd-${name}`, 'state')
  let core
  if (workdayRunner) {
    const tmux = execFileSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim()
    const inventoryUnavailable = join(dir, 'tmux-inventory-unavailable')
    // Fail only inventory reads on this disposable runner, leaving its panes
    // and SSH connection in place so the same session can see both changes.
    writeFileSync(join(dir, 'tmux'), `#!/bin/sh
if [ "$5" = list-panes ] && [ -f "$WORKDAY_TMUX_INVENTORY_UNAVAILABLE" ]; then
  echo "workday fixture: tmux inventory unavailable" >&2
  exit 1
fi
exec "$WORKDAY_REAL_TMUX" "$@"
`, { mode: 0o700 })
    // The join walk needs the runner to know which device is calling, so sshd
    // runs the forced command the fence wrote, with HOME and the runtime the
    // fixture's own: `~/.local/bin` is a link to the built daemon.
    const hostDir = join(dir, 'etc-ssh')
    if (joining) {
      execFileSync('/bin/mkdir', ['-p', hostDir, join(dir, '.local', 'bin')])
      writeFileSync(join(hostDir, 'ssh_host_ed25519_key.pub'), readFileSync(join(dir, 'host.pub')))
      symlinkSync(join(dirname(workdayCli), 'farcoolerd'), join(dir, '.local', 'bin', built === 'stable' ? 'farcoolerd' : `farcoolerd-${built}`))
    }
    core = spawn(workdayRunner, [dir, runtime, keys], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...(joining ? { FARCOOLER_FIXTURE_SSH_HOST_DIR: hostDir } : {}),
        WORKDAY_REAL_TMUX: tmux, WORKDAY_TMUX_INVENTORY_UNAVAILABLE: inventoryUnavailable },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const stdout = createInterface({ input: core.stdout })
    try {
      const [line] = await Promise.race([
        once(stdout, 'line'),
        once(core, 'exit').then(([code]) => { throw new Error(`workday runner exited with ${code}`) }),
      ])
      if (line !== 'ready') throw new Error('workday runner did not become ready')
    } finally {
      stdout.close()
    }
  } else writeFileSync(keys, '')
  const config = join(dir, 'sshd_config')
  const pidFile = join(dir, 'sshd.pid')
  writeFileSync(
    config,
    [
      `Port ${port}`,
      'ListenAddress 127.0.0.1',
      `HostKey ${join(dir, 'host')}`,
      `AuthorizedKeysFile ${keys}`,
      `PidFile ${pidFile}`,
      'StrictModes no',
      ...(workdayRunner && !joining ? [`ForceCommand env FARCOOLER_HOME='${runtime}' '${join(dirname(workdayCli), 'farcoolerd')}' --stdio --scope control`] : []),
      ...(joining ? [`SetEnv HOME=${join(dir)} FARCOOLER_HOME=${runtime}`] : []),
      'UsePAM no',
      'PasswordAuthentication no',
      'KbdInteractiveAuthentication no',
      // The channel budget (ov-774) is checked against sshd's own default;
      // --max-sessions sets a lower one (ov-846).
      `MaxSessions ${maxSessions}`,
      'LogLevel DEBUG1',
      '',
    ].join('\n'),
  )
  const log = join(dir, 'sshd.log')
  let pid = 0
  const listen = async () => {
    const started = spawnSync('/usr/sbin/sshd', ['-f', config, '-E', log])
    if (started.status !== 0) {
      core?.kill('SIGINT')
      throw new Error(`sshd did not start: ${started.stderr}`)
    }
    for (let i = 0; i < 200 && !pid; i++) {
      pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) || 0 : 0
      if (!pid) await new Promise(r => setTimeout(r, 50))
    }
    if (!pid) {
      core?.kill('SIGINT')
      throw new Error(`sshd wrote no pid; see ${log}`)
    }
  }
  await listen()
  const typedLog = join(dir, 'typed')
  const command = `cd '${dir}' && '${fakeDaemon}' typed ${name}`
  let enrolled = ''
  const reach = door ? await realDoor(name, port) : await rtc.runner(name, port)
  return {
    name,
    dir,
    get pid() { return pid },
    port,
    core,
    runtime,
    /// The open connections from the data channel to sshd.
    sockets: reach.sockets,
    hostKey,
    log,
    /// Send each data channel opened from now on to `to`, a loopback port, as
    /// a relay that signals for another host does. Answers where they went.
    detour: to => {
      const was = reach.port
      reach.port = to
      return was
    },
    /// The Key A line the phone's enrollment has the daemon write, in the
    /// fence's shape: restricted, with the daemon as its forced command.
    enroll: keyA => {
      rtc.trust(keyA)
      enrolled = keyA
      writeFileSync(keys, `restrict,command="${command}" ${keyA}\n`)
    },
    typed: () =>
      (existsSync(typedLog) ? readFileSync(typedLog, 'utf8') : '')
        .split('\n')
        .filter(Boolean)
        .map(hex => Buffer.from(hex, 'hex').toString())
        .join(''),
    keyA: () => enrolled,
    /// Allow `sessions` channels on each connection made from now on: a new
    /// listener. Open connections keep their own process.
    limit: async sessions => {
      writeFileSync(config, readFileSync(config, 'utf8').replace(/^MaxSessions .*$/m, `MaxSessions ${sessions}`))
      spawnSync('/bin/kill', [String(pid)])
      // It removes its pid file as it ends.
      while (existsSync(pidFile)) await new Promise(r => setTimeout(r, 20))
      pid = 0
      await listen()
    },
    /// What the fake daemon was answered, one `<ask id> <option>` a line.
    answers: () => (existsSync(join(dir, 'answers')) ? readFileSync(join(dir, 'answers'), 'utf8').trim().split('\n') : []),
  }
}
export let runner = null
/// The second runner, if a part starts one.
export let second = null
export const startSecond = async () => (second = await startRunner('build-box'))
/// The other browsers a part opened (`freshBrowser`).
const extraContexts = []
const extraProfiles = []

const profile = mkdtempSync(join(tmpdir(), 'fc-app-profile-'))
const violations = []
const errors = []
/// The passkey, carried from launch to launch as an authenticator keeps it.
export let credential = null
/// Every assertion a virtual authenticator made: one per touch.
export let touches = 0

/// A virtual authenticator on `page`: platform, resident keys, presence
/// simulated (a touch), holding `credential` if there is one. With `prf` it
/// answers the WebAuthn PRF extension, as a passkey manager does (ov-779);
/// without it, as a browser or authenticator with none.
export async function authenticator(context, page, prf = false) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, ...(prf ? { hasPrf: true } : {}) },
  })
  if (credential) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential })
  cdp.on('WebAuthn.credentialAsserted', () => touches++)
  return {
    /// The credentials it holds. The one whose id is `keep` (the device's
    /// passkey, base64) is carried to the next launch: getCredentials has no
    /// order, and an old one carried instead signs nothing.
    async held(keep) {
      const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId })
      if (keep) credential = credentials.find(c => c.credentialId === keep) ?? null
      return credentials
    },
  }
}

/// One launch of Chromium on one profile, so IndexedDB (the device) survives
/// from launch to launch, with `video` as the fake camera when given. `prf`
/// and `dir` are the eviction walk's: an authenticator with PRF, and another
/// profile for a second browser.
export async function launch({ prf = false, dir = profile } = {}) {
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']
  const context = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROME_PATH, args, permissions: ['camera'], viewport: { width: 1280, height: 800 } })
  await context.route(`${origin}/**`, serve)
  await context.route(`https://${SIBLING}/**`, serve)
  await context.exposeFunction('reportViolation', v => violations.push(v))
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e =>
      window.reportViolation({ directive: e.effectiveDirective, blocked: e.blockedURI, sample: e.sample, source: `${e.sourceFile}:${e.lineNumber}` }),
    )
  })
  await context.exposeFunction('fcTrace', what => trace('page', what))
  await context.addInitScript(tracePeers)
  await traceWorkers(context)
  await context.addInitScript(refusable)
  await context.addInitScript(alone)
  const page = context.pages()[0] ?? (await context.newPage())
  if (throttle > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle })
  watch(page)
  const passkeys = await authenticator(context, page, prf)
  return { context, page, passkeys }
}

export function watch(page) {
  page.on('pageerror', e => errors.push(`page error: ${workdayRunner ? e.stack : e.message}`))
  page.on('console', m => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`)
  })
}

/// `navigator.credentials.get`, made to refuse once as Safari does without a
/// fresh click (NotAllowedError, no prompt) when the page sets
/// `__fcRefuseOnce`. Installed before the page's own script runs.
function refusable() {
  // about:blank, where a walk leaves the app, has none.
  if (!navigator.credentials) return
  const real = navigator.credentials.get.bind(navigator.credentials)
  navigator.credentials.get = options => {
    if (!globalThis.__fcRefuseOnce) return real(options)
    globalThis.__fcRefuseOnce = false
    return Promise.reject(new DOMException('refused without a click', 'NotAllowedError'))
  }
}

/// Clear everything this origin keeps in `page`'s browser, as the person's
/// "clear site data" or Safari's seven-day rule does.
export async function clearSite(context, page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
  // Never detached: detaching any DevTools session on the page takes its
  // virtual authenticators with it (measured: the next create is refused
  // NotSupportedError), and those hold the passkey.
}

/// The stored device, or an edit to it, through the page's own IndexedDB.
/// Null when there is no database: the open that finds none is aborted, so
/// reading never makes the empty one the page would then fail to set up.
export const device = page =>
  page.evaluate(async () => {
    const db = await new Promise(r => {
      const open = indexedDB.open('farcooler')
      open.onupgradeneeded = e => e.target.transaction.abort()
      open.onsuccess = e => r(e.target.result)
      open.onerror = () => r(null)
    })
    if (!db) return null
    const d = await new Promise(r => (db.transaction('device').objectStore('device').get('this').onsuccess = e => r(e.target.result)))
    db.close()
    return d ? { ...d, passkey: d.passkey ? { id: btoa(String.fromCharCode(...d.passkey.id)), spki: d.passkey.spki.length } : undefined } : null
  })
export const edit = (page, change) =>
  page.evaluate(async change => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('farcooler')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      // Most callers reload immediately. A successful put request can still
      // be rolled back until its transaction commits.
      await new Promise((resolve, reject) => {
        const transaction = db.transaction('device', 'readwrite')
        transaction.oncomplete = resolve
        transaction.onabort = () => reject(transaction.error ?? new Error('device edit was aborted'))
        const store = transaction.objectStore('device')
        const read = store.get('this')
        read.onsuccess = () => {
          const d = read.result
          for (const [k, v] of Object.entries(change)) {
            if (v === null) delete d[k]
            else d[k] = v
          }
          store.put(d, 'this')
        }
      })
    } finally {
      db.close()
    }
  }, change)
/// Change when this browser thinks its session key for the runner `id` ends.
export const expireKey = (page, id, expiresAt) =>
  page.evaluate(async ([id, expiresAt]) => {
    const db = await new Promise(r => (indexedDB.open('farcooler').onsuccess = e => r(e.target.result)))
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('device', 'readwrite')
      transaction.oncomplete = resolve
      transaction.onabort = () => reject(transaction.error)
      const store = transaction.objectStore('device')
      store.get(`session:${id}`).onsuccess = e => store.put({ ...e.target.result, expiresAt }, `session:${id}`)
    })
    db.close()
  }, [id, expiresAt])
export const statusSays = (page, text, timeout = 120_000) =>
  page.waitForFunction(
    text => !document.getElementById('status')?.hidden && document.getElementById('status')?.textContent?.includes(text),
    text,
    { timeout },
  )

/// The screen waiting for another device, by way of the doors when one of
/// them is showing (ov-1490, ov-1907): a runner's own, or, on an account with
/// none, Add a New Runner.
export const enrolling = async page => {
  await throughTheDoors(page, 120_000)
  await page.waitForFunction(() => !document.getElementById('enroll')?.hidden && document.getElementById('offer-fingerprint')?.textContent?.includes('SHA256:'), null, { timeout: 120_000 })
}

/// Make Passkey, from the screen that asks for it, then on to the screen that
/// waits for another device (ov-1490): by way of the doors, except in a tab
/// that was already waiting there. With `toDevice` false the browser is new,
/// and a door must be what it opens on.
export async function makePasskey(page, toDevice = true) {
  await statusSays(page, 'Make a passkey')
  await page.click('#status-action')
  // Register This Browser: the passkey is asked only from its button (ov-1616).
  await statusSays(page, 'Select Register This Browser')
  await page.click('#status-action')
  if (!toDevice) return void (await page.waitForSelector('#runners:not([hidden]), #door:not([hidden])', { timeout: 120_000 }))
  await enrolling(page)
}

/// The terminal in front, once its runner has accepted the attach.
export const LIVE = '.g-term-host .terminal-host[data-attached="true"]'

/// Connect from the button, open the first terminal from the Agents list (the landing is the Board, ov-1778), and
/// put focus in it (it is there before the runner accepts the attach); `live` waits for that too.
export async function connect(page, live = true) {
  await connectIfAsked(page, 120_000)
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: 120_000 })
  await openScreen(page, terminalRows(page).first())
  await page.locator('.g-term-host .xterm-helper-textarea').focus({ timeout: 30_000 })
  if (live) await page.waitForSelector(LIVE, { timeout: 60_000 })
}

/// Make this browser's passkey and have studio admit it, with no ceremony: the enroll part walks that.
export async function enrolled() {
  const { page } = session
  await page.goto(origin)
  await makePasskey(page)
  const kept = await device(page)
  await session.passkeys.held(kept.passkey.id)
  runner.enroll(JSON.parse(kept.offer).key_a)
  return page
}

/// This browser's record of studio, as a taken reply writes it.
export const studio = () => ({ id: 'r1', label: 'studio', user: me, host_key: runner.hostKey, token: '', why: '' })

/// Open the page afresh on studio alone, with nothing remembered, and connect.
export async function openStudio(page) {
  await edit(page, { runners: [studio()] })
  await page.evaluate(() => localStorage.clear())
  await page.goto(origin)
  await connectIfAsked(page, 120_000)
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: 120_000 })
}

/// Wait for a file the fake daemon writes to hold `text` on a line.
export async function waitForFile(path, text) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (existsSync(path) && readFileSync(path, 'utf8').split('\n').includes(text)) return
    await new Promise(r => setTimeout(r, 100))
  }
  failures.push(`${path.split('/').pop()} never held ${JSON.stringify(text)}`)
}

/// A browser on a profile and passkey of its own.
export async function freshBrowser() {
  const dir = mkdtempSync(join(tmpdir(), 'fc-app-profile-'))
  extraProfiles.push(dir)
  credential = null
  const made = await launch({ dir })
  extraContexts.push(made.context)
  return made
}

/// Relaunch the walk's own browser on an authenticator that answers PRF, holding no passkey.
export async function relaunchWithPrf() {
  credential = null
  await session.context.close()
  session = await launch({ prf: true })
  return session
}

export let session
/// Start studio and a browser, run `walk`, and end the part with whatever
/// failed. `joining` runs the forced command the runner's own fence writes,
/// against a stub relay that admits runners: `walk` is handed that stub.
export async function appWalk(walk, { joining: admits = false } = {}) {
  try {
    joining = admits
    if (joining) joinStub = await startJoinStub()
    runner = await startRunner('studio')
    session = await launch()
    // A step that times out stops the walk, and the violations it caused are
    // still reported: they are usually why it timed out.
    try {
      await walk(joinStub)
    } catch (e) {
      // Where it stopped: the screen on show says more than a timeout does.
      const shown = await Promise.all(
        session.context.pages().map(p => p.evaluate(() => {
          const surfaces = document.querySelectorAll('main > section:not([hidden]), #status:not([hidden]), dialog[open]')
          return [location.hash, ...[...surfaces].map(e => `${e.id}: ${e.textContent?.trim().slice(0, 200)}`)].join(' | ')
        }).catch(() => 'closed')),
      ).catch(() => [])
      const where = e.stack?.split('\n').find(line => /-(part|walk|steps)\.mjs:/.test(line))?.trim() ?? ''
      console.log(`every dial, from both ends:\n${traced().join('\n')}`)
      if (runner?.log && existsSync(runner.log)) console.log(`the end of sshd's log:\n${readFileSync(runner.log, 'utf8').split('\n').slice(-60).join('\n')}`)
      failures.push(`the walk stopped: ${String(e.message).split('\n')[0]} ${where}; on screen: ${shown.join(' || ')}`)
    }

    await new Promise(r => setTimeout(r, 500))
    for (const v of violations) failures.push(`CSP violation: ${v.directive} blocked ${v.blocked || '(inline)'} at ${v.source} ${v.sample ?? ''}`)
    if (!reports.registered) failures.push('the page never registered its passkey with the directory before showing its code')
    for (const r of reports.csp) failures.push(`CSP report: ${r.slice(0, 300)}`)
    for (const e of errors) if (!/Failed to load resource/.test(e)) failures.push(e)
  } finally {
    for (const context of extraContexts) await context.close().catch(() => {})
    for (const dir of extraProfiles) rmSync(dir, { recursive: true, force: true })
    joinStub?.close()
    for (const { child, proxy } of doors) {
      child.kill()
      proxy.close()
    }
    await rtc.close()
    await session?.context.close()
    // By pid, never by pattern: this machine may run other sshds.
    for (const r of [runner, second]) {
      if (!r) continue
      spawnSync('/bin/kill', [String(r.pid)])
      if (r.core && r.core.exitCode === null) {
        const exited = once(r.core, 'exit')
        r.core.kill('SIGINT')
        await exited
      }
    }
    rmSync(scratch, { recursive: true, force: true })
    rmSync(profile, { recursive: true, force: true })
    if (alias) unlinkSync(alias)
  }
  finish(failures)
}
