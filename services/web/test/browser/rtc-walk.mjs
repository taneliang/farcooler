#!/usr/bin/env node
// Which way a web session reaches its runner (ov-1536), in Chromium, WebKit
// and Firefox: the real bundle under the shell's CSP, a real WebRTC data
// channel signaled through a stub relay (rtc-stub.mjs), a real sshd, and
// crates/web's fake daemon behind it. sleep-check.mjs is the same path through
// sleep and a dead link.
//
//   node test/browser/rtc-walk.mjs --fake-daemon BINARY --turnsrv BINARY
//        [--dist dist] [--engines chromium,webkit,firefox]
//        [--relayed-direct firefox] [--screenshots DIR] [--json FILE]
//
// --turnsrv is crates/turnsrv's binary, the local TURN server
// (`cargo build -p farcooler-turnsrv`).
//
// In each engine, signed in with a passkey, a terminal and an agent's chat
// are opened, typed into and answered, on:
//
// - **direct**: both ends are handed a TURN server and still connect to each
//   other, and the page says "Connected directly";
// - **relay**: the runner end is held to relayed candidates, so no direct pair
//   exists, and the page says "Connected through a relay". Over TURN/UDP, then
//   with the browser handed only TURN/TCP.
// - **network change** (ov-1653): the relay a session is on goes away, and
//   another takes its place. With no click and no reload, the page restarts
//   ICE on the same peer connection over a new signaling session, and a
//   keystroke typed into the dead path reaches the runner once it is back: the
//   same SSH session, so the pane keeps its scrollback and cursor. The time
//   from the relay going to that keystroke is the time to recover.
// - **network change, restart refused**: the same, with a runner that no
//   longer holds the connection. The page makes a fresh session by itself,
//   signs in (the software passkey needs no click) and puts the pane back,
//   again with no click and no reload; timed the same way.
//
// And in Chromium alone, which can be told to send no UDP
// (`disable_non_proxied_udp`): with only TURN over TLS it connects through the
// relay, and with only TURN over UDP it does not (so the block is real). The
// TLS certificate is a throwaway one the browser is told to accept; a real
// TURN server on 443 needs a key this walk doesn't have. WebKit and Firefox
// take no such flag and refuse the certificate.
//
// --relayed-direct names engines whose direct pair this machine can't connect
// (macOS's firewall holds incoming UDP to an unsigned binary, ov-1502): their
// direct case accepts a relayed path, and says so. CI names none.
//
// --cloudflare FILE adds the same UDP-blocked case against real Cloudflare
// (ov-1558): FILE holds short-lived credentials from generate-ice-servers, as
// the relay mints them (services/relay/src/turn.ts). Chromium is handed only
// `turns:turn.cloudflare.com:443`; the runner end is relayed through
// Cloudflare over UDP. The page's own stats must show the pair it chose is
// relayed over TLS to port 443. The control hands it only TURN over UDP.
// Nothing from the file is printed. `--engines none` runs this case alone.
//
// No CSP violation is allowed (but for what WebKit raises by itself, see
// `open` and `shoot`), and the TURN servers here are not in the policy: no engine holds an
// ICE server to connect-src.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'

import { build } from 'esbuild'

import { atWork, openTerminal, pickSpace, runCommand, terminalRows } from './frame-steps.mjs'
import { startRtc, startTurn } from './rtc-stub.mjs'
import { enroll, launch, passkeyParts, removeScratch, router, scratchSshd, SCREEN_WITHIN_MS, softPasskey, statusSays, webkitDroppedSend } from './walk-parts.mjs'

const args = process.argv.slice(2)
const flag = name => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const dist = resolve(flag('--dist') ?? 'dist')
const fakeDaemon = flag('--fake-daemon') && resolve(flag('--fake-daemon'))
const turnsrv = flag('--turnsrv') && resolve(flag('--turnsrv'))
if (!fakeDaemon || !turnsrv) throw new Error('--fake-daemon BINARY and --turnsrv BINARY are required')
const engineNames = (flag('--engines') ?? 'chromium,webkit,firefox').split(',').filter(e => e && e !== 'none')
const cloudflare = flag('--cloudflare') && cloudflareIce(resolve(flag('--cloudflare')))

/// The TURN entry of a generate-ice-servers answer (or the one object the
/// older generate endpoint gives), as `{urls, username, credential}`.
function cloudflareIce(file) {
  const servers = JSON.parse(readFileSync(file, 'utf8')).iceServers
  const turn = (Array.isArray(servers) ? servers : [servers]).find(e => e?.credential)
  if (!turn) throw new Error(`${file} holds no TURN credential`)
  const urls = Array.isArray(turn.urls) ? turn.urls : [turn.urls]
  const pick = re => urls.find(u => re.test(u))
  const tls = pick(/^turns:turn\.cloudflare\.com:443\?transport=tcp$/)
  const udp = pick(/^turn:turn\.cloudflare\.com:(443|3478)\?transport=udp$/)
  if (!tls || !udp) throw new Error(`${file} offers no TURN over TLS on 443 or no TURN over UDP; it offers ${urls.join(' ')}`)
  const as = list => ({ urls: list, username: turn.username, credential: turn.credential })
  return { tls: as([tls]), udp: as([udp]), udpOnly: as(urls.filter(u => u.startsWith('turn:') && u.endsWith('transport=udp'))) }
}
const relayedDirect = (flag('--relayed-direct') ?? '').split(',')
const shots = flag('--screenshots')
if (shots) mkdirSync(shots, { recursive: true })

const built = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8')).channel
const HOST = built === 'stable' || built === 'preview' ? 'app.farcooler.com' : 'app.canary.farcooler.com'
const origin = `https://${HOST}`

const scratch = mkdtempSync(join(tmpdir(), 'fc-rtc-'))
const bundled = join(scratch, 'shell-server.mjs')
await build({ entryPoints: ['test/browser/shell-server.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled, logLevel: 'error' })
const { shellHandler } = await import(pathToFileURL(bundled).href)
const reports = { csp: [] }
const handle = shellHandler(path => (existsSync(join(dist, path)) ? readFileSync(join(dist, path)) : null), reports)

// A certificate for the TLS listener, made here and thrown away with the walk.
const cert = join(scratch, 'turn-cert.pem')
const key = join(scratch, 'turn-key.pem')
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '2', '-subj', '/CN=turn.test', '-addext', 'subjectAltName=DNS:turn.test,IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' })

const me = execFileSync('/usr/bin/id', ['-un']).toString().trim()
const sshd = await scratchSshd(scratch, fakeDaemon)
// The agent's workspace is listed once this file is there (fake_daemon).
writeFileSync(join(sshd.dir, 'billing'), '')

let turn = await startTurn(turnsrv, { cert, key })
/// What each side is handed, and how the runner end gathers, for the case
/// running now. The runner end uses TURN over UDP, as the runner does.
let use = { browser: [], standInRelayOnly: false }
const rtc = await startRtc({
  ice: {
    browser: () => (Array.isArray(use.browser) ? use.browser.map(kind => turn.urls[kind]) : use.browser),
    runner: () => use.runner ?? [turn.urls.udp],
  },
  standInPolicy: () => (use.standInRelayOnly ? 'relay' : 'all'),
  standInRestarts: () => use.standInRestarts !== false,
})
await rtc.runner('studio', sshd.port)
const serve = router(request => rtc.fetch(request, handle), brotliDecompressSync)

const sleepMs = n => new Promise(r => setTimeout(r, n))
const LIVE = '#terminal .terminal-host:not(.chat-host):not([hidden])[data-attached="true"]'
const CHAT = '.chat-host:not([hidden])'
/// The Agents list's rows that open a terminal (frame-steps' terminalRows).
const MAIN_ROWS = '.g-sidebar .g-agent:not([data-kind="orchestrator"])'
/// What any one Playwright action or wait may take unless it says otherwise: a
/// missing element fails in seconds, by its selector, not at the job's limit.
const ACTION_MS = 15_000
/// What one case may take in all. The slowest passing case (direct: five
/// connects, the layout at two widths, a terminal and a chat) takes well under
/// a minute; the network changes wait up to 90 s for their keystroke.
const STEP_MS = 4 * 60_000
const DIRECT = 'Connected directly'
const RELAY = 'Connected through a relay'
const assert = (ok, message) => {
  if (!ok) throw new Error(message)
}
const waitFor = async (what, ready, ms = 20_000) => {
  const until = Date.now() + ms
  while (!(await ready())) {
    assert(Date.now() < until, `timed out waiting for ${what}`)
    await sleepMs(100)
  }
}

/// A browser with one enrolled passkey for the engine's whole run.
async function open(engine, options) {
  const browser = await launch(engine, scratch, options)
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.route(`${origin}/**`, serve)
  const violations = []
  const s = { engine, browser, context, violations, errors: [], enrolled: false, shooting: false }
  // WebKit reports a style-src-attr violation for any <select> under this
  // policy, its own doing: a page holding nothing but one gets it too.
  const webkits = v => engine === 'webkit' && v.startsWith('style-src-attr ') && v.endsWith(' on SELECT')
  const shooting = v => engine === 'webkit' && s.shooting && v.startsWith('style-src-elem inline ')
  await context.exposeFunction('reportViolation', v => webkits(v) || shooting(v) || violations.push(v))
  await context.addInitScript(() => document.addEventListener('securitypolicyviolation', e => window.reportViolation(`${e.effectiveDirective} ${e.blockedURI} at ${e.sourceFile}:${e.lineNumber} on ${e.target?.tagName ?? 'the page'}`)))
  await context.addInitScript(softPasskey, { ...(await passkeyParts()), origin, rpId: HOST })
  const page = (s.page = await context.newPage())
  page.setDefaultTimeout(ACTION_MS)
  page.setDefaultNavigationTimeout(SCREEN_WITHIN_MS)
  page.on('pageerror', e => {
    if (!webkitDroppedSend(engine, e)) return s.errors.push(`page error in ${running || 'no case'}: ${e.message}`)
    console.log(`rtc-walk: ${engine} ${running || 'no case'}: WebKit dropped a send on a channel whose transport had gone; its own console line, not a page error`)
  })
  if (process.env.RTC_DEBUG) page.on('console', m => console.log(`  [${engine} ${m.type()}] ${m.text()}`))
  return s
}

/// From a loaded page, Connect to a live pane. Returns how long that took
/// from the click: signaling, ICE, DTLS, SSH, the passkey and the attach.
async function connect(s) {
  const { page } = s
  await page.goto(origin)
  if (!s.enrolled) {
    if (await page.evaluate(() => globalThis.__noWebAuthn === true)) console.log(`rtc-walk: ${s.engine}: this build has no WebAuthn, so the software passkey also stands in for PublicKeyCredential`)
    await enroll(page, { sshd, rtc, me })
    s.enrolled = true
  }
  await statusSays(page, 'Connect to studio')
  // The page opens where it was left, which after a case is the agent's chat.
  await page.evaluate(() => localStorage.clear())
  const at = Date.now()
  await page.click('#status-action')
  const onScreen = () => page.evaluate(() => [...document.querySelectorAll('#status:not([hidden]), #link-note:not([hidden]), #pane-note:not([hidden])')].map(x => x.textContent?.trim()).join(' | ')).catch(() => '')
  // The landing is the Board (ov-1778), which attaches no pane: a terminal is
  // opened from the Agents list once the runner's agents arrive. Before
  // ov-1791 this waited for a pane the Board never opens, 60 s a connect.
  await page.waitForSelector(MAIN_ROWS, { timeout: SCREEN_WITHIN_MS }).catch(async e => {
    throw new Error(`no terminal row in the Agents list (${MAIN_ROWS}) after Connect; on screen: ${await onScreen()}; ${e.message.split('\n')[0]}`)
  })
  await pickSpace(page, /Main · /)
  await terminalRows(page).first().click()
  await page.waitForSelector(LIVE, { timeout: 60_000 }).catch(async e => {
    throw new Error(`no live pane (${LIVE}) after opening a terminal from the Agents list; on screen: ${await onScreen()}; ${e.message.split('\n')[0]}`)
  })
  return Date.now() - at
}

async function health(page) {
  return (await page.textContent('#runner-health'))?.trim()
}
const pathSays = (page, want) => waitFor(`the runner line to say "${want}"`, async () => (await health(page)) === want)

/// A terminal takes a keystroke the runner gets, and the agent's chat shows
/// its reply and delivers a message.
async function terminalAndChat(page, tag) {
  await pickSpace(page, /Main · /)
  await terminalRows(page).first().click()
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await page.locator(`${LIVE} .xterm`).click()
  await page.keyboard.type(`term-${tag}`)
  await waitFor('the runner to get the keystrokes', () => sshd.typed().includes(`term-${tag}`)).catch(async error => {
    const where = await page.evaluate(() => `${location.search}${location.hash} on ${document.querySelector('#page-title')?.textContent}; focus ${document.activeElement?.tagName}.${document.activeElement?.className}; typed so far`)
    throw new Error(`${error.message} (${where} ${JSON.stringify(sshd.typed().slice(-40))})`)
  })
  await pickSpace(page, /Billing · /)
  await openTerminal(page, 'billing agent')
  await page.waitForSelector(`${CHAT} .bubble`, { timeout: 30_000 })
  await page.fill(`${CHAT} .chat-input`, `chat-${tag}`)
  await page.press(`${CHAT} .chat-input`, 'Enter')
  const composed = join(sshd.dir, 'composed')
  await waitFor('the agent to get the message', () => existsSync(composed) && readFileSync(composed, 'utf8').includes(`chat-${tag}`))
}

/// Playwright's WebKit adds an inline style to take a screenshot, which the
/// policy refuses. What it raises then is its own, not the page's.
async function shoot(s, path) {
  s.shooting = true
  await s.page.screenshot({ path })
  await sleepMs(300)
  s.shooting = false
}

/// The runner line at 320 and 1280 wide: whole, on the screen, and the page no
/// wider than the window.
async function layout(s, name, text) {
  const { page } = s
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: width < 700 ? 640 : 800 })
    await sleepMs(300)
    // The runner line is in the runner's sheet, opened from the sidebar's runner or the palette (ov-1778).
    await runCommand(page, 'Runner')
    await page.locator('#runner-sheet[open]').waitFor()
    const box = await page.locator('#runner-health').evaluate(el => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, height: r.height, cut: el.scrollWidth - el.clientWidth, page: document.documentElement.scrollWidth - innerWidth }
    })
    assert((await health(page)) === text, `at ${width} the runner line says "${await health(page)}"`)
    assert(box.height > 0 && box.left >= 0 && box.right <= width, `at ${width} the runner line is off the screen: ${JSON.stringify(box)}`)
    assert(box.cut <= 0 && box.page <= 0, `at ${width} the runner line or the page overflows: ${JSON.stringify(box)}`)
    if (shots) await shoot(s, join(shots, `${name}-${width}.png`))
    await page.keyboard.press('Escape')
    await page.locator('#runner-sheet[open]').waitFor({ state: 'detached' })
  }
  await page.setViewportSize({ width: 1280, height: 800 })
}

const results = []
const failures = []
/// The case running now, to say where a page error came from: they are
/// reported once the engine's run is over.
let running = ''
async function step(engine, name, run) {
  running = name
  let timer
  try {
    // A case that hangs fails here, by its name, and the walk goes on to the next.
    const deadline = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`the case took over ${STEP_MS / 1000} s`)), STEP_MS)))
    const work = run()
    work.catch(() => {})
    const detail = await Promise.race([work, deadline])
    results.push({ engine, case: name, ok: true, detail })
    console.log(`rtc-walk: ${engine} ${name}: ${detail}`)
  } catch (e) {
    failures.push(`${engine} ${name}: ${String(e.message).split('\n')[0]}`)
    console.error(`rtc-walk: ${failures.at(-1)}`)
  } finally {
    clearTimeout(timer)
  }
}

async function engineRun(engine) {
  const s = await open(engine)
  const { page } = s
  try {
    await step(engine, 'direct', async () => {
      use = { browser: ['udp', 'tcp'], standInRelayOnly: false }
      const times = [await connect(s)]
      for (let i = 0; i < 4; i++) times.push(await connect(s))
      const said = await (async () => {
        await waitFor('the runner line to name a path', async () => (await health(page)) !== 'Connected')
        return await health(page)
      })()
      const accepted = relayedDirect.includes(engine) ? [DIRECT, RELAY] : [DIRECT]
      assert(accepted.includes(said), `the runner line says "${said}", with a direct pair available`)
      await layout(s, `${engine}-direct`, said)
      await terminalAndChat(page, `${engine}-direct`)
      return `${said}; a terminal and a chat worked; Connect to live pane ${times.join(', ')} ms${said === RELAY ? ' (no direct pair connected on this machine)' : ''}`
    })

    for (const kind of ['udp', 'tcp']) {
      await step(engine, `relay over TURN/${kind.toUpperCase()}`, async () => {
        use = { browser: [kind], standInRelayOnly: true }
        const ms = await connect(s)
        await pathSays(page, RELAY)
        if (kind === 'udp') await layout(s, `${engine}-relay`, RELAY)
        await terminalAndChat(page, `${engine}-relay-${kind}`)
        return `${RELAY}; a terminal and a chat worked; Connect to live pane ${ms} ms`
      })
    }

    /// The relay under the session goes and another takes its place, as when
    /// the network under a session changes. A keystroke is typed into the
    /// dead path at once; recovered is when the runner has it.
    const networkChange = async (tag, restarts) => {
      use = { browser: ['udp'], standInRelayOnly: true, standInRestarts: restarts }
      await connect(s)
      await pathSays(page, RELAY)
      await page.evaluate(() => (window.__sameLoad = true))
      const seen = { ...rtc.seen }
      await page.locator(`${LIVE} .xterm`).click()
      const at = Date.now()
      await turn.stop()
      turn = await startTurn(turnsrv, { cert, key })
      const marker = `moved-${tag}`
      await page.keyboard.type(marker)
      let noticed = null
      let offered = false
      let retyped = false
      const fresh = () => rtc.seen.offers - rtc.seen.restarts > seen.offers - seen.restarts
      await waitFor('the keystroke to reach the runner after the network change', async () => {
        if (noticed === null && (await page.isVisible('#link-note'))) noticed = Date.now() - at
        offered ||= await page.isVisible('#link-action')
        if (sshd.typed().includes(marker)) return true
        // A fresh session puts the pane back, but what was typed into the
        // dead one went with it: type it again once the pane is back.
        if (!restarts && !retyped && fresh() && !(await page.isVisible('#link-note')) && (await page.isVisible(LIVE))) {
          retyped = true
          await page.locator(`${LIVE} .xterm`).click()
          await page.keyboard.type(marker)
        }
        return false
      }, 90_000)
      const recovered = Date.now() - at
      assert(!offered, 'the page asked for Reconnect')
      assert(await page.evaluate(() => window.__sameLoad === true), 'the page reloaded')
      await pathSays(page, RELAY)
      const restartsSent = rtc.seen.restarts - seen.restarts
      const freshOffers = rtc.seen.offers - seen.offers - restartsSent
      assert(restartsSent >= 1, 'no ICE restart was signaled')
      if (restarts === false) assert(freshOffers >= 1, 'no fresh session was made after the restart was refused')
      else assert(freshOffers === 0, `a fresh session was made (${freshOffers}) though the restart could work`)
      await page.keyboard.type(`after-${tag}`)
      await waitFor('input after recovering', () => sshd.typed().includes(`after-${tag}`))
      return { recovered, noticed, restartsSent, freshOffers }
    }

    await step(engine, 'network change', async () => {
      const r = await networkChange(`${engine}-moved`, true)
      return `recovered in ${r.recovered} ms with no click and no reload: ${r.restartsSent} ICE restart, no new session; the notice came up at ${r.noticed ?? 'never'} ms`
    })

    await step(engine, 'network change, restart refused', async () => {
      const r = await networkChange(`${engine}-fresh`, false)
      return `recovered in ${r.recovered} ms with no click and no reload: the restart was refused, and ${r.freshOffers} fresh session was made by itself; the notice came up at ${r.noticed ?? 'never'} ms`
    })
    for (const v of s.violations) failures.push(`${engine} CSP violation: ${v}`)
    for (const e of s.errors) failures.push(`${engine} ${e}`)
  } finally {
    await s.browser.close()
  }
}

/// Chromium sending no UDP of its own.
async function udpBlocked() {
  const options = { args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--ignore-certificate-errors'] }
  const s = await open('chromium', options)
  const { page } = s
  try {
    await step('chromium', 'UDP blocked, TURN over TLS', async () => {
      use = { browser: ['tls'], standInRelayOnly: false }
      const ms = await connect(s)
      await pathSays(page, RELAY)
      await terminalAndChat(page, 'tls')
      return `${RELAY}; a terminal and a chat worked; Connect to live pane ${ms} ms`
    })
    // The control: with only TURN/UDP there is no way through, so the case
    // above did not simply go over UDP.
    await step('chromium', 'UDP blocked, only TURN over UDP', async () => {
      use = { browser: ['udp'], standInRelayOnly: false }
      await page.goto(origin)
      await statusSays(page, 'Connect to studio')
      await page.click('#status-action')
      await statusSays(page, 'couldn’t reach each other', 60_000)
      const said = (await page.textContent('#status-detail'))?.trim()
      return `no connection, and the page says "${said}"`
    })
    for (const v of s.violations) failures.push(`chromium CSP violation: ${v}`)
    for (const e of s.errors) failures.push(`chromium ${e}`)
  } finally {
    await s.browser.close()
  }
}

/// Chromium sending no UDP of its own, through real Cloudflare.
async function cloudflareTls() {
  const s = await open('chromium', { args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] })
  const { page, context } = s
  // Keep the page's peer connections, to read which pair it chose.
  await context.addInitScript(() => {
    const Base = window.RTCPeerConnection
    window.RTCPeerConnection = class extends Base {
      constructor(...a) {
        super(...a)
        ;(window.__pcs ??= []).push(this)
      }
    }
  })
  /// The chosen pair's local candidate on the newest peer connection.
  const chosen = () =>
    page.evaluate(async () => {
      const pc = window.__pcs?.at(-1)
      if (!pc) return null
      const stats = [...(await pc.getStats()).values()]
      const transport = stats.find(r => r.type === 'transport' && r.selectedCandidatePairId)
      const pair = stats.find(r => r.id === transport?.selectedCandidatePairId)
      const local = stats.find(r => r.id === pair?.localCandidateId)
      return local && { type: local.candidateType, relayProtocol: local.relayProtocol, url: local.url, rttMs: pair.currentRoundTripTime * 1000 }
    })
  try {
    await step('chromium', 'UDP blocked, Cloudflare TURN over TLS on 443', async () => {
      use = { browser: cloudflare.tls, runner: cloudflare.udp, standInRelayOnly: true }
      const ms = await connect(s)
      await pathSays(page, RELAY)
      const local = await chosen()
      assert(local?.type === 'relay' && local.relayProtocol === 'tls', `the chosen pair is not relayed over TLS: ${JSON.stringify(local)}`)
      assert(/^turns:turn\.cloudflare\.com:443\b/.test(local.url ?? ''), `the chosen relay is not Cloudflare on 443: ${local.url}`)
      await terminalAndChat(page, 'cloudflare-tls')
      return `${RELAY}; chosen pair relay over ${local.relayProtocol} via ${local.url.split('?')[0]}, round trip ${Math.round(local.rttMs)} ms; a terminal and a chat worked; Connect to live pane ${ms} ms`
    })
    await step('chromium', 'UDP blocked, only Cloudflare TURN over UDP', async () => {
      use = { browser: cloudflare.udpOnly, runner: cloudflare.udp, standInRelayOnly: true }
      await page.goto(origin)
      await statusSays(page, 'Connect to studio')
      await page.click('#status-action')
      await statusSays(page, 'couldn’t reach each other', 60_000)
      return `no connection, and the page says "${(await page.textContent('#status-detail'))?.trim()}"`
    })
    for (const v of s.violations) failures.push(`chromium CSP violation: ${v}`)
    for (const e of s.errors) failures.push(`chromium ${e}`)
  } finally {
    await s.browser.close()
    use = { browser: [], standInRelayOnly: false }
  }
}

try {
  if (cloudflare) await cloudflareTls()
  for (const engine of engineNames) {
    try {
      await engineRun(engine)
    } catch (e) {
      failures.push(`${engine} could not run: ${String(e.message).split('\n')[0]}`)
    }
  }
  if (engineNames.includes('chromium')) await udpBlocked()
} finally {
  await rtc.close()
  await turn.stop()
  sshd.stop()
  removeScratch(scratch)
}
if (flag('--json')) writeFileSync(flag('--json'), JSON.stringify(results, null, 2))
// The reports carry no element and no time, so WebKit's own (see `open` and
// `shoot`) can't be told apart there; those two kinds are judged from the
// page's events, which can.
const judgedOnThePage = ['style-src-attr', ...(shots ? ['style-src-elem'] : [])]
for (const r of reports.csp) if (!judgedOnThePage.some(d => r.includes(`"effectiveDirective":"${d}"`))) failures.push(`CSP report: ${r.slice(0, 300)}`)
if (failures.length) {
  for (const f of failures) console.error(`rtc-walk: ${f}`)
  process.exit(1)
}
console.log('rtc-walk: every case passed, with no CSP violations')
