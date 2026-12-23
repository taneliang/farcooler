// ov-1923's UX flow review: the owner's day, end to end, on the built client
// against a real runner (the disposable workday core behind a real sshd,
// through app-host.mjs, as the workday walk uses), on three devices at once:
//
//   phone   390 × 844, touch (CDP touch emulation, coarse pointer, mobile metrics)
//   tablet  820 × 1180, touch (an iPad in portrait: between the rail's 768 and the pane's 1100)
//   laptop  1280 × 800, mouse and keyboard
//
// Each device is its own browser profile with its own passkey. The walk acts
// as a person does: it taps what is visible, and only when nothing visible
// leads on does it try the More sheet, then Search. Every act is counted
// (tap, type, key, off-device: a step at the runner's CLI or another device),
// every wait for the page is timed, and each step is screenshotted. A step
// that can't be done is a dead end, recorded, and the flow goes on where it
// can. Review only: it changes nothing in the product.
//
// Run from services/web, after building dist/ and the runner binaries, with
// FARCOOLER_* unset except FARCOOLER_CHANNEL:
//
//   node ../../reports/ov-1923/src/flows-part.mjs --shots OUT \
//     --workday-runner $CARGO_TARGET_DIR/debug/examples/web_workday_runner \
//     --workday-cli $CARGO_TARGET_DIR/debug/farcooler
//
// It needs claude installed (or --claude PATH): the orchestrator is the real
// one against a stand-in model, so nothing is paid for (claude-stand-in.mjs).
// Commit first: a tree with changes builds the runner as `local`, which the
// canary page won't connect to. --only orchestrator walks flow 4 alone.
//
// With `--only runner` it walks only adding a runner and coming back to it, on phone and laptop, and exits 1 unless
// each lands on that runner's Board and no screen shows a UUID (ov-2035).
//
// With `--only sign-in` it walks only signing in on the laptop and the tablet and adding a runner on the laptop, and
// exits 1 unless they take 6 taps and 2 passkey prompts, 2 and 1, and 4 and 1 (ov-2036).
//
// Each of those also checks that `farcooler join` says, before its question, that the runner is already in the account
// exactly when the page does, or when the page is that listed runner's own (ov-2040).
//
// It writes OUT/<flow>-<device>-<nn>-<step>.png and OUT/flows.json.
//
// --only review walks only the devices' sign-in and Review a change (ov-2032's
// acceptance), and writes OUT/review.json: per device, the taps from Needs you
// to the diff and to Approve, and whether anything was stacked over the diff;
// then Request changes on each, one with an agent, and what became of it.
//
// --only start walks only the devices' sign-in and Start an agent from its ticket (ov-2033's acceptance), and exits 1
// unless each device goes from the open ticket to its agent's running terminal in 2 taps, the ticket's head and
// Activity name the agent, its Board row is In progress, and New Terminal opened from it is on its worktree.
//
// --only needs walks only the devices' sign-in and See what needs me and answer it (ov-2039's acceptance), and exits 1
// unless, after each device's answer, the Board's Needs you group counts what the badge counts on all three devices.
// The other two have their Board open when the answer is given, so theirs has to change by itself.
//
// WORKDAY_WORKFLOW=1 with --only review walks a board with a published workflow, whose
// engine holds every open ticket: the verdicts move them through it, and none
// has an agent, which the runner refuses to put on such a ticket by hand.
//
// --only devices walks only the three devices' sign-in, the phone approved from the laptop (ov-2037's acceptance), and
// writes OUT/devices.json. It exits 1 unless the phone took 7 taps, the laptop reached Devices in 1 tap from Settings,
// its sheet said the phone was added and listed it by name, and no two session keys read the same.

import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { appWalk, authenticator, enrolling, expireKey, freshBrowser, launch, me, origin, runner, second, session, shots, startSecond, statusSays, touches, workdayCli } from '../../../services/web/test/browser/app-host.mjs'
import { mod } from '../../../services/web/test/browser/frame-steps.mjs'
import { claudeStandIn } from './claude-stand-in.mjs'
import { flag } from '../../../services/web/test/browser/journey.mjs'

/// What was seen that must not be (ov-2035).
const wrong = []
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i
if (!shots) throw new Error('--shots OUT is required')
// Which flow to walk after the three devices' sign-in; all of them without it. `orchestrator` is Talk to the
// orchestrator alone (ov-2034), `review` is Review a change alone (ov-2032).
const only = flag('--only') ?? null
// `--only runner`: the phone and the laptop, and only adding, switching and reopening a runner (ov-2035).
const quick = only === 'runner'
if (only && !['devices', 'needs', 'orchestrator', 'review', 'runner', 'sign-in', 'start'].includes(only)) throw new Error(`--only takes devices, needs, orchestrator, review, runner, sign-in or start, not ${only}`)
// A daemon serves a pane's live output from the farcoolerd beside its own program (`fanout_binary`), and the workday
// runner's program is in Cargo's examples/. Without one there, a terminal shows its opening picture and no more.
{
  const beside = join(dirname(flag('--workday-runner')), 'farcoolerd')
  if (!existsSync(beside)) symlinkSync(join(dirname(workdayCli), 'farcoolerd'), beside)
}
// The orchestrator is the real claude against a stand-in model (ov-2034), so the runner types into it as it would for
// the owner. Set before the runner starts, which hands its environment on (app-host.mjs's startRunner).
const orchestrator = await claudeStandIn(flag('--claude') ?? undefined)
process.env.FARCOOLER_STAND_IN_AGENT = orchestrator.standIn
process.env.CLAUDE_CONFIG_DIR = orchestrator.config
const DEVICES = {
  phone: { width: 390, height: 844, touch: true },
  tablet: { width: 820, height: 1180, touch: true },
  laptop: { width: 1280, height: 800, touch: false },
}
const settle = ms => new Promise(r => setTimeout(r, ms))
const within = (p, ms, what) => Promise.race([p, settle(ms).then(() => { throw new Error(`${what}: no answer in ${ms / 1000} s`) })])
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FARCOOLER_') || k === 'FARCOOLER_CHANNEL'))
const flows = []
/// The runner's board has a published workflow (web_workday_runner), so its engine moves the tickets.
const engine = !!process.env.WORKDAY_WORKFLOW
if (engine && only !== 'review') throw new Error('WORKDAY_WORKFLOW walks --only review alone')
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)

const cli = (target, args, input) => {
  const r = spawnSync(workdayCli, args, { env: { ...clean, FARCOOLER_HOME: target.runtime }, encoding: 'utf8', timeout: 30_000, input })
  if (r.status !== 0) console.log(`farcooler ${args.join(' ')} failed: ${r.stdout}${r.stderr}`)
  return r
}

/// What the screen shows, for the report: its headings, the visible actions, and any status line.
const onScreen = page => page.evaluate(() => {
  const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && getComputedStyle(el).visibility !== 'hidden' }
  const words = el => (el.getAttribute('aria-label') || el.innerText || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 60)
  const heads = [...document.querySelectorAll('h1, h2, [role="heading"]')].filter(vis).map(words).filter(Boolean).slice(0, 8)
  const acts = [...document.querySelectorAll('button, a[href], [role="button"], [role="tab"], select, input, textarea')].filter(vis).map(words).filter(Boolean)
  const status = document.getElementById('status')
  return { url: location.search, heads, actions: [...new Set(acts)].slice(0, 40), status: status && !status.hidden ? status.innerText.trim().replace(/\s+/g, ' ').slice(0, 300) : '' }
}).catch(e => ({ error: e.message }))

class Flow {
  constructor(name, device, page) {
    Object.assign(this, { name, device, page, steps: [], notes: [], count: { tap: 0, type: 0, key: 0, offDevice: 0 }, waitMs: 0, started: Date.now(), touchesAtStart: touches })
    flows.push(this)
    console.log(`\n=== ${name} on ${device}`)
  }
  /// One thing the owner does. `kind` is tap, type, key or offDevice; `fn` does it.
  async act(kind, label, fn, { shot = true, timeout = 45_000 } = {}) {
    const t = Date.now()
    let ok = true, error = ''
    try { await within(fn(), timeout, label) } catch (e) { ok = false; error = String(e.message).split('\n')[0] }
    if (!ok && !(await within(this.page.evaluate(() => 1), 5000, 'page').then(() => true, () => false))) {
      this.note('dead-end', `the page stopped answering after “${label}”; reloaded`)
      await within(this.page.goto(this.page.url()), 30_000, 'reload').catch(() => {})
      await atWork(this.page).catch(() => {})
    }
    if (ok) this.count[kind] = (this.count[kind] ?? 0) + 1
    const step = { n: this.steps.length + 1, kind, label, ms: Date.now() - t, ok, error }
    this.steps.push(step)
    console.log(`  ${step.n}. ${kind} ${label}${ok ? '' : ` — FAILED: ${error}`} (${step.ms} ms)`)
    if (shot) await this.shot(label, step)
    if (!ok) this.note('dead-end', `${label}: ${error}`)
    return ok
  }
  /// The owner waits for the page: how long, until `fn` resolves.
  async wait(label, fn, timeout = 60_000) {
    const t = Date.now()
    let ok = true, error = ''
    try { await Promise.race([fn(), settle(timeout).then(() => { throw new Error(`still waiting after ${timeout / 1000} s`) })]) } catch (e) { ok = false; error = String(e.message).split('\n')[0] }
    const ms = Date.now() - t
    this.waitMs += ms
    const step = { n: this.steps.length + 1, kind: 'wait', label, ms, ok, error }
    this.steps.push(step)
    console.log(`  ${step.n}. wait ${label}: ${(ms / 1000).toFixed(1)} s${ok ? '' : ` — ${error}`}`)
    await this.shot(`wait ${label}`, step)
    if (!ok) this.note('dead-end', `waiting for ${label}: ${error}`)
    return ok
  }
  async shot(label, step) {
    const file = `${slug(this.name)}-${this.device}-${String(this.steps.length).padStart(2, '0')}-${slug(label)}.png`
    await this.page.screenshot({ path: join(shots, file), timeout: 15_000 }).catch(() => {})
    const uuid = await within(this.page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('input:not([type="checkbox"]), textarea')].filter(e => e.checkVisibility() && e.offsetWidth > 4).map(e => e.value)].join('\n')), 10_000, 'text').then(t => t.split('\n').find(line => UUID.test(line)), () => '')
    if (uuid) { wrong.push(`${file} shows a UUID: ${uuid.slice(0, 120)}`); this.note('confusion', `a UUID is on screen: ${uuid.slice(0, 80)}`) }
    if (step) { step.shot = file; step.screen = await within(onScreen(this.page), 10_000, 'screen').catch(e => ({ error: e.message })) }
  }
  /// A point of confusion, a dead end, or a plain observation.
  note(kind, text) {
    this.notes.push({ kind, text, at: this.steps.length })
    console.log(`  [${kind}] ${text}`)
  }
  end() {
    this.ms = Date.now() - this.started
    this.passkeyTouches = touches - this.touchesAtStart
    console.log(`  = ${JSON.stringify(this.count)}, waited ${(this.waitMs / 1000).toFixed(1)} s, ${this.passkeyTouches} passkey touches`)
    writeFileSync(join(shots, 'flows.json'), JSON.stringify(flows.map(({ page, ...f }) => f), null, 2))
  }
}

/// Size a page as a device, with touch on for phone and tablet.
async function asDevice(page, name) {
  const d = DEVICES[name]
  page.__cdp ??= await page.context().newCDPSession(page)
  page.__device = name
  await page.setViewportSize({ width: d.width, height: d.height })
  await page.__cdp.send('Emulation.setTouchEmulationEnabled', { enabled: d.touch, maxTouchPoints: d.touch ? 5 : 1 })
  await page.__cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: d.touch, configuration: 'mobile' })
  // The phone says it is one, so its name isn't the laptop's.
  if (name === 'phone') {
    const { version, brands } = await page.evaluate(() => ({ version: /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? '143.0.0.0', brands: navigator.userAgentData?.brands ?? [] }))
    await page.__cdp.send('Emulation.setUserAgentOverride', {
      userAgent: `Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Mobile Safari/537.36`,
      userAgentMetadata: { brands, platform: 'Android', platformVersion: '16', architecture: '', model: 'Pixel 10', mobile: true },
    })
  }
  if (d.touch) await page.__cdp.send('Emulation.setDeviceMetricsOverride', { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: true })
  else await page.__cdp.send('Emulation.clearDeviceMetricsOverride')
}

const visible = loc => loc.locator('visible=true').first()
/// A tap on a touch device (a real touch, through CDP), a click with a mouse.
async function press(page, loc) {
  const el = visible(loc)
  if (!DEVICES[page.__device]?.touch) return el.click({ timeout: 10_000 })
  await el.waitFor({ timeout: 10_000 })
  await el.scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {})
  const b = await el.boundingBox()
  if (!b) throw new Error('nothing to tap')
  const point = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  const over = await el.evaluate((e, p) => {
    const top = document.elementFromPoint(p.x, p.y)
    if (!top || e.contains(top) || top.contains(e)) return ''
    const box = top.closest('[role="dialog"], dialog, aside, .g-pane, nav, header') ?? top
    return `${box.tagName.toLowerCase()}${box.className && typeof box.className === 'string' ? '.' + box.className.trim().split(/\s+/)[0] : ''} “${(box.getAttribute('aria-label') || box.innerText || '').trim().slice(0, 40)}”`
  }, point)
  if (over) throw new Error(`covered by ${over}`)
  await within(page.__cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] }), 8000, 'touchStart')
  await within(page.__cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }), 8000, 'touchEnd')
  await settle(150)
}
/// Tap `loc`. If something covers it (a sheet or pane left open), the owner closes that first: noted, counted, retried.
async function tapOn(f, kind, label, loc) {
  const covered = { value: '' }
  const ok = await f.act(kind, label, () => press(f.page, loc).catch(e => { if (/^covered by/.test(e.message)) covered.value = e.message; throw e }))
  if (ok || !covered.value) return ok
  f.note('confusion', `“${label}” was ${covered.value}: the owner has to close that first`)
  const close = f.page.locator('[role="dialog"], dialog[open], .g-pane').getByRole('button', { name: /^(Close|Fold|Done|Cancel)/i }).locator('visible=true')
  if (await close.count()) await f.act('tap', `close what covers it (“${await close.first().getAttribute('aria-label') ?? await close.first().innerText()}”)`, () => press(f.page, close))
  else await f.act('key', 'Escape (nothing to tap to close it)', () => f.page.keyboard.press('Escape'))
  return f.act(kind, `${label} (again)`, () => press(f.page, loc))
}

/// Reach a screen the way a person on this device would: a visible link, then the More sheet, then Search.
async function reach(f, name) {
  const { page } = f
  const direct = page.locator('.g-sidebar a, .g-sidebar button, .g-tabbar a, .g-rail a, .g-rail button').filter({ hasText: new RegExp(`^\\s*${name}`) }).locator('visible=true')
  if (await direct.count()) return tapOn(f, 'tap', `${name} (in the ${await direct.first().evaluate(e => e.closest('.g-tabbar') ? 'tab bar' : 'sidebar')})`, direct)
  const byLabel = page.locator(`.g-sidebar [aria-label^="${name}"], .g-tabbar [aria-label^="${name}"]`).locator('visible=true')
  if (await byLabel.count()) return tapOn(f, 'tap', `${name} (icon)`, byLabel)
  const more = page.locator('.g-tabbar button').filter({ hasText: /More/ }).locator('visible=true')
  if (await more.count()) {
    await tapOn(f, 'tap', 'More', more)
    const item = page.locator('.g-more').getByText(new RegExp(`^${name}`)).locator('visible=true')
    if (await item.count()) return tapOn(f, 'tap', `${name} (in More)`, item)
    f.note('confusion', `${name} is not in More either`)
    await page.keyboard.press('Escape')
  }
  f.note('confusion', `no visible way to ${name} on the ${f.device}: went through Search`)
  return search(f, name)
}

/// Search for `words` and take its first option.
async function search(f, words, pick = new RegExp(`^${words}`, 'i')) {
  const { page } = f
  const button = page.getByRole('button', { name: /^Search/ }).locator('visible=true')
  if (await button.count()) await tapOn(f, 'tap', 'Search', button)
  else {
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
    await f.act('key', `${mod}+K (no Search button visible)`, () => page.keyboard.press(`${mod}+k`), { shot: false })
  }
  await f.act('type', `type “${words}”`, async () => {
    await page.locator('.ui-palette-input:focus').waitFor({ timeout: 5000 })
    await page.keyboard.type(words)
  }, { shot: false })
  const dialog = page.getByRole('dialog').filter({ has: page.locator('.ui-palette-input') })
  return tapOn(f, 'tap', `the “${words}” result`, dialog.getByRole('option', { name: pick }))
}

/// At work on the runner: the frame is up and the runner line says connected.
const atWork = page => page.locator('.page[data-screen="work"]').waitFor({ state: 'attached', timeout: 120_000 })
  .then(() => page.locator('#runner-health').filter({ hasText: /^Connected directly$/ }).waitFor({ state: 'attached', timeout: 120_000 }))

/// The sign-in screens, one at a time, as they come: whatever the page shows, the owner does what it asks. `how`
/// says what the owner has: `synced` a passkey this device already holds (a synced iCloud or Google passkey), and
/// `approve(f, offer)` how a new browser's code is approved (the runner's CLI, or another device), answering the
/// reply to paste, or null when the approving device carries on by itself. `byDevice` says it is another device, so
/// the runner CLI's fold stays shut.
async function signIn(f, how) {
  await f.act('tap', 'open the app', () => f.page.goto(origin))
  await screens(f, how)
}

let relay = null
/// `farcooler join CODE` at `target`'s terminal, answering yes: it waits there for the browser's They Match.
function joinAt(target, code) {
  const env = { ...clean, FARCOOLER_HOME: target.runtime, USER: me }
  const run = spawn(workdayCli, ['join', code, '--relay', relay.relay, '--host-key', join(target.dir, 'host.pub'), '--label', target.name, '--user', me], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let said = ''
  run.stdout.on('data', d => (said += d))
  run.stderr.on('data', d => (said += d))
  const exited = once(run, 'exit')
  run.stdin.end('yes\n')
  return { said: () => said, exited, stop: () => run.exitCode === null && run.kill('SIGKILL') }
}

/// The page's warning and the terminal agree (ov-2040): Add a New Runner names the runners the account has, and a
/// listed runner's own screen is only ever for one of them.
async function saysListed(f, name, said) {
  const { fresh, have } = await f.page.evaluate(() => ({ fresh: !document.getElementById('door-install').hidden, have: document.getElementById('door-have').textContent }))
  const line = /^Already in your account: .*$/m.exec(said.split('Type yes to continue')[0])?.[0] ?? ''
  const want = !fresh || have.split(', ').includes(name) ? `Already in your account: ${name}. This doesn't add it again; it only lets your browser in.` : ''
  f.note(line === want ? 'observe' : 'confusion', `the page lists “${have}”; before its question the terminal says “${line}”`)
  if (line !== want) wrong.push(`${f.name} on ${f.device}: farcooler join says “${line}”, not “${want}”`)
}

/// The screens before work, whichever come. `pick` is the runner to choose on the runner list ('new' for Add a New
/// Runner), `joinTarget` the runner whose terminal runs a door's join command.
async function screens(f, { synced = false, byDevice = false, approve, pick = 'new', joinTarget }) {
  const { page } = f
  let joining = null
  const seen = new Set()
  for (let i = 0; i < 16; i++) {
    const ok = await f.wait('the next screen', () => page.waitForFunction(() => {
      const shown = id => { const e = document.getElementById(id); return e && !e.hidden && e.getBoundingClientRect().height > 0 }
      if (document.querySelector('.page[data-screen="work"]')) return true
      if (shown('compare') || shown('runners') || shown('door') || shown('runner-add')) return true
      if (shown('enroll') && document.getElementById('offer-fingerprint')?.textContent?.includes('SHA256:')) return true
      const status = document.getElementById('status')
      return status && !status.hidden && !document.getElementById('status-action').hidden
    }, null, { timeout: 60_000 }), 61_000)
    if (!ok) return
    if (await page.locator('.page[data-screen="work"]').count()) break
    const s = await onScreen(page)
    const key = `${s.status.slice(0, 40)}|${await page.locator('#compare:not([hidden]), #runners:not([hidden]), #door:not([hidden]), #enroll:not([hidden])').evaluateAll(es => es.map(e => e.id).join())}`
    if (seen.has(key)) { f.note('dead-end', `the same screen came back: ${key}`); await settle(1500) }
    seen.add(key)
    if (await page.locator('#compare:not([hidden])').count()) {
      await f.act('offDevice', joining ? 'compare the code with the runner’s terminal' : 'compare the code with the approving screen', async () => {}, { shot: false })
      await tapOn(f, 'tap', 'They Match', page.locator('#compare-yes'))
      if (joining) {
        const done = await Promise.race([joining.exited.then(([code]) => code), settle(30_000).then(() => 'still running')])
        if (done !== 0) f.note('dead-end', `farcooler join ended ${done}: ${joining.said().replace(/\s+/g, ' ').slice(-300)}`)
        else f.note('observe', `the terminal ended: “${joining.said().trim().split('\n').slice(-2).join(' ').slice(0, 200)}”`)
        joining.stop()
        joining = null
      }
      continue
    }
    if (await page.locator('#runners:not([hidden])').count()) {
      const listed = (await page.locator('#runners').innerText()).replace(/\s+/g, ' ')
      f.note('observe', `the runner list says: “${listed.slice(0, 220)}”`)
      if (pick === 'new') {
        // The stub's one runner was last heard from three days ago, so adding one is the filled button (ov-2036).
        const filled = await page.locator('#runners [data-variant="primary"]:visible').allInnerTexts()
        if (filled.join() !== 'Add a New Runner') f.note('dead-end', `the runner list fills ${JSON.stringify(filled)}, not Add a New Runner`)
        await tapOn(f, 'tap', 'Add a New Runner', page.locator('#runners-add-new'))
      }
      else {
        const row = page.locator('#runners li').filter({ hasText: pick }).getByRole('button')
        await tapOn(f, 'tap', `“${(await visible(row).innerText().catch(() => '?')).trim()}” for ${pick}`, row)
      }
      continue
    }
    const command = page.locator('#door:not([hidden]) #join-command').locator('visible=true')
    if (joinTarget && !joining && await command.count() && / join /.test(await command.innerText())) {
      const code = (await command.innerText()).trim().split(/\s+/)[2]
      const copy = page.locator('#door').getByRole('button', { name: /^Copy/ })
      if (await visible(copy).count()) await tapOn(f, 'tap', `${(await visible(copy).innerText()).trim()} (the command)`, copy)
      else f.note('confusion', 'no Copy beside the join command')
      await f.act('offDevice', `at ${joinTarget.name}’s terminal: paste and run the command, answer yes`, async () => { joining = joinAt(joinTarget, code) }, { shot: false })
      if (!(await f.wait('the code to compare', () => page.locator('#compare:not([hidden])').waitFor({ timeout: 30_000 }))))
        f.note('dead-end', `farcooler join said: ${joining.said().replace(/\s+/g, ' ').slice(-300) || 'nothing'}`)
      else await saysListed(f, joinTarget.name, joining.said())
      continue
    }
    if (await page.locator('#door:not([hidden]), #runner-add:not([hidden])').count()) {
      const door = page.locator('#join-from-device:visible, #door-show-code:visible, #door-have-open:visible')
      await tapOn(f, 'tap', `the door’s “${(await visible(door).innerText().catch(() => '?')).trim()}”`, door)
      continue
    }
    if (await page.locator('#enroll:not([hidden])').count()) {
      if (!byDevice && !(await page.locator('#cli-offer').isVisible())) await tapOn(f, 'tap', 'Approve from the runner CLI', page.getByText('Approve from the runner CLI', { exact: true }))
      const offer = await page.locator('#cli-offer').inputValue()
      const copy = page.locator('#enroll').getByRole('button', { name: /^Copy/ })
      if (await visible(copy).count()) await tapOn(f, 'tap', `${(await visible(copy).innerText()).trim()} (the offer)`, copy)
      else { f.note('confusion', 'no Copy beside the offer: it has to be selected by hand'); f.count.tap++ }
      const reply = await approve(f, offer)
      if (reply) {
        if (byDevice) await tapOn(f, 'tap', 'Approve from the runner CLI', page.getByText('Approve from the runner CLI', { exact: true }))
        await f.act('type', 'paste the reply', () => page.locator('#cli-reply').fill(reply))
        await tapOn(f, 'tap', 'Compare', page.locator('#cli-compare'))
      } else await f.wait('the other device’s answer', () => page.locator('#compare:not([hidden])').waitFor({ timeout: 30_000 }), 31_000)
      continue
    }
    // The status screens: name what they ask, and take their main action (or, on Make a Passkey with a synced one,
    // the second).
    if (/Make a passkey for this browser/.test(s.status) && synced) {
      await tapOn(f, 'tap', `${(await page.locator('#status-cancel').innerText()).trim()} (passkey touch)`, page.locator('#status-cancel'))
      continue
    }
    const label = (await page.locator('#status-action').innerText()).trim()
    if (/Connect to/.test(s.status)) f.note('observe', `after approval, a screen asks “${s.heads[0]}” for one more tap`)
    await tapOn(f, 'tap', `${label}${/Passkey|Register|Connect/.test(label) ? ' (passkey touch)' : ''}`, page.locator('#status-action'))
  }
  joining?.stop()
  await f.wait('connected and at work', () => atWork(page))
  await settle(1500)
  await f.shot('first screen at work')
}

/// Approve a new browser's code at a runner's CLI: answers the reply to paste.
const byCli = target => async (f, offer) => {
  let reply = ''
  await f.act('offDevice', `at ${target.name}’s terminal: farcooler enroll-browser, paste the offer, answer yes`, async () => {
    const r = cli(target, ['enroll-browser', '--account', 'acct-test', '--label', target.name, '--user', me, '--host-key', readFileSync(join(target.dir, 'host.pub'), 'utf8').trim()], `${offer}\nyes\n`)
    if (r.status !== 0) throw new Error(r.stderr.trim())
    reply = r.stdout.trim()
  }, { shot: false })
  await f.act('offDevice', 'copy the CLI’s reply back to this device', async () => {}, { shot: false })
  return reply
}

/// From wherever a step left it, connect if asked, and wait for work.
async function connectAndLand(f) {
  const { page } = f
  const at = await page.waitForFunction(() => {
    if (document.querySelector('.page[data-screen="work"]')) return 'work'
    const status = document.getElementById('status')
    return status && !status.hidden && !document.getElementById('status-action').hidden && status.textContent.includes('Connect to') && 'asks'
  }, null, { timeout: 120_000 }).then(h => h.jsonValue()).catch(() => 'none')
  if (at === 'asks') {
    f.note('observe', 'a Connect screen asks for one more tap')
    await tapOn(f, 'tap', 'Connect (passkey touch)', page.locator('#status-action'))
  }
  await f.wait('connected and at work', () => atWork(page))
  await settle(1500)
  await f.shot('at work')
}

/// The Needs you count the frame shows.
const needsCount = page => page.evaluate(() => {
  const el = [...document.querySelectorAll('.g-sidebar .ui-sidebar-count, .g-tab-count, .g-rail-count')].find(e => e.getBoundingClientRect().width > 0)
  return el ? Number(el.textContent) || 0 : 0
})

/// What the Board's Needs you group counts, null while no Board is on screen; a group with nothing in it has no head.
const groupCount = page => page.evaluate(() => {
  const board = [...document.querySelectorAll('#g-page .g-board .g-body[aria-busy="false"]')].find(e => e.getClientRects().length)
  return board ? Number(board.querySelector('.g-group[data-group="needs"] .g-group-count')?.textContent ?? 0) : null
})

/// Start an agent on the ticket `key`, whose page `f` has open, and check what follows (ov-2033). `on` is the branch of
/// the worktree the ticket already has; without one the worktree is made, and its branch starts with the ticket's key.
async function startFromTicket(f, key, { on, first } = {}) {
  const { page } = f
  const failed = text => { f.note('dead-end', text); wrong.push(`${f.name} on ${f.device}: ${text}`) }
  const meta = async () => (await page.locator('.g-ticket-meta').innerText()).replace(/\s+/g, ' ')
  const from = f.count.tap
  await tapOn(f, 'tap', 'Terminal tab', page.getByRole('tab', { name: /^Terminal/ }))
  await tapOn(f, 'tap', 'Start agent', page.locator('#g-page').getByRole('button', { name: 'Start agent', exact: true }))
  const runs = await f.wait('its running terminal', () => page.locator('#g-page .g-ticket-page .xterm').locator('visible=true').first().waitFor({ timeout: 45_000 }), 46_000)
  const taps = f.count.tap - from
  if (!runs || taps !== 2) failed(`${runs ? 'its running terminal' : 'no terminal'} after ${taps} taps, not 2`)
  await f.wait('its agent on the head', () => page.locator('.g-ticket-meta').filter({ hasText: 'Claude Code' }).waitFor({ timeout: 20_000 })) || failed(`the head says “${await meta()}”`)
  const shown = JSON.parse(cli(runner, ['task', 'show', key, '--json']).stdout || '{}')
  const status = shown.task?.status ?? shown.status
  if (status !== 'in_progress') failed(`the ticket is ${status}`)
  const branch = on ?? key
  await f.wait(`its worktree, ${branch}`, () => page.locator('.g-ticket-branch').filter({ hasText: branch }).waitFor({ timeout: 20_000 })) || failed(`the head says “${await meta()}”, not ${branch}`)
  const tree = (await page.locator('.g-ticket-branch').innerText().catch(() => '')).trim()
  f.note('observe', `${taps} taps to its terminal; the head says “${await meta()}”`)
  // The pane mounts before claude has drawn in it: what the runner says is on its screen, then its first words.
  const id = shown.notes?.find(note => note.kind === 'worker')?.extra.terminal ?? ''
  const until = async (ms, sees) => { for (const end = Date.now() + ms; !sees(); await settle(1000)) if (Date.now() > end) throw new Error(`not after ${ms / 1000} s`) }
  await f.wait('claude on its screen', () => until(45_000, () => /claude/i.test(cli(runner, ['terminal', 'screen', id]).stdout))) || failed('claude never drew in its terminal')
  // And on this device's: it paints to a canvas, so what counts is how many of its pixel rows hold light text.
  await f.wait('claude in the page’s terminal', () => page.waitForFunction(() => [...document.querySelectorAll('#g-page .xterm canvas')].some(canvas => {
    const { width, height } = canvas
    if (!width || !height) return false
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height)
    let lit = 0
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 1] > 110 && data[(y * width + x) * 4 + 3] > 200) { lit++; break }
    return lit > 40 * devicePixelRatio // the cursor alone is about 15
  }), null, { timeout: 20_000, polling: 500 }), 21_000) || failed('its terminal stayed blank on the page')
  // The stand-in's config trusts the folder of the first claude alone; a later one asks first, as it does for the owner.
  if (first) await f.wait('its first message, about the ticket', () => until(45_000, () => orchestrator.heard(key))) || failed('claude was never given the ticket')
  await tapOn(f, 'tap', 'Activity tab', page.getByRole('tab', { name: /^Activity/ }))
  await f.wait('the start in Activity', () => page.locator('.g-activity').getByText('Claude Code started.').first().waitFor({ timeout: 20_000 })) || failed('Activity doesn’t say it started')
  await search(f, 'New Terminal')
  const work = page.getByRole('dialog', { name: 'New Terminal' })
  await f.wait('New Terminal', () => work.waitFor({ timeout: 20_000 }))
  const at = (await work.getByLabel('Worktree', { exact: true }).locator('option:checked').innerText().catch(() => '')).trim()
  f.note('observe', `New Terminal is on “${at}”`)
  // A worktree is listed by its name; one made for a ticket has its branch's.
  if (!at.includes(on ? 'Review checkout' : tree) || !tree) failed(`New Terminal is on “${at}”, not the ticket’s ${on ? 'Review checkout' : tree}`)
  await tapOn(f, 'tap', 'Done (New Terminal)', work.getByRole('button', { name: 'Done' }))
  await reach(f, 'Board')
  const row = page.locator(`.g-ticket[data-ticket="${key}"]`)
  await f.wait('its Board row, In progress', () => row.locator('.ui-status[data-status="run"]').first().waitFor({ timeout: 20_000 })) || failed('its Board row isn’t In progress')
  f.note('observe', `its Board row says “${await row.first().getAttribute('title').catch(() => '')}”`)
}

/// The page is on `name`'s Board, with a list on it, in a workspace that has a name.
async function onBoard(f, name, said = '') {
  const { page } = f
  await f.wait(`${name}’s Board`, () => page.waitForFunction(said => document.querySelector('#g-page .g-board .g-body[aria-busy="false"]')?.getClientRects().length && (!said || document.querySelector('.g-board-said')?.textContent === said), said, { timeout: 20_000 }), 21_000)
  const at = await page.evaluate(() => ({
    board: !!document.querySelector('#g-page .g-board')?.getClientRects().length, runner: document.querySelector('.runner-name')?.textContent ?? '',
    said: document.querySelector('.g-board-said')?.textContent ?? '', space: [...document.querySelectorAll('.g-switch-name')].find(e => e.getClientRects().length)?.textContent ?? '', query: location.search,
    // How far the Board's head is from the top of its page: words said go under it.
    drop: document.querySelector('.g-board-head').getBoundingClientRect().top - document.querySelector('#g-page .page').getBoundingClientRect().top,
  }))
  const ok = at.board && at.runner === name && at.said === said && at.space.includes('workday') && at.drop === 0 && !/terminal=/.test(at.query)
  f.note(ok ? 'observe' : 'dead-end', `lands on ${JSON.stringify(at)}`)
  if (!ok) wrong.push(`${f.name} on ${f.device}: not on ${name}’s Board: ${JSON.stringify(at)}`)
}

/// Close a terminal at the runner's own CLI.
const closeAt = (target, id) => { for (const verb of ['stop', 'remove']) cli(target, ['terminal', verb, id]) }

/// Leave the page on a shell of its own on the runner in front, as the owner's was: answers its id.
async function onTerminal(f) {
  const { page } = f
  await search(f, 'New Terminal')
  const work = page.getByRole('dialog', { name: 'New Terminal' })
  await f.act('tap', 'Terminal Type: Shell', () => work.getByLabel('Terminal Type').selectOption('shell'))
  await tapOn(f, 'tap', 'Start Terminal', work.getByRole('button', { name: 'Start Terminal' }))
  await f.wait('the shell', () => page.waitForFunction(() => new URLSearchParams(location.search).has('terminal') && document.getElementById('g-terminal-name')?.getClientRects().length, null, { timeout: 30_000 }))
  return page.evaluate(() => new URL(history.state.exact).searchParams.get('terminal'))
}

/// Add build-box from the laptop, at work on studio.
async function addRunner(laptop) {
  const f = new Flow('Add a runner', 'laptop', laptop)
  const foot = laptop.locator('.g-sidebar').getByRole('button', { name: /studio/ })
  if (await visible(foot).count()) {
    await tapOn(f, 'tap', 'the runner at the sidebar’s foot', foot)
    const add = laptop.getByRole('dialog').getByRole('button', { name: /^Add/ })
    if (await visible(add).count()) await tapOn(f, 'tap', `“${(await visible(add).innerText()).trim()}”`, add)
    else { f.note('confusion', 'the runner sheet has no Add Runner'); await laptop.keyboard.press('Escape'); await search(f, 'Add a New Runner') }
  } else await search(f, 'Add a New Runner')
  await f.wait('the next screen', () => laptop.waitForSelector('#door:not([hidden]), #runner-add:not([hidden]), #runners:not([hidden]), #enroll:not([hidden])', { timeout: 30_000 }))
  await screens(f, { pick: 'build-box', joinTarget: second, approve: byCli(second) })
  const side = await laptop.locator('.g-sidebar').innerText().catch(() => '')
  f.note('observe', `the sidebar's runner now reads ${/build-box/.test(side) ? 'build-box' : 'studio still'}`)
  await onBoard(f, 'build-box')
  f.end()
  return f
}

/// ov-2036's acceptance: a new browser is let in and connected at one prompt after Register This Browser, one whose
/// passkey is synced at one in all, and a runner is added in four taps and one prompt.
function signInTakes(flows) {
  const most = { 'Sign in and connect on laptop': [6, 2], 'Sign in and connect on tablet': [2, 1], 'Add a runner on laptop': [4, 1] }
  for (const [name, [taps, prompts]] of Object.entries(most)) {
    const f = flows.find(f => `${f.name} on ${f.device}` === name)
    const took = f && [f.count.tap, f.passkeyTouches]
    console.log(`${name}: ${took?.[0]} taps and ${took?.[1]} passkey prompts; ${taps} and ${prompts} asked for`)
    if (!took || took[0] !== taps || took[1] !== prompts) wrong.push(`${name} took ${took?.[0]} taps and ${took?.[1]} passkey prompts, not ${taps} and ${prompts}`)
    for (const n of f?.notes ?? []) if (n.kind === 'dead-end') wrong.push(`${name}: ${n.text}`)
  }
}

await appWalk(async stub => {
  relay = stub
  const laptop = session.page
  await asDevice(laptop, 'laptop')

  // ---------------------------------------------------------------- 1. Sign in and connect
  // The laptop: a new browser and a new passkey, approved at the runner's terminal (the first device there is).
  let f = new Flow('Sign in and connect', 'laptop', laptop)
  await signIn(f, { pick: 'new', joinTarget: runner, approve: byCli(runner) })
  f.end()
  // Without the laptop in there is no device to approve the phone from.
  if (only === 'devices' && f.notes.some(n => n.kind === 'dead-end')) throw new Error(`the laptop didn’t sign in: ${f.notes.find(n => n.kind === 'dead-end').text}`)

  // The tablet: an iPad whose passkey is the laptop's, synced (iCloud Keychain).
  const [held] = await session.passkeys.held()
  await session.passkeys.held(held.credentialId)
  const tabletBrowser = quick ? null : await launch({ dir: mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'fc-tablet-')) })
  const tablet = tabletBrowser?.page
  if (tablet) {
    await asDevice(tablet, 'tablet')
    f = new Flow('Sign in and connect', 'tablet', tablet)
    await signIn(f, { synced: true, pick: 'studio', joinTarget: runner, approve: byCli(runner) })
    f.end()
  }

  if (only === 'sign-in') {
    relay.knows(await startSecond())
    await addRunner(laptop)
    signInTakes(flows)
    if (wrong.length) throw new Error(`${wrong.length} wrong:\n${[...new Set(wrong)].join('\n')}`)
    console.log('\nsigning in and adding a runner took the taps and passkey prompts ov-2036 asks for')
    return
  }

  // ---------------------------------------------------------------- 2. Add a browser: a phone with no synced passkey, approved from the laptop
  const phoneBrowser = await freshBrowser()
  const phone = phoneBrowser.page
  await asDevice(phone, 'phone')
  f = new Flow('Add a browser', 'phone', phone)
  let lf = null
  const devicesWalk = { phoneTaps: null, fromSettings: null, said: '', listed: [], keys: [] }
  await signIn(f, { pick: 'studio', byDevice: true, approve: async (pf, offer) => {
    // (lf is closed, below, once the phone is in.)
    await pf.act('offDevice', 'send the code to the laptop (a message to self, AirDrop)', async () => {}, { shot: false })
    lf = new Flow('Add a browser', 'laptop', laptop)
    // As the phone's approval screen says: Settings, then Devices.
    await tapOn(lf, 'tap', 'Settings', laptop.locator('.g-sb-foot [data-stop="settings"]'))
    const atSettings = lf.count.tap
    await tapOn(lf, 'tap', 'Devices', laptop.locator('#settings').getByRole('button', { name: 'Devices', exact: true }))
    const sheet = laptop.locator('#devices')
    if (await sheet.isVisible()) devicesWalk.fromSettings = lf.count.tap - atSettings
    await lf.wait('the device list', () => sheet.locator('#devices-list li').first().waitFor({ timeout: 20_000 }))
    await lf.act('type', 'paste the phone’s code', () => sheet.locator('#device-code').fill(offer))
    await tapOn(lf, 'tap', 'Check', sheet.locator('#device-check'))
    if (await lf.wait('what to compare', () => sheet.locator('#device-confirm:not([hidden])').waitFor({ timeout: 30_000 }))) {
      await tapOn(lf, 'tap', 'Approve (passkey touch)', sheet.locator('#device-approve'))
      if (await lf.wait('the code to compare', () => sheet.locator('#device-compare:not([hidden])').waitFor({ timeout: 30_000 }))) {
        await lf.act('offDevice', 'read the code to the phone: They Match is tapped there', async () => {}, { shot: false })
        lf.laterClose = true
        lf.end()
        return null
      }
    }
    lf.note('dead-end', 'the laptop’s Devices could not approve the phone; it was approved at the runner’s terminal instead')
    await laptop.keyboard.press('Escape').catch(() => {})
    lf.end()
    return byCli(runner)(pf, offer)
  } })
  f.end()
  devicesWalk.phoneTaps = f.count.tap
  if (lf?.laterClose) {
    const sheet = laptop.locator('#devices')
    const said = sheet.locator('#device-result').filter({ hasText: / was added, / })
    if (await lf.wait('the sheet to say the phone was added', () => said.waitFor({ timeout: 20_000 }))) devicesWalk.said = (await said.innerText()).trim()
    await lf.wait('every device’s session key on it', () => sheet.locator('#session-keys-list li').nth(quick ? 1 : 2).waitFor({ timeout: 15_000 }))
    devicesWalk.listed = await sheet.locator('#devices-list li > span').allInnerTexts()
    devicesWalk.keys = await sheet.locator('#session-keys-list li > span').allInnerTexts()
    lf.note('observe', `the sheet says “${devicesWalk.said}”, lists ${JSON.stringify(devicesWalk.listed)} and the keys ${JSON.stringify(devicesWalk.keys)}`)
    await lf.shot('the laptop, once the phone is in')
    await sheet.locator('#session-keys').evaluate(e => e.scrollIntoView({ block: 'center' }))
    await lf.shot('its session keys')
    const close = laptop.locator('#devices').getByRole('button', { name: /^Close/ })
    await tapOn(lf, 'tap', 'Close the devices sheet', close)
    lf.end()
  }

  if (only === 'devices') {
    writeFileSync(join(shots, 'devices.json'), JSON.stringify(devicesWalk, null, 2))
    const { phoneTaps, fromSettings, said, listed, keys } = devicesWalk
    // Eight in ov-2037's report: They Match now goes on to connect, with no Connect to tap (ov-2036).
    if (phoneTaps !== 7) wrong.push(`the phone took ${phoneTaps} taps, not 7`)
    if (fromSettings !== 1) wrong.push(`the laptop reached Devices in ${fromSettings} taps from Settings, not 1`)
    if (said !== 'Chrome on Android was added, and it opens studio now.') wrong.push(`the approving sheet said “${said}”`)
    if (!listed.includes('Chrome on Android')) wrong.push(`the list doesn’t name the phone: ${JSON.stringify(listed)}`)
    const names = keys.map(key => key.split(' on studio. ')[0])
    if (keys.length !== 3 || new Set(names).size !== 3) wrong.push(`the session keys don’t read as three devices: ${JSON.stringify(names)}`)
    for (const each of flows) for (const n of each.notes) if (n.kind === 'dead-end') wrong.push(`${each.name} on ${each.device}: ${n.text}`)
    if (wrong.length) throw new Error(`${wrong.length} wrong:\n${[...new Set(wrong)].join('\n')}`)
    console.log(`\nthe phone took ${phoneTaps} taps, the laptop reached Devices in ${fromSettings} from Settings, and its sheet lists the phone by name`)
    return
  }

  // The runner's state: tickets in several statuses and a question for each device to answer.
  const make = (title, status, worktree) => {
    const r = cli(runner, ['task', 'create', '--json', '--title', title, ...(worktree ? ['--worktree', worktree] : [])])
    let key = null
    try { const j = JSON.parse(r.stdout); key = j.task?.key ?? j.key } catch {}
    if (key && status && engine) {
      // The engine holds the ticket from its creation: only its own move, as the owner, puts it in a column.
      const board = JSON.parse(cli(runner, ['workspace', 'list', '--json']).stdout)
      const id = (board.workspaces ?? board)[0].id
      const { state } = JSON.parse(cli(runner, ['workflow', 'get', id, '--json']).stdout)
      const to = { in_progress: 'doing', in_review: 'review' }[status] ?? status
      const { run, pin } = state.items[key]
      if (to !== 'backlog') { // where a new ticket starts
        cli(runner, ['workflow', 'move', id, key, '--to', to, '--run', run, '--pin', pin, '--command-id', `walk-${key}`,
          '--revision', state.revision, '--epoch', state.epoch, '--sequence', (state.source_sequences['wire:owner'] ?? 0) + 1].map(String))
      }
    } else if (key && status) cli(runner, ['task', 'set', key, '--status', status])
    if (key) cli(runner, ['task', 'set', key, '--intent', `Why: ${title}.`, '--accept', 'It holds on a phone and a laptop', '--label', 'glacier'])
    return key
  }
  const ask = (key, body, options) => cli(runner, ['task', 'ask', key, '--body', body, ...options.flatMap(o => ['--option', o])])
  if (!quick) {
  const tReconnect = make('Fix flaky reconnect after sleep', 'in_progress')
  // Each device approves its own ticket in review, on the checkout that holds a commit (ov-2032).
  const reviews = {
    laptop: 'Landings page shows the wrong step after a retry',
    tablet: 'Keep the runner line in step after a reconnect',
    phone: 'Name the landing row by its ticket',
  }
  for (const title of Object.values(reviews)) make(title, 'in_review', 'Review checkout')
  // And sends its own back: the laptop's has an agent on it, the others' have none.
  const sendBacks = {
    laptop: 'Say which checkout a landing came from',
    tablet: 'Keep the diff in place after a comment',
    phone: 'Show the branch above the files',
  }
  const sentBack = Object.fromEntries(Object.entries(sendBacks).map(([device, title]) => [device, make(title, 'in_review', 'Review checkout')]))
  if (!engine) cli(runner, ['terminal', 'create', 'Review checkout', '--preset', 'codex', '--task', sentBack.laptop])
  make('Write the release notes for 0.42', 'backlog')
  const tPane = make('Decide whether the pane keeps its width at 1100 px', 'todo')
  const tCopy = make('Pick the words for the runner sheet', 'todo')
  if (tPane) ask(tPane, 'Keep the pane at 456 px at 1100, or let it shrink to 400?', ['Keep 456', 'Shrink to 400'])
  if (tCopy) ask(tCopy, 'Call them Browsers or Devices?', ['Browsers', 'Devices'])
  await settle(5000)

  if (only === 'start') {
    // The laptop's has a worktree already, whose checkout it uses; the others' get one.
    for (const [device, page, title, on] of [
      ['phone', phone, 'Keep the composer above the keyboard', null], ['tablet', tablet, 'Say when the runner was last seen', null],
      ['laptop', laptop, 'Sort the landings by when they started', 'workday-review'],
    ]) {
      const key = make(title, 'todo', on && 'Review checkout')
      const f = new Flow('Start an agent from its ticket', device, page)
      await reach(f, 'Board')
      await f.wait('the ticket on the Board', () => page.locator(`.g-ticket[data-ticket="${key}"]`).waitFor({ timeout: 20_000 }))
      await tapOn(f, 'tap', `the ticket “${title}”`, page.getByText(title))
      await f.wait('the ticket page', () => page.locator('#g-page .g-ticket-page').waitFor({ timeout: 20_000 }))
      await startFromTicket(f, key, { on, first: device === 'phone' })
      f.end()
    }
    if (wrong.length) throw new Error(`${wrong.length} wrong:\n${[...new Set(wrong)].join('\n')}`)
    console.log('\nevery ticket reached its agent’s running terminal in 2 taps, and shows it')
    return
  }

  if (only !== 'review') {
  // ---------------------------------------------------------------- 3. See what needs me and answer it
  const answer = async (device, page, question, choice) => {
    const f = new Flow('See what needs me and answer it', device, page)
    const all = { phone, tablet, laptop }
    // The other two watch their Board.
    for (const [d, p] of Object.entries(all)) {
      if (p === page || await groupCount(p) !== null) continue
      const other = new Flow('Watch the Board', d, p)
      await reach(other, 'Board')
      await other.wait('the Board', () => p.locator('#g-page .g-board .g-body[aria-busy="false"]').waitFor({ timeout: 20_000 }))
      other.end()
    }
    const counts = {}
    for (const [d, p] of Object.entries(all)) counts[d] = await needsCount(p)
    f.note('observe', `before: Needs you counts phone ${counts.phone}, tablet ${counts.tablet}, laptop ${counts.laptop}`)
    await f.shot('where the owner starts')
    await reach(f, 'Needs you')
    await f.wait('the list', () => page.locator('.g-needs .g-need').first().waitFor({ timeout: 20_000 }))
    const item = page.locator('.g-needs .g-need').filter({ hasText: question })
    if (!(await item.count())) { f.note('dead-end', `“${question}” is not on Needs you`); f.end(); return }
    await tapOn(f, 'tap', `open “${question}”`, item.locator('.g-need-line'))
    const button = item.getByRole('button', { name: choice, exact: true })
    await tapOn(f, 'tap', `answer “${choice}”`, button)
    await f.wait('the item to leave', () => item.waitFor({ state: 'detached', timeout: 20_000 }))
    await settle(1500)
    const after = {}
    for (const [d, p] of Object.entries({ phone, tablet, laptop })) after[d] = await needsCount(p)
    f.note('observe', `after: Needs you counts phone ${after.phone}, tablet ${after.tablet}, laptop ${after.laptop}`)
    await reach(f, 'Board')
    await f.wait('the Board', () => page.locator('#g-page .g-board .g-body[aria-busy="false"]').waitFor({ timeout: 20_000 }))
    await settle(1000)
    for (const [d, p] of Object.entries(all)) {
      const [badge, group] = [await needsCount(p), await groupCount(p)]
      const ok = group === badge && badge === counts[d] - 1
      f.note(ok ? 'observe' : 'dead-end', `the ${d}'s badge says ${badge} and its Board's Needs you group ${group}`)
      if (!ok) wrong.push(`after “${choice}” on the ${device}, the ${d}'s badge went ${counts[d]} → ${badge} and its Board's Needs you group says ${group}`)
      await p.screenshot({ path: join(shots, `needs-count-after-${device}-on-${d}.png`), timeout: 15_000 }).catch(() => {})
    }
    f.end()
  }
  if (!only || only === 'needs') {
    await answer('phone', phone, 'Run the deployment checks?', 'Run checks')
    await answer('tablet', tablet, 'Keep the pane at 456', 'Keep 456')
    await answer('laptop', laptop, 'Call them Browsers or Devices?', 'Browsers')
  }
  if (only === 'needs') {
    if (wrong.length) throw new Error(`${wrong.length} wrong:\n${[...new Set(wrong)].join('\n')}`)
    console.log('\nafter each answer, the Board\'s Needs you group counts what the badge counts on all three devices')
    return
  }

  // ---------------------------------------------------------------- 4. Talk to the orchestrator
  // The laptop starts it and sends; then the phone sends, then the tablet (ov-2034). Each Send from a device that
  // isn't the writer should take the orchestrator, and the device it was taken from should say Viewer with its
  // draft kept. What the runner answered each send is the composer's own line: a message it took leaves the box.
  const SAID = /(The orchestrator isn’t running[^.]*\.|Another client is writing[^.]*\.|Another client took over[^.]*\.)/
  const pane = page => page.locator('.g-orch').locator('visible=true')
  const said = async page => ((await page.locator('.g-orch .g-not-sent').locator('visible=true').first().innerText({ timeout: 2000 }).catch(() => '')) || '').replace(/\s+/g, ' ')
  const viewer = async page => (await page.locator('.g-orch [data-viewer]').locator('visible=true').first().innerText({ timeout: 2000 }).catch(() => '')).trim()
  const orchestrate = async (device, page, message, start, before) => {
    const f = new Flow('Talk to the orchestrator', device, page)
    await reach(f, device === 'phone' ? 'Home' : 'Board')
    const composer = page.locator('.g-pane .g-composer textarea, .g-composer textarea').locator('visible=true')
    if (device !== 'phone' && !(await composer.count())) {
      const open = page.getByRole('button', { name: /orchestrator/i }).locator('visible=true')
      if (await open.count()) await tapOn(f, 'tap', `“${(await open.first().getAttribute('aria-label')) ?? 'orchestrator'}”`, open)
      else await f.act('key', `${mod}+J`, () => page.keyboard.press(`${mod}+j`))
    }
    await settle(800)
    if (device === 'phone') {
      // ov-1918 P9: once the orchestrator runs, the phone's Home is still the Glacier pane, not the old terminal page.
      const glacier = await pane(page).count()
      const old = await page.locator('.page[data-screen="work"] #terminal-manage').locator('visible=true').count()
      f.note(glacier && !old ? 'observe' : 'dead-end', glacier && !old ? 'Home is the Glacier pane, with the orchestrator running' : `Home is not the Glacier pane (pane ${glacier}, old terminal page ${old})`)
    }
    const startButton = page.locator('.g-pane, .g-orchestrator, .g-seat, main').getByRole('button', { name: /^Start/ }).locator('visible=true')
    if (start && (await startButton.count())) {
      await tapOn(f, 'tap', `“${(await startButton.first().innerText()).trim()}”`, startButton)
      await f.wait('the orchestrator to start', () => page.locator('.g-seat button:has-text("Start")').waitFor({ state: 'detached', timeout: 45_000 }))
    } else if (start) f.note('observe', 'no Start: the orchestrator is already there, or this screen does not offer it')
    if (!(await composer.count())) { f.note('dead-end', 'no composer to write to the orchestrator in'); await f.shot('no composer'); f.end(); return f }
    const was = await viewer(page)
    if (was) f.note('observe', `before sending, the pane says “${was}”`)
    await f.act('type', `“${message}”`, async () => { await composer.first().click(); await composer.first().fill(''); await page.keyboard.type(message) })
    const send = page.getByRole('button', { name: /^Send/ }).locator('visible=true')
    const tapsAtSend = f.count.tap + f.count.key
    if (await send.count()) await tapOn(f, 'tap', 'Send', send)
    else await f.act('key', 'Enter', () => page.keyboard.press('Enter'))
    // The runner's answer: the message leaves the box for the thread, or the box keeps it under why.
    await f.wait('the runner’s answer', () => page.waitForFunction(m => {
      const box = document.querySelector('.g-orch .g-composer textarea')
      return (box && box.value !== m) || document.querySelector('.g-orch .g-not-sent')
    }, message, { timeout: 30_000 }))
    await settle(1500)
    let answer = await said(page)
    let error = answer.match(SAID)?.[1]
    // Where a message the runner took goes: the orchestrator's thread, as the thread's own row.
    const row = page.locator('.g-orch .g-thread-row').filter({ hasText: message }).locator('visible=true')
    const landed = () => f.wait('the message in the thread', () => row.first().waitFor({ timeout: 30_000 }), 35_000)
    if (error && /Another client/.test(error)) {
      f.note('dead-end', `the composer kept the message and says “${error}”`)
      const takeOver = page.locator('.g-orch').getByRole('button', { name: /^Take [Oo]ver/ }).locator('visible=true')
      if (await takeOver.count()) {
        await tapOn(f, 'tap', 'Take over here', takeOver)
        await settle(3000)
        answer = await said(page)
        error = answer.match(SAID)?.[1]
      } else f.note('dead-end', 'no Take over beside it: only Retry, which tries the same thing again')
    }
    f.extraTaps = f.count.tap + f.count.key - tapsAtSend - 1
    if (!error) await landed()
    const kind = error ? null : await row.first().getAttribute('data-kind', { timeout: 2000 }).catch(() => null)
    const retry = await page.locator('.g-orch').getByRole('button', { name: /^Retry/ }).locator('visible=true').count()
    const box = await composer.first().inputValue().catch(() => null)
    // And past the pane: claude sent it to its model in a turn of its own.
    for (let i = 0; i < 60 && !error && !orchestrator.heard(message); i++) await settle(500)
    const heard = orchestrator.heard(message)
    f.landed = { row: kind !== null, kind, refused: error ?? null, retry: retry > 0, boxCleared: box === '', modelHeard: heard }
    if (error) f.note('dead-end', `the runner refused the message: “${error}”${retry ? ', with Retry' : ''}`)
    else f.note(kind !== null ? 'observe' : 'dead-end', kind !== null ? `the message is the thread's own row (${kind}), with no refusal${retry ? '' : ' and no Retry'}, and the box is ${box === '' ? 'empty' : `“${box}”`}` : 'the message left the box but no row in the thread says it')
    f.note(heard ? 'observe' : 'dead-end', heard ? 'the orchestrator (claude) sent the message to its model' : 'the orchestrator never sent the message to its model')
    f.note('observe', `extra taps after Send: ${f.extraTaps}`)
    f.answer = error ?? (kind !== null && heard ? 'reached the orchestrator' : 'taken')
    // The device it was taken from: Viewer, with its draft kept.
    if (before) {
      await settle(1500)
      const v = await viewer(before.page)
      const draft = await before.page.locator('.g-orch .g-composer textarea').locator('visible=true').first().inputValue().catch(() => null)
      f.note(v ? 'observe' : 'dead-end', v ? `the ${before.device} says “${v}”` : `the ${before.device} doesn't say it only watches`)
      f.note(draft === before.draft ? 'observe' : 'dead-end', draft === before.draft ? `the ${before.device} kept its draft “${draft}”` : `the ${before.device}'s draft was “${before.draft}”, now “${draft}”`)
      f.viewer = { device: before.device, says: v, draftKept: draft === before.draft }
      const shot = `${slug(f.name)}-${f.device}-${String(f.steps.length).padStart(2, '0')}-the-${before.device}-as-viewer.png`
      await before.page.screenshot({ path: join(shots, shot), timeout: 15_000 }).catch(() => {})
      f.notes.push({ kind: 'shot', text: shot, at: f.steps.length })
    }
    // Left in the box for the next device's send to keep.
    const draft = `a draft on the ${device}`
    await composer.first().fill(draft).catch(() => {})
    f.end()
    return { f, page, device, draft }
  }
  const atLaptop = await orchestrate('laptop', laptop, 'What needs me today?', true, null)
  // The laptop opens the orchestrator from its Agents row, which shows its terminal in a split on the same connection,
  // and closes it: the pane still has to hear the phone take over (ov-2034).
  {
    const f = new Flow('Talk to the orchestrator: a split opened and closed', 'laptop', laptop)
    await tapOn(f, 'tap', 'the orchestrator in Agents', laptop.locator('.g-sidebar [data-kind="orchestrator"]').locator('visible=true'))
    const close = laptop.locator('#close-split').locator('visible=true')
    await f.wait('its terminal as the writer', () => laptop.locator('.terminal-writer strong').filter({ hasText: /^Writer$/ }).locator('visible=true').first().waitFor({ timeout: 20_000 }))
    await tapOn(f, 'tap', 'Close Split', close)
    await f.wait('the pane again', () => pane(laptop).first().waitFor({ timeout: 20_000 }))
    await settle(1500)
    const draft = await laptop.locator('.g-orch .g-composer textarea').locator('visible=true').first().inputValue().catch(() => null)
    f.note(draft === atLaptop.draft ? 'observe' : 'dead-end', `the pane is back, its draft “${draft}”`)
    f.end()
  }
  // The laptop's connection to the runner ends under it, and it signs in again by itself: what the pane wrote to
  // must outlive the connection it wrote over (ov-2034). The relay's sockets don't say whose they are, so they end one
  // at a time until the laptop says its link did; a device before it only reconnects too.
  const reconnect = async as => {
    const f = new Flow(`Talk to the orchestrator: dropped as ${as}`, 'laptop', laptop)
    const lines = []
    const heard = message => { if (/far cooler: link /.test(message.text())) lines.push(message.text()) }
    laptop.on('console', heard)
    const says = what => () => lines.some(line => line.includes(`link ${what}`))
    const until = async (done, ms) => { for (let t = 0; t < ms && !done(); t += 100) await settle(100); if (!done()) throw new Error('not yet') }
    for (const socket of [...runner.sockets]) {
      socket.destroy()
      if (await until(says('ended'), 8000).then(() => true, () => false)) break
    }
    await f.wait('its connection to end', () => until(says('ended'), 1000))
    await f.wait('a new connection', () => until(says('opened'), 45_000))
    await settle(3000)
    await f.shot('connected again')
    f.lines = lines
    laptop.off('console', heard)
    const v = await viewer(laptop)
    f.says = v
    f.end()
    return { f, says: v }
  }
  {
    const { f, says } = await reconnect('writer')
    f.note(says ? 'dead-end' : 'observe', says ? `nobody took it, yet the laptop says “${says}”` : 'the laptop is connected again, still the writer')
  }
  const atPhone = await orchestrate('phone', phone, 'Anything blocked?', true, atLaptop)
  {
    const { f, says } = await reconnect('viewer')
    f.note(says ? 'observe' : 'dead-end', says ? `connected again, the laptop says “${says}”` : 'connected again, the laptop no longer says it only watches')
  }
  await orchestrate('tablet', tablet, 'Summarise the board', true, atPhone)
  // The phone's Home after it: still the pane (ov-1918 P9), the tablet now the writer.
  {
    const f = new Flow('Talk to the orchestrator: Home again', 'phone', phone)
    await reach(f, 'Board')
    await reach(f, 'Home')
    await settle(1500)
    const glacier = await pane(phone).count()
    f.note(glacier ? 'observe' : 'dead-end', glacier ? `Home is the Glacier pane; it says “${await viewer(phone)}”` : 'Home is not the Glacier pane')
    f.end()
  }
  if (only === 'orchestrator') {
    writeFileSync(join(shots, 'flows.json'), JSON.stringify(flows.map(({ page, ...f }) => f), null, 2))
    return
  }

  // ---------------------------------------------------------------- 5. Follow a ticket from start to landing
  {
    const f = new Flow('Follow a ticket from start to landing', 'laptop', laptop)
    await reach(f, 'Board')
    const add = laptop.locator('main, .g-page, #g-page').getByRole('button', { name: /^(New|Add|Create)/ }).locator('visible=true')
    if (await add.count()) f.note('observe', `the Board offers “${await add.first().innerText()}”`)
    else f.note('confusion', 'the Board has no way to make a ticket: the owner must ask the orchestrator or use the CLI')
    await tapOn(f, 'tap', 'the ticket “Fix flaky reconnect after sleep”', laptop.getByText('Fix flaky reconnect after sleep'))
    await f.wait('the ticket page', () => laptop.locator('#g-page .g-ticket-page').waitFor({ timeout: 20_000 }))
    await startFromTicket(f, tReconnect)
    f.end()

    // The landing, watched from the phone.
    const pf = new Flow('Follow a ticket from start to landing', 'phone', phone)
    await reach(pf, 'Landings')
    await pf.wait('Landings', () => phone.locator('.g-landings').waitFor({ timeout: 20_000 }))
    writeFileSync(join(runner.dir, 'open-landing'), '')
    await pf.wait('the landing to appear', () => phone.locator('.g-landing-row[data-gate]').waitFor({ timeout: 30_000 }))
    await tapOn(pf, 'tap', 'the landing row', phone.locator('.g-landing-row').first())
    await settle(800)
    await pf.shot('landing open')
    writeFileSync(join(runner.dir, 'advance-landing'), '')
    await pf.wait('the landing to move to CI', () => phone.locator('.g-landing-row[data-gate] [aria-current="step"]').filter({ hasText: 'CI' }).waitFor({ timeout: 30_000 }))
    const row = (await phone.locator('.g-landing-row').first().innerText().catch(() => '')).replace(/\s+/g, ' ')
    pf.note('observe', `the landing row reads: “${row.slice(0, 160)}”`)
    pf.end()

    // The tablet: a ticket's progress, from the Board.
    const tf = new Flow('Follow a ticket from start to landing', 'tablet', tablet)
    await reach(tf, 'Board')
    await tapOn(tf, 'tap', 'the ticket in review', tablet.getByText('Landings page shows the wrong step after a retry'))
    await tf.wait('the ticket page', () => tablet.locator('#g-page .g-ticket-page').waitFor({ timeout: 20_000 }))
    for (const tab of ['Activity', 'Brief', 'Changes']) {
      const t = tablet.getByRole('tab', { name: new RegExp(`^${tab}`) })
      if (await t.count()) await tapOn(tf, 'tap', `${tab} tab`, t)
      else tf.note('dead-end', `the ticket has no ${tab} tab`)
    }
    tf.end()
  }
  }

  // ---------------------------------------------------------------- 6. Review a change (ov-2032)
  // From Needs you: open the ticket's Ready for review, its Review Changes (the ticket's Changes tab: files, then
  // hunks), then Approve. Counted from Needs you: the tap that reaches Needs you is the start, not one of them.
  const reviewed = {}
  for (const [device, page] of [['laptop', laptop], ['tablet', tablet], ['phone', phone]]) {
    const f = new Flow('Review a change', device, page)
    const title = reviews[device]
    const r = (reviewed[device] = { ticket: title, toDiff: null, toApprove: null, stacked: [], diffAt: '', said: '' })
    await reach(f, 'Needs you')
    const from = f.count.tap
    await f.wait('the list', () => page.locator('.g-needs .g-need').first().waitFor({ timeout: 20_000 }))
    const item = page.locator('.g-needs .g-need').filter({ hasText: `Ready for review: ${title}` })
    if (!(await item.count())) { f.note('dead-end', `“Ready for review: ${title}” is not on Needs you`); f.end(); continue }
    await tapOn(f, 'tap', `open “Ready for review: ${title.slice(0, 24)}…”`, item.locator('.g-need-line'))
    const button = item.getByRole('button', { name: 'Review Changes', exact: true })
    if (!(await button.count())) { f.note('dead-end', 'the open item has no Review Changes'); f.end(); continue }
    await tapOn(f, 'tap', 'Review Changes', button)
    const changes = page.locator('.g-changes')
    if (await f.wait('the diff', () => changes.locator('.review-diff .review-line').filter({ hasText: 'Verified deployment plan' }).first().waitFor({ timeout: 30_000 }))) {
      r.toDiff = f.count.tap - from
    }
    r.diffAt = new URL(page.url()).search.replace(/=[0-9a-f-]{20,}/g, '=…')
    r.files = await changes.locator('.review-files li').count()
    r.hunks = await changes.locator('.review-hunk').count()
    // Anything modal over the diff: a dialog, or a sheet.
    r.stacked = await page.locator('dialog[open], [role="dialog"], [aria-modal="true"]').locator('visible=true')
      .evaluateAll(es => es.map(e => `${e.tagName.toLowerCase()} “${(e.getAttribute('aria-label') || e.innerText || '').trim().slice(0, 40)}”`))
    if (r.stacked.length) f.note('dead-end', `over the diff: ${r.stacked.join(', ')}`)
    const actions = await changes.locator('.review-verdict > .board-actions button').allInnerTexts()
    f.note('observe', `the diff is at ${r.diffAt}: ${r.files} file(s), ${r.hunks} hunk(s); its verdict offers ${JSON.stringify(actions)}`)
    const approve = changes.getByRole('button', { name: 'Approve', exact: true })
    if (!(await approve.count())) { f.note('dead-end', 'the diff has no Approve'); f.end(); continue }
    await tapOn(f, 'tap', 'Approve', approve)
    const said = changes.locator('[role="status"]').filter({ hasText: /^Approved\./ })
    if (await f.wait('approved', () => said.waitFor({ timeout: 30_000 }))) {
      r.toApprove = f.count.tap - from
      r.said = (await said.innerText()).trim()
    }
    await settle(1500)
    r.offNeeds = !(await page.locator('.g-needs .g-need').filter({ hasText: `Ready for review: ${title}` }).count())
    f.end()
  }
  // The other verdict: Request changes opens its field in the page, and the words go to the ticket's agent, or stay
  // on the ticket when it has none. Either way the ticket goes back to In progress.
  for (const [device, page] of [['laptop', laptop], ['tablet', tablet], ['phone', phone]]) {
    const f = new Flow('Request changes', device, page)
    const title = sendBacks[device]
    const r = (reviewed[device].request = { ticket: title, stacked: null, said: '', status: '' })
    await reach(f, 'Needs you')
    const item = page.locator('.g-needs .g-need').filter({ hasText: `Ready for review: ${title}` })
    await f.wait('the ticket in review', () => item.first().waitFor({ timeout: 20_000 }))
    await tapOn(f, 'tap', `open “Ready for review: ${title.slice(0, 24)}…”`, item.locator('.g-need-line'))
    await tapOn(f, 'tap', 'Review Changes', item.getByRole('button', { name: 'Review Changes', exact: true }))
    const changes = page.locator('.g-changes')
    if (!(await f.wait('the diff', () => changes.locator('.review-diff .review-line').first().waitFor({ timeout: 30_000 })))) { f.end(); continue }
    await tapOn(f, 'tap', 'Request changes', changes.getByRole('button', { name: 'Request changes', exact: true }))
    r.stacked = await page.locator('dialog[open], [role="dialog"], [aria-modal="true"]').locator('visible=true').count()
    const words = `Name the ${device} in the plan.`
    await f.act('type', `“${words}”`, async () => {
      await changes.getByLabel('What should change').and(page.locator(':focus')).waitFor({ timeout: 5000 })
      await page.keyboard.type(words)
    })
    await tapOn(f, 'tap', 'send it', changes.getByRole('button', { name: device === 'laptop' && !engine ? 'Send to the agent' : 'Add to the ticket', exact: true }))
    const said = changes.locator('[role="status"]').filter({ hasText: /^(Sent to|Added to) / })
    if (await f.wait('what became of it', () => said.waitFor({ timeout: 60_000 }))) r.said = (await said.innerText()).trim()
    const shown = JSON.parse(cli(runner, ['task', 'show', sentBack[device], '--json']).stdout || '{}')
    r.status = shown.task?.status ?? shown.status ?? ''
    r.noted = JSON.stringify(shown).includes(`Changes requested on ${sentBack[device]}: ${words}`)
    f.note('observe', `it says “${r.said}”; the ticket is ${r.status}, ${r.noted ? 'with' : 'WITHOUT'} the words on it`)
    f.end()
  }
  // New Terminal's Review Changes is gone: its dialog offers no way to a diff.
  {
    const f = new Flow('New Terminal has no Review Changes', 'laptop', laptop)
    await search(f, 'New Terminal')
    const work = laptop.getByRole('dialog', { name: 'New Terminal' })
    await f.act('tap', 'Repository: workday', () => work.getByLabel('Repository').selectOption({ label: 'workday' }))
    await f.act('tap', 'Worktree: Review checkout', async () => {
      const wt = work.getByLabel('Worktree', { exact: true })
      await wt.selectOption(await wt.locator('option').filter({ hasText: 'Review checkout' }).getAttribute('value'))
    })
    reviewed.newTerminal = await work.getByRole('button', { name: /Review Changes/ }).count()
    f.note('observe', `New Terminal offers ${reviewed.newTerminal} Review Changes`)
    await tapOn(f, 'tap', 'Done (New Terminal)', work.getByRole('button', { name: 'Done' }))
    f.end()
  }
  writeFileSync(join(shots, 'review.json'), JSON.stringify(reviewed, null, 2))
  if (only === 'review') return
  }

  // ---------------------------------------------------------------- 7. Add a runner
  {
    relay.knows(await startSecond())
    // Each device is on a terminal of studio's, so its address names one build-box doesn't have.
    for (const [device, page] of [['laptop', laptop], ['phone', phone]]) {
      const before = new Flow('Open a terminal', device, page)
      await onTerminal(before)
      before.end()
    }
    await addRunner(laptop)

    // The phone: the runner sheet, from More, and the switch to the new runner.
    const pf = new Flow('Add a runner', 'phone', phone)
    await reach(pf, 'studio')
    await settle(600)
    await pf.shot('the runner sheet')
    const setUp = phone.getByRole('dialog').locator('li, div').filter({ hasText: /^\s*build-box/ }).getByRole('button', { name: /Set Up/ })
    const sw = phone.getByRole('combobox', { name: 'Switch Runner' })
    if (await visible(setUp).count()) {
      pf.note('observe', 'the phone’s runner sheet lists build-box under “Not in This Browser”, with Set Up')
      await tapOn(pf, 'tap', 'Set Up (build-box)', setUp)
      await pf.wait('build-box’s first screen', () => phone.waitForSelector('#door:not([hidden]), #enroll:not([hidden]), #runners:not([hidden]), #status:not([hidden]), .page[data-screen="work"]', { timeout: 60_000 }))
      await screens(pf, { pick: 'build-box', joinTarget: second, approve: byCli(second) })
      await onBoard(pf, 'build-box')
    } else if (await visible(sw).count()) {
      const options = await sw.locator('option').allInnerTexts()
      pf.note('observe', `the phone's runner switch offers ${JSON.stringify(options)}`)
    } else {
      const s = await onScreen(phone)
      pf.note('dead-end', `the phone’s runner sheet offers no way to build-box; it shows: ${s.actions.slice(0, 12).join(', ')}`)
    }
    pf.end()
  }

  // ---------------------------------------------------------------- 8. Come back after sleep, and after a day away
  const devices = quick ? { phone, laptop } : { phone, tablet, laptop }
  if (!quick) {
    // Sleep, one device at a time: the others' tabs are closed meanwhile, so each one's connections and passkey touches
    // are its own. A question arrives while it sleeps.
    const urls = {}
    for (const [d, p] of Object.entries(devices)) urls[d] = p.url()
    for (const [device, page] of Object.entries(devices)) {
      for (const [d, p] of Object.entries(devices)) if (d !== device) await p.goto('about:blank')
      await settle(1500)
      const f = new Flow('Come back after sleep', device, page)
      const before = await needsCount(page)
      await page.evaluate(() => {
        const h = document.getElementById('runner-health')
        globalThis.__seen = []
        if (h) new MutationObserver(() => globalThis.__seen.push(h.textContent)).observe(h, { childList: true, characterData: true, subtree: true })
      }).catch(() => {})
      const t0 = touches
      await page.context().setOffline(true)
      for (const r of [runner, second]) for (const s of r?.sockets ?? []) s.destroy()
      const key = make(`Asked while the ${device} slept`, 'todo')
      if (key) ask(key, `Ship it from the ${device}?`, ['Ship', 'Wait'])
      await settle(20_000)
      await f.shot('asleep')
      await page.context().setOffline(false)
      await page.evaluate(() => window.dispatchEvent(new Event('online'))).catch(() => {})
      await f.act('tap', 'wake the device and look', async () => {}, { shot: false })
      await f.wait('connected again', () => page.locator('#runner-health').filter({ hasText: /^Connected directly$/ }).waitFor({ state: 'attached', timeout: 60_000 }))
      const seen = await page.evaluate(() => globalThis.__seen ?? []).catch(() => [])
      f.note('observe', `the runner line went ${[...new Set(seen)].join(' → ') || '(no change seen)'}`)
      const ok = await f.wait('the new question in the count', () => page.waitForFunction(b => {
        const el = [...document.querySelectorAll('.g-sidebar .ui-sidebar-count, .g-tab-count, .g-rail-count')].find(e => e.getBoundingClientRect().width > 0)
        return el && Number(el.textContent) > b
      }, before, { timeout: 30_000 }), 31_000)
      if (!ok) f.note('dead-end', `after waking, Needs you still counts ${await needsCount(page)}, not ${before + 1}`)
      f.extraTouches = touches - t0
      f.note('observe', `passkey touches while reconnecting: ${touches - t0}`)
      f.end()
      for (const [d, p] of Object.entries(devices)) if (d !== device) await p.goto(urls[d])
      for (const [d, p] of Object.entries(devices)) if (d !== device) await atWork(p).catch(() => {})
      await settle(2000)
    }

  }
  {
    // A day away: the session key has ended (it lasts a day), and the page is opened again.
    const kit = { phone: phoneBrowser, ...(tabletBrowser && { tablet: tabletBrowser }), laptop: session }
    for (const [device, old] of Object.entries(devices)) {
      const url = old.url()
      const context = old.context()
      const ids = await old.evaluate(async () => {
        const db = await new Promise(r => (indexedDB.open('farcooler').onsuccess = e => r(e.target.result)))
        const keys = await new Promise(r => (db.transaction('device').objectStore('device').getAllKeys().onsuccess = e => r(e.target.result)))
        db.close()
        return keys.filter(k => typeof k === 'string' && k.startsWith('session:')).map(k => k.slice(8))
      }).catch(() => [])
      for (const id of ids) await expireKey(old, id, Date.now() - 1000).catch(() => {})
      // The tab is closed (its SharedWorker, and so its connection, ends with it), and opened again a day later.
      const [held] = await kit[device].passkeys.held()
      if (held) await kit[device].passkeys.held(held.credentialId)
      await old.close()
      await settle(3000)
      const page = await context.newPage()
      kit[device].passkeys = await authenticator(context, page)
      await asDevice(page, device)
      devices[device] = page
      const t0 = touches
      const df = new Flow('Come back after a day away', device, page)
      df.note('observe', `expired ${ids.length} session key(s), closed the tab, and opened the app again`)
      await df.act('tap', 'open the app again', () => page.goto(url))
      for (let i = 0; i < 4; i++) {
        const at = await page.waitForFunction(() => {
          if (document.querySelector('.page[data-screen="work"]')) return 'work'
          return !document.getElementById('status')?.hidden && !document.getElementById('status-action')?.hidden && 'asks'
        }, null, { timeout: 60_000 }).then(h => h.jsonValue()).catch(() => 'none')
        if (at !== 'asks') break
        const s = await onScreen(page)
        df.note('observe', `it asks: “${s.status.slice(0, 160)}”`)
        await tapOn(df, 'tap', `${(await page.locator('#status-action').innerText()).trim()} (passkey touch)`, page.locator('#status-action'))
        await settle(1500)
      }
      await df.wait('at work', () => atWork(page), 90_000)
      await settle(1500)
      await df.shot('back at work')
      const where = await onScreen(page)
      df.note('observe', `it lands on ${where.heads.slice(0, 3).join(' / ')} (${where.url.replace(/=[0-9a-f-]{20,}/g, '=…')}); passkey touches: ${touches - t0}`)
      if (device !== 'tablet') await onBoard(df, 'build-box')
      df.end()
    }
  }

  // ---------------------------------------------------------------- 9. Switch runner from a terminal, and a terminal that is gone
  for (const device of ['laptop', 'phone']) {
    const page = devices[device]
    const f = new Flow('Switch runner', device, page)
    const id = await onTerminal(f)
    const gone = page.url()
    await reach(f, 'build-box')
    // Playwright answers the picker: a CDP touch can't reach a native list.
    await f.act('tap', 'Switch Runner: studio', async () => {
      await visible(page.locator('#runner-picker')).click()
      await page.getByRole('option', { name: 'studio' }).click()
    }, { shot: false })
    await f.wait('studio at work', () => page.waitForFunction(() => document.querySelector('.page[data-screen="work"]') && document.querySelector('.runner-name')?.textContent === 'studio', null, { timeout: 60_000 }))
    await onBoard(f, 'studio')
    f.end()

    const g = new Flow('A terminal that is gone', device, page)
    closeAt(second, id)
    await g.act('tap', 'follow a link to it', () => page.goto(gone))
    await g.wait('connected and at work', () => atWork(page))
    await onBoard(g, 'build-box', 'That terminal is gone.')
    await reach(g, 'Landings')
    await g.wait('the words to go with the next move', () => page.locator('.g-board-said').waitFor({ state: 'detached', timeout: 5000 }))
    // One closed from elsewhere while it is on screen, then Back to it.
    const shown = await onTerminal(g)
    closeAt(second, shown)
    await onBoard(g, 'build-box', 'That terminal is gone.')
    g.end()
  }

  writeFileSync(join(shots, 'flows.json'), JSON.stringify(flows.map(({ page, ...f }) => f), null, 2))
  for (const each of quick ? flows.filter(f => !/^(Sign in|Add a browser)/.test(f.name)) : []) for (const n of each.notes) if (n.kind === 'dead-end') wrong.push(`${each.name} on ${each.device}: ${n.text}`)
  if (wrong.length) throw new Error(`${wrong.length} wrong:\n${[...new Set(wrong)].join('\n')}`)
  console.log('\nevery new, switched and reopened runner landed on its Board, and no screen showed a UUID')
}, { joining: true })
// Nothing else ends the run (app-host leaves that to `journey`), and the devices' browsers would keep it open.
process.exit(0)
