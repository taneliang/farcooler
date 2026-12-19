// The workday (workday-steps.mjs) on this computer's own core through
// `farcooler web` (ov-1471), with no account, relay, passkey or SSH:
//
// 1. **Offline start and the workday** on the disposable workday core
//    (crates/daemon/examples/web_workday_runner.rs): the page loads with every
//    request off this computer refused and none attempted, and the bridge and
//    the core listen on loopback alone. Then the workday's steps.
// 2. **Browser reconnect, past a squatter.** The bridge dies under the page
//    without ending its run, and another server takes its port, as another
//    OS user could: the page's bookmark loads that server's page, which reads
//    the session token the tab kept. `farcooler web` then won't send that
//    server a launch link, starts a bridge on a port no run served on, and
//    that bridge refuses the stolen token. The old tab says to run
//    farcooler web; the new launch link brings back the selected terminal
//    with the writer lease.
// 3. A terminal started before going elsewhere opens nothing
//    (late-read-walk.mjs).
//
// What the hosted workday does that this doesn't, and why: there is no
// sign-in, passkey or CLI enrollment (a launch token replaces all three), one
// core per bridge, so no runner switching, and the shells and agents of
// terminals-walk.mjs are started and restarted there, on each runner.
//
//   node test/browser/walk-ticket.mjs runner --part local-core --workday-runner BINARY --workday-cli farcooler

import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'

import { WebSocket } from 'ws'

import { lateReadWalk } from './late-read-walk.mjs'
import { browser, cli, dist, localWalk, newContext, onlyLoopback, opened, shoot, startBridge, startWorkdayCore, step, stopping, until, watch } from './local-host.mjs'
import { answerNeed, assert, chooseCheckout, followLanding, LIVE, nativeTakeover, orderPlan, recoverLost, reviewChanges, secondTab, showTab, startAgent, tmuxOutage, typingHere, wait } from './workday-steps.mjs'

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
  console.log('other origins, other host names and missing or made-up tokens are refused')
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
  assert(await page.locator('#add-runner').count() === 0, 'a local page offers no Add a New Runner')
  assert(await page.locator('#show-account').isHidden(), 'a local page has no account')
  onlyLoopback([bridge.pid, core.pid], 'the bridge and the core')
  console.log('opened this computer’s core with a launch token, offline and with no account')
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
  console.log('a second farcooler web relaunches this bridge; the address reopens on the kept session; a used launch token opens nothing elsewhere')

  const started = await startAgent(page)
  await tmuxOutage(page, core.dir)
  const terminalUrl = await recoverLost(page, started, shoot)
  await secondTab(context, terminalUrl, async (tab, url) => {
    watch(tab)
    await tab.goto(url)
    await opened(tab)
  })
  await nativeTakeover(page, terminalUrl, cli, core.runtime)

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
    // Its toast is left out of the accessibility tree while another is announced, so it is found by what it is about.
    await page.locator('.ui-toast[data-notice="link"] .ui-button', { hasText: 'Reconnect' }).click()
    await page.getByText(/isn’t serving .* on this page anymore/).first().waitFor(wait)
    await squatter.close()

    const launch = new URL(bridge.url)
    await page.goto(`${launch.origin}/${new URL(terminalUrl).search}${launch.hash}`)
    await opened(page)
    // An agent's page opens on its Activity.
    await showTab(page, 'Terminal')
    await page.waitForSelector(LIVE, wait)
    assert(new URL(page.url()).search === new URL(terminalUrl).search, 'the launch link kept the selected terminal')
    await typingHere(page)
  })

  await answerNeed(page)
  await reviewChanges(page)
  await followLanding(page, core.dir)
  await orderPlan(page, cli, core.runtime)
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

await localWalk({ workday })
