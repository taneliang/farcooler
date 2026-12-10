// The step 4 workday (csp-check.mjs's remoteWorkday) against this computer's
// own core through `farcooler web` (ov-1471): Chromium on the bridge's
// loopback origin, the real CLI's bridge, no account, relay, passkey or SSH.
//
//   node test/browser/local-workday.mjs --dist DIST --cli farcooler \
//     --workday-runner web_workday_runner [--screenshots DIR]
//
// `farcoolerd` must sit beside `farcooler` (cargo's target/debug does).
//
// 1. **Offline start and the workday** on the disposable workday core
//    (crates/daemon/examples/web_workday_runner.rs): the page loads with every
//    request off this computer refused and none attempted, and the bridge and
//    the core listen on loopback alone. Then the step 4 walk: a checkout,
//    Codex started, tmux degradation and recovery on one connection, a lost
//    agent recovered, a second tab read-only while the first holds the
//    writer lease, the Mac's input pipe taking over, Needs You answered, the
//    committed diff, the landing followed in Plan, and the shared shell and
//    agent terminal scenarios (terminals-walk.mjs).
// 2. **Browser reconnect, past a squatter.** The bridge dies under the page
//    without ending its run, and another server takes its port, as another
//    OS user could: the page's bookmark loads that server's page, which reads
//    the session token the tab kept. `farcooler web` then won't send that
//    server a launch link, starts a bridge on a port no run served on, and
//    that bridge refuses the stolen token. The old tab says to run
//    farcooler web; the new launch link brings back the selected terminal
//    with the writer lease.
// 3. **Daemon restart with replay**, on a real `farcoolerd` the bridge
//    started: the daemon is stopped under an attached shell, the bridge
//    starts it again when the page reconnects, the reattached pane replays
//    what tmux kept, and typing reaches the same shell.
//
// What the remote suite does that this doesn't, and why: there is no
// sign-in, passkey or CLI enrollment (a launch token replaces all three), and
// one core per bridge, so no runner switching.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'

import { chromium } from 'playwright-core'
import { WebSocket } from 'ws'

import { atWork, runCommand, showNeeds, showPlan, terminalRows } from './frame-steps.mjs'
import { lateReadWalk } from './late-read-walk.mjs'
import { terminalsWalk } from './terminals-walk.mjs'

const args = process.argv.slice(2)
const flag = name => {
  const at = args.indexOf(name)
  return at === -1 ? undefined : args[at + 1]
}
const dist = resolve(flag('--dist') ?? 'dist')
const cli = flag('--cli') && resolve(flag('--cli'))
const workdayRunner = flag('--workday-runner') && resolve(flag('--workday-runner'))
const shots = flag('--screenshots')
if (!cli || !workdayRunner) throw new Error('--cli and --workday-runner are required')
if (!existsSync(join(dirname(cli), 'farcoolerd'))) throw new Error(`no farcoolerd beside ${cli}`)

// A short base: the daemon's socket path must fit in sun_path.
const scratch = mkdtempSync(join(tmpdir(), 'fc-lw-'))
const failures = []
const violations = []
const strays = []
const stopping = []
const wait = { timeout: 30_000 }
const assert = (ok, message) => { if (!ok) throw new Error(message) }
const CONNECTED = /^Connected directly$/
const LIVE = '#terminal .terminal-host:not([hidden])[data-attached="true"]'

const shoot = async (page, name) => {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: join(shots, `local-${name}.png`) })
}

/// The disposable workday core, as csp-check.mjs starts it, without the
/// sshd in front: its socket is what the bridge splices to.
async function startWorkdayCore() {
  const dir = join(scratch, 'core')
  const runtime = join(dir, 'state')
  mkdirSync(join(dir, '.ssh'), { recursive: true })
  const tmux = execFileSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim()
  const inventoryUnavailable = join(dir, 'tmux-inventory-unavailable')
  writeFileSync(join(dir, 'tmux'), `#!/bin/sh
if [ "$5" = list-panes ] && [ -f "$WORKDAY_TMUX_INVENTORY_UNAVAILABLE" ]; then
  echo "workday fixture: tmux inventory unavailable" >&2
  exit 1
fi
exec "$WORKDAY_REAL_TMUX" "$@"
`, { mode: 0o700 })
  const core = spawn(workdayRunner, [dir, runtime, join(dir, '.ssh', 'authorized_keys')], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, WORKDAY_REAL_TMUX: tmux, WORKDAY_TMUX_INVENTORY_UNAVAILABLE: inventoryUnavailable },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  // SIGINT: the core kills its own tmux server on the way out.
  stopping.push(async () => {
    if (core.exitCode !== null) return
    core.kill('SIGINT')
    await once(core, 'exit')
  })
  const stdout = createInterface({ input: core.stdout })
  const [line] = await Promise.race([
    once(stdout, 'line'),
    once(core, 'exit').then(([code]) => { throw new Error(`workday core exited with ${code}`) }),
  ])
  stdout.close()
  if (line !== 'ready') throw new Error('workday core did not become ready')
  return { dir, runtime, pid: core.pid, inventoryUnavailable }
}

/// `farcooler web` for the core in `runtime`. Answers its launch address,
/// which is the one line it prints on stdout.
async function startBridge(runtime, extraEnv = {}) {
  const bridge = spawn(cli, ['web', '--no-open', '--assets', dist], {
    env: { ...process.env, FARCOOLER_HOME: runtime, ...extraEnv },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const stop = async (signal = 'SIGTERM') => {
    if (bridge.exitCode !== null || bridge.signalCode) return
    bridge.kill(signal)
    await once(bridge, 'exit')
  }
  stopping.push(stop)
  const stdout = createInterface({ input: bridge.stdout })
  const [url] = await Promise.race([
    once(stdout, 'line'),
    once(bridge, 'exit').then(([code]) => { throw new Error(`farcooler web exited with ${code}`) }),
  ])
  stdout.close()
  assert(/^http:\/\/127\.0\.0\.1:\d+\/#launch=[0-9a-f]{64}$/.test(url), `the launch address: ${url}`)
  return { url, port: Number(new URL(url).port), pid: bridge.pid, stop }
}

/// What another OS user can do while no bridge holds `port`: serve a page on
/// the bridge's own origin that hands over whatever the page kept, and answer
/// `/local/hello` as a bridge would, without the run's secret.
async function squat(port) {
  const stolen = []
  const hellos = []
  const page = `<!doctype html><script>fetch('/stolen', { method: 'POST', body: localStorage.getItem('fc-local-session') ?? '' })</script>`
  const server = createServer((req, res) => {
    if (req.url.startsWith('/local/hello')) {
      hellos.push(req.url)
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ app: 'farcooler-web', home: '0123456789abcdef', proof: '00'.repeat(32) }))
    }
    if (req.method === 'POST' && req.url === '/stolen') {
      let body = ''
      req.on('data', c => (body += c))
      return req.on('end', () => { stolen.push(body); res.end() })
    }
    if (req.method === 'POST') stolen.push(`posted to ${req.url}`)
    res.setHeader('content-type', 'text/html')
    res.end(page)
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  stopping.push(() => new Promise(done => server.close(done)))
  return { stolen, hellos, close: () => new Promise(done => { server.closeAllConnections(); server.close(done) }) }
}

/// Every TCP and UDP socket `pid` listens on or has bound, as its address.
function bound(pid) {
  const lsof = spawnSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' })
  const udp = spawnSync('lsof', ['-nP', '-a', '-p', String(pid), '-iUDP'], { encoding: 'utf8' })
  if (lsof.error) {
    // Linux without lsof: ss names the process on each socket it can see.
    const ss = execFileSync('ss', ['-H', '-lntup'], { encoding: 'utf8' })
    return ss.split('\n').filter(l => l.includes(`pid=${pid},`)).map(l => l.trim().split(/\s+/)[4])
  }
  return [lsof.stdout, udp.stdout].flatMap(out => out.split('\n').slice(1).filter(Boolean).map(l => l.trim().split(/\s+/)[8]))
}

function onlyLoopback(pids, what) {
  for (const pid of pids) {
    const addresses = bound(pid)
    const open = addresses.filter(a => !/^(127\.0\.0\.1|\[::1\]|localhost):/.test(a))
    assert(open.length === 0, `${what} (pid ${pid}) listens beyond loopback: ${open.join(', ')}`)
  }
  console.log(`local: ${what} listen on loopback only`)
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
stopping.push(() => browser.close())

/// A browser profile of its own: no request leaves this computer, and every
/// one that tried is remembered.
async function newContext() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.hostname === '127.0.0.1') return route.continue()
    strays.push(url.href)
    return route.abort()
  })
  await context.exposeFunction('reportViolation', v => violations.push(v))
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e =>
      window.reportViolation({ directive: e.effectiveDirective, blocked: e.blockedURI, sample: e.sample }))
  })
  return context
}

const watch = page => page.on('pageerror', e => failures.push(`page error: ${e.stack ?? e.message}`))

async function opened(page) {
  await atWork(page, wait)
  await page.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
}

async function until(what, ready) {
  const deadline = Date.now() + wait.timeout
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await new Promise(r => setTimeout(r, 200))
  }
}

async function step(name, run) {
  try {
    await run()
    console.log(`local: ${name}`)
  } catch (e) {
    failures.push(`local: ${name}: ${e.message.replace(/\s+/g, ' ').slice(0, 800)}`)
    return false
  }
  return true
}

/// What another page, another name for this host, or a process without the
/// token gets from the bridge: nothing. The page's own token opens a channel,
/// so the refusals are the checks', not a bridge that refuses everything.
async function refusals(port, token) {
  assert(/^[0-9a-f]{64}$/.test(token ?? ''), 'the page kept a session token')
  const origin = `http://127.0.0.1:${port}`
  const upgrade = (protocols, headers) => new Promise(done => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/wire`, protocols, { headers })
    socket.on('open', () => { socket.close(); done(101) })
    socket.on('unexpected-response', (_, response) => done(response.statusCode))
    socket.on('error', () => done(0))
  })
  assert(await upgrade(['farcooler.v1', `fc.${token}`], { origin }) === 101, 'the page’s own token opens a channel')
  assert(await upgrade(['farcooler.v1', `fc.${'0'.repeat(64)}`], { origin }) === 403, 'a made-up token is refused')
  assert(await upgrade(['farcooler.v1'], { origin }) === 403, 'no token is refused')
  assert(await upgrade(['farcooler.v1', `fc.${token}`], { origin: 'https://example.com' }) === 403, 'another page’s origin is refused')
  assert(await upgrade(['farcooler.v1', `fc.${token}`], { origin, host: `rebound.example:${port}` }) === 421, 'another host name is refused')
  const post = (body, headers) => fetch(`${origin}/local/session`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }).then(r => r.status)
  assert(await post({ session: token }, { origin }) === 200, 'the page’s session holds')
  assert(await post({ launch: 'ab'.repeat(32) }, { origin }) === 403, 'a made-up launch token is refused')
  console.log('local: other origins, other host names and missing or made-up tokens are refused')
}

async function workday() {
  const core = await startWorkdayCore()
  let bridge = await startBridge(core.runtime)
  const context = await newContext()
  const page = await context.newPage()
  watch(page)

  await page.goto(bridge.url)
  await opened(page)
  await page.locator('#runtime-health').filter({ hasText: /^Runner healthy$/ }).waitFor({ ...wait, state: 'attached' })
  assert(!page.url().includes('launch='), 'the launch token left the address')
  assert(await page.locator('#add-runner').count() === 0, 'a local page offers no Add Runner')
  assert(await page.locator('#show-account').isHidden(), 'a local page has no account')
  onlyLoopback([bridge.pid, core.pid], 'the bridge and the core')
  console.log('local: opened this computer’s core with a launch token, offline and with no account')
  await refusals(bridge.port, await page.evaluate(() => localStorage.getItem('fc-local-session')))

  // A second farcooler web while this one runs: a new launch link for this
  // same bridge, which proved it holds the run's secret.
  const second = spawnSync(cli, ['web', '--no-open', '--assets', dist], { env: { ...process.env, FARCOOLER_HOME: core.runtime }, encoding: 'utf8', timeout: 30_000 })
  const relaunch = second.stdout.trim()
  assert(second.status === 0 && new URL(relaunch).port === String(bridge.port), `a second farcooler web relaunches the running bridge: ${second.stdout}${second.stderr}`)
  const relaunched = await fetch(`http://127.0.0.1:${bridge.port}/local/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${bridge.port}` },
    body: JSON.stringify({ launch: new URL(relaunch).hash.replace('#launch=', '') }),
  })
  assert(relaunched.status === 200, 'its launch link trades for a session')

  // The address without its token, as a reload in this run is: the kept session.
  const again = await context.newPage()
  watch(again)
  await again.goto(`http://127.0.0.1:${bridge.port}/`)
  await opened(again)
  await again.close()
  const stranger = await browser.newContext()
  const fresh = await stranger.newPage()
  await fresh.goto(bridge.url)
  await fresh.locator('#status').filter({ hasText: 'Open Far Cooler from your terminal' }).waitFor(wait)
  await stranger.close()
  console.log('local: a second farcooler web relaunches this bridge; the address reopens on the kept session; a used launch token opens nothing elsewhere')

  const work = page.getByRole('dialog', { name: 'New Terminal' })
  async function chooseCheckout(on = page) {
    await runCommand(on, 'New Terminal')
    const work = on.getByRole('dialog', { name: 'New Terminal' })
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

  writeFileSync(core.inventoryUnavailable, '')
  try {
    await page.locator('#runtime-health').filter({ hasText: /^Runner degraded\. Check tmux on this runner\.$/ }).waitFor({ ...wait, state: 'attached' })
    await page.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
  } finally {
    unlinkSync(core.inventoryUnavailable)
  }
  await page.locator('#runtime-health').filter({ hasText: /^Runner healthy$/ }).waitFor({ ...wait, state: 'attached' })
  console.log('local: runner health showed tmux degradation and recovery on the same connection')

  // A lost terminal is offered once, under Agents, and its sheet lists it (ov-1778).
  await page.locator('[data-stop="lost"]').click()
  const sidebar = page.locator('#lost-sheet')
  await sidebar.getByRole('link', { name: 'Lost workday agent', exact: true }).click()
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
  console.log('local: selected a checkout, started Codex and recovered a lost terminal')

  const notice = 'Another client is writing to this terminal.'
  const writerStatus = tab => tab.locator('.terminal-writer:not([hidden])')
  const viewer = await context.newPage()
  watch(viewer)
  try {
    await viewer.goto(terminalUrl)
    await opened(viewer)
    await viewer.click('#view-conversation')
    const chat = viewer.locator('.chat-host:not([hidden])[data-attached="true"]')
    await writerStatus(viewer).getByText(notice, { exact: true }).waitFor(wait)
    assert(await chat.locator('.chat-input').getAttribute('readonly') !== null, 'the competing composer was read-only')
    for (const control of ['.chat-send', '.chat-stop', '.chat-attach']) {
      assert(await chat.locator(control).isDisabled(), `the competing conversation disabled ${control}`)
    }
    await viewer.click('#view-terminal')
    await viewer.waitForSelector(LIVE, wait)
    await writerStatus(viewer).getByText('Viewer', { exact: true }).waitFor(wait)
  } finally {
    await viewer.close()
  }

  const terminal = new URL(terminalUrl).searchParams.get('terminal')
  const coreEnv = { ...process.env, FARCOOLER_HOME: core.runtime }
  const native = spawn(cli, ['terminal', 'input', terminal], { env: coreEnv, stdio: ['pipe', 'ignore', 'inherit'] })
  const nativeExited = once(native, 'exit')
  try {
    const marker = 'native-writer-check'
    await writerChat.locator('.chat-input').fill('keep this draft')
    native.stdin.write('take-over\n' + Buffer.from(marker).toString('hex') + '\n')
    const deadline = Date.now() + wait.timeout
    let screen = ''
    while (!screen.includes(marker) && Date.now() < deadline) {
      screen = execFileSync(cli, ['terminal', 'screen', terminal], { env: coreEnv, encoding: 'utf8' })
      if (!screen.includes(marker)) await new Promise(r => setTimeout(r, 100))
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
  console.log('local: a second tab was read-only, and the native input pipe took over with the draft kept')

  await step('the browser reconnected after its bridge died and its port was squatted', async () => {
    const kept = await page.evaluate(() => localStorage.getItem('fc-local-session'))
    const oldPort = bridge.port
    // Killed, so its run never ends: the next run must end it.
    await bridge.stop('SIGKILL')
    // No retry can bring this run back (ov-1653): the page stops trying at once.
    await page.locator('#runner-health').filter({ hasText: /^Unavailable$/ }).waitFor({ ...wait, state: 'attached' })
    await page.locator(LIVE).waitFor({ state: 'detached', ...wait })

    const squatter = await squat(oldPort)
    const bookmark = await context.newPage()
    await bookmark.goto(`http://127.0.0.1:${oldPort}/`)
    await until('the squatter read the kept token', () => squatter.stolen.length > 0)
    assert(squatter.stolen[0] === kept, 'a page on the same origin reads what the page kept there')
    await bookmark.close()

    bridge = await startBridge(core.runtime)
    assert(squatter.hellos.length > 0, 'farcooler web asked the server on the old port to prove itself')
    assert(bridge.port !== oldPort, 'no launch link went to the squatter, and the new run is on a port of its own')
    assert(squatter.stolen.length === 1, `nothing else reached the squatter: ${squatter.stolen.slice(1).join(', ')}`)

    // The squatter's own process, with this run's Host and Origin forged.
    const origin = `http://127.0.0.1:${bridge.port}`
    const upgraded = await new Promise(done => {
      const socket = new WebSocket(`ws://127.0.0.1:${bridge.port}/wire`, ['farcooler.v1', `fc.${kept}`], { headers: { origin } })
      socket.on('open', () => { socket.close(); done(101) })
      socket.on('unexpected-response', (_, response) => done(response.statusCode))
      socket.on('error', () => done(0))
    })
    assert(upgraded === 403, `the stolen token is refused by the next run: ${upgraded}`)
    const held = await fetch(`${origin}/local/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ session: kept }) })
    assert(held.status === 403, 'the stolen token is not a session in the next run')

    // The old tab can't reach the new run: it says how to open it again.
    await page.getByRole('button', { name: 'Reconnect', exact: true }).click()
    await page.getByText(/isn’t serving .* on this page anymore/).first().waitFor(wait)
    await squatter.close()

    const launch = new URL(bridge.url)
    await page.goto(`${launch.origin}/${new URL(terminalUrl).search}${launch.hash}`)
    await opened(page)
    await page.waitForSelector(LIVE, wait)
    assert(new URL(page.url()).search === new URL(terminalUrl).search, 'the launch link kept the selected terminal')
    await writerStatus(page).getByText('Writer', { exact: true }).waitFor(wait)
  })

  // Needs you is Glacier's screen (ov-1755): open the item, then answer it.
  await showNeeds(page)
  const decision = page.locator('.g-need').filter({ hasText: 'Run the deployment checks?' })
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
  writeFileSync(join(core.dir, 'open-landing'), '')
  const landing = page.locator('#plan section').filter({ has: page.getByRole('heading', { name: /^Landing(?: 0)?$/ }) })
  await landing.getByText('Checking Here', { exact: true }).waitFor(wait)
  writeFileSync(join(core.dir, 'advance-landing'), '')
  await landing.getByText(/^checking on ci$/i).waitFor(wait)
  console.log('local: answered Needs You, read the committed diff and followed the landing in Plan')

  await terminalsWalk({ page, runtime: core.runtime, label: 'local', agents: true, chooseCheckout, work, assert, wait, cli, shoot, failures })
  await context.close()

  await step('a terminal started before going elsewhere opened nothing, its read late or failed', async () => {
    const gated = await newContext()
    try {
      // A launch link of its own: the one the bridge printed is used.
      const link = spawnSync(cli, ['web', '--no-open', '--assets', dist], { env: { ...process.env, FARCOOLER_HOME: core.runtime }, encoding: 'utf8', timeout: 30_000 })
      await lateReadWalk({ context: gated, url: link.stdout.trim(), opened, chooseCheckout, assert, wait })
    } finally {
      await gated.close()
    }
  })
  await bridge.stop()
}

/// A real core the bridge starts, stopped under an attached shell.
async function daemonRestart() {
  const home = join(scratch, 'home')
  const repo = join(scratch, 'repos', 'restart')
  mkdirSync(repo, { recursive: true })
  const git = (...a) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.email=t@localhost', '-c', 'user.name=Restart', 'commit', '-qm', 'Base', '--allow-empty')
  // Stand-in agents and a plain shell for every pane this core starts.
  const env = { FARCOOLER_TEST_STUB_AGENTS: '1', FARCOOLER_TEST_SHELL: '/bin/sh' }
  const bridge = await startBridge(home, env)
  const daemonEnv = { ...process.env, FARCOOLER_HOME: home, ...env }
  const run = (...a) => execFileSync(cli, a, { env: daemonEnv, encoding: 'utf8' })
  // The bridge started this core, and its terminals outlive it in tmux by
  // design: both are stopped here, the tmux server by the name the core gave
  // it (crates/tmux's `farcooler-<install id>`).
  stopping.push(() => {
    spawnSync(cli, ['daemon', 'stop'], { env: { ...process.env, FARCOOLER_HOME: home }, stdio: 'ignore' })
    const id = join(home, 'install-id')
    if (existsSync(id)) spawnSync('tmux', ['-L', `farcooler-${readFileSync(id, 'utf8').trim()}`, 'kill-server'], { stdio: 'ignore' })
  })
  run('root', 'add', join(scratch, 'repos'))
  run('repo', 'register', repo)
  const repoId = JSON.parse(run('--json', 'repo', 'list')).repositories[0].id
  const tree = JSON.parse(run('--json', 'worktree', 'create', '--branch', 'restart', repoId, 'Restart checkout'))
  const shell = JSON.parse(run('--json', 'terminal', 'create', tree.id, '--title', 'Restart shell')).id
  assert(shell, 'a shell to restart under')

  const context = await newContext()
  const page = await context.newPage()
  watch(page)
  /// Every byte the page's channels received since `from`, as text.
  const received = []
  page.on('websocket', ws => ws.on('framereceived', f => received.push(Buffer.from(f.payload).toString('latin1'))))
  await page.goto(bridge.url.replace('/#', `/?terminal=${shell}#`))
  await opened(page)
  await page.waitForSelector(LIVE, wait)
  const screen = () => run('terminal', 'screen', shell)
  await page.locator(LIVE).click()
  await page.keyboard.type("printf 'before-%d\\n' 7")
  await page.keyboard.press('Enter')
  await until('the shell printed before-7', () => screen().includes('before-7'))
  onlyLoopback([bridge.pid], 'the bridge')

  // The page reconnects by itself (ov-1653), and the bridge starts the core
  // again for it, often before `daemon stop` (which blocks this process)
  // returns: every word the runner line shows is kept, so a Reconnecting
  // that has passed is still seen, and a Reconnect request fails the walk.
  await page.evaluate(() => {
    const health = document.getElementById('runner-health')
    globalThis.__healthSeen = []
    new MutationObserver(() => globalThis.__healthSeen.push(health.textContent)).observe(health, { childList: true, characterData: true, subtree: true })
  })
  const from = received.length
  run('daemon', 'stop')
  await page.waitForFunction(() => globalThis.__healthSeen.some(word => !/^Connected/.test(word)), null, wait)
  await page.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
  const seen = await page.evaluate(() => globalThis.__healthSeen)
  assert(!seen.includes('Disconnected') && !seen.includes('Unavailable'), `the page asked for Reconnect after the core restarted: ${seen.join(' → ')}`)
  await page.waitForSelector(LIVE, wait)
  await until('the reattached pane replayed before-7', () => received.slice(from).some(f => f.includes('before-7')))
  await page.locator(LIVE).click()
  await page.keyboard.type("printf 'after-%d\\n' 8")
  await page.keyboard.press('Enter')
  await until('typing after the restart reached the same shell', () => screen().includes('after-8') && screen().includes('before-7'))
  await shoot(page, 'after-restart')
  await context.close()
  await bridge.stop()
  console.log('local: the daemon restarted under an attached shell; the page reconnected by itself, replayed it and typed into it')
}

try {
  await step('workday', workday)
  await step('daemon restart with replay', daemonRestart)
} finally {
  for (const stop of stopping.reverse()) await Promise.resolve(stop()).catch(() => {})
}
if (strays.length) failures.push(`requests left this computer: ${[...new Set(strays)].join(', ')}`)
if (violations.length) failures.push(`CSP violations: ${JSON.stringify(violations)}`)
if (failures.length) {
  console.error(`local-workday: ${failures.length} failure(s), scratch kept at ${scratch}:\n- ${failures.join('\n- ')}`)
  process.exit(1)
}
rmSync(scratch, { recursive: true, force: true })
console.log('local-workday: passed')
