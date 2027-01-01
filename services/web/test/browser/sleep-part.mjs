#!/usr/bin/env node
// What the web client does when a tab sleeps (ov-840, measuring ov-772's
// reconnect), in Playwright's three engines, against a real sshd in front of
// crates/web's fake daemon, the real wasm, and the real reconnect.ts.
//
//   node test/browser/walk-reconnect.mjs daemon --part sleep --fake-daemon BINARY [--dist dist]
//        [--engines chromium,webkit,firefox] [--cases a,b,c] [--no-clock]
//        [--json FILE] [--turnsrv BINARY]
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
// No case may need a tap (ov-1688). The software passkey refuses a sign-in with
// no click behind it, as Safari does (walk-parts.mjs `softPasskey`), and the
// runner takes session keys (ov-1899), as a current one does. So a case that
// shows Reconnect, or uses the passkey at all after the first sign-in, fails.
// The dead-path cases (the splice behind a live ICE path goes silent: the
// runner's end of the SSH is gone, as when the runner restarts) need a fresh
// session, which the session key signs. Every case that ends a link also
// expects the page's line saying why.
//
// Every case also compares the terminal before and after (xterm's own buffer):
// its scrollback, its cursor and how far up it was scrolled. The fake runner
// sends a pane's history again to whoever attaches next, as the real one does.
//
// new-network and lock-past-grace (with --turnsrv) are a change from one
// network to another with the page awake, and a phone locked for so long that
// the runner let the session go.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'
import { openScreen, terminalRows } from './frame-steps.mjs'
import { fileFlag, finish, flag, has } from './journey.mjs'
import { startRtc, startTurn } from './rtc-stub.mjs'
import { connectIfAsked, enroll, launch, passkeyParts, removeScratch, router, SCREEN_WITHIN_MS, scratchSshd, softPasskey, statusSays, webkitDroppedSend } from './walk-parts.mjs'

const dist = resolve(flag('--dist') ?? 'dist')
const fakeDaemon = fileFlag('--fake-daemon')
const engineNames = (flag('--engines') ?? 'chromium,webkit,firefox').split(',')
const only = flag('--cases')?.split(',')
const jsonOut = flag('--json')
const turnsrv = flag('--turnsrv') && resolve(flag('--turnsrv'))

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
// A runner that takes session keys and keeps a pane's history (fake_daemon.rs).
writeFileSync(join(dir, 'session-keys'), '')
writeFileSync(join(dir, 'history'), '')
const typed = sshd.typed
let turn = turnsrv ? await startTurn(turnsrv) : null
const relayed = () => (turn ? [turn.urls.udp] : [])
/// The stand-in's candidates: `relay` for a lock-* case, so its path is the
/// TURN server's and goes with it.
let standInPolicy = 'all'
/// How long the stand-in holds a connection whose ICE failed: past every
/// lock-* case's real wait.
const STAND_IN_GRACE_MS = 5 * 60_000
/// The case's own, when it is shorter: the runner lets the session go.
let standInGraceMs = STAND_IN_GRACE_MS
/// While a lock-* case sleeps: the page's calls to the relay fail.
let unreachable = false
const rtc = await startRtc({ ice: { browser: relayed, runner: relayed }, standInPolicy: () => standInPolicy, standInGraceMs: () => standInGraceMs })
const reach = await rtc.runner('studio', sshd.port)
const serve = router(request => rtc.fetch(request, handle), brotliDecompressSync)
const passkey = await passkeyParts()

const sleepMs = n => new Promise(r => setTimeout(r, n))
const LIVE = '.g-term-host .terminal-host[data-attached="true"]'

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
  await context.addInitScript(softPasskey, { ...passkey, origin, rpId: HOST, needsClick: true, verifies: true })
  await context.addInitScript(() => (globalThis.__fcTerminal = (host, term) => (host.__term = term)))
  // Every notice shown with nothing to click, however briefly: none may be (ov-1909).
  await context.addInitScript(() => {
    globalThis.__bareNotices = []
    new MutationObserver(() => {
      const toast = document.querySelector('.ui-toast[data-notice="link"]')
      if (toast && !toast.querySelector('.ui-button')) globalThis.__bareNotices.push(toast.textContent.trim())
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
  // The page puts a pane back where the last case left it scrolled, 150 ms after
  // the replay (terminal.ts). That can land while `arrange` is typing and move
  // the view under it (ov-2320: 81 lines up, not 40). Forgotten here, on the
  // page that saved it: the next one reads it as soon as it loads.
  if (!first) await page.evaluate(() => Object.keys(localStorage).filter(k => k.endsWith(':raw-scroll')).forEach(k => localStorage.removeItem(k)))
  await page.goto(origin)
  if (first) await enroll(page, { sshd, rtc, me })
  // A case after the first may join the login the last one left (ov-1898).
  await connectIfAsked(page)
  // The landing is the Board (ov-1778): a terminal is opened from the Agents list.
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: SCREEN_WITHIN_MS })
  await openScreen(page, terminalRows(page).first())
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await sessionKeyKept(page)
}

/// Wait for the browser to keep the session key the runner enrolled: a page
/// that slept before then would have only its passkey.
async function sessionKeyKept(page) {
  const kept = () =>
    page.evaluate(async () => {
      const db = await new Promise(r => (indexedDB.open('farcooler').onsuccess = e => r(e.target.result)))
      const key = await new Promise(r => (db.transaction('device').objectStore('device').get('session:r1').onsuccess = e => r(e.target.result)))
      db.close()
      return !!key
    })
  for (const until = Date.now() + 20_000; !(await kept()); await sleepMs(200))
    if (Date.now() > until) throw new Error('the browser never kept a session key')
}

/// What the live terminal holds: every line of its buffer, where the cursor is
/// in it, and how many lines above the bottom it is scrolled.
const screenOf = page =>
  page.evaluate(LIVE => {
    const term = document.querySelector(LIVE)?.__term
    if (!term) return null
    const buffer = term.buffer.active
    const lines = Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i).translateToString(true))
    return { lines, cursor: [buffer.cursorX, buffer.baseY + buffer.cursorY], scrolled: buffer.baseY - buffer.viewportY }
  }, LIVE)

/// Lines of scrollback, a cursor in the middle of a line, and the view left
/// above the bottom. Answers what the terminal then holds.
async function arrange(page, n) {
  await page.locator(`${LIVE} .xterm`).click({ timeout: 5000 })
  // The pane is live before its replay is on screen, and the replay says
  // whether the history still has to be pasted.
  await page.waitForFunction(LIVE => document.querySelector(LIVE)?.__term.buffer.active.getLine(0)?.translateToString(true).startsWith('replay$'), LIVE, { timeout: 10_000 })
  if (!(await screenOf(page)).lines.includes('history 119'))
    await page.evaluate(LIVE => document.querySelector(LIVE).__term.paste(Array.from({ length: 120 }, (_, i) => `history ${i}\n`).join('')), LIVE)
  await page.keyboard.press('Enter')
  await page.keyboard.type(`case ${n} cursor here`)
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
  const column = `case ${n} cursor `.length
  let seen
  for (const until = Date.now() + 10_000; Date.now() < until; await sleepMs(100)) {
    seen = await screenOf(page)
    if (seen.lines[seen.cursor[1]] === `case ${n} cursor here` && seen.cursor[0] === column) break
  }
  if (seen.cursor[0] !== column) throw new Error(`the terminal never showed the cursor's line: ${JSON.stringify(seen.lines.slice(-3))} at ${seen.cursor}`)
  await page.evaluate(LIVE => document.querySelector(LIVE).__term.scrollLines(-40), LIVE)
  seen = await screenOf(page)
  if (seen.scrolled !== 40 || seen.lines.length < 120) throw new Error(`no scrollback to keep: ${seen.lines.length} lines, ${seen.scrolled} scrolled`)
  return seen
}

/// Null once the terminal holds what it did `before`; else what differs, after
/// the replay has had time to be written and the view put back.
async function screenKept(page, before) {
  let now
  for (const until = Date.now() + 10_000; Date.now() < until; await sleepMs(200)) {
    now = await screenOf(page)
    if (JSON.stringify(now) === JSON.stringify(before)) return null
  }
  if (!now) return 'no live terminal'
  const at = before.lines.findIndex((line, i) => now.lines[i] !== line)
  const lines = at < 0 ? `${now.lines.length} lines` : `${now.lines.length} lines, line ${at} is ${JSON.stringify(now.lines[at])}, not ${JSON.stringify(before.lines[at])}`
  return `the terminal was not kept: ${lines} (was ${before.lines.length}); cursor ${now.cursor} (was ${before.cursor}); scrolled ${now.scrolled} (was ${before.scrolled})`
}

/// What the page is showing about the link (its toast), and whether the terminal is live.
const LINK = '.ui-toast[data-notice="link"]'
const state = page =>
  page.evaluate(([LINK, LIVE]) => {
    const toast = document.querySelector(LINK)
    const note = document.querySelector('.g-ticket-page .g-term-note')
    // Coming back by itself shows a spinner; only what needs a click shows the toast (ov-1909).
    const spinner = document.querySelector('.ui-linking')
    return {
      link: toast ? toast.querySelector('.ui-toast-title').textContent : spinner ? `spinner | ${spinner.title}` : 'up',
      bare: globalThis.__bareNotices ?? [],
      action: toast?.querySelector('.ui-button')?.textContent ?? '',
      live: !!document.querySelector(LIVE),
      paneNote: note?.textContent ?? '',
      touches: globalThis.__touches,
      refused: globalThis.__refused,
    }
  }, [LINK, LIVE])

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
  // Past the runner's grace: it let the session go, so a new one is made.
  { name: 'lock-past-grace', ms: T10, lock: true, offline: true, gone: true },
  // Wi-Fi to cellular with the page awake and in front: nothing tells it.
  { name: 'new-network', ms: 0, lock: true, awake: true },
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
  standInGraceMs = c.gone ? 2000 : STAND_IN_GRACE_MS
  try {
    const out = await runCase(engine, s, c, n)
    const bare = (await state(s.page)).bare
    if (bare.length) return { ...out, result: 'lost the pane', detail: `a notice with nothing to click was shown: ${bare[0]}` }
    return out
  } finally {
    standInPolicy = 'all'
    standInGraceMs = STAND_IN_GRACE_MS
  }
}

async function runCase(engine, s, c, n) {
  const { page, context } = s
  await connected(s, false)
  const before = await arrange(page, n)
  const out = { engine, case: c.name }
  const seen = { ...rtc.seen }
  const touches = (await state(page)).touches
  const endings = s.endings.length
  if (c.slow) writeFileSync(join(dir, 'slow'), String(c.slow))
  const cdp = engine === 'chromium' ? await context.newCDPSession(page) : null
  await sleepMs(c.idle ?? Number(process.env.SLEEP_SETTLE ?? 0))
  if (c.idle) return { ...out, result: (await state(page)).link === 'up' ? 'reconnected without help' : 'lost the pane', detail: `idle ${c.idle} ms: ${(await state(page)).link}` }
  if (c.awake) return await awakeResult(page, n, out, before, seen, touches, endings, s)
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
  if (c.lock) return await lockResult(page, c, n, out, woke, before, seen, touches, said)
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
  const lost = detail => ({ ...out, result: 'lost the pane', detail })
  if (after.action) return lost(`needed a tap: ${after.link}`)
  if (after.link !== 'up' || !after.live) return lost(`not back: ${after.link}; pane live=${after.live}, note=${JSON.stringify(after.paneNote)}`)
  if (after.touches !== touches) return lost(`the passkey was used ${after.touches - touches} time(s)`)
  const changed = await screenKept(page, before)
  if (changed) return lost(changed)
  if (!(await typesThrough(page, `ok${n}a`))) return lost('the pane is up, but input did not reach the runner')
  const shown = out.notice === 'up' ? 'no notice shown' : `back by itself ${Date.now() - woke} ms after waking, past a spinner`
  return { ...out, result: 'reconnected without help', detail: `${shown}; no passkey, terminal kept, input reached the runner` }
}

/// The network under a page that is awake and in front goes, and another
/// comes: the page must notice and move the same connection, with no tap.
async function awakeResult(page, n, out, before, seen, touches, endings, s) {
  const lost = detail => ({ ...out, result: 'lost the pane', detail })
  const changed = Date.now()
  await turn.stop()
  turn = await startTurn(turnsrv)
  let after
  do {
    await sleepMs(100)
    after = await state(page)
  } while (!(rtc.seen.restarts > seen.restarts && after.link === 'up') && !after.action && Date.now() - changed < SELF_WITHIN_MS)
  if (after.action) return lost(`needed a tap: ${after.link}`)
  if (!(rtc.seen.restarts > seen.restarts && after.link === 'up' && after.live)) return lost(`not moved: ${after.link}, ${rtc.seen.restarts - seen.restarts} restart(s)`)
  const kept = await screenKept(page, before)
  if (kept) return lost(kept)
  if (!(await typesThrough(page, `ok${n}net`))) return lost('the pane is up, but input did not reach the runner')
  const fresh = rtc.seen.offers - seen.offers - (rtc.seen.restarts - seen.restarts)
  if (fresh > 0) return lost(`a fresh session was made (${fresh})`)
  if (after.touches !== touches) return lost(`the passkey was used ${after.touches - touches} time(s)`)
  if (s.endings.length > endings) return lost(`the link was ended: ${s.endings.slice(endings).join('; ')}`)
  return { ...out, result: 'reconnected without help', recoveredMs: Date.now() - changed, detail: `a new network while awake: moved by an ICE restart, a keystroke reached the runner ${Date.now() - changed} ms after; no passkey, terminal kept` }
}

/// A lock-* case: back by itself on the same connection, moved by an ICE
/// restart, with no new session and no passkey; timed from waking to a
/// keystroke the runner gets. Past the runner's grace, a new session instead,
/// still with no passkey.
async function lockResult(page, c, n, out, woke, before, seen, touches, said) {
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
  const changed = await screenKept(page, before)
  if (changed) return fail(changed)
  const tag = `ok${n}lock`
  if (!(await typesThrough(page, tag))) return fail('the pane is up, but input did not reach the runner')
  const recovered = Date.now() - woke
  const restarts = rtc.seen.restarts - seen.restarts
  const fresh = rtc.seen.offers - seen.offers - restarts
  if (restarts < 1) return fail('no ICE restart was signaled')
  if (after.touches !== touches) return fail(`the passkey was used ${after.touches - touches} time(s)`)
  if (c.gone && fresh < 1) return fail('the runner had let the session go, yet no new one was made: the case tested nothing')
  if (!c.gone && fresh > 0) return fail(`a fresh session was made (${fresh}): the held connection was not moved`)
  if (!c.gone && said.some(line => line.includes('link ended'))) return fail(`the link was ended: ${said.join('; ')}`)
  out.noticedMs = null
  out.notice = noticed === null ? 'up' : 'spinner'
  out.recoveredMs = recovered
  out.result = 'reconnected without help'
  out.detail = `slept ${LOCK_REAL_MS / 1000} s real, woke on a new network, and a keystroke reached the runner ${recovered} ms after waking: ${restarts} ICE restart, ${c.gone ? 'refused, then a new session' : 'no new session'}, no passkey, terminal kept${noticed === null ? '' : `; a spinner from ${noticed} ms`}`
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
