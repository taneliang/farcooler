#!/usr/bin/env node
// The client shell in headless Chromium, under the CSP production sends,
// failing on any violation (ov-764 acceptance 4), with its SSH key a passkey
// held by Chromium's virtual authenticator (ov-767).
//
//   node test/browser/csp-check.mjs [--dist dist] [--fake-daemon BINARY] [--screenshots DIR] [--cpu-throttle N] [--tunnel-delay MS] [--max-sessions N] [--echo-only]
//
// With --join (and the workday binaries), only the join walk runs: adding a
// runner with `farcooler join`, approving a second browser from the first,
// removing it, and getting back in with no device left (ov-1490,
// join-walk.mjs).
//
// With --echo-only (and --fake-daemon), the walk ends once keystroke echo under
// load is recorded (ov-1842): the Perf workflow measures that and nothing
// after it, and ci.yml walks the rest. A functional step after the echo
// (a reconnect timing out, in one Perf run) then can't turn Perf red.
//
// To run just the workspace walks, add --workstation-only with --fake-daemon.
// --workstation-screenshots DIR saves the split at phone and desktop widths.
//
// Serves dist/ (build.sh's output, with the real wasm) through
// shell-server.ts, which uses the Worker's own header and asset code, at
// https://<the build's app host>/ — routed inside the browser, so nothing goes
// over the network. The page has to be on that exact host: the bundle makes
// and uses its passkey for it, and a browser allows that only from there.
//
// It walks the page on one Chromium profile, relaunched where a step needs a
// different fake camera (the passkey is carried across by the DevTools
// WebAuthn domain, as a person's would stay in their authenticator):
//
// - boot (the wasm module), Make Passkey, the
//   enrollment screen with the passkey's sk-ecdsa line in the code, and no
//   unsigned camera fallback;
// - a stored code past the ceremony's window is replaced, another account's
//   passkey and runners are discarded, and a slice-1 device (a WebCrypto
//   Ed25519 key) is asked for a passkey and a new enrollment;
// - with --fake-daemon: an unsigned teammate reply is refused; a signed
//   reply verifies the device and runner authority and asks before it joins;
//   Connect opens a terminal through a REAL sshd (only sshd verifies a
//   passkey's webauthn-sk signature) whose Key A line is the offer's sk-ecdsa
//   key and whose forced command is crates/web's fake daemon
//   (`cargo build --example fake_daemon`); the runner gets the keystrokes and
//   sshd logs ECDSA-SK; eight reconnects cost one touch each; the same runner
//   with its pin altered is refused without a touch. The page dials as it
//   does in production: a WebRTC data channel, signaled through a stub relay,
//   to a runner end that splices it to that sshd (rtc-stub.mjs, ov-1536);
// - one runner with several workspaces (ov-871, ov-1445): a picker scopes the terminals,
//   and the plan to one workspace at a time and remembers the pick, while
//   Needs you lists every workspace's items; Enter on a Needs you item opens
//   its ticket, a plan card opens its detail, where a note is added, and a
//   decision is answered on Needs you; an agent's pane switches between
//   its conversation and its terminal; images attached, pasted and dropped
//   reach the agent as one compose, and one past the limit is refused;
// - on an authenticator with PRF (ov-779): a sealed copy reaches the relay;
//   after the site's storage is cleared, Use Passkey brings the runners back
//   at one touch and no ceremony. Every step before it runs on an
//   authenticator without PRF, which is the browser that keeps working as
//   before;
// - the passkey can't be used from the parent domain's other child
//   (canary.farcooler.com for canary): Chromium refuses it (ov-767
//   acceptance 2);
// - Sign Out deletes the passkey's id, the runners and the passkey's sealed copy at the relay.
//
// Chromium comes from playwright-core; set PLAYWRIGHT_BROWSERS_PATH to where
// `npx playwright-core install chromium-headless-shell` put it.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

import { scrolling, typing } from './measure.mjs'
import { startRtc } from './rtc-stub.mjs'
import { filledButtons } from './shell-audit.mjs'
import { agentTitles, atWork, needsCount, openTerminal, pickedSpace, pickSpace, runCommand, showBoard, showNeeds, showPlan, shownTerminal, spaceOptions, terminalRows } from './frame-steps.mjs'
import { terminalsWalk } from './terminals-walk.mjs'
import { joinWalk, startJoinStub } from './join-walk.mjs'
import { record } from './perf.mjs'

const args = process.argv.slice(2)
const flag = name => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const dist = resolve(flag('--dist') ?? 'dist')
const fakeDaemon = flag('--fake-daemon') && resolve(flag('--fake-daemon'))
// Use two actual Rust runner services and tmux, behind the same data channel.
const workdayRunner = flag('--workday-runner') && resolve(flag('--workday-runner'))
const workdayCli = flag('--workday-cli') && resolve(flag('--workday-cli'))
const joining = args.includes('--join')
if (joining && !workdayRunner) throw new Error('--join needs --workday-runner and --workday-cli')
if (workdayRunner && !workdayCli) throw new Error('--workday-runner requires --workday-cli')
// For a person judging the screens: each one at a desktop and a phone width.
const shots = flag('--screenshots')
const workstationShots = flag('--workstation-screenshots')
const workstationOnly = args.includes('--workstation-only')
// Typing and scrolling in the orchestrator chat and a terminal (measure.mjs),
// written to this file as JSON, for comparing two builds (ov-1510).
const measureFile = flag('--measure')
const measured = {}
if (workstationOnly && !fakeDaemon) throw new Error('--workstation-only needs --fake-daemon')
const echoOnly = args.includes('--echo-only')
if (echoOnly && (!fakeDaemon || workstationOnly || joining)) throw new Error('--echo-only needs --fake-daemon, and is the walk up to the echo')
// Slow the page's CPU by this factor (Chromium's own throttling), to run the
// walk on a slow machine. A slow link is --tunnel-delay, which CI uses.
const throttle = Number(flag('--cpu-throttle') ?? 1)
// Delay each message to and from sshd by this many ms each way, for a slow network.
const delay = Number(flag('--tunnel-delay') ?? 0)
// The scratch sshd's MaxSessions. Below 10, the walk is the low-limit check
// alone (ov-846): panes learn the limit from the first refusal.
const maxSessions = Number(flag('--max-sessions') ?? 10)
// The workspace picker is the frame's palette (⌘O): see frame-steps.mjs.
async function waitForOptions(page, ok, timeout = 60_000) {
  const until = Date.now() + timeout
  for (;;) {
    const options = await spaceOptions(page)
    if (ok(options)) return options
    if (Date.now() > until) throw new Error(`the workspace picker offers ${JSON.stringify(options)}`)
    await page.waitForTimeout(500)
  }
}
// Every screen the walk shows holds at most one filled button (ov-1510). With
// a screenshot directory, each is also saved at phone, tablet and desktop
// widths in both themes, checked the same way at each.
const oneFilled = async (page, name) => {
  const filled = await filledButtons(page)
  if (filled.length > 1) failures.push(`${name} shows ${filled.length} filled buttons: ${JSON.stringify(filled)}`)
}
// `focus` is a selector to keep in view at every width, for a sheet that
// scrolls on a phone.
const shoot = async (page, name, focus) => {
  await oneFilled(page, name)
  const directory = name.startsWith('workstation-') ? workstationShots ?? shots : shots
  if (!directory) return
  const size = page.viewportSize()
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const [width, height] of [[1280, 800], [768, 1024], [320, 640]]) {
      await page.setViewportSize({ width, height })
      await page.waitForTimeout(300)
      if (focus) await page.locator(focus).evaluate(el => el.scrollIntoView({ block: 'center' }))
      await oneFilled(page, `${name} at ${width} ${scheme}`)
      await page.screenshot({ path: join(directory, `${name}-${scheme}-${width}.png`) })
    }
  }
  await page.emulateMedia({ colorScheme: null })
  await page.setViewportSize(size)
}

// The app host this bundle signs for: crates/web's rpId(), from the channel
// stamped into it (Channel::app_host). A local build is canary's.
const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
const origin = `https://${HOST}`

/// The shell's policy, directive by directive (ov-1590), written out here
/// rather than taken from src/headers.ts, so the walk runs under exactly this
/// and a change to any directive, loosening or not, fails the check before the
/// walk starts. Script is the build's one module by its URL; the rest is in
/// shellCsp's comment.
const shellFilesBuilt = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).files
const POLICY = {
  'default-src': "'none'",
  'script-src': `${origin}${shellFilesBuilt['app.js']} 'wasm-unsafe-eval'`,
  'style-src': `${origin}${shellFilesBuilt['app.css']}`,
  'img-src': `${origin}/a/ blob:`,
  'connect-src': "'self'",
  'worker-src': `${origin}/web-push-worker.js`,
  'manifest-src': `${origin}${shellFilesBuilt['app.webmanifest']}`,
  'object-src': "'none'",
  'form-action': "'self' https://api.workos.com",
  'frame-ancestors': "'none'",
  'base-uri': "'none'",
  'require-trusted-types-for': "'script'",
  'trusted-types': 'fc',
  'report-to': 'csp',
  'report-uri': '/csp',
}
/// How the policy `csp` differs from POLICY: one line per directive.
function policyDiffers(csp) {
  const served = {}
  for (const part of (csp ?? '').split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/)
    if (!name) continue
    if (name in served) return [`${name} is given twice`]
    served[name] = sources.join(' ')
  }
  const names = new Set([...Object.keys(POLICY), ...Object.keys(served)])
  return [...names]
    .filter(name => served[name] !== POLICY[name])
    .map(name => `${name} is ${name in served ? JSON.stringify(served[name]) : 'missing'}, not ${name in POLICY ? JSON.stringify(POLICY[name]) : 'absent'}`)
}
// Another child of the parent domain, which must not be able to use the
// passkey (ov-767 acceptance 2).
const SIBLING = HOST === 'app.farcooler.com' ? 'www.farcooler.com' : 'canary.farcooler.com'

const scratch = mkdtempSync(join(tmpdir(), 'fc-csp-'))
// Only the socket's spelling needs shortening on macOS. The runtime and its
// output live in scratch; the short alias is removed with the test.
const alias = workdayRunner && join(scratch, 'sshd-build-box/state/farcoolerd.sock').length > 103
  ? join('/tmp', `fc-${randomUUID().slice(0, 8)}`) : null
if (alias) symlinkSync(scratch, alias, 'dir')
const bundled = join(scratch, 'shell-server.mjs')
await build({ entryPoints: ['test/browser/shell-server.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'error' })
const { shellHandler } = await import(pathToFileURL(bundled).href)

const reports = { csp: [] }
const read = path => {
  try {
    return readFileSync(join(dist, path))
  } catch {
    return null
  }
}
/// How long the stub relay holds `directory/me`, for the slow-start step.
let meDelay = 0
const handle = shellHandler(read, reports, { meDelay: () => meDelay })
/// The relay's join, ceremony-reply and runner-list routes, for the join walk.
const joinStub = joining ? await startJoinStub() : null
/// Signaling, and the runner end of each data channel.
const rtc = await startRtc({ delay })
const CONNECTED = /^Connected directly$/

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
const me = execFileSync('/usr/bin/id', ['-un']).toString().trim()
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
  const started = spawnSync('/usr/sbin/sshd', ['-f', config, '-E', log])
  if (started.status !== 0) {
    core?.kill('SIGINT')
    throw new Error(`sshd did not start: ${started.stderr}`)
  }
  let pid = 0
  for (let i = 0; i < 200 && !pid; i++) {
    pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) || 0 : 0
    if (!pid) await new Promise(r => setTimeout(r, 50))
  }
  if (!pid) {
    core?.kill('SIGINT')
    throw new Error(`sshd wrote no pid; see ${log}`)
  }
  const typedLog = join(dir, 'typed')
  const command = `cd '${dir}' && '${fakeDaemon}' typed ${name}`
  let enrolled = ''
  const reach = await rtc.runner(name, port)
  return {
    name,
    dir,
    pid,
    port,
    core,
    runtime,
    /// The open connections from the data channel to sshd.
    sockets: reach.sockets,
    hostKey,
    log,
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
    /// What the fake daemon was answered, one `<ask id> <option>` a line.
    answers: () => (existsSync(join(dir, 'answers')) ? readFileSync(join(dir, 'answers'), 'utf8').trim().split('\n') : []),
  }
}
let runner = null
/// The second runner, started by the every-runner step.
let second = null
/// The join walk's other browsers.
const extraContexts = []
const extraProfiles = []

const failures = []
const profile = mkdtempSync(join(tmpdir(), 'fc-csp-profile-'))
const violations = []
const errors = []
/// The passkey, carried from launch to launch as an authenticator keeps it.
let credential = null
/// Every assertion a virtual authenticator made: one per touch.
let touches = 0

/// A virtual authenticator on `page`: platform, resident keys, presence
/// simulated (a touch), holding `credential` if there is one. With `prf` it
/// answers the WebAuthn PRF extension, as a passkey manager does (ov-779);
/// without it, as a browser or authenticator with none.
async function authenticator(context, page, prf = false) {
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
async function launch(video, secret, { prf = false, dir = profile } = {}) {
  const args = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']
  if (video) args.push(`--use-file-for-fake-video-capture=${video}`)
  const context = await chromium.launchPersistentContext(dir, { executablePath: process.env.CHROME_PATH, args, permissions: ['camera'], viewport: { width: 1280, height: 800 } })
  await context.route(`${origin}/**`, serve)
  await context.route(`https://${SIBLING}/**`, serve)
  await context.exposeFunction('reportViolation', v => violations.push(v))
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e =>
      window.reportViolation({ directive: e.effectiveDirective, blocked: e.blockedURI, sample: e.sample, source: `${e.sourceFile}:${e.lineNumber}` }),
    )
  })
  // The code on screen is answerable only while its secret half is in the tab's
  // sessionStorage (the page never keeps it in IndexedDB), and a relaunch is a
  // new tab: carry the secret across as the person's own tab would hold it, so
  // the stored code is still the one the fake camera's reply answers.
  if (secret) await context.addInitScript(s => sessionStorage.getItem('fc-reply-secret') ?? sessionStorage.setItem('fc-reply-secret', s), secret)
  if (runner) await context.addInitScript(refusable)
  const page = context.pages()[0] ?? (await context.newPage())
  if (throttle > 1) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: throttle })
  watch(page)
  const passkeys = await authenticator(context, page, prf)
  return { context, page, passkeys }
}

function watch(page) {
  page.on('pageerror', e => errors.push(`page error: ${workdayRunner ? e.stack : e.message}`))
  page.on('console', m => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`)
  })
}

/// `navigator.credentials.get`, made to refuse once as Safari does without a
/// fresh click (NotAllowedError, no prompt) when the page sets
/// `__fcRefuseOnce`. Installed before the page's own script runs.
function refusable() {
  const real = navigator.credentials.get.bind(navigator.credentials)
  navigator.credentials.get = options => {
    if (!globalThis.__fcRefuseOnce) return real(options)
    globalThis.__fcRefuseOnce = false
    return Promise.reject(new DOMException('refused without a click', 'NotAllowedError'))
  }
}

/// Clear everything this origin keeps in `page`'s browser, as the person's
/// "clear site data" or Safari's seven-day rule does.
async function clearSite(context, page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
  // Never detached: detaching any DevTools session on the page takes its
  // virtual authenticators with it (measured: the next create is refused
  // NotSupportedError), and those hold the passkey.
}

/// ov-779: the grants survive storage eviction. On an authenticator with
/// PRF, the sealed copy reaches the relay; once the site's storage is
/// cleared, Use Passkey is one touch and Connect the usual one, with no new
/// passkey and no code.
///
/// All on one launch and one authenticator. Chromium's virtual authenticator
/// keeps a credential's PRF secret to itself: one carried to another
/// authenticator through WebAuthn.getCredentials and addCredential answers no
/// PRF at all (measured, ov-779), and DevTools has no field for it. So the
/// enrollment's runners are written into the device as a taken reply would
/// write them, rather than relaunching for the camera, and a second browser
/// sharing a synced passkey can't be played here: that the same PRF output
/// opens the same copy is test/vault.test.ts's, and that a synced
/// passkey gives the same output on two devices is the passkey provider's,
/// checked on real devices.
/// The eviction walk's passkey, as the relay keys its copy: Sign Out must
/// delete that copy.
let walkCredential = null

async function evictionWalk() {
  credential = null
  await session.context.close()
  session = await launch(null, null, { prf: true })
  const { page } = session
  await page.goto(`${origin}/version.json`)
  await clearSite(session.context, page)
  reports.vaults?.clear()
  // And the earlier walks' pin statements (ov-1597), whose passkey this
  // browser doesn't hold: either would offer Reconnect rather than Make Passkey.
  reports.pins = []
  await page.goto(origin)
  await makePasskey(page)
  const fresh = await device(page)
  const offer = JSON.parse(fresh.offer)
  // The phone's reply, taken: the runner admits the offer's key, and the
  // device keeps the runner and no offer.
  runner.enroll(offer.key_a)
  await edit(page, { offer: null, offerShownAt: null, runners: [{ id: 'r1', label: 'studio', user: me, host_key: runner.hostKey, token: '', why: '' }] })
  const before = (await device(page)).vaulted
  await page.reload()
  await connect(page)
  let enrolled = await device(page)
  const id = enrolled.passkey.id.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  // The copy is saved after the login, not during it: wait for the one with
  // the runner in it.
  const saved = Date.now()
  while (enrolled.vaulted === before && Date.now() - saved < 10_000) enrolled = await device(page)
  if (enrolled.vaulted === before) failures.push('the sealed copy was not saved again once the device had its runner')
  const copy = reports.vaults?.get(id)
  if (!copy) failures.push('no sealed copy reached the relay')
  else {
    const clear = Buffer.from(copy.sealed, 'base64url').toString('latin1')
    if (['studio', runner.hostKey, '"runners"'].some(s => clear.includes(s))) failures.push('the sealed copy holds a runner or host key in the clear')
  }
  console.log(`csp-check: a passkey with PRF sealed its copy, which reached the relay (${reports.vaultSaves} saves)`)

  // A full account refuses the copy: the page says so, and the next touch
  // after there's room saves it again (ov-779 review M1, L2).
  reports.vaults.delete(id)
  reports.vaultFull = true
  await page.reload()
  await connect(page)
  await page.waitForSelector('#copy-note:not([hidden])', { timeout: 10_000 }).catch(() => failures.push('a refused copy wasn’t shown'))
  const said = await page.textContent('#copy-note-text')
  if (!/Sign out of a browser you no longer use/.test(said ?? '')) failures.push(`a full account’s refusal said “${said}”`)
  await shoot(page, 'copy-refused')
  reports.vaultFull = false
  await page.reload()
  await connect(page)
  const healing = Date.now()
  while (!reports.vaults.has(id) && Date.now() - healing < 10_000) await page.waitForTimeout(100)
  if (!reports.vaults.has(id)) failures.push('the copy a full account refused wasn’t saved again at the next touch')
  else console.log('csp-check: a full account’s refusal was shown, and the next touch saved the copy again')
  walkCredential = id

  // The site's storage is cleared: one touch brings the runners back.
  const registrations = reports.registered
  await clearSite(session.context, page)
  if (await device(page)) failures.push('clearing the site left the device behind')
  await page.reload()
  await statusSays(page, 'Reconnect with your passkey')
  await shoot(page, 'restore')
  const at = touches
  await page.click('#status-action')
  await statusSays(page, 'Connect to studio')
  const restoring = touches - at
  const restored = await device(page)
  if (restoring !== 1) failures.push(`restoring cost ${restoring} touches, not 1`)
  if (restored.offer || reports.registered !== registrations || !(await page.isHidden('#enroll'))) failures.push('restoring went through a ceremony')
  if (restored.passkey?.id !== enrolled.passkey.id || !restored.registered) failures.push('the restored device has another passkey, or is not registered')
  await connect(page)
  // The sibling-domain step after this asks for this passkey.
  await session.passkeys.held(enrolled.passkey.id)
  console.log(`csp-check: after the site's storage was cleared, Use Passkey cost ${restoring} touch and no ceremony, and Connect opened the terminal at ${touches - at - restoring} more`)
}

/// The stored device, or an edit to it, through the page's own IndexedDB.
/// Null when there is no database: the open that finds none is aborted, so
/// reading never makes the empty one the page would then fail to set up.
const device = page =>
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
const edit = (page, change) =>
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
const replySecret = page => page.evaluate(() => sessionStorage.getItem('fc-reply-secret'))
const statusSays = (page, text, timeout = 120_000) =>
  page.waitForFunction(
    text => !document.getElementById('status')?.hidden && document.getElementById('status')?.textContent?.includes(text),
    text,
    { timeout },
  )

// The dial ends on a refusal or the work screen. Observe either so an
// unexpected outcome fails when it appears, with the sentence on screen.
async function waitForPinRefusal(page) {
  await page.evaluate(() => new Promise((resolve, reject) => {
    const status = document.getElementById('status')
    const title = document.getElementById('status-title')
    const detail = document.getElementById('status-detail')
    const work = document.getElementById('work')
    const inspect = () => {
      if (!work.hidden) return finish('a terminal opened with the pin altered')
      if (status.hidden) return
      if (title.textContent === 'Sign in to studio') return finish('the altered pin reached Use Passkey')
      if (title.textContent !== 'Can’t connect to studio') return
      if (detail.textContent.includes('host key has changed')) return finish()
      finish(`the altered pin was refused for a different reason: ${detail.textContent}`)
    }
    const observer = new MutationObserver(inspect)
    const watchdog = setTimeout(() => finish(`the altered-pin dial did not finish: ${title.textContent} ${detail.textContent}`), 120_000)
    const finish = problem => {
      observer.disconnect()
      clearTimeout(watchdog)
      if (problem) reject(new Error(problem))
      else resolve()
    }
    observer.observe(status, { attributeFilter: ['hidden'], childList: true, subtree: true })
    observer.observe(work, { attributeFilter: ['hidden'] })
    inspect()
  }))
}

/// The screen waiting for another device, by way of Add Runner when that is
/// what's showing (ov-1490).
const enrolling = async page => {
  await page.waitForSelector('#enroll:not([hidden]), #runner-add:not([hidden])', { timeout: 120_000 })
  if (await page.locator('#runner-add:not([hidden])').count()) await page.click('#join-from-device')
  await page.waitForFunction(() => !document.getElementById('enroll')?.hidden && document.getElementById('offer-fingerprint')?.textContent?.includes('SHA256:'), null, { timeout: 120_000 })
}

/// Make Passkey, from the screen that asks for it, then on to the screen that
/// waits for another device (ov-1490): by way of Add Runner, except in a tab
/// that was already waiting there. With `toDevice` false the browser is new,
/// and Add Runner must be what it opens on.
async function makePasskey(page, toDevice = true) {
  await statusSays(page, 'Make a passkey')
  await page.click('#status-action')
  // Register This Browser: the passkey is asked only from its button (ov-1616).
  await statusSays(page, 'Select Register This Browser')
  await page.click('#status-action')
  if (!toDevice) return void (await page.waitForSelector('#runner-add:not([hidden])', { timeout: 120_000 }))
  await enrolling(page)
}

/// The type and application string of an sk-ecdsa key line: the latter is
/// its passkey's RP ID.
function skKey(line) {
  const blob = Buffer.from(line.split(' ')[1], 'base64')
  let at = 0
  const string = () => {
    const n = blob.readUInt32BE(at)
    const out = blob.subarray(at + 4, at + 4 + n)
    at += 4 + n
    return out
  }
  const fields = [string(), string(), string(), string()]
  return { type: fields[0].toString(), application: fields[3].toString() }
}

/// A device-signed reply with a runner attestation, made by the Rust core.
function signedReply(offer, unsigned = false) {
  return JSON.parse(execFileSync('cargo', ['run', '--quiet', '--manifest-path', '../../crates/web/Cargo.toml',
    '--example', 'ceremony_reply', '--', JSON.stringify(offer), runner.hostKey, me, ...(unsigned ? ['unsigned'] : [])],
    { encoding: 'utf8' }))
}

/// The terminal in front, once its runner has accepted the attach.
const LIVE = '#terminal .terminal-host:not([hidden])[data-attached="true"]'

/// Connect from the button, open the first terminal from the Agents list (the landing is the Board, ov-1778), and
/// wait for it to take focus, which it does as its attach starts; `live` waits for the runner to accept it too.
async function connect(page, live = true) {
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: 120_000 })
  await terminalRows(page).first().click()
  await page.waitForFunction(() => document.activeElement?.closest('#terminal .xterm'), null, { timeout: 30_000 })
  if (live) await page.waitForSelector(LIVE, { timeout: 60_000 })
}

/// Channels sshd has open for sessions from its log: the most at once after
/// log offset `from`, and every refusal logged. A channel is counted from the
/// line that opens it to the line that frees it.
function channels(from = 0) {
  const text = readFileSync(runner.log, 'utf8')
  const held = new Set()
  let peak = 0
  const refused = []
  let at = 0
  for (const line of text.split('\n')) {
    const opened = /channel (\d+): new session|channel (\d+): new \[server-session\]/.exec(line)
    const freed = /channel (\d+): free: server-session/.exec(line) ?? /session open failed, free channel (\d+)/.exec(line)
    if (at >= from) peak = Math.max(peak, held.size)
    if (opened) held.add(opened[1] ?? opened[2])
    else if (freed) held.delete(freed[1])
    // One line for each refusal ("session open failed" follows it).
    if (/no more sessions|administratively prohibited/.test(line)) refused.push(line.trim())
    at += line.length + 1
  }
  return { peak, open: held.size, refused, end: text.length }
}

const sorted = xs => [...xs].sort((a, b) => a - b)
const percentile = (xs, p) => sorted(xs)[Math.min(xs.length - 1, Math.ceil(xs.length * p) - 1)]

/// Ends the walk once the low-limit check has run.
class WalkDone extends Error {}

/// A runner whose sshd allows fewer sessions than the page assumes (ov-846):
/// eight panes opened in a row cost one refusal, the first, and no more. The
/// page says nothing about it.
async function lowLimit(page) {
  const buttons = terminalRows(page)
  const mark = channels().end
  for (let i = 0; i < 8; i++) {
    await buttons.nth(i).click()
    await page.waitForFunction(rowLit, i)
    await page.waitForSelector(LIVE, { timeout: 60_000 })
  }
  await page.waitForTimeout(500)
  const opened = channels(mark)
  if (opened.refused.length < 1) failures.push(`MaxSessions ${maxSessions} refused nothing for eight panes, so the check proved nothing`)
  if (opened.refused.length > 1) failures.push(`${opened.refused.length} refusals for eight panes, and only the first is expected: ${opened.refused[1]}`)
  // A refused session is opened and freed within a few log lines, so the
  // peak may count it once more.
  if (opened.peak > maxSessions + opened.refused.length) failures.push(`eight panes held ${opened.peak} channels at once, and sshd allows ${maxSessions}`)
  const note = await page.evaluate(() => document.querySelector('#pane-note')?.textContent ?? '')
  if (note.trim()) failures.push(`the page said "${note}" about a refusal it recovered from`)
  console.log(`csp-check: eight panes on MaxSessions ${maxSessions}: ${opened.refused.length} refusal, at most ${opened.peak} channels, the page silent`)
}

/// How many `seq 1 2000000` are started at once in the loaded pane.
const LOADS = 4

/// Whether the `i`th terminal row of the Agents list is lit (the page shows it).
const rowLit = i => [...document.querySelectorAll('.g-sidebar .g-agent:not([data-kind="orchestrator"])')][i]?.getAttribute('aria-current') === 'page'

/// Many panes on one connection (ov-774): twelve opened one after another
/// never hold more than ten of sshd's channels, a pane let go of attaches
/// again when it is returned to, Japanese IME text commits once and whole,
/// and a keystroke's echo in one pane stays quick while `seq 1 2000000` fills
/// another.
async function panes(page) {
  const buttons = terminalRows(page)
  const total = await buttons.count()
  if (total !== 12) failures.push(`the runner lists ${total} terminals, not 12`)
  await page.evaluate(() => {
    const fc = (globalThis.__fc = { downs: [], echoes: [], load: [] })
    document.addEventListener('keydown', e => fc.downs.push(e.timeStamp), true)
    // Told by the pane after each chunk is parsed: in front, or hidden.
    globalThis.__fcMeasure = inFront => (inFront ? fc.echoes : fc.load).push(performance.now())
  })
  const mark = channels().end

  for (let i = 0; i < 12; i++) {
    await buttons.nth(i).click()
    await page.waitForFunction(rowLit, i)
    await page.waitForSelector(LIVE, { timeout: 60_000 })
  }
  await page.waitForTimeout(500)
  const opened = channels(mark)
  // A floor, so that a log wording the patterns don't match (peak 0) cannot pass.
  if (opened.peak < 7) failures.push(`sshd's log showed ${opened.peak} channels at most for twelve panes, and at least 7 are expected (a control channel and 6 panes), so the log wording may have changed`)
  if (opened.peak > 10) failures.push(`twelve panes held ${opened.peak} channels at once, and sshd allows 10`)
  if (opened.refused.length) failures.push(`sshd refused a channel: ${opened.refused[0]}`)
  const hosts = await page.evaluate(() => document.querySelectorAll('#terminal .terminal-host').length)
  if (hosts !== 12) failures.push(`${hosts} terminals are on the page, not 12`)
  console.log(`csp-check: twelve panes opened one after another held at most ${opened.peak} of sshd's 10 channels, with ${opened.refused.length} refusals`)

  // The first was let go of for room; going back attaches it again.
  await buttons.nth(0).click()
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await page.waitForTimeout(500)
  const echoes = await page.evaluate(() => __fc.echoes.length)
  await page.keyboard.type('x')
  const back = await page
    .waitForFunction(n => __fc.echoes.length > n, echoes, { timeout: 10_000 })
    .then(
      () => true,
      () => false,
    )
  if (!back) failures.push('a pane that was let go of did not echo after it was returned to')
  else console.log('csp-check: the first pane, let go of for room, attached again and echoed')

  // IME: composition sends nothing, and the commit sends the text once.
  const cdp = await session.context.newCDPSession(page)
  const before = runner.typed()
  for (const text of ['に', 'にほ', '日本']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  await page.waitForTimeout(300)
  const composing = runner.typed().slice(before.length)
  await cdp.send('Input.insertText', { text: '日本語' })
  const deadline = Date.now() + 10_000
  while (runner.typed().length === before.length + composing.length && Date.now() < deadline) await new Promise(r => setTimeout(r, 100))
  await page.waitForTimeout(300)
  const committed = runner.typed().slice(before.length)
  if (composing !== '') failures.push(`composition sent ${JSON.stringify(composing)} before it was committed`)
  if (committed !== '日本語') failures.push(`IME committed ${JSON.stringify(committed)}, not "日本語"`)
  else console.log('csp-check: Japanese IME composition sent nothing, and its commit sent 日本語 once (Chromium; Safari is checked by hand)')

  // A load in one pane, typing in another.
  await buttons.nth(1).click()
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await page.waitForTimeout(500)
  // The command takes about three seconds to print, and a keystroke's echo
  // takes a round trip, so one run would leave too few samples. Four at once
  // make a load four times heavier than the one asked for, for about twelve.
  for (let i = 0; i < LOADS; i++) {
    await page.keyboard.type('seq 1 2000000')
    await page.keyboard.press('Enter')
  }
  await buttons.nth(2).click()
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await page.waitForTimeout(500)
  const started = await page
    .waitForFunction(() => __fc.load.length > 20, null, { timeout: 60_000 })
    .then(
      () => true,
      () => false,
    )
  if (!started) {
    failures.push('the load in the hidden pane never started')
    return
  }
  const samples = []
  let loaded = 0
  for (let i = 0; i < 100; i++) {
    const n = await page.evaluate(() => __fc.echoes.length)
    await page.keyboard.press('a')
    const ok = await page.waitForFunction(n => __fc.echoes.length > n, n, { timeout: 10_000 }).then(
      () => true,
      () => false,
    )
    if (!ok) {
      failures.push('a keystroke under load was never echoed')
      break
    }
    const got = await page.evaluate(n => {
      const down = __fc.downs[__fc.downs.length - 1]
      const load = __fc.load[__fc.load.length - 1] ?? 0
      return { ms: __fc.echoes[n] - down, underLoad: performance.now() - load < 250, chunks: __fc.load.length }
    }, n)
    // The delay asked for (--tunnel-delay, both ways) is the network's.
    samples.push({ ms: got.ms - 2 * delay, underLoad: got.underLoad })
    await page.waitForTimeout(40 + Math.floor(Math.random() * 40))
  }
  const under = samples.filter(s => s.underLoad).map(s => s.ms)
  const load = await page.evaluate(() => ({ chunks: __fc.load.length, first: __fc.load[0], last: __fc.load.at(-1), now: performance.now() }))
  const chunks = load.chunks
  console.log(`csp-check: the load parsed ${chunks} chunks from ${load.first.toFixed(0)} to ${load.last.toFixed(0)} ms, ${(load.now - load.last).toFixed(0)} ms before the last sample`)
  if (under.length < 20) failures.push(`only ${under.length} of ${samples.length} keystrokes were typed while the load was running`)
  else {
    const p95 = percentile(under, 0.95)
    console.log(
      `csp-check: echo while ${LOADS} x seq 1 2000000 ran in another pane, keydown to xterm's parse callback, not paint, with the configured 2 x tunnel delay (${2 * delay} ms) taken off, not a measured one, cpu throttle ${throttle}x: ` +
        `n=${under.length} p50=${percentile(under, 0.5).toFixed(1)} ms p95=${p95.toFixed(1)} ms max=${Math.max(...under).toFixed(1)} ms, ${chunks} chunks of load parsed`,
    )
    // Recorded, not judged here (ov-1773): it measures the machine's load as
    // much as the pane's, and the landing gate's Mac runs at loads of 30 to
    // 66. The Perf workflow judges it against its baseline in perf-baseline.json.
    record('echo', 'keystroke echo under load, p95', Math.round(p95 * 10) / 10, 'ms', `n=${under.length}`)
  }
}

/// Needs You across every runner this browser is enrolled on (ov-861): two
/// real sshds, each in front of a fake daemon with one ask waiting.
/// On reload only the foreground runner needs a touch. The other offers
/// Connect with an explanation. One more touch shows both asks;
/// an answer reaches only the runner the row is on; and with the second runner
/// offline, the first one's ask is still listed after reload.
async function everyRunner(page) {
  second = await startRunner('build-box')
  second.enroll(runner.keyA())
  // build-box also has a blocked agent, which offers only Open.
  writeFileSync(join(second.dir, 'blocked'), '')
  const studio = { id: 'r1', label: 'studio', user: me, host_key: runner.hostKey, token: '', why: '' }
  await edit(page, { runners: [studio] })
  // The previous walk may have used a different granted runner ID.
  await page.goto(origin)
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.waitForFunction(() => Boolean(history.state?.workspaceScope), null, { timeout: 120_000 })
  await edit(page, {
    runners: [
      studio,
      { id: 'r2', label: 'build-box', user: me, host_key: second.hostKey, token: '', why: '' },
    ],
  })
  const deferred = page.locator('.g-needs-runner').filter({ hasText: 'build-box' })
  const connectOther = deferred.getByRole('button', { name: 'Connect', exact: true })
  // Chromium reloads with no history state when the page writes its address
  // as the reload starts, as it does once the runner's name is read: build-box
  // then signed in with no Connect (ov-1888). Here the state is always gone.
  await page.evaluate(() => history.replaceState(null, '', location.href))
  const lost = touches
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await atWork(page, { timeout: 120_000 })
  await showNeeds(page)
  await connectOther.waitFor({ timeout: 60_000 })
  if (touches - lost !== 1) failures.push(`a reload that lost its history state cost ${touches - lost} touches, not 1`)
  const before = touches
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  // The reload was on Needs you, which holds the old work page hidden behind it.
  await atWork(page, { state: 'attached', timeout: 120_000 })
  await showNeeds(page)
  // Glacier's Needs you (ov-1755): a row's data-need is the item's id, after
  // its runner's id and a bar when the runner is behind the one in front, and
  // a runner Needs you can't list is a .g-needs-runner note.
  const named = { '': 'studio', r2: 'build-box' }
  const rows = () => page.$$eval('.g-needs .g-need', rows => rows.map(r => ({
    text: r.querySelector('.g-title')?.textContent ?? '', from: r.dataset.need.includes('|') ? r.dataset.need.split('|')[0] : '',
  }))).then(list => list.map(({ text, from }) => ({ text, runner: named[from] ?? from })))
  const secondCard = page.locator('.g-needs .g-need').nth(1)
  await connectOther.waitFor({ timeout: 60_000 })
  const deferredText = await deferred.evaluate(note => note.firstElementChild?.textContent)
  if (deferredText !== 'build-box is not connected yet. Select Connect, then touch your passkey when your browser asks.') {
    failures.push(`the deferred runner notice says ${JSON.stringify(deferredText)}`)
  }
  if (touches - before !== 1) failures.push(`returning with two runners cost ${touches - before} touches before Connect, expected 1`)
  await connectOther.click()
  await secondCard.waitFor({ timeout: 60_000 })
  const both = await rows()
  const names = both.map(r => r.runner).sort()
  if (JSON.stringify(names) !== JSON.stringify(['build-box', 'build-box', 'studio'])) failures.push(`the rows name ${JSON.stringify(names)}, not both runners`)
  for (const r of both) if (r.text !== `Run the tests on ${r.runner}?` && r.text !== 'Blocked: No disk left on build-box') failures.push(`the ${r.runner} row says ${JSON.stringify(r.text)}`)
  // The list splits by runner, so build-box's ask sits under its group's head.
  const heads = await page.locator('.g-needs .g-need-head').allInnerTexts()
  if (!heads.some(h => h.startsWith('On other runners'))) failures.push(`the list's heads are ${JSON.stringify(heads)}`)
  if (touches - before !== 2) failures.push(`connecting to two runners cost ${touches - before} touches, not 2`)
  if ((await needsCount(page)) !== 3) failures.push(`the Needs you counts ${await needsCount(page)}`)
  await shoot(page, 'every-runner')
  console.log('csp-check: Needs You listed both runners’ asks, each row naming its runner, at one touch each')

  // An item on build-box is opened from build-box. Its Open would go to studio's terminal of the same id, so it isn't
  // offered and 1 does nothing; Enter opens its ticket's card, read from build-box.
  const blocked = page.locator('.g-needs .g-need', { hasText: 'No disk left on build-box' })
  await blocked.locator('.g-need-line').click()
  const ref = blocked.locator('.g-need-ref', { hasText: 'box-1' })
  await ref.waitFor({ timeout: 30_000 })
  const offered = await blocked.locator('.g-need-answers button').allInnerTexts()
  if (offered.length) failures.push(`build-box's blocked item offers ${JSON.stringify(offered)}, which this page can't open`)
  const link = new URL(await ref.evaluate(a => a.href)).searchParams
  if (link.get('runner') !== 'build-box' || link.get('view') !== 'board' || link.get('ticket') !== 'box-1') failures.push(`build-box's ticket links to ${link}`)
  const here = page.url()
  await page.keyboard.press('1')
  await page.waitForTimeout(300)
  if (page.url() !== here) failures.push(`1 on build-box's blocked item went to ${page.url()}`)
  await page.keyboard.press('Enter')
  await page.locator('#detail[open]', { hasText: 'The image is built on build-box.' }).waitFor({ timeout: 30_000 })
    .catch(async () => failures.push(`Enter on build-box's item went to ${page.url()} and its card says ${JSON.stringify(await page.textContent('#detail'))}`))
  await shoot(page, 'other-runner-ticket')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.getElementById('detail').open)
  await page.locator('.g-needs').waitFor({ timeout: 30_000 })
  await listTakesKeys(page, 'the closed ticket')
  console.log("csp-check: build-box's blocked item offered no Open here, and Enter opened its ticket read from build-box")

  // An answer reaches the runner the row is on, and only that one.
  const card = page.locator('.g-needs .g-need', { hasText: 'Run the tests on build-box?' })
  await card.locator('.g-need-line').click()
  await card.getByRole('button', { name: 'Allow' }).click()
  await card.waitFor({ state: 'detached', timeout: 30_000 })
  const left = await rows()
  if (left.length !== 2 || left[0].runner !== 'studio' || left[1].runner !== 'build-box') failures.push(`after answering build-box's ask the list holds ${JSON.stringify(left)}`)
  // The row goes as the answer is sent, not when the runner has it, so wait
  // for build-box's write before reading what each runner was answered.
  for (const end = Date.now() + 30_000; !second.answers().length && Date.now() < end;) await page.waitForTimeout(100)
  if (JSON.stringify(second.answers()) !== JSON.stringify(['ask-build-box allow'])) failures.push(`build-box was answered ${JSON.stringify(second.answers())}`)
  if (runner.answers().length) failures.push(`studio was answered ${JSON.stringify(runner.answers())} for build-box's ask`)
  else console.log('csp-check: an answer reached build-box and not studio')

  // With the second runner offline, the first's ask stays visible on reload.
  spawnSync('/bin/kill', [String(second.pid)])
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  // The reload was on Needs you, which holds the old work page hidden behind it: connected is the work page attached, not visible.
  await atWork(page, { state: 'attached', timeout: 120_000 })
  await showNeeds(page)
  await page.waitForFunction(() => document.querySelector('.g-needs-runner')?.textContent?.includes('build-box'), null, { timeout: 60_000 })
  // Studio's own list is read over its own connection, and may land after the note.
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 1, null, { timeout: 60_000 })
  const note = await page.locator('.g-needs-runner span').first().textContent()
  const kept = await rows()
  if (kept.length !== 1 || kept[0].runner !== 'studio') failures.push(`with build-box unreachable the list holds ${JSON.stringify(kept)}`)
  if (!(await page.locator('.g-needs-runner button', { hasText: /^(Connect|Reconnect)$/ }).count())) failures.push(`the note for the unreachable runner has no Connect button: ${note}`)
  await shoot(page, 'runner-unreachable')
  console.log(`csp-check: with build-box offline, studio's ask stayed listed and the page said "${note.trim()}"`)
}

/// One runner, three workspaces (ov-871, ov-1445). The fake daemon's Main workspace has
/// twelve shells, one ask and the plan's Frosted window plane; its Billing has
/// a shell, an agent, an ask, a decision on a card, and a plan with a ticket and
/// its builder on that card. Sandbox has no terminals. The page uses the real sshd.
async function workspaceWalk(page) {
  writeFileSync(join(runner.dir, 'billing'), '')
  await edit(page, { runners: [{ id: 'r1', label: 'studio', user: me, host_key: runner.hostKey, token: '', why: '' }] })
  await page.evaluate(() => localStorage.clear())
  await page.goto(origin)
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: 120_000 })
  const titles = () => agentTitles(page)
  const picker = () => spaceOptions(page)
  // Needs you is every workspace's (ov-1755: the one place that lists everything waiting on the owner).
  const rows = () => page.$$eval('.g-needs .g-need .g-title', r => r.map(x => x.textContent))
  const everything = ['Run the tests on studio?', 'Run the invoice tests?', 'Which invoice format first?']
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  // Billing's agent first, then its shell: the Agents list's order (ov-1778).
  const billing = ['billing agent', 'billing shell']

  // Main is showing: its twelve shells, and nothing of Billing's.
  // The picker names each workspace and counts nothing: what waits is counted on Needs you, across them all (ov-1755).
  await waitForOptions(page, options => options.includes('Billing · Studio'))
  if (!same(await picker(), ['Main · Studio', 'Billing · Studio', 'Sandbox · Studio'])) failures.push(`the picker says ${JSON.stringify(await picker())}`)
  const main = await titles()
  if (main.length !== 12 || main.some(t => /billing/.test(t))) failures.push(`Main lists ${JSON.stringify(main)}`)

  await pickSpace(page, 'Sandbox · Studio')
  // No orchestrator and no terminals is Sandbox's first run (ov-1751 §4): the pane takes over its landing, the
  // Board. The old Terminals page and its empty-workspace notice (#pane-note) are gone from under the frame
  // (ov-1778): Sandbox's Agents list is empty and the old terminal pane stays hidden. Commands is the palette's.
  await page.waitForFunction(() => document.querySelector('.g-shell')?.getAttribute('data-pane') === 'takeover', null, { timeout: 30_000 })
  if ((await titles()).length || !(await page.locator('#pane').isHidden())) {
    failures.push(`the empty workspace lists ${JSON.stringify(await titles())} or shows the old Terminals page`)
  }
  await showNeeds(page)
  await runCommand(page, 'Commands')
  await page.locator('#workspace-commands').getByRole('button', { name: 'New Terminal', exact: true }).click()
  await page.locator('#start-work[open]').getByRole('button', { name: 'New Worktree' }).waitFor()
  await page.click('#work-done')

  await pickSpace(page, 'Main · Studio')
  await showNeeds(page)
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 3, null, { timeout: 30_000 })
  if (!same(await rows(), everything)) failures.push(`Needs You lists ${JSON.stringify(await rows())} on Main`)
  // The sidebar's count is the runner's: every workspace's asks. The footer count is gone (ov-1755).
  if ((await needsCount(page)) !== 3) failures.push(`Main's Needs you counts ${await needsCount(page)}, not the fleet's 3`)
  if (await page.$('#bar-count')) failures.push('the footer still counts what needs you')
  await showPlan(page)
  // Main's one initiative has nothing moving, so the column folds it into its quiet line.
  await page.waitForFunction(() => document.getElementById('plan')?.textContent?.includes('Nothing moving: Visual language'), null, { timeout: 30_000 })
  if ((await page.textContent('#plan')).includes('Invoices')) failures.push("Main's plan shows Billing's theme")
  console.log('csp-check: Main showed its twelve terminals and its plan, and Needs you every workspace\'s three items. Sandbox was on its first run, the pane over its Board and no Terminals page.')
  await shoot(page, 'workspace-main')

  // Billing: its own terminals, Needs You and plan.
  await pickSpace(page, 'Billing · Studio')
  await page.waitForFunction(() => document.querySelector('#plan')?.textContent?.includes('PDF export'), null, { timeout: 30_000 })
  const plan = await page.textContent('#plan')
  if (plan.includes('Visual language') || !plan.includes('Invoice export') || (await page.$('.plan-board'))) failures.push(`Billing's plan reads ${JSON.stringify(plan.slice(0, 200))}`)
  await planColumnWalk(page)
  // The plan's Needs You quote opened a split; with that section gone (ov-1755) there is one only if something else opened it.
  if (await page.locator('#close-split').isVisible()) await page.click('#close-split')
  await showNeeds(page)
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 3, null, { timeout: 30_000 })
  if (!same(await rows(), everything)) failures.push(`Needs You lists ${JSON.stringify(await rows())} on Billing`)
  if ((await needsCount(page)) !== 3) failures.push(`Billing's Needs you counts ${await needsCount(page)}, not the fleet's 3`)
  await shoot(page, 'workspace-needs')
  await openTerminal(page, 'billing shell')
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  if (!same(await titles(), billing)) failures.push(`Billing lists ${JSON.stringify(await titles())}`)
  console.log('csp-check: picking Billing swapped the terminals and the plan, and opened its first terminal; Needs you still listed all three')
  await shoot(page, 'workspace-billing')

  // The workspace pick is retained when returning to the app without a deep link.
  await page.goto(origin)
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: 120_000 })
  if (!(await pickedSpace(page)) || !same(await titles(), billing)) failures.push('the pick was not remembered')
  else console.log('csp-check: the pick survived a reload')
}

/// The plan column (ov-875), on Billing's plan: its initiative with progress
/// and Next, its builder (with its ticket count) and the ticket once, in its pipeline stage, the key in monospace,
/// no Needs You section (ov-1755), a ticket opening its card, and an agent opening its terminal.
async function planColumnWalk(page) {
  const text = async sel => (await page.locator(sel).allTextContents()).map(t => t.replace(/\s+/g, ' ').trim())
  const init = await text('#plan .plan-initiative')
  if (init.length !== 1 || !init[0].includes('Invoices') || !init[0].includes('1 of 2') || !init[0].includes('Next: PDF export')) failures.push(`the initiative reads ${JSON.stringify(init)}`)
  if ((await page.getAttribute('#plan .plan-init', 'title')) !== null && (await page.getAttribute('#plan .plan-init', 'title')) === '') failures.push('the initiative has an empty title')
  const agent = (await text('#plan .plan-agent'))[0] ?? ''
  if (!agent.includes('Builder') || !agent.includes('Writing the PDF') || !agent.includes('5 min') || !agent.includes('1 pipeline ticket assigned') || agent.includes('bil-7')) failures.push(`the builder reads ${JSON.stringify(agent)}`)
  const tickets = await page.locator('#plan .plan-ticket').count()
  if (tickets !== 1) failures.push(`bil-7 is listed ${tickets} times`)
  // ov-895: the roster names the agent and counts its tickets; the ticket
  // itself is listed once, in its own pipeline stage.
  const staged = await text('#plan .plan-stage[data-stage="building"] .plan-ticket')
  if (staged.length !== 1 || !staged[0].includes('bil-7')) failures.push(`the Building stage lists ${JSON.stringify(staged)}`)
  const font = await page.locator('#plan .plan-key').first().evaluate(el => getComputedStyle(el).fontFamily)
  if (!/mono|Menlo/i.test(font)) failures.push(`the ticket's key is set in ${font}`)
  if (await page.locator('#plan hr, #plan [class*="stop" i], #plan [class*="assign" i]').count()) failures.push('the plan has a rule, Stop or Assign')
  const flat = await page.evaluate(() => [...document.querySelectorAll('#plan *')].some(el => getComputedStyle(el).borderBottomWidth !== '0px' && getComputedStyle(el).borderBottomStyle !== 'none' && el.tagName !== 'INPUT' && !el.closest('button')))
  if (flat) failures.push('something in the plan draws a rule')
  console.log('csp-check: the plan column showed the initiative with its progress and Next, the builder with its one ticket, the key in monospace, and no rules')

  // The plan's Needs You section is gone (ov-1755): what waits is on Needs you alone.
  if (await page.locator('#plan .plan-need').count()) failures.push('the plan still lists what needs you')

  // A ticket opens its card; the sheet closes back to the plan.
  await showPlan(page)
  await page.locator('#plan .plan-ticket').first().click()
  await page.waitForSelector('#detail[open] .detail-note', { timeout: 30_000 })
  if (!(await page.textContent('#detail')).includes('bil-7')) failures.push("the ticket's card sheet is not bil-7's")
  await page.click('#detail-close')
  await page.waitForFunction(() => !document.getElementById('detail').open)

  // An agent opens its terminal.
  await showPlan(page)
  await page.locator('#plan .plan-agent-head').first().click()
  await page.waitForFunction(() => document.querySelector('.g-sidebar .g-agent[aria-current="page"]')?.textContent.trim() === 'billing shell', null, { timeout: 30_000 })
  console.log('csp-check: a ticket opened its card and the builder opened its terminal')
  await showPlan(page)
  await shoot(page, 'workspace-plan')
}

/// ov-1445: real WASM projection, two pane streams and one authenticated session.
async function workstationWalk(page) {
  const assert = (ok, message) => { if (!ok) throw new Error(message) }
  const palette = page.locator('#workspace-commands')
  const main = page.locator('#workspace-main')
  const side = page.locator('#workspace-side')
  const draft = side.getByRole('textbox', { name: 'Message', exact: true })
  const focus = async slot => page.waitForFunction(slot => document.getElementById(`workspace-${slot}`)?.dataset.focused === 'true', slot)
  const commands = () => runCommand(page, 'Commands')
  const action = label => palette.getByRole('button', { name: new RegExp(`^${label}`) })

  await openTerminal(page, 'billing shell')
  await commands()
  await action('Split Pane').click()
  await focus('side')
  await openTerminal(page, 'billing agent')
  await side.getByRole('button', { name: 'Raw Terminal' }).click()
  await side.locator('.xterm').waitFor()
  await page.waitForSelector('#side-stage [data-attached="true"]:not([hidden])')
  assert(await main.locator('.xterm').isVisible(), 'the main terminal disappeared after splitting')
  if (measureFile) {
    // Echoed lines give the terminal scrollback to scroll through.
    const keys = main.locator('.xterm-helper-textarea')
    await keys.focus()
    for (let i = 0; i < 80; i++) {
      await page.keyboard.type(`line ${i}`)
      await page.keyboard.press('Enter')
    }
    await page.waitForTimeout(500)
    measured.terminalTyping = await typing(page, keys, 'the quick brown fox jumps over the lazy dog 0123456789')
    measured.terminalScroll = await scrolling(page, main.locator('.xterm'))
  }

  await main.locator('.xterm').click()
  await focus('main')
  await page.keyboard.press('Alt+Shift+F')
  assert(await main.getAttribute('data-focused') === 'true', 'the shortcut stole focus from xterm')
  await main.focus()
  await page.keyboard.press('Alt+Shift+F')
  await focus('side')

  await commands()
  await action('Keyboard Shortcuts').click()
  const shortcut = palette.getByRole('textbox', { name: 'Focus Other Pane', exact: true })
  // J is Tickets on Screen's, so it is refused until that command gives it up.
  await shortcut.fill('J')
  await shortcut.press('Tab')
  await palette.getByText('That shortcut is already assigned.').waitFor()
  await shortcut.fill('Q')
  await shortcut.press('Tab')
  await palette.getByRole('button', { name: 'Close', exact: true }).click()
  await side.focus()
  await page.keyboard.press('Alt+Shift+Q')
  await focus('main')

  await showPlan(page)
  await page.locator('#plan .plan-ticket').waitFor()
  // The orchestrator into its pane, as the old footer's Orchestrator did: the palette's now (ov-1778). Billing's agent
  // holds the seat; opening its row would put it in the page as a terminal, a history entry of its own.
  await runCommand(page, 'Orchestrator')
  await side.getByRole('button', { name: 'Chat', exact: true }).click()
  if (measureFile) {
    measured.chatTyping = await typing(page, draft, 'the quick brown fox jumps over the lazy dog 0123456789')
    await draft.fill('')
    writeFileSync(measureFile, JSON.stringify(measured, null, 2) + '\n')
    console.log(`csp-check: measured typing and scrolling into ${measureFile}`)
  }
  await draft.fill('Keep the invoice export draft here.')
  await side.locator('.bubble').first().waitFor()
  await shoot(page, 'workstation-plan')
  await showBoard(page)
  // The Board's list is Glacier's (ov-1756): a ticket is a row of its listbox; an opened ticket is the old board's card.
  const board = page.locator('#board')
  const row = page.locator('.g-board .g-ticket[data-ticket="bil-7"]', { hasText: 'Invoice export' })
  await row.waitFor()
  await shoot(page, 'workstation-board')
  await row.click()
  await board.getByRole('heading', { name: 'Invoice export', exact: true }).waitFor()
  assert(await draft.inputValue() === 'Keep the invoice export draft here.', 'the board ticket hid the orchestrator draft')
  await page.goBack()
  await row.waitFor()
  await page.goBack()
  await page.locator('#plan .plan-ticket').waitFor()
  await page.setViewportSize({ width: 390, height: 560 })
  // On a phone the frame has a tab bar and no beside pane: the page fits, and Home is the orchestrator, with its draft.
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the phone page scrolls sideways')
  await page.locator('.g-tabbar').waitFor()
  await draft.waitFor({ state: 'hidden' }).catch(() => assert(false, 'the phone showed the orchestrator beside the page'))
  await page.locator('.g-tabbar a').filter({ hasText: /^Home/ }).click()
  await draft.waitFor()
  assert(await draft.inputValue() === 'Keep the invoice export draft here.', 'Home lost the orchestrator draft')
  await showPlan(page)
  // While a card or a sheet is up on a phone the orchestrator's pane is not drawn; its draft is still the one it was.
  const kept = side.locator('.chat-input')

  const plan = page.locator('#plan')
  const position = await plan.evaluate(el => {
    el.scrollTop = 85
    return el.scrollTop
  })
  assert(position > 0, 'the narrow Plan fixture has no scroll position to restore')
  await page.waitForFunction(position => {
    const prefix = 'fc-workspace:'
    return Object.keys(localStorage).some(key => key.startsWith(prefix) && key.includes(':scroll:') &&
      key.includes('"plan"') && localStorage.getItem(key) === String(position))
  }, position)
  // The click scrolls the ticket into view itself. Use its keyboard action
  // with preventScroll to preserve the position being tested.
  await page.locator('#plan .plan-ticket').first().evaluate(button => button.focus({ preventScroll: true }))
  await page.keyboard.press('Enter')
  await page.locator('#detail[open] .detail-note').waitFor()
  assert(await kept.inputValue() === 'Keep the invoice export draft here.', 'ticket lost the orchestrator draft')
  await runCommand(page, 'Workflow Runs')
  await page.locator('#workflow-runs[open]').getByText('No workflow runs.').waitFor()
  assert(await kept.inputValue() === 'Keep the invoice export draft here.', 'workflow lost the orchestrator draft')
  await oneFilled(page, 'workflow runs')
  await page.goBack()
  await page.locator('#detail[open]').waitFor()
  await page.goBack()
  await page.locator('#plan .plan-ticket').waitFor()
  await page.waitForFunction(position => document.getElementById('plan').scrollTop === position, position)
  await page.goForward()
  await page.locator('#detail[open]').waitFor()
  await page.goForward()
  await page.locator('#workflow-runs[open]').getByText('No workflow runs.').waitFor()

  // The reload is checked beside the pane again: a phone shows one of the two at a time.
  await page.setViewportSize({ width: 1280, height: 800 })
  await main.focus()
  const before = touches
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.locator('#workflow-runs[open]').getByText('No workflow runs.').waitFor()
  await draft.waitFor()
  assert(await draft.inputValue() === 'Keep the invoice export draft here.', 'reload lost the orchestrator draft')
  assert(await main.getAttribute('data-focused') === 'true', 'reload lost the focused pane')
  assert(touches - before === 1, 'restoring two panes needed more than one passkey touch')
  await main.focus()
  await page.keyboard.press('Alt+Shift+Q')
  await focus('side')
  await page.click('#close-split')
  await openTerminal(page, 'billing shell')
  const billing = await pickedSpace(page)
  await pickSpace(page, (await spaceOptions(page))[0])
  await page.goBack()
  await page.waitForFunction(id => document.querySelector('.g-shell')?.dataset.workspace === id, billing)
  await page.goForward()
  await page.waitForFunction(id => document.querySelector('.g-shell')?.dataset.workspace !== id, billing)
  await page.goBack()
  await page.setViewportSize({ width: 1280, height: 800 })
  console.log('csp-check: split, pane focus, palette and remapping, history and draft restoration passed')
}

/// Needs you has the keyboard as it shows, with no click or Tab: J moves the open item and K moves it back.
async function listTakesKeys(page, how) {
  await page.locator('.g-need[data-open]').waitFor({ timeout: 30_000 })
  const open = () => page.locator('.g-need[data-open]').getAttribute('data-need')
  const first = await open()
  // The open item may be the last one, where only K moves.
  await page.keyboard.press('j')
  if ((await open()) === first) await page.keyboard.press('k')
  if ((await open()) === first) {
    failures.push(`after ${how}, J and K did nothing on Needs you; the focus is on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`)
  }
}

/// A card's detail (ov-871), after `workspaceWalk`, on Billing. Needs you
/// is Glacier's (ov-1755): Enter on an item opens its ticket on the Board, and
/// its answers are the row's own; the card's sheet opens from the plan.
async function detailWalk(page) {
  // From a Needs You item: Enter opens its ticket.
  await showNeeds(page)
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 3, null, { timeout: 30_000 })
  // Loaded on it, as a person comes back to the page.
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 3, null, { timeout: 120_000 })
  await listTakesKeys(page, 'a reload')
  await showPlan(page)
  await page.keyboard.press('g')
  await page.keyboard.press('i')
  await listTakesKeys(page, 'G then I')
  await showPlan(page)
  await page.locator('.g-sidebar').getByRole('link', { name: /Needs you/ }).click()
  await listTakesKeys(page, 'the sidebar')
  const decision = page.locator('.g-needs .g-need', { hasText: 'Which invoice format first?' })
  await decision.locator('.g-need-line').click()
  await decision.locator('.g-need-ref', { hasText: 'bil-7' }).waitFor({ timeout: 30_000 })
  // The ticket itself is drawn, on its own workspace's Board: from Billing, and from Main, which goes to Billing. Back
  // returns to Needs you in the workspace it was opened from.
  const ownBoard = await pickedSpace(page)
  for (const from of ['Billing · Studio', 'Main · Studio']) {
    await pickSpace(page, from)
    await showNeeds(page)
    const space = await pickedSpace(page)
    await decision.locator('.g-need-line').click()
    await page.keyboard.press('Enter')
    const ticket = page.locator('#board .board-ticket')
    await ticket.waitFor({ timeout: 30_000 }).catch(() => {})
    const drawn = await ticket.isVisible() ? await ticket.innerText() : await page.locator('.g-page').innerText()
    for (const word of ['bil-7', 'Invoice export', 'Customers download an invoice as a file.', 'A PDF opens in Preview']) {
      if (!drawn.includes(word)) failures.push(`Enter on bil-7's question from ${from} went to ${page.url()} and drew ${JSON.stringify(drawn.slice(0, 300))}`)
    }
    await page.waitForFunction(id => document.querySelector('.g-shell').dataset.workspace === id, ownBoard, { timeout: 30_000 })
      .catch(() => failures.push(`bil-7 opened from ${from} in another workspace than its own`))
    await shoot(page, `needs-ticket-${from.split(' ')[0].toLowerCase()}`)
    await page.goBack()
    await page.locator('.g-needs').waitFor({ timeout: 30_000 })
    await page.waitForFunction(id => document.querySelector('.g-shell').dataset.workspace === id, space, { timeout: 30_000 })
      .catch(() => failures.push(`Back from bil-7 didn't return to ${from}`))
  }
  await pickSpace(page, 'Billing · Studio')

  // From a ticket on the plan: the card's sheet, its words, its answer, a note.
  await showPlan(page)
  const ticket = page.locator('#plan .plan-ticket', { hasText: 'bil-7' })
  await ticket.waitFor({ timeout: 30_000 })
  await ticket.click()
  await page.waitForSelector('#detail[open] .detail-note', { timeout: 30_000 })
  const sheet = await page.textContent('#detail')
  for (const word of ['bil-7', 'Invoice export', 'In Progress', 'Customers download an invoice as a file.', 'A PDF opens in Preview', 'PDF or CSV first?', 'Waiting on You'])
    if (!sheet.includes(word)) failures.push(`the card's sheet lacks ${JSON.stringify(word)}`)
  if (!(await page.locator('#detail .detail-answers').getByRole('button', { name: 'PDF' }).count())) failures.push("the card's sheet has no PDF button")
  await shoot(page, 'workspace-detail')
  await page.fill('#detail-note', 'Looks right')
  await page.click('#detail-add')
  await waitForFile(join(runner.dir, 'notes'), '6 Looks right')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.getElementById('detail').open)
  if (!(await page.evaluate(() => !!document.activeElement?.closest('#plan .plan-ticket')))) {
    failures.push(`closing the sheet left focus on ${JSON.stringify(await page.evaluate(() => document.activeElement?.textContent))}, not the ticket that opened it`)
  }
  console.log('csp-check: Enter on a Needs you item opened its ticket; a plan ticket opened its card, a note reached the runner, and closing it put focus back')

  // Answered on Needs you: the row's own answer reaches the runner, and the row goes without a read.
  // The list is read again after the answer, and brings a blocked agent with it.
  writeFileSync(join(runner.dir, 'blocked'), '')
  await showNeeds(page)
  await decision.locator('.g-need-line').click()
  await decision.getByRole('button', { name: 'PDF' }).click()
  await waitForFile(join(runner.dir, 'notes'), '4 PDF')
  await decision.waitFor({ state: 'detached', timeout: 30_000 })
  const blocked = page.locator('.g-needs .g-need', { hasText: 'No disk left on studio' })
  await blocked.waitFor({ timeout: 30_000 })
  if ((await needsCount(page)) !== 3) failures.push(`after the answer Needs you counts ${await needsCount(page)}, not 3`)
  console.log('csp-check: the PDF answer on Needs you reached the runner and its row went')

  // The app's own tick moves the ages while the screen stays open: three days later by the page's clock, with nothing new
  // from the runner, the blocked agent's age says so.
  const age = blocked.locator('.g-age')
  await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 3 * 86_400_000; window.realNow = real })
  const was = await age.innerText()
  await page.waitForFunction(([id, was]) => document.querySelector(`.g-need[data-need="${id}"] .g-age`)?.textContent !== was,
    [await blocked.getAttribute('data-need'), was], { timeout: 30_000 }).catch(() => failures.push(`an age stayed ${JSON.stringify(was)} for three days`))
  await page.evaluate(() => { Date.now = window.realNow })

  // The blocked agent is in Billing. From Main, its Open goes to its terminal there.
  const billing = await pickedSpace(page)
  await pickSpace(page, 'Main · Studio')
  await showNeeds(page)
  await blocked.locator('.g-need-line').click()
  await blocked.getByRole('button', { name: 'Open' }).waitFor({ timeout: 30_000 })
  await page.keyboard.press('1')
  await page.waitForFunction(() => document.querySelector('.g-sidebar .g-agent[aria-current="page"]')?.textContent.trim() === 'billing shell', null, { timeout: 30_000 })
    .catch(() => failures.push(`Open from Main went to ${page.url()}, not Billing's shell`))
  if ((await pickedSpace(page)) !== billing) failures.push("Open from Main didn't go to Billing")
  rmSync(join(runner.dir, 'blocked'))
  console.log('csp-check: Enter drew the ticket from its own workspace and from Main, and Open went from Main to a terminal in Billing')
  await openTerminal(page, 'billing shell')
}

/// An agent's conversation and its images (ov-871), after `workspaceWalk`.
async function imageWalk(page) {
  await openTerminal(page, 'billing agent')
  await page.waitForSelector('.chat-host:not([hidden]) .bubble', { timeout: 30_000 })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const chooser = page.waitForEvent('filechooser')
  await page.click('.chat-host:not([hidden]) .chat-attach')
  await (await chooser).setFiles([{ name: 'pixel.png', mimeType: 'image/png', buffer: png }])
  await page.evaluate(async b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    const pasted = new DataTransfer()
    pasted.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
    document.querySelector('.chat-host:not([hidden]) .chat-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: pasted, bubbles: true, cancelable: true }))
    const dropped = new DataTransfer()
    dropped.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }))
    document.querySelector('.chat-host:not([hidden])').dispatchEvent(new DragEvent('drop', { dataTransfer: dropped, bubbles: true, cancelable: true }))
  }, png.toString('base64'))
  await page.waitForFunction(() => document.querySelectorAll('.chat-host:not([hidden]) .chat-thumb').length === 3)
  await shoot(page, 'workspace-images')
  await page.fill('.chat-host:not([hidden]) .chat-input', 'What is in these?')
  await page.press('.chat-host:not([hidden]) .chat-input', 'Enter')
  await waitForFile(join(runner.dir, 'composed'), 'What is in these?')
  await waitForFile(join(runner.dir, 'images'), `image/png ${png.length}`)
  // The runner has the message once its file says so; the page clears the thumbnails when the answer arrives.
  await page.waitForFunction(() => !document.querySelector('.chat-host:not([hidden]) .chat-thumb'), null, { timeout: 30_000 })
  const images = readFileSync(join(runner.dir, 'images'), 'utf8').trim().split('\n')
  if (images.length !== 3 || images.some(i => i !== `image/png ${png.length}`)) failures.push(`the runner got images ${JSON.stringify(images)}`)
  else console.log('csp-check: an attached, a pasted and a dropped image reached the agent with the words as one compose')
  // Past the runner's limit (no compose_upload here: 900 KiB together): refused, nothing sent.
  const big = page.waitForEvent('filechooser')
  await page.click('.chat-host:not([hidden]) .chat-attach')
  await (await big).setFiles([{ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(1024 * 1024, 1) }])
  await page.waitForFunction(() => document.querySelector('.chat-host:not([hidden]) .chat-problem')?.textContent?.includes('too large'), null, { timeout: 10_000 })
  if (await page.locator('.chat-host:not([hidden]) .chat-thumb').count()) failures.push('an image past the limit waited to be sent')
  else console.log('csp-check: an image past the runner’s limit was refused with a sentence')
}

/// An agent's view switch (ov-871), after `imageWalk`, on the same agent.
async function switchWalk(page) {
  if ((await page.getAttribute('#view-conversation', 'aria-pressed')) !== 'true' || (await page.isHidden('#pane-bar'))) failures.push('an agent did not open as its conversation with the view switch')
  await page.click('#view-terminal')
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  if (await page.locator('.chat-host:not([hidden])').count()) failures.push('the conversation stayed in front of the terminal')
  if ((await page.getAttribute('#view-terminal', 'aria-pressed')) !== 'true') failures.push('the switch does not say Terminal')
  const before = runner.typed()
  await page.keyboard.type('whoami')
  const deadline = Date.now() + 30_000
  while (!runner.typed().endsWith('whoami') && Date.now() < deadline) await new Promise(r => setTimeout(r, 100))
  if (!runner.typed().endsWith('whoami')) failures.push(`the agent's terminal got ${JSON.stringify(runner.typed().slice(before.length))}`)
  await shoot(page, 'workspace-agent-terminal')
  await page.click('#view-conversation')
  await page.waitForSelector('.chat-host:not([hidden]) .bubble', { timeout: 30_000 })
  if (await page.locator('#terminal .terminal-host:not(.chat-host):not([hidden])[data-attached="true"]').count()) failures.push('the terminal kept its channel after switching back to the conversation')
  console.log('csp-check: an agent switched from its conversation to its terminal, took keystrokes there, and came back')
  await shoot(page, 'workspace-agent')
}

/// Wait for a file the fake daemon writes to hold `text` on a line.
async function waitForFile(path, text) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (existsSync(path) && readFileSync(path, 'utf8').split('\n').includes(text)) return
    await new Promise(r => setTimeout(r, 100))
  }
  failures.push(`${path.split('/').pop()} never held ${JSON.stringify(text)}`)
}

async function remoteWorkday({ context, page, passkeys }) {
  const wait = { timeout: 30_000 }
  const assert = (ok, message) => { if (!ok) throw new Error(message) }
  async function approve(target) {
    await enrolling(page)
    if (!(await page.locator('#cli-offer').isVisible())) {
      await page.getByText('Approve from the runner CLI', { exact: true }).click()
    }
    const offer = await page.locator('#cli-offer').inputValue()
    const cli = spawnSync(workdayCli, ['enroll-browser', '--account', 'acct-test', '--label', target.name, '--user', me,
      '--host-key', readFileSync(join(target.dir, 'host.pub'), 'utf8').trim()], {
      input: `${offer}\nyes\n`,
      encoding: 'utf8',
      env: { ...process.env, FARCOOLER_HOME: target.runtime },
      timeout: 30_000,
    })
    assert(cli.status === 0, `CLI enrollment failed: ${cli.stderr?.trim().replaceAll("\n", " ") || cli.error}`)
    const code = cli.stderr.match(/compare this code: (\S+)/)?.[1]
    assert(code, 'CLI printed the comparison code')
    await page.locator('#cli-reply').fill(cli.stdout.trim())
    await page.locator('#cli-compare').click()
    await page.locator('#compare:not([hidden])').waitFor(wait)
    assert((await page.textContent('#compare-code')).replace(/\s/g, '') === code, 'CLI comparison code')
    await page.click('#compare-yes')
  }
  async function connectRunner(tab, label) {
    await statusSays(tab, `Connect to ${label}`)
    await tab.click('#status-action')
    // Attached, not visible: a runner just added lands on Needs you, whose screen holds the old page unshown (ov-1755).
    await atWork(tab, { ...wait, state: 'attached' })
    await tab.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
    await tab.locator('#runtime-health').filter({ hasText: /^Runner healthy$/ }).waitFor({ ...wait, state: 'attached' })
  }

  await page.goto(origin)
  await makePasskey(page)
  await approve(runner)
  await connectRunner(page, 'studio')
  console.log('workday: new browser accepted a directly transferred enrollment and opened a runner')

  second = await startRunner('build-box')
  await runCommand(page, 'Add Runner')
  await approve(second)
  // The runner just added is the one offered next (ov-1490).
  await connectRunner(page, 'build-box')
  // The runner switcher is the same kind of select as the workspace picker.
  // It is in the runner's sheet (ov-1778).
  async function switchRunner(label) {
    await runCommand(page, 'Runner')
    await page.getByRole('combobox', { name: 'Switch Runner' }).click()
    await page.getByRole('option', { name: label, exact: true }).click()
    await page.getByRole('listbox').waitFor({ state: 'detached' })
    await connectRunner(page, label)
  }
  await switchRunner('studio')
  await switchRunner('build-box')

  const work = page.getByRole('dialog', { name: 'New Terminal' })
  async function chooseCheckout() {
    await runCommand(page, 'New Terminal')
    await work.getByLabel('Repository').selectOption({ label: 'workday' })
    const worktree = work.getByLabel('Worktree', { exact: true })
    const checkout = await worktree.locator('option').filter({ hasText: 'Review checkout' }).getAttribute('value')
    await worktree.selectOption(checkout)
  }
  await chooseCheckout()
  await work.getByLabel('Terminal Type').selectOption('codex')
  await work.getByRole('button', { name: 'Start Terminal' }).click()
  await work.waitFor({ state: 'hidden', ...wait })
  await page.locator('#terminal-name').filter({ hasText: /^Codex$/ }).waitFor(wait)
  const started = new URL(page.url()).searchParams.get('terminal')
  assert(started, 'the new agent was selected')

  // Keep a live tmux pane so the runner has an inventory to read on each poll.
  const inventoryUnavailable = join(second.dir, 'tmux-inventory-unavailable')
  const healthTouches = touches
  writeFileSync(inventoryUnavailable, '')
  try {
    await page.locator('#runtime-health').filter({ hasText: /^Runner degraded\. Check tmux on this runner\.$/ }).waitFor({ ...wait, state: 'attached' })
    await page.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
  } finally {
    unlinkSync(inventoryUnavailable)
  }
  await page.locator('#runtime-health').filter({ hasText: /^Runner healthy$/ }).waitFor({ ...wait, state: 'attached' })
  assert(touches === healthTouches, 'runner health changed without a new passkey sign-in')
  console.log('workday: runner health showed tmux degradation and recovery on the same connection')

  // Back from tmux's outage the Agents list reads the runner again: Codex is listed (ov-1778).
  await terminalRows(page).filter({ hasText: 'Codex' }).waitFor(wait)
  // A lost terminal is one line under Agents, and its sheet lists it (ov-1778).
  const sidebar = page.locator('#lost-sheet')
  const lost = sidebar.getByRole('link', { name: 'Lost workday agent', exact: true })
  await page.locator('[data-stop="lost"]').click()
  if (shots) {
    await lost.waitFor(wait)
    await shoot(page, 'workday-lost-terminal')
  }
  await lost.click()
  await page.locator('#terminal-state').filter({ hasText: /^Lost$/ }).waitFor(wait)
  await page.locator('[data-stop="lost"]').click()
  await sidebar.getByRole('button', { name: 'Recover Lost workday agent', exact: true }).click()
  // Recover closes the sheet: the recovered terminal opens on the page, not under it (ov-1778).
  await sidebar.waitFor({ state: 'hidden', ...wait })
  await page.locator('#terminal-state').filter({ hasText: /^Running$/ }).waitFor(wait)
  await page.locator('#terminal-name').filter({ hasText: /^Lost workday agent$/ }).waitFor(wait)
  const terminalUrl = page.url()
  assert(new URL(terminalUrl).searchParams.get('terminal') !== started, 'recovery selected the recovered agent')
  await page.click('#view-conversation')
  const writerChat = page.locator('.chat-host:not([hidden])[data-attached="true"]')
  await writerChat.locator('.chat-input:not([readonly])').waitFor(wait)
  console.log('workday: switched runner, selected a checkout, started Codex and recovered a lost terminal')

  const notice = 'Another client is writing to this terminal.'
  const writerStatus = tab => tab.locator('.terminal-writer:not([hidden])')
  const [held] = await passkeys.held()
  await passkeys.held(held.credentialId)
  const viewer = await context.newPage()
  try {
    await authenticator(context, viewer)
    await viewer.goto(terminalUrl)
    await connectRunner(viewer, 'build-box')
    await viewer.click('#view-conversation')
    const chat = viewer.locator('.chat-host:not([hidden])[data-attached="true"]')
    await writerStatus(viewer).getByText(notice, { exact: true }).waitFor(wait)
    assert(await chat.locator('.chat-input').getAttribute('readonly') !== null, 'the competing composer was read-only')
    for (const control of ['.chat-send', '.chat-stop', '.chat-attach']) {
      assert(await chat.locator(control).isDisabled(), `the competing conversation disabled ${control}`)
    }
    await viewer.click('#view-terminal')
    await viewer.waitForSelector(LIVE, wait)
    await writerStatus(viewer).getByText(notice, { exact: true }).waitFor(wait)
    await writerStatus(viewer).getByText('Viewer', { exact: true }).waitFor(wait)
  } finally {
    await viewer.close()
  }

  // Exercise the explicit takeover used by the Mac's persistent input pipe.
  const terminal = new URL(terminalUrl).searchParams.get('terminal')
  const nativeEnv = { ...process.env, FARCOOLER_HOME: second.runtime }
  const native = spawn(workdayCli, ['terminal', 'input', terminal], {
    env: nativeEnv, stdio: ['pipe', 'ignore', 'inherit'],
  })
  const nativeExited = once(native, 'exit')
  try {
    const marker = 'native-writer-check'
    await writerChat.locator('.chat-input').fill('keep this draft')
    native.stdin.write('take-over\n' + Buffer.from(marker).toString('hex') + '\n')
    const deadline = Date.now() + wait.timeout
    let screen = ''
    while (!screen.includes(marker) && Date.now() < deadline) {
      screen = execFileSync(workdayCli, ['terminal', 'screen', terminal], { env: nativeEnv, encoding: 'utf8' })
      if (!screen.includes(marker)) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert(screen.includes(marker), 'native input reached tmux while the browser held its lease')

    const displaced = 'Another client took over this terminal.'
    await writerStatus(page).getByText(displaced, { exact: true }).waitFor(wait)
    await writerChat.locator('.chat-input[readonly]').waitFor(wait)
    assert(await writerChat.locator('.chat-input').inputValue() === 'keep this draft', 'the takeover kept the browser draft')
    await page.click('#view-terminal')
    await page.waitForSelector(LIVE, wait)
    await writerStatus(page).getByText(displaced, { exact: true }).waitFor(wait)
  } finally {
    native.stdin.end()
    const [code] = await nativeExited
    assert(code === 0, 'the native input channel closed cleanly')
  }
  console.log('workday: the native input pipe took over and the browser kept its draft read-only')

  // A dropped SSH session comes back by itself (ov-1653): the page dials and
  // signs in again with no click, so it may say Reconnecting only briefly.
  // Every word the runner line shows is kept, so a passing Reconnecting is
  // seen and a Disconnected (Reconnect asked for) fails the walk.
  await page.evaluate(() => {
    const health = document.getElementById('runner-health')
    globalThis.__healthSeen = []
    new MutationObserver(() => globalThis.__healthSeen.push(health.textContent)).observe(health, { childList: true, characterData: true, subtree: true })
  })
  for (const socket of second.sockets) socket.destroy()
  await page.waitForFunction(() => globalThis.__healthSeen.some(word => /^Reconnecting|^Disconnected$/.test(word)), null, wait)
  await page.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
  const seen = await page.evaluate(() => globalThis.__healthSeen)
  assert(!seen.includes('Disconnected'), `the page asked for Reconnect after a dropped session: ${seen.join(' → ')}`)
  await page.waitForSelector(LIVE, wait)
  assert(page.url() === terminalUrl, 'reconnect retained the selected terminal')
  await writerStatus(page).getByText('Writer', { exact: true }).waitFor(wait)
  console.log('workday: competing connection was read-only, and the selected pane came back by itself after its session dropped')

  await showNeeds(page)
  // build-box is in front: its rows' ids carry no runner before a bar (Glacier's Needs you, ov-1755).
  const decision = page.locator('.g-needs .g-need:not([data-need*="|"])').filter({ hasText: 'Run the deployment checks?' })
  await decision.locator('.g-need-line').click(wait)
  await decision.getByRole('button', { name: 'Run checks', exact: true }).click()
  await decision.waitFor({ state: 'detached', ...wait })

  await terminalRows(page).first().click()
  await chooseCheckout()
  await work.getByRole('button', { name: 'Review Changes' }).click()
  const changes = page.getByRole('dialog', { name: 'Review Changes' })
  await changes.locator('pre').filter({ hasText: '+Verified deployment plan' }).waitFor(wait)
  await changes.getByRole('button', { name: 'Done' }).click()
  await work.getByRole('button', { name: 'Done' }).click()

  await showPlan(page)
  writeFileSync(join(second.dir, 'open-landing'), '')
  const landing = page.locator('#plan section').filter({ has: page.getByRole('heading', { name: /^Landing(?: 0)?$/ }) })
  await landing.getByText('Checking Here', { exact: true }).waitFor(wait)
  writeFileSync(join(second.dir, 'advance-landing'), '')
  await landing.getByText(/^checking on ci$/i).waitFor(wait)
  console.log('workday: answered Needs You, read the committed diff and followed the runner’s landing in Plan')

  const walk = { cli: workdayCli, shoot, failures }
  await terminalsWalk({ ...walk, page, runtime: second.runtime, label: 'build-box', agents: true, chooseCheckout, work, assert, wait })
  // A shell's exit and restart hold on each of the two runners, not only one.
  await switchRunner('studio')
  await terminalsWalk({ ...walk, page, runtime: runner.runtime, label: 'studio', agents: false, chooseCheckout, work, assert, wait })
}

let session
try {
  if (fakeDaemon || workdayRunner) runner = await startRunner('studio')
  session = await launch()
  // A step that times out stops the walk, and the violations it caused are
  // still reported: they are usually why it timed out.
  try {
    // The policy the shell is served under, from the Worker's own code, before
    // anything runs under it.
    const shellPolicy = (await handle(new Request(`${origin}/`))).headers.get('content-security-policy')
    const differs = policyDiffers(shellPolicy)
    if (differs.length) {
      for (const d of differs) failures.push(`the shell's CSP: ${d}`)
      throw new WalkDone()
    }
    console.log(`csp-check: the shell's CSP is the expected ${Object.keys(POLICY).length} directives`)
    if (joining) {
      await joinWalk({
        session, launch, startRunner: () => runner, stub: joinStub, cli: workdayCli, me, shoot, origin, device,
        statusSays, makePasskey, failures, fresh: async () => {
          const dir = mkdtempSync(join(tmpdir(), 'fc-join-profile-'))
          extraProfiles.push(dir)
          credential = null
          const made = await launch(null, null, { dir })
          extraContexts.push(made.context)
          return made
        },
      })
      throw new WalkDone()
    }
    if (workdayRunner) {
      await remoteWorkday(session)
      throw new WalkDone()
    }
    let { page } = session
    // Boot, a button for the passkey (Safari prompts only from a click), and
    // the code.
    await page.goto(origin)
    await statusSays(page, 'Make a passkey')
    await shoot(page, 'passkey')
    if ((await device(page))?.passkey) failures.push('a passkey was kept before anybody asked for one')
    await makePasskey(page)
    console.log(`csp-check: a passkey was made and the enrollment screen is up, ${await page.textContent('#offer-fingerprint')}`)
    await shoot(page, 'enroll')
    let kept = await device(page)
    const offer = JSON.parse(kept.offer)
    const made = await session.passkeys.held(kept.passkey?.id)
    const key = skKey(offer.key_a)
    if (key.type !== 'sk-ecdsa-sha2-nistp256@openssh.com' || key.application !== HOST) failures.push(`the offer's key is ${key.type} for ${key.application}`)
    if (made.length !== 1 || made[0].rpId !== HOST || !made[0].isResidentCredential) failures.push(`the authenticator holds ${JSON.stringify(made.map(c => [c.rpId, c.isResidentCredential]))}`)
    if (!kept.passkey || kept.ssh) failures.push('the device keeps something other than a passkey')
    if (kept.account !== 'acct-test') failures.push(`the device is kept for ${kept.account}, not the signed-in account`)
    if (offer.channel !== built || offer.account !== 'acct-test' || Object.keys(offer).some(k => k.startsWith('node'))) failures.push(`the offer is wrong: ${JSON.stringify(offer)}`)
    // Exactly one: the registration with the directory (ov-771), which proves the
    // browser holds the key. Making the passkey itself, and showing the code, cost none.
    if (touches !== 1) failures.push(`making the passkey cost ${touches} sign-ins, not the one registration`)
    console.log(`csp-check: the offer's key is ${key.type} for ${key.application}`)

    if (workstationOnly) {
      runner.enroll(offer.key_a)
      await everyRunner(page)
      await workspaceWalk(page)
      await workstationWalk(page)
      await detailWalk(page)
      await imageWalk(page)
      await switchWalk(page)
      throw new WalkDone()
    }

    if (await page.$('#scan')) failures.push('an unsigned camera reply can bypass device verification')

    // A stored code past the window is discarded for a new one.
    await edit(page, { offerShownAt: Date.now() - 10 * 60_000 })
    await page.reload()
    await enrolling(page)
    kept = await device(page)
    if (JSON.parse(kept.offer).ceremony === offer.ceremony || Date.now() - kept.offerShownAt > 60_000) failures.push('a stored code past its window was kept')
    else console.log('csp-check: a stored code past its window was replaced')

    // Another account's device is never used: its passkey and runners go.
    await edit(page, { account: 'acct-someone-else', runners: [{ id: 'x', label: 'theirs', user: 'u', host_key: 'SHA256:x', token: '', why: '' }] })
    await page.reload()
    await statusSays(page, 'Make a passkey')
    kept = await device(page)
    if (kept.account !== 'acct-test' || kept.runners || kept.passkey) failures.push("another account's passkey or runners were used")
    else console.log("csp-check: another account's device was discarded")

    // A slice-1 device, whose key was WebCrypto Ed25519, is asked for a
    // passkey and a new enrollment, and says why.
    await edit(page, { ssh: { slice: 1 }, runners: [{ id: 'old', label: 'old', user: 'u', host_key: 'SHA256:x', token: '', why: '' }] })
    await page.reload()
    await statusSays(page, 'now signs in to your runners with a passkey')
    kept = await device(page)
    if (kept.ssh || kept.runners) failures.push("a slice-1 device's key or runners were kept")
    else console.log('csp-check: a slice-1 device was asked for a passkey')
    await shoot(page, 'migrated')
    await makePasskey(page)
    await session.passkeys.held((await device(page)).passkey.id)
    if (!credential) failures.push("the authenticator doesn't hold the device's passkey")
    // The same account's passkey has the same user handle every time, so an
    // authenticator replaces it rather than keeping one per enrollment.
    else if (credential.userHandle !== made[0].userHandle) failures.push('a second passkey for the same account has a new user handle')
    else console.log('csp-check: the same account made its passkey under the same user handle')

    // A browser paired by an earlier build (deb71c680, Oct 27) starts on this
    // one (ov-869): its record has a passkey and runners but no `registered`,
    // and runners without `cause`. On a slow start the screen says which step
    // it is on and counts, and at ten seconds offers a way forward, rather
    // than "Starting Far Cooler…" alone; the start then finishes behind it.
    const registered = (await device(page)).registered
    await edit(page, { registered: null, offer: null, offerShownAt: null, runners: [{ id: 'cosmo', label: 'Cosmo', user: 'u', host_key: 'SHA256:x', token: '', why: '' }] })
    meDelay = 13_000
    // The wasm module downloads while the account is checked, not after it
    // (ov-869). The stub relay holds the account for 13 s and serves the wasm
    // at once, so a start that loads it after the account asks for it only at
    // 13 s or later.
    const wasmAsked = []
    page.on('request', request => /\.wasm$/.test(new URL(request.url()).pathname) && wasmAsked.push(Date.now()))
    const reloaded = Date.now()
    await page.reload()
    await statusSays(page, 'Checking your account…', 3_000).catch(() => failures.push('a slow start never said it was checking the account'))
    const slow = await page
      .waitForFunction(
        () => document.getElementById('status-action')?.textContent === 'Reload' && !document.getElementById('status-action')?.hidden && document.getElementById('status-cancel')?.textContent === 'Sign Out and Start Again' && !document.getElementById('status-cancel')?.hidden && /1\d s so far/.test(document.getElementById('status-detail')?.textContent ?? ''),
        null,
        { timeout: 12_000 },
      )
      .then(
        () => true,
        () => false,
      )
    if (!slow) failures.push(`a slow start showed no way forward by ten seconds: ${JSON.stringify(await page.textContent('#status'))}`)
    else if (wasmAsked.length < 1 || Math.max(...wasmAsked) - reloaded > 6_000) failures.push(`the wasm module was not asked for while the account was checked: ${wasmAsked.map(at => at - reloaded)} ms after the reload`)
    else console.log(`csp-check: a slow start offered Reload and Sign Out and Start Again after ${Math.round((Date.now() - reloaded) / 1000)} s`)
    await shoot(page, 'slow-start')
    meDelay = 0
    page.removeAllListeners('request')
    await statusSays(page, 'Connect to Cosmo', 30_000).catch(() => failures.push("an earlier build's paired browser never reached Connect"))
    // Only meaningful while #status itself is shown, as it is on this screen.
    // The Connect screen's own second button is Add Runner (ov-1873).
    if (await page.isHidden('#status')) failures.push('the Connect screen is not on #status, so its buttons were not checked')
    else if (!(await page.isHidden('#status-cancel')) && (await page.textContent('#status-cancel')) !== 'Add Runner') failures.push('the start screen’s Sign Out and Start Again stayed up after the start finished')
    else console.log("csp-check: an earlier build's paired browser started on this one, at Connect to Cosmo")
    await edit(page, { registered: registered ?? null, runners: null })
    await page.reload()
    await enrolling(page)

    if (runner) {
      runner.enroll(JSON.parse((await device(page)).offer).key_a)
      // An unsigned teammate reply is refused before the signed reply arrives.
      const current = JSON.parse((await device(page)).offer)
      reports.ceremonyReply = signedReply(current, true)
      await page.waitForTimeout(3000)
      if (!(await page.isHidden('#compare')) || (await device(page)).runners) failures.push('an unsigned teammate reply was offered')
      const signed = signedReply(current)
      reports.ceremonyReply = signed
      await page.waitForSelector('#compare:not([hidden])', { timeout: 60_000 })
      const code = (await page.textContent('#compare-code')).replace(/\s/g, '')
      if (code !== signed.code) failures.push(`the device and browser codes differ: ${code}, ${signed.code}`)
      await page.click('#compare-yes')
      await page.waitForSelector('#join:not([hidden])', { timeout: 60_000 })
      const title = await page.textContent('#join-title')
      if (title !== 'Join Your Teammate’s Runner “studio”?') failures.push(`the join prompt says ${JSON.stringify(title)}`)
      if ((await device(page)).runners) failures.push("a teammate's runners were joined before the person said yes")
      console.log(`csp-check: a teammate's reply asked first: ${title}`)
      await shoot(page, 'join')
      await page.click('#join-yes')

      // Connect is a button, and a terminal opens through sshd at one touch.
      await statusSays(page, 'Connect to studio')
      await shoot(page, 'connect')
      // Typed as soon as the terminal has focus, which is BEFORE the runner
      // has accepted the attach on a slow link: the page must hold those
      // keystrokes, not drop them (CI's slower runner caught it dropping them).
      const before = touches
      await connect(page, false)
      if (touches - before !== 1) failures.push(`connecting cost ${touches - before} touches, not 1`)
      const early = !(await page.$(LIVE))
      await page.keyboard.type('echo hi')
      await page.waitForSelector(LIVE, { timeout: 60_000 })
      // Then waited for, on the runner's own record of what arrived.
      const deadline = Date.now() + 30_000
      while (runner.typed() !== 'echo hi' && Date.now() < deadline) await new Promise(r => setTimeout(r, 100))
      const typed = runner.typed()
      if (typed !== 'echo hi') failures.push(`the runner got ${JSON.stringify(typed)}, not "echo hi"`)
      const log = readFileSync(runner.log, 'utf8')
      if (!log.split('\n').some(l => l.includes('Accepted publickey') && l.includes('ECDSA-SK'))) failures.push('sshd logged no ECDSA-SK login')
      console.log(`csp-check: Connect opened a terminal through sshd with the passkey (ECDSA-SK), and the runner got the keystrokes${early ? ' typed before the pane was live' : ''}`)

      // The plan tab reads the board's plan over the same connection (ov-775).
      await showPlan(page)
      await page.waitForFunction(() => document.getElementById('plan')?.textContent?.includes('Visual language'), null, { timeout: 30_000 })
      console.log('csp-check: the Plan tab showed the runner’s theme')
      await terminalRows(page).first().click()
      await shoot(page, 'terminal')

      if (maxSessions < 10) {
        await lowLimit(page)
        throw new WalkDone()
      }
      await panes(page)
      if (echoOnly) {
        console.log('csp-check: --echo-only: the walk ends here, after the echo under load')
        throw new WalkDone()
      }

      // Each reconnect is one touch, counted on eight.
      const counted = []
      for (let i = 0; i < 8; i++) {
        const at = touches
        await page.reload()
        await connect(page)
        counted.push(touches - at)
      }
      if (counted.some(n => n !== 1)) failures.push(`eight reconnects cost ${JSON.stringify(counted)} touches`)
      else console.log(`csp-check: eight reconnects cost one touch each: ${JSON.stringify(counted)}`)

      // A browser that refuses to prompt (Safari, once the handshake outlasted
      // the Connect click) gets Use Passkey, whose click signs at one touch.
      await page.reload()
      await statusSays(page, 'Connect to studio')
      await page.evaluate(() => (globalThis.__fcRefuseOnce = true))
      let at = touches
      await page.click('#status-action')
      await statusSays(page, 'Sign in to studio')
      await shoot(page, 'use-passkey')
      await page.click('#status-action')
      await page.waitForSelector(LIVE, { timeout: 60_000 })
      if (touches - at !== 1) failures.push(`Use Passkey cost ${touches - at} touches, not 1`)
      else console.log('csp-check: a refused prompt offered Use Passkey, which signed at one touch')
      // Its Cancel ends the attempt with the declined sentence and no touch.
      await page.reload()
      await statusSays(page, 'Connect to studio')
      await page.evaluate(() => (globalThis.__fcRefuseOnce = true))
      at = touches
      await page.click('#status-action')
      await statusSays(page, 'Sign in to studio')
      await page.click('#status-cancel')
      await statusSays(page, 'didn’t get your passkey')
      if (touches !== at) failures.push('Cancel on Use Passkey spent a touch')
      else console.log('csp-check: Cancel on Use Passkey ended the attempt without a touch')

      // The pin altered: refused with the host-key sentence, no terminal, and
      // no touch: the passkey is never asked for a runner it doesn't trust.
      const enrolled = await device(page)
      const alteredPin = 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
      await edit(page, { runners: enrolled.runners.map(runner => ({
        ...runner,
        host_key: alteredPin,
      })) })
      await page.reload()
      // Catch a rolled-back fixture edit before Connect can use the real pin.
      const reloadedRunners = (await device(page))?.runners
      if (!reloadedRunners?.length || reloadedRunners.some(runner => runner.host_key !== alteredPin)) {
        throw new Error('the altered host key was missing from the device after reload')
      }
      const pinned = touches
      await statusSays(page, 'Connect to studio')
      await page.click('#status-action')
      await waitForPinRefusal(page)
      if (touches !== pinned) failures.push('the passkey was asked to sign for a runner whose pin was altered')
      console.log('csp-check: an altered pin was refused with the host-key sentence, without a touch')
      await shoot(page, 'refused')

      await everyRunner(page)
      await workspaceWalk(page)
      await workstationWalk(page)
      await detailWalk(page)
      await imageWalk(page)
      await switchWalk(page)
      await evictionWalk()
      page = session.page
      await page.goto(origin)
    }

    // ov-767 acceptance 2: the passkey, made for the app host, can't be used
    // from the parent domain's other child. Chromium refuses both asks: for
    // the app host's RP ID (not that origin's to claim) and for its own (no
    // such credential).
    const sibling = await session.context.newPage()
    watch(sibling)
    const siblingKeys = await authenticator(session.context, sibling)
    await sibling.goto(`https://${SIBLING}/version.json`)
    const at = touches
    const refused = await sibling.evaluate(
      async ({ host, sibling, id }) => {
        const ask = rpId =>
          navigator.credentials
            .get({ publicKey: { challenge: new Uint8Array(32), rpId, allowCredentials: [{ type: 'public-key', id: new Uint8Array(id) }], userVerification: 'discouraged', timeout: 5000 } })
            .then(
              () => 'signed',
              e => e.name,
            )
        return { appHost: await ask(host), own: await ask(sibling) }
      },
      { host: HOST, sibling: SIBLING, id: Array.from(Buffer.from(credential.credentialId, 'base64')) },
    )
    const held = await siblingKeys.held(credential.credentialId)
    if (held.length !== 1 || held[0].rpId !== HOST) failures.push('the sibling page had no passkey to refuse')
    if (refused.appHost !== 'SecurityError' || refused.own !== 'NotAllowedError' || touches !== at)
      failures.push(`from ${SIBLING} the passkey was not refused: ${JSON.stringify(refused)}, ${touches - at} touches`)
    else console.log(`csp-check: from ${SIBLING} Chromium refused the passkey: ${JSON.stringify(refused)}`)
    // The shell itself, served from that host, can't make one for the app host.
    await sibling.goto(`https://${SIBLING}/`)
    // With --fake-daemon the account has a sealed copy now (the eviction
    // walk), so the shell opens on Reconnect; Make a New Passkey is the way to
    // the same ask.
    if (runner) {
      await statusSays(sibling, 'Reconnect with your passkey')
      await sibling.click('#status-cancel')
    }
    await statusSays(sibling, 'Make a passkey')
    await sibling.click('#status-action')
    await statusSays(sibling, 'couldn’t make a passkey')
    console.log(`csp-check: the shell served from ${SIBLING} couldn't make a passkey for ${HOST}`)
    await sibling.close()

    // Sign Out takes the passkey's id and the runners with it. It lives in
    // Settings (ov-1778): the sidebar's at work, the foot's Settings on a
    // screen before it (here, Connect), where the frame has no sidebar.
    const settingsStop = page.locator('.g-sb-foot [data-stop="settings"]')
    await (await settingsStop.isVisible() ? settingsStop : page.locator('#open-settings')).click()
    await page.locator('#settings form[action="/sign-out"] button').click()
    await page.waitForFunction(() => document.body?.innerText === 'signed out', null, { timeout: 30_000 })
    await page.goto(`${origin}/version.json`)
    if (await device(page)) failures.push('Sign Out left the passkey and runners behind')
    else console.log('csp-check: Sign Out deleted the passkey and runners')
    if (walkCredential) {
      if (reports.vaults?.has(walkCredential)) failures.push('Sign Out left the passkey’s sealed copy at the relay')
      else console.log('csp-check: Sign Out deleted the passkey’s sealed copy at the relay')
    }
  } catch (e) {
    if (!(e instanceof WalkDone)) {
      // Where it stopped: the screen on show says more than a timeout does.
      const shown = await Promise.all(
        session.context.pages().map(p => p.evaluate(() => {
          const surfaces = document.querySelectorAll('main > section:not([hidden]), #status:not([hidden]), dialog[open]')
          return [location.hash, ...[...surfaces].map(e => `${e.id}: ${e.textContent?.trim().slice(0, 200)}`)].join(' | ')
        }).catch(() => 'closed')),
      ).catch(() => [])
      const where = e.stack?.split('\n').find(line => line.includes('csp-check.mjs:'))?.trim() ?? ''
      failures.push(`the walk stopped: ${String(e.message).split('\n')[0]} ${where}; on screen: ${shown.join(' || ')}`)
    }
  }

  await new Promise(r => setTimeout(r, 500))
  for (const v of violations) failures.push(`CSP violation: ${v.directive} blocked ${v.blocked || '(inline)'} at ${v.source} ${v.sample ?? ''}`)
  if (!reports.registered && !failures.some(f => f.startsWith("the shell's CSP"))) failures.push('the page never registered its passkey with the directory before showing its code')
  for (const r of reports.csp) failures.push(`CSP report: ${r.slice(0, 300)}`)
  for (const e of errors) if (!/Failed to load resource/.test(e)) failures.push(e)
} finally {
  for (const context of extraContexts) await context.close().catch(() => {})
  for (const dir of extraProfiles) rmSync(dir, { recursive: true, force: true })
  joinStub?.close()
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

if (failures.length) {
  for (const f of failures) console.error(`csp-check: ${f}`)
  process.exit(1)
}
console.log('csp-check: no CSP violations')
