#!/usr/bin/env node
// What the web client does when a tab sleeps (ov-840, measuring ov-772's
// reconnect), in Playwright's three engines, against a real sshd in front of
// crates/web's fake daemon, the real wasm, and the real reconnect.ts.
//
//   node test/browser/walk-reconnect.mjs daemon --part sleep --fake-daemon BINARY [--dist dist]
//        [--engines chromium,webkit,firefox] [--cases a,b,c] [--no-clock]
//        [--json FILE] [--split] [--turnsrv BINARY] [--passkey-needs-click]
//
// Every engine signs with the same software passkey (a P-256 key made here and
// handed to the page as `navigator.credentials`), because only Chromium has a
// virtual authenticator. A "touch" is one `credentials.get`. The page dials as
// it does in production, over a WebRTC data channel signaled through a stub
// relay (rtc-stub.mjs); a reconnect is a new signaling session and a new peer
// connection, with no reload. --turnsrv (crates/turnsrv's binary) gives both
// ends a relay too, for a machine where an engine's direct pair can't connect.
//
// How a sleep is simulated, and what each part is and is not:
//
// - The tab goes hidden, then visible: `document.visibilityState` is
//   overridden and `visibilitychange` dispatched. Headless engines never
//   hide a page by themselves, so this tests the page's handler, not the
//   engine's own decision to throttle.
// - Frozen JavaScript: Playwright's fake clock is paused, so no page timer
//   fires, then set forward by the sleep (1 or 10 minutes, never waited out)
//   and resumed, which makes every overdue timer fire at once, as a thawed
//   tab's do. In Chromium CDP `Page.setWebLifecycleState` frozen is asked for
//   too, but headless Chromium does not stop a visible page's timers with it
//   (measured: a 100 ms timer still ticked), so it adds nothing. Network
//   callbacks still run during the pause, which a real freeze does not allow.
// - A dead path: the splice behind the data channel drops every byte both ways
//   without closing anything, as a path that stopped carrying does.
// - Lid closed: a freeze and a dead path and the browser offline for the
//   whole sleep, then `online`. An approximation: a real lid close also stops
//   the network stack and the radio, and the OS's TCP timers.
// - A busy runner (ov-1513): the fake daemon answers each probe 5 s late, with
//   everything behind it, while the tab comes back. The link must be kept.
// - A phone locked past ICE's 30 s, on a new network when it wakes (ov-1653;
//   the lock-* cases, which need --turnsrv): the session is relayed, the TURN
//   server under it is stopped and another started, and the sleep is waited
//   out for real (LOCK_REAL_MS) so the runner's ICE fails, while the page's
//   clock jumps the case's time. The page is offline meanwhile, as a locked
//   phone between networks is: a headless engine runs a frozen page's
//   network callbacks, and without this the page would move the connection
//   in its sleep. The stand-in runner holds a connection whose
//   ICE failed for STAND_IN_GRACE_MS, as crates/rtc's door holds one for
//   `GRACE`. The page must move the same connection with an ICE restart: no
//   new session, no passkey.
//
// --passkey-needs-click makes the software passkey refuse a sign-in with no
// click behind it, as Safari does (walk-parts.mjs `softPasskey`). A case that
// came back by itself then came back with no passkey at all; one that needs
// the passkey stops at Reconnect, and a lock-* case that does is a failure.
// The dead-path cases (the splice behind a live ICE path goes silent: the
// runner's end of the SSH is gone, as when the runner restarts) need a fresh
// session, so they end "needed a touch" there, which is right.
//
// Every case that ends a link also expects the page's line saying why. Since
// ov-1653 a dead link is followed by a fresh session the page makes by
// itself, signed in with no click where the browser allows it (the software
// passkey here does), so the dead cases end "reconnected without help" too;
// the Reconnect click is left for when those tries give up.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'
import { runCommand, terminalRows } from './frame-steps.mjs'
import { fileFlag, finish, flag, has } from './journey.mjs'
import { startRtc, startTurn } from './rtc-stub.mjs'
import { connectIfAsked, enroll, launch, passkeyParts, removeScratch, router, SCREEN_WITHIN_MS, scratchSshd, softPasskey, statusSays, webkitDroppedSend } from './walk-parts.mjs'

const dist = resolve(flag('--dist') ?? 'dist')
const fakeDaemon = fileFlag('--fake-daemon')
const engineNames = (flag('--engines') ?? 'chromium,webkit,firefox').split(',')
const only = flag('--cases')?.split(',')
const jsonOut = flag('--json')
const turnsrv = flag('--turnsrv') && resolve(flag('--turnsrv'))
const split = has('--split')
const needsClick = has('--passkey-needs-click')

const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
const origin = `https://${HOST}`

const scratch = mkdtempSync(join(tmpdir(), 'fc-sleep-'))
const bundled = join(scratch, 'shell-server.mjs')
await build({ entryPoints: ['test/browser/shell-server.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'error' })
const { shellHandler } = await import(pathToFileURL(bundled).href)
const handle = shellHandler(path => (existsSync(join(dist, path)) ? readFileSync(join(dist, path)) : null), { csp: [] })

const me = execFileSync('/usr/bin/id', ['-un']).toString().trim()
const sshd = await scratchSshd(scratch, fakeDaemon)
const dir = sshd.dir
const typed = sshd.typed
let turn = turnsrv ? await startTurn(turnsrv) : null
const relayed = () => (turn ? [turn.urls.udp] : [])
/// The stand-in's candidates: `relay` for a lock-* case, so its path is the
/// TURN server's and goes with it.
let standInPolicy = 'all'
/// How long the stand-in holds a connection whose ICE failed: past every
/// lock-* case's real wait.
const STAND_IN_GRACE_MS = 5 * 60_000
/// While a lock-* case sleeps: the page's calls to the relay fail.
let unreachable = false
const rtc = await startRtc({ ice: { browser: relayed, runner: relayed }, standInPolicy: () => standInPolicy, standInGraceMs: () => STAND_IN_GRACE_MS })
const reach = await rtc.runner('studio', sshd.port)
const serve = router(request => rtc.fetch(request, handle), brotliDecompressSync)
const passkey = await passkeyParts()

const sleepMs = n => new Promise(r => setTimeout(r, n))
const LIVE = '#terminal .terminal-host:not([hidden])[data-attached="true"]'

const SIDE_LIVE = '#side-stage .terminal-host:not([hidden])[data-attached="true"]'

/// One browser and context, with a switch for the dead path.
async function open(engine) {
  const browser = await launch(engine, scratch)
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  // A locked phone reaches nothing: Playwright's offline mode still lets a
  // routed request through, so the relay's calls are refused here.
  await context.route(`${origin}/**`, (route, request) => (unreachable && request.url().includes('/api/relay/') ? route.abort('internetdisconnected') : serve(route, request)))
  const errors = []
  const page = await context.newPage()
  page.on('pageerror', e => {
    if (!webkitDroppedSend(engine, e)) return errors.push(`page error: ${e.message}`)
    console.log(`${engine}: WebKit dropped a send on a channel whose transport had gone; its own console line, not a page error`)
  })
  /// The page's own account of each link that ended (reconnect.ts).
  const endings = []
  page.on('console', m => m.text().includes('link ended') && endings.push(m.text()))
  if (process.env.SLEEP_DEBUG) page.on('console', m => console.log(`  [${engine} console ${m.type()}] ${m.text()}`))
  await context.addInitScript(softPasskey, { ...passkey, origin, rpId: HOST, needsClick })
  // Every notice shown with nothing to click, however briefly: none may be (ov-1909).
  await context.addInitScript(() => {
    globalThis.__bareNotices = []
    new MutationObserver(() => {
      const note = document.getElementById('link-note')
      if (note && !note.hidden && document.getElementById('link-action').hidden) globalThis.__bareNotices.push(note.textContent.trim())
    }).observe(document, { subtree: true, attributes: true, childList: true })
  })
  if (!has('--no-clock')) await page.clock.install()
  return {
    browser,
    context,
    page,
    errors,
    endings,
    /// Every path open now goes silent; ones dialed after are fine.
    blackhole: () => reach.blackhole(),
    close: () => browser.close(),
  }
}

/// A fresh page on a connected runner with a live pane; the first call of a
/// context also makes the passkey and enrolls it.
async function connected(s, first) {
  const { page } = s
  await page.goto(origin)
  if (first) await enroll(page, { sshd, rtc, me })
  // A case after the first may join the login the last one left (ov-1898).
  const asked = await connectIfAsked(page)
  // The landing is the Board (ov-1778): a terminal is opened from the Agents list.
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: SCREEN_WITHIN_MS })
  await terminalRows(page).first().click()
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  if (!split) return
  if (first) {
    await runCommand(page, 'Commands')
    await page.locator('#workspace-commands').getByRole('button', { name: /^Split Pane/ }).click()
    await terminalRows(page).nth(1).click()
  }
  await page.waitForSelector(SIDE_LIVE, { timeout: 15_000 })
  if ((await state(page)).touches !== (asked ? 1 : 0)) {
    throw new Error('connecting both terminal panes must take one passkey touch, and none on a login the browser has')
  }
}

/// What the page is showing about the link, and whether the pane is live.
const state = page =>
  page.evaluate(() => {
    const note = document.getElementById('link-note')
    // Coming back by itself shows a spinner; only what needs a click shows the notice (ov-1909).
    const spinner = document.querySelector('.ui-linking')
    return {
      link: !note.hidden ? `${document.getElementById('link-title').textContent} | ${document.getElementById('link-detail').textContent}` : spinner ? `spinner | ${spinner.title}` : 'up',
      bare: globalThis.__bareNotices ?? [],
      action: document.getElementById('link-action').hidden ? '' : document.getElementById('link-action').textContent,
      live: !!document.querySelector('#terminal .terminal-host:not([hidden])[data-attached="true"]'),
      paneNote: document.getElementById('pane-note').hidden ? '' : document.getElementById('pane-note').textContent,
      touches: globalThis.__touches,
      refused: globalThis.__refused,
    }
  })

/// Whether a keystroke reaches the runner now: the one proof the pane works.
async function typesThrough(page, tag, pane = LIVE) {
  await page.locator(`${pane} .xterm`).click({ timeout: 5000 })
  await page.keyboard.type(tag)
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    if (typed().includes(tag)) return true
    await sleepMs(150)
  }
  return false
}

// A woken tab asks at once (reconnect.ts `recheck`) and gives a dead path
// two tries of 7 s before saying so (wire.rs `check`, ov-1513): 14 s and some
// slack.
const NOTICE_WITHIN_MS = 17_000

// How long the page may take to put a dead link back by itself: its
// automatic tries (reconnect.ts `AUTO_FOR_MS`) and some slack.
const SELF_WITHIN_MS = 70_000

const T1 = 60_000
const T10 = 600_000
/// How long a lock-* case's sleep really lasts: past the stand-in's ICE
/// giving up (Chromium's, about 30 s after its path went).
const LOCK_REAL_MS = 40_000

/// A case: how long, and which parts of a sleep.
const CASES = [
  { name: 'idle-20s', ms: 0, dead: false, idle: 20000 },
  { name: 'bg-quick-alive', ms: 0, dead: false },
  // Longer than the core's 2.5 s probe, and longer than the page watched the
  // link for: 20 s covers the page's whole check (two tries of 7 s).
  { name: 'busy-runner-5s', ms: 0, dead: false, slow: 5000, watch: 20_000 },
  { name: 'bg-1min-alive', ms: T1, dead: false },
  { name: 'bg-1min-dead', ms: T1, dead: true },
  { name: 'bg-10min-alive', ms: T10, dead: false },
  { name: 'bg-10min-dead', ms: T10, dead: true },
  { name: 'lid-10min', ms: T10, dead: true, offline: true },
  { name: 'lock-40s-new-network', ms: LOCK_REAL_MS, lock: true, offline: true },
  { name: 'lock-10min-new-network', ms: T10, lock: true, offline: true },
]

const setVisible = (page, visible) =>
  page.evaluate(visible => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !visible })
    document.dispatchEvent(new Event('visibilitychange'))
  }, visible)

async function run(engine, s, c, n) {
  const { page, context } = s
  if (c.lock && !turn) return { engine, case: c.name, result: 'skipped', detail: 'needs --turnsrv' }
  standInPolicy = c.lock ? 'relay' : 'all'
  try {
    const out = await runCase(engine, s, c, n)
    const bare = (await state(s.page)).bare
    if (bare.length) return { ...out, result: 'lost the pane', detail: `a notice with nothing to click was shown: ${bare[0]}` }
    return out
  } finally {
    standInPolicy = 'all'
  }
}

async function runCase(engine, s, c, n) {
  const { page, context } = s
  await connected(s, false)
  const out = { engine, case: c.name }
  const seen = { ...rtc.seen }
  const touches = (await state(page)).touches
  const endings = s.endings.length
  if (c.slow) writeFileSync(join(dir, 'slow'), String(c.slow))
  const cdp = engine === 'chromium' ? await context.newCDPSession(page) : null
  await sleepMs(c.idle ?? Number(process.env.SLEEP_SETTLE ?? 0))
  if (c.idle) return { ...out, result: (await state(page)).link === 'up' ? 'reconnected without help' : 'lost the pane', detail: `idle ${c.idle} ms: ${(await state(page)).link}` }
  await setVisible(page, false)
  if (c.dead) s.blackhole()
  if (c.offline) {
    await context.setOffline(true)
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  }
  const start = Date.now()
  await page.evaluate(() => {
    globalThis.__ticks = 0
    globalThis.__tickTimer ??= setInterval(() => globalThis.__ticks++, 100)
  })
  // Chromium's own freeze is asked for and measured: in headless Chromium it
  // does not stop a visible page's timers (see the report), so every engine
  // also gets the fake-clock freeze, which does.
  if (cdp) await cdp.send('Page.setWebLifecycleState', { state: 'frozen' })
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await sleepMs(1500)
  if (cdp) {
    await cdp.send('Page.setWebLifecycleState', { state: 'active' })
    out.ticksWhileFrozen = await page.evaluate(() => globalThis.__ticks)
  }
  if (c.lock) {
    // The network under the session goes, and another comes; the runner's
    // ICE is given time to give up on the page.
    unreachable = true
    await turn.stop()
    turn = await startTurn(turnsrv)
    await sleepMs(LOCK_REAL_MS)
    out.runnerHeld = rtc.seen.held - seen.held
    unreachable = false
  }
  if (c.ms) await page.clock.setSystemTime((await page.evaluate(() => Date.now())) + c.ms)
  await page.clock.resume()
  out.how = `fake clock paused 1.5 s real, jumped ${c.ms / 60000} min, resumed${cdp ? `; Chromium's own freeze asked for too, and a 100 ms page timer still ticked ${out.ticksWhileFrozen} times in the 1.5 s` : ''}`
  if (c.offline) {
    await context.setOffline(false)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
  }
  const woke = Date.now()
  await setVisible(page, true)
  out.slept = `${((woke - start) / 1000).toFixed(1)} s real, ${c.ms / 60000} min on the page's clock`
  // What it settles to without a touch, within a few seconds past the probes.
  // A dead path is waited on until the page says why it ended the link,
  // past both of its check's tries (a restart's notice comes first, and its
  // line once the moved connection was given its 8 s to carry something); a
  // live one is watched for `watch` and must stay up.
  const whys = /link ended cause=(probe-timeout|silence|socket-close|restart-failed) idle_ms=\d+/
  const watch = c.dead ? NOTICE_WITHIN_MS + 2000 : (c.watch ?? 10_000)
  const waiting = () => (c.dead ? !s.endings.slice(endings).some(line => whys.test(line)) : after.link === 'up')
  let after
  do {
    await sleepMs(250)
    after = await state(page)
  } while (waiting() && Date.now() - woke < watch)
  if (c.slow) rmSync(join(dir, 'slow'))
  const said = s.endings.slice(endings)
  if (c.lock) return await lockResult(page, c, n, out, woke, seen, touches, said)
  if (c.dead && !said.some(line => whys.test(line))) return { ...out, result: 'lost the pane', detail: `no line saying why the link ended: ${JSON.stringify(said)}` }
  if (!c.dead && said.length) return { ...out, result: 'lost the pane', detail: `a live link was ended: ${said.join('; ')}` }
  if (c.slow && after.link !== 'up') return { ...out, result: 'lost the pane', detail: `a busy runner's link was given up: ${after.link}` }
  out.notice = after.link
  out.noticedMs = after.link === 'up' ? null : Date.now() - woke
  // The page reconnecting by itself (ov-1653) shows a spinner; wait it out,
  // to the pane back or a Reconnect button.
  const selfUntil = Date.now() + SELF_WITHIN_MS
  while (after.link !== 'up' && !after.action && !/Can’t|couldn’t|Couldn’t/.test(after.link) && Date.now() < selfUntil) {
    await sleepMs(250)
    after = await state(page)
  }
  if (after.link === 'up') await page.waitForSelector(LIVE, { timeout: 15_000 }).catch(() => {})
  after = await state(page)
  if (after.link === 'up') {
    const ok = after.live && (await typesThrough(page, `ok${n}a`))
    out.result = ok ? 'reconnected without help' : 'lost the pane'
    const shown = out.notice === 'up' ? 'no notice shown' : `back by itself ${Date.now() - woke} ms after waking, past a spinner`
    out.detail = ok ? `${shown}; input reached the runner` : `link up but pane live=${after.live}, note=${JSON.stringify(after.paneNote)}`
  } else if (after.action) {
    const touchesBefore = after.touches
    const clicked = Date.now()
    await page.click('#link-action')
    let end
    for (let i = 0; i < 200; i++) {
      await sleepMs(300)
      end = await state(page)
      // The SSH link is announced before the terminal has reattached.
      if ((end.link === 'up' && end.live) || /Can’t|couldn’t|Couldn’t/.test(end.link)) break
    }
    const ok = end.link === 'up' && end.live && (await typesThrough(page, `ok${n}b`))
    out.result = ok ? 'needed a touch' : 'lost the pane'
    out.detail = `${end.touches - touchesBefore} touch(es), pane back ${Date.now() - clicked} ms after the click; end: ${end.link}; live=${end.live}${end.paneNote ? `; pane note: ${end.paneNote}` : ''}`
  } else {
    out.result = 'lost the pane'
    out.detail = `no Reconnect button: ${after.link}`
  }
  if (split && out.result !== 'lost the pane') {
    await page.waitForSelector(SIDE_LIVE, { timeout: 15_000 })
    if (!await typesThrough(page, `ok${n}side`, SIDE_LIVE)) {
      return { ...out, result: 'lost the pane', detail: 'input from the split pane did not reach the runner' }
    }
    if ((await state(page)).touches - touches > 1) {
      return { ...out, result: 'lost the pane', detail: 'restoring the split took more than one passkey touch' }
    }
    out.detail += '; input reached the runner from both panes'
  }
  return out
}

/// A lock-* case: back by itself on the same connection, moved by an ICE
/// restart, with no new session and no passkey; timed from waking to a
/// keystroke the runner gets.
async function lockResult(page, c, n, out, woke, seen, touches, said) {
  const fail = detail => ({ ...out, result: 'lost the pane', detail })
  if (!out.runnerHeld) return fail(`the runner end never gave up on the page, so nothing was held: the case tested nothing (the stand-in saw ${JSON.stringify(rtc.seen)})`)
  const until = Date.now() + SELF_WITHIN_MS
  let after = await state(page)
  let noticed = null
  while (Date.now() < until && !(after.link === 'up' && after.live) && !after.action) {
    if (noticed === null && after.link !== 'up') noticed = Date.now() - woke
    await sleepMs(250)
    after = await state(page)
  }
  if (after.action) return fail(`the page asked for Reconnect: ${after.link}; passkey refused ${after.refused} time(s)`)
  if (!(after.link === 'up' && after.live)) return fail(`not back within ${SELF_WITHIN_MS} ms: ${after.link}`)
  const tag = `ok${n}lock`
  if (!(await typesThrough(page, tag))) return fail('the pane is up, but input did not reach the runner')
  const recovered = Date.now() - woke
  const restarts = rtc.seen.restarts - seen.restarts
  const fresh = rtc.seen.offers - seen.offers - restarts
  if (fresh > 0) return fail(`a fresh session was made (${fresh}): the held connection was not moved`)
  if (restarts < 1) return fail('no ICE restart was signaled')
  if (after.touches !== touches) return fail(`the passkey was used ${after.touches - touches} time(s)`)
  if (said.some(line => line.includes('link ended'))) return fail(`the link was ended: ${said.join('; ')}`)
  out.noticedMs = null
  out.notice = noticed === null ? 'up' : 'spinner'
  out.recoveredMs = recovered
  out.result = 'reconnected without help'
  out.detail = `slept ${LOCK_REAL_MS / 1000} s real (the runner held the connection), woke on a new network, and a keystroke reached the runner ${recovered} ms after waking: ${restarts} ICE restart, no new session, no passkey${noticed === null ? '' : `; a spinner from ${noticed} ms`}`
  return out
}

const results = []
const failures = []
try {
  for (const engine of engineNames) {
    let s
    try {
      s = await open(engine)
      await connected(s, true)
      let n = 0
      for (const c of CASES.filter(c => !only || only.includes(c.name))) {
        try {
          const r = await run(engine, s, c, ++n)
          results.push(r)
          console.log(`${engine} ${c.name}: ${r.result}${r.noticedMs != null ? ` (notice ${r.noticedMs} ms after waking: ${r.notice})` : ''}; ${r.detail}`)
        } catch (e) {
          const r = { engine, case: c.name, result: 'harness error', detail: String(e.message).split('\n')[0] }
          results.push(r)
          console.log(`${engine} ${c.name}: harness error: ${r.detail}`)
        }
      }
      for (const e of s.errors) console.log(`${engine} ${e}`)
    } catch (e) {
      failures.push(`${engine} could not run: ${String(e.message).split('\n')[0]}`)
    } finally {
      await s?.close()
    }
  }
} finally {
  sshd.stop()
  await rtc.close()
  await turn?.stop()
  removeScratch(scratch)
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 2))
for (const r of results) if (r.noticedMs > NOTICE_WITHIN_MS) Object.assign(r, { result: 'slow to notice', detail: `${r.detail}; the notice took ${r.noticedMs} ms, over ${NOTICE_WITHIN_MS}` })
const bad = results.filter(r => r.result === 'lost the pane' || r.result === 'slow to notice' || r.result === 'harness error')
finish([...failures, ...bad.map(r => `${r.engine} ${r.case}: ${r.result}: ${r.detail}`)])
