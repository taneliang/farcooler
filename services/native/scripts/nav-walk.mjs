#!/usr/bin/env node
// Every row of docs/app-navigation.md's table (ov-2243, and ov-2246 for those about several workspaces), done in the app: its web export on the
// stand-in runner, in headless Chromium, at the sizes and the system edges of an iPhone Duo, iPads, phones and Android's.
// After each action what shows is read off the page, and has to be what the model (glacier-core's select/navigation.ts,
// ov-2242) says it is after the same action: the level, the list with its tab lit, the page beside it or over it, whose
// question or landing is at its top, and whether there is a way back.
//
//   npx expo export --platform web --output-dir DIR
//   node --import ./test/ts-resolve.mjs --experimental-transform-types scripts/nav-walk.mjs DIR [--look android] [--only REGEX] [--shots OUT]
//
// What a browser can't do is test/tab-frame.test.mjs's, on the same frame: the systems' own tab bars and Back, and a
// question that goes by itself. A notification is a link by then (test/notices.test.mjs), as is the address opened here.
// The chat's reading width, and both sides being as they were after it, are looked at too. So is that nothing of another
// workspace shows in one, after every action, and how long a switch takes to its first row.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

import { appLayoutOf, besideOf, READING } from '@farcooler/glacier-core/select/layout'
import * as model from '@farcooler/glacier-core/select/navigation'
import { needsList, otherNeeds, OTHERS } from '../src/fixture.ts'
import { ticketPages, WORKED } from '../src/fixture-ticket.ts'
import { plain } from '../test/plain-words.ts'
import { chatButtonWords } from '../src/wiring/tab-names.ts'

const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')
const said = (name, or) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : or
const dir = resolve(process.argv[2]), look = said('--look', 'ios'), only = new RegExp(said('--only', '')), shots = said('--shots', null)
if (shots) mkdirSync(shots, { recursive: true })

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' }
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})

/// The displays, with the system's edges as scripts/duo-shots.mjs has them, and what each folds, opens or turns to.
const SIZES = {
  upright: { width: 669, height: 951, insets: { top: 24, bottom: 21 }, fold: { x: 0, y: 455.5, width: 669, height: 40, active: false }, other: 'folded' },
  side: { width: 951, height: 669, insets: { right: 84, bottom: 21 }, fold: { x: 455.5, y: 0, width: 40, height: 669, active: false }, other: 'folded' },
  'upright-half-folded': { width: 669, height: 951, insets: { top: 24, bottom: 21 }, fold: { x: 0, y: 455.5, width: 669, height: 40, active: true }, other: 'folded' },
  folded: { width: 466, height: 678, insets: { left: 84, bottom: 21 }, other: 'side' },
  iphone: { width: 402, height: 874, insets: { top: 62, bottom: 34 }, other: 'iphone-turned' },
  'iphone-turned': { width: 874, height: 402, insets: { left: 62, right: 62, bottom: 20 }, other: 'iphone' },
  android: { width: 411, height: 914, insets: { top: 24, bottom: 48 }, other: 'foldable' },
  foldable: { width: 673, height: 841, insets: { top: 24, bottom: 24 }, other: 'android' },
  ipad: { width: 820, height: 1180, insets: { top: 24, bottom: 20 }, other: 'split' },
  'ipad-turned': { width: 1180, height: 820, insets: { top: 24, bottom: 20 }, other: 'split' },
  split: { width: 507, height: 820, insets: { top: 24, bottom: 20 }, other: 'ipad-turned' },
}
/// Those with room for the chat's own column (ov-2273), which have a walk of their own: there is no strip there.
const WIDE = ['ipad-13-turned', 'large']
Object.assign(SIZES, {
  'ipad-13-turned': { width: 1376, height: 1032, insets: { top: 24, bottom: 20 }, other: 'ipad-13' },
  'ipad-13': { width: 1032, height: 1376, insets: { top: 24, bottom: 20 }, other: 'ipad-13-turned' },
  large: { width: 1440, height: 900, insets: {}, other: 'ipad-turned' },
})
const besideAt = ({ width, height, insets }) => { const sides = { left: 0, right: 0, ...insets }; return besideOf(appLayoutOf(width, height, sides), width, sides) !== null }
const columnsAt = ({ width, height, insets }) => appLayoutOf(width, height, { left: 0, right: 0, ...insets }).list === undefined ? 1 : 2

// The stand-in's things, by what their rows say.
const ALL = [...needsList(Date.now()).items, ...otherNeeds(Date.now())].map(({ id, task, question, workspace_id }) => ({ id, ticket: task.id, asks: question.split('\n')[0].replaceAll('`', ''), workspace: workspace_id }))
const NEEDS = ALL.filter(({ workspace }) => workspace === 'w')
/// Every workspace by the name its row has, the newest word first.
const NAMES = Object.fromEntries([...OTHERS, { id: 'w', repository: 'farcooler', ago: 4 }].sort((a, b) => a.ago - b.ago).map(({ id, repository }) => [id, repository]))
/// What only one has: its questions, the titles on its Board and its orchestrator's words.
const OWN = Object.fromEntries(OTHERS.map(({ id, asks, tickets, says }) => [id, [...asks, ...tickets, says.slice(0, 24)]]))
OWN.w = ['Passkey refusals', 'Relay regions', 'ov-19', 'Two landings overnight']
const DECISION = NEEDS.find(({ id }) => id === 'n-decision')
const TITLES = { needs: 'Needs you', board: 'Board', landings: 'Landings', home: 'Home', plan: 'Plan', runner: 'Runner', account: 'Account', device: 'This device' }
const TICKETS = new Map(ticketPages(Date.now()).map(({ id, page }) => [id, page.title]))
const PLACE = Object.fromEntries(Object.entries(TITLES).map(([place, title]) => [title, place]))
const need = ({ id, ticket }) => ({ kind: 'need', id, ticket })
/// Landed today, a commit each but the newest, which has three.
const MANY = { kind: 'landing', id: 'l-1940', ticket: null }, ONE = { kind: 'landing', id: 'l-1958', ticket: 't-1958' }

/// What the page has on show, in the model's words.
const seen = page => page.evaluate(() => {
  const on = node => !!node && node.getClientRects().length > 0 && !node.closest('[aria-hidden="true"]') && node.checkVisibility({ visibilityProperty: true })
  const all = (id, under = document) => [...under.querySelectorAll(`[data-testid="${id}"]`)].filter(on)
  // Under another page of its stack a page keeps its size, so what is on top is asked of the browser.
  const top = node => { const r = node.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && (node.contains(hit) || hit.contains(node)) }
  const heading = under => [...under.querySelectorAll('[role="heading"]')].filter(node => on(node) && node.getBoundingClientRect().height && top(node)).map(node => node.textContent)[0] ?? null
  const column = id => {
    const [box] = all(id)
    if (!box) return null
    const [card] = all('ticket-top', box)
    return {
      heading: heading(box), nothing: all('nothing-opened', box).length > 0, ticket: all('ticket-tab-activity', box).length > 0,
      part: [...box.querySelectorAll('[data-testid^="ticket-tab-"][aria-selected="true"]')].filter(on).map(node => node.dataset.testid.slice('ticket-tab-'.length))[0] ?? null,
      need: all('need-page', box)[0]?.textContent ?? null, landing: all('landing-page', box)[0]?.textContent ?? null, card: !!card,
      back: [...box.querySelectorAll('[data-testid="to-chat"], [aria-label$="back" i]')].some(node => on(node) && top(node)),
    }
  }
  const [chat] = all('chat'), [spaces] = all('workspaces')
  return {
    chat: !!chat, whose: chat ? heading(chat) : null, aside: chat ? [chat.getBoundingClientRect().left, innerWidth - chat.getBoundingClientRect().right].map(Math.round) : null, goes: all('chat-spaces').length ? 'menu' : all('to-workspaces').length ? 'back' : all('chat-full').length ? 'full' : null, hides: all('system-hide', document.querySelector('[data-testid="front"]') ?? document).length > 0,
    rows: spaces ? [...spaces.querySelectorAll('[data-testid^="name-"]')].map(node => node.textContent) : null, chosen: spaces?.querySelector('[data-testid^="workspace-"][aria-current]')?.dataset.testid.slice(10) ?? null,
    menu: all('strip-menu').length > 0, picks: [[...document.querySelectorAll('[data-testid^="pick-"]')].map(node => node.getAttribute('aria-label').split(',')[0]), document.querySelector('[data-testid^="pick-"][aria-current]')?.getAttribute('aria-label').split(',')[0]], names: [...document.querySelectorAll('[data-testid$="-workspace"]')].filter(on).map(node => node.textContent),
    /// All that is read on it but the rows of Workspaces and the strip's menu, which are about every one.
    text: (() => { const of = node => node.nodeType === 3 ? [node.data] : node.nodeType !== 1 || !node.checkVisibility({ visibilityProperty: true }) || ['workspaces', 'strip-menu'].includes(node.dataset.testid) || node.getAttribute('aria-hidden') === 'true' ? [] : [...node.childNodes].flatMap(of); return of(document.body).join(' ') })(), over: all('chat-grabber').length > 0, button: all('to-work')[0]?.getAttribute('aria-label') ?? all('to-work')[0]?.textContent ?? null, words: all('chat-column')[0]?.getBoundingClientRect().width ?? null,
    beside: all('hide-beside').length, typed: all('pane-box')[0]?.value ?? null, strips: all('strip').length, tab: [...document.querySelectorAll('[role="tab"][data-testid^="nav-"][aria-selected="true"]')].filter(on).map(node => node.dataset.testid.slice(4).toLowerCase())[0] ?? null,
    list: column('column-list'), open: column('column-open'), back: all('show-list').length > 0,
  }
})

/// How long after a list's first rows the app hears of the rest, where `rowsLate` is set: a Mac's main thread is busy making them
/// for 1.4 to 3 s, and says no sizes until it is done (run 53183716963, ov-2351).
const LATE = 3000
/// The app hears every size from one of these. Of a ticket's list made again it hears the first rows at once, also at another width, and
/// the others, with how long the list is, `late` ms after the last of those.
const lateRows = late => {
  const Real = window.ResizeObserver, FIRST = 30
  window.ResizeObserver = class extends Real {
    constructor(heard) {
      const known = new WeakSet(), lists = new WeakMap()
      super((entries, observer) => {
        const now = performance.now()
        const soon = entries.filter(entry => {
          const row = entry.target, list = window.rowsLate && row.closest('[data-testid="ticket-activity"]')
          if (!list || list.stays) { known.add(row); return true }
          if (!lists.has(list)) lists.set(list, { first: now, until: 0, held: new Map() })
          const at = lists.get(list)
          if (now - at.first < FIRST || (known.has(row) && row !== list.firstElementChild) || (at.until && now >= at.until)) {
            known.add(row)
            if (!at.until || now < at.until) at.until = now + late
            return true
          }
          if (!at.held.size) {
            const say = () => {
              const left = at.until - performance.now()
              if (left > 0) return setTimeout(say, left)
              const rest = [...at.held.values()]
              at.held.clear()
              heard(rest, observer)
            }
            say()
          }
          at.held.set(row, entry)
          window.rowsHeld++
          return false
        })
        if (soon.length) heard(soon, observer)
      })
    }
  }
}

const failures = []
let checks = 0
async function walk(name, title, run, { at = 'orchestrator', quiet = null } = {}) {
  if (!only.test(`${name}: ${title}`)) return
  const context = await browser.newContext({ viewport: { width: SIZES[name].width, height: SIZES[name].height }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 })
  context.setDefaultTimeout(6000)
  const page = await context.newPage(), cdp = await context.newCDPSession(page), errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', line => { if (line.type() === 'error') errors.push(line.text().slice(0, 600)) })
  let done = 'opening the app'
  try {
    await page.addInitScript(([look, quiet]) => { localStorage.setItem('fc.look', look); if (quiet) localStorage.setItem('fc.quiet', quiet) }, [look, quiet])
    await page.addInitScript(lateRows, LATE)
    const app = new App(page, cdp, name, what => { done = what }, quiet === 'one' ? [DECISION] : ALL)
    await app.size(name)
    await page.goto(`http://127.0.0.1:${server.address().port}/${at}`, { timeout: 60_000 })
    await app.opens()
    await run(app)
    assert.deepEqual(errors, [])
    console.log(`ok   ${name}: ${title}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${title}\n     after ${done}: ${String(error.message).split('\n').slice(0, 24).join('\n     ')}${errors.length ? `\n     ${errors[0]}` : ''}`)
    if (shots) await page.screenshot({ path: join(shots, `FAIL-${name}-${title.replace(/\W+/g, '-')}.png`) })
  }
  await context.close()
}

/// What the model has and what shows are both long, so what differs is said first.
const same = (is, want, all) => { try { assert.deepEqual(is, want) } catch { assert.fail(`${JSON.stringify(is)} is not ${JSON.stringify(want)}. ${all}`) } }
const holds = (is, all) => { if (!is) assert.fail(`${new Error().stack.split('\n')[2].trim()}. ${all}`) }

class App {
  constructor(page, cdp, name, note, waiting) {
    Object.assign(this, { page, cdp, name, note, waiting, first: name })
    this.nav = this.read(model.launch({ workspaces: Object.keys(NAMES), last: 'w', columns: columnsAt(SIZES[name]) }))
    this.nav = this.read(model.besides(this.nav, besideAt(SIZES[name])))
  }
  get two() { return this.nav.columns === 2 }
  /// What waits is read where the person is, as the app reads it.
  read(nav) { return nav.at === null ? nav : model.needsNow(nav, nav.at, this.here(nav).map(({ id, ticket }) => ({ id, ticket })), nav.opens) }
  here = (nav = this.nav) => this.waiting.filter(({ workspace }) => workspace === nav.at)
  async opens() {
    await this.page.getByTestId('chat').waitFor({ state: 'attached', timeout: 60_000 })
    await this.rest()
  }
  /// `before` is done right before the window has its new size.
  async size(name, before) {
    const { width, height, insets, fold } = SIZES[name]
    this.name = name
    await this.cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0, ...insets } })
    const said = [fold ? JSON.stringify(fold) : null]
    // The first is for a page not opened yet.
    if (this.page.url() === 'about:blank') await this.page.addInitScript(([fold]) => { if (fold && !localStorage.getItem('fc.walked')) localStorage.setItem('fc.fold', fold) }, said)
    else await this.page.evaluate(([fold]) => { localStorage.setItem('fc.walked', '1'); if (fold) localStorage.setItem('fc.fold', fold); else localStorage.removeItem('fc.fold') }, said)
    await before?.()
    await this.page.setViewportSize({ width, height: height - 1 })
    await this.page.setViewportSize({ width, height })
  }
  /// Until what shows has been the same for a while: a slide of the chat, a page that comes in.
  async rest() {
    let was = null, same = 0
    for (let i = 0; i < 80 && same < 3; i++) {
      await this.page.waitForTimeout(60)
      const now = await this.page.evaluate(() => {
        return ['front', 'chat', 'workspaces'].map(id => getComputedStyle(document.querySelector(`[data-testid="${id}"]`) ?? document.body).transform).join() + [...document.querySelectorAll('[role="heading"], [data-testid="nothing-opened"]')].filter(node => node.getClientRects().length).map(node => `${node.textContent}${Math.round(node.getBoundingClientRect().left)}`).join()
      })
      same = now === was ? same + 1 : 0
      was = now
    }
  }
  /// Does it to the app and to the model, and compares them.
  async does(what, act, change) {
    this.note(what)
    await act()
    this.nav = this.read(change(this.nav))
    await this.rest()
    await this.check(what)
    if (shots) await this.page.screenshot({ path: join(shots, `${this.name}-${String(++checks).padStart(4, '0')}-${what.replace(/\W+/g, '-')}.png`) })
    else checks++
  }
  async check(what) {
    const want = model.shown(this.nav), is = await seen(this.page), { level, over } = want
    const all = `${what}: the model shows ${JSON.stringify(want)}, and the app ${JSON.stringify(is)}`
    const kinds = want.columns.map(({ kind }) => kind), list = level !== 'work' && kinds.includes('workspaces'), beside = level === 'work' && kinds.at(-1) === 'chat', chat = over !== null || (level !== 'work' && kinds.includes('chat'))
    same([is.chat, is.over, is.rows !== null, is.menu, !!is.beside], [chat || beside, over !== null, list, want.menu, beside], all)
    // Nothing of any other workspace is on it, and it says whose it is.
    const { at } = this.nav, whose = NAMES[at]
    if (chat || level === 'work') for (const id of Object.keys(OWN)) if (id !== at) for (const own of OWN[id]) holds(!is.text.includes(own), `“${own}” of ${id} in ${at}. ${all}`)
    if (list) {
      same(is.rows, this.order ?? Object.values(NAMES), all)
      same(is.chosen, this.two ? at : null, all)
      holds(!is.list && !is.open && !is.strips && !is.tab, all)
    }
    if (chat) {
      same(is.whose, whose, all)
      // The way to Workspaces is in its head wherever they aren't beside it, over the lists too (ov-2366).
      // Beside them is the button that hides them, which in the system's split view is its own and not ours (ov-2370).
      same([want.ways.workspaces, is.goes], list ? ['here', is.hides ? null : 'full'] : ['arrow', 'back'], all)
      // It is beside Workspaces alone, has the way to the work, and is no wider than is comfortable to read.
      holds(!is.list && !is.open && !is.strips && !is.tab, all)
      same(is.button, chatButtonWords(this.here().length, { screens: TITLES }, this.nav.spaces[at].place), all)
      const { width, insets } = SIZES[this.name]
      same(Math.round(is.words), Math.min(READING, width - is.aside[0] - is.aside[1] - (is.aside[0] ? 0 : insets.left ?? 0) - (is.aside[1] ? 0 : insets.right ?? 0)), all)
    }
    if (chat || list) return
    if (want.columns[0].kind === 'list') same(is.names, [whose], all)
    same(is.tab, want.tab, all)
    same([is.strips, want.ways.chat], [want.strip ? 1 : 0, want.menu ? 'pick' : want.strip ? 'strip' : 'here'], `one strip: ${all}`)
    if (beside) same([want.menu ? whose : is.whose, is.goes, is.button], [whose, 'menu', null], `whose it is, the menu of the others, and no way to the lists: ${all}`)
    // Under the strip's menu they are as they were, and out of reach.
    if (want.menu) return same(is.picks, [Object.values(NAMES), whose], all)
    const [first, second] = want.columns
    // The list hidden by the person: what it has open is alone, with a way back to the list, which only iOS draws in a page's header.
    if (want.ways.list === 'show') {
      same([is.list, is.back], [null, first.kind === 'nothing'], all)
      return this.page_(first, is.open, all)
    }
    same([!!is.open, is.back], [!!second, false], all)
    this.list(first, is.list, all)
    if (second) this.page_(second, is.open, all)
    // The list has the way back with two columns, and what shows has it with one.
    same(is.list.back, want.back, all)
    if (second) same(is.open.back, false, `one step for both: ${all}`)
  }
  list(want, is, all) {
    if (want.kind !== 'list') return this.page_(want, is, all)
    same(PLACE[is.heading], want.place, all)
    holds(!is.ticket && !is.need && !is.landing, all)
  }
  page_(want, is, all) {
    if (want.kind === 'nothing') return holds(is.nothing && !is.heading, all)
    const { page, item } = want
    same(is.nothing, false, all)
    if (page.kind !== 'ticket') {
      if (page.kind === 'landing') return holds(is.landing && !is.ticket && /ov-\d+/.test(is.heading), all)
      return same(PLACE[is.heading], page.kind, all)
    }
    same([is.ticket, is.heading], [true, TICKETS.get(page.id)], all)
    // One that says its part, or opens on its Activity.
    const part = page.part === 'landing' || page.part === null ? 'activity' : page.part
    // The stand-in has Changes for one ticket only: asked for on another, no part is lit, and it isn't the Activity.
    same(is.part, part === 'changes' && page.id !== WORKED ? null : part, all)
    // At its top is the question it was opened for, or the landing.
    const top = part === 'activity' && (page.ask !== null || item.kind === 'landing')
    same(is.card, top, all)
    if (page.ask !== null && top) holds(plain(is.need).includes(ALL.find(({ id }) => id === page.ask).asks), all)
    if (item.kind === 'landing' && top) holds(is.landing, all)
  }

  // What a person does.
  on(id) { return this.page.locator(`[data-testid="${id}"]:visible`).last() }
  button = () => this.does('the chat\'s button', () => this.on('to-work').tap(), s => model.toWork(s, this.here(s).length > 0))
  down = () => this.does('a swipe down', () => this.drag('chat-head', SIZES[this.name].height * 0.5), model.swipeDown)
  tab = place => this.does(`the tab ${TITLES[place]}`, () => this.on(`nav-${{ needs: 'Needs', board: 'Board', landings: 'Landings', home: 'Home' }[place]}`).tap(), s => model.tapTab(s, place))
  strip = async () => {
    await this.does('the strip', () => this.on('strip-chat').tap(), model.tapStrip)
    // The system can't bring Workspaces over the chat there, which would take it from over the lists (split-front.tsx).
    assert.equal(await this.page.locator('[data-testid="front"] [data-testid="system-hide"]').count(), 0, 'the chat over the lists has no swipe to Workspaces')
  }
  out = () => this.does('the chat\'s arrow', () => this.on('to-workspaces').tap(), model.toWorkspaces)
  ask = () => this.does('Ask', () => this.on('strip-ask').tap(), model.ask)
  row = async (what, item, find) => this.does(`the row ${what}`, () => find(this.page.locator('[data-testid="column-list"]:visible')).first().tap(), s => model.tapRow(s, item))
  needRow = each => this.row(each.asks, need(each), list => list.getByRole('button', { name: each.asks.slice(0, 24) }))
  ticketRow = (title, id) => this.row(title, { kind: 'ticket', id }, list => list.getByTestId('board-list').getByText(title))
  answers = (label, id) => this.does(`answering ${id}`, () => this.on('need-page').getByRole('button', { name: label, exact: true }).tap(), s => { this.waiting = this.waiting.filter(each => each.id !== id); return model.answer(s, id) })
  back = () => this.does('Back', () => model.levelOf(this.nav) === 'chat' ? this.on('to-workspaces').tap() : this.on('column-list').locator('[data-testid="to-chat"]:visible, [aria-label$="back" i]:visible').last().tap(), s => model.back(s))
  space = id => this.does(`the workspace ${NAMES[id]}`, () => this.on(`workspace-${id}`).tap(), s => model.tapWorkspace(s, id))
  /// Our button, or what stands in for the system's own way to hide Workspaces, which the app hears of a while after (split-front.tsx).
  full = () => this.does('full screen', async () => {
    const own = this.on('chat-full')
    if (await own.count()) return own.tap()
    await this.on('system-hide').tap()
    await this.on('to-workspaces').waitFor()
  }, model.fullScreen)
  sideways = step => this.does(`the strip swiped ${step > 0 ? 'left' : 'right'}`, () => this.drag('strip-chat', -step * 110, null, 8, 'x'), s => model.swipeStrip(s, step))
  hold = async () => {
    await this.does('the strip held', () => this.press('strip-chat', 700), model.holdStrip)
    const at = await this.page.evaluate(() => {
      const strip = [...document.querySelectorAll('[data-testid="strip-card"], [data-testid="list-strip"]')].find(n => n.getClientRects().length && n.checkVisibility({ visibilityProperty: true })).getBoundingClientRect(), menu = document.querySelector('[data-testid="strip-menu-card"]').firstElementChild.getBoundingClientRect()
      return { left: menu.left - strip.left, gap: strip.top - menu.bottom }
    })
    assert.ok(Math.abs(at.left) <= 1 && at.gap >= 4 && at.gap <= 12, `the menu is over the strip, from its start: ${JSON.stringify(at)}`)
  }
  pick = id => this.does(`${NAMES[id]} in the strip's menu`, () => this.on(`pick-${id}`).tap(), s => model.pickWorkspace(s, id))
  async press(id, ms) {
    const { x, y, height } = await this.on(id).boundingBox()
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + 50, y: y + height / 2 }] })
    await this.page.waitForTimeout(ms)
    await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  turn = (to, before) => this.does(`${this.name} to ${to}`, () => this.size(to, before), s => model.besides(model.turn(s, columnsAt(SIZES[to])), besideAt(SIZES[to])))
  /// A finger that goes `by` points from the middle of `id`, and is lifted there. `midway` is asked while it is down.
  async drag(id, by, midway, slowly = Math.ceil(Math.abs(by) / 10), way = 'y') {
    const { x, y, width, height } = await this.on(id).boundingBox(), at = { x: x + width / (way === 'x' ? 2 : 3), y: y + height / 2 }
    const touch = (type, to) => this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: to === undefined ? [] : [{ ...at, [way]: at[way] + to }] })
    await touch('touchStart', 0)
    for (let i = 1; i <= slowly; i++) { await touch('touchMove', by * i / slowly); await this.page.waitForTimeout(16) }
    await this.page.waitForTimeout(80)
    await midway?.()
    await touch('touchEnd')
  }
  /// How far down the chat is, in points.
  chatAt = () => this.page.evaluate(() => { const chat = document.querySelector('[data-testid="front"]'); return chat.getClientRects().length ? Math.round(chat.getBoundingClientRect().top) : null })
  /// Where each list and page on show is scrolled to, and what is typed on them.
  kept = () => this.page.evaluate(() => [...document.querySelectorAll('[data-testid="work"] *')].filter(node => node.getClientRects().length && (node.scrollTop || (node.matches('textarea, input') && node.value))).map(node => node.scrollTop || node.value))
  scroll = (id, to) => this.page.locator(`[data-testid="${id}"]:visible`).last().evaluate((node, to) => { const box = [node, ...node.querySelectorAll('*')].find(each => each.scrollHeight > each.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(each).overflowY)); box.scrollTop = to }, to)
  /// Which of a long ticket's numbered lines (src/fixture-ticket.ts) is read at the top of a page. A new width wraps them
  /// anew, so where they are is by the line and not in points.
  reads = id => this.page.locator(`[data-testid="${id}"]:visible`).last().evaluate(node => {
    const box = node.getBoundingClientRect()
    for (let y = box.top + 6; y < box.bottom; y += 6) for (const each of document.elementsFromPoint(box.left + 80, y)) {
      const line = node.contains(each) && !each.childElementCount && /^(?:Note|Line) (\d+):/.exec(each.textContent.trim())
      if (line) return Number(line[1])
    }
    return null
  })
  topOf = id => this.page.locator(`[data-testid="${id}"]:visible`).last().evaluate(node => Math.max(0, ...[node, ...node.querySelectorAll('*')].map(each => each.scrollTop)))
}

const KEYSTORE = ['Native app: the session key in the Keystore', 't-1960']
const WALKS = {
  'The app opens, Work, a row, a tab, the same tab, and Back': async app => {
    await app.check('opening the app')
    await app.button()
    await app.needRow(DECISION)
    await app.tab('board')
    await app.scroll('board-list', 300)
    await app.ticketRow('Pane: remember docked or folded', 't-1952')
    await app.tab('landings')
    // A landing of one ticket is on that ticket's page, and one of three has its own.
    await app.row('a failed landing', ONE, list => list.getByRole('button', { name: /^Failed · ov-1958/ }))
    await app.tab('needs')
    // The ticket is still open under its tab.
    await app.tab('board')
    await app.tab('board')
    assert.equal(await app.topOf('board-list'), 0, 'the same tab: the list is at its top')
    await app.tab('home')
    for (const [kind, title] of [['plan', 'Plan'], ['runner', 'Runner'], ['account', 'Account'], ['device', 'This device']]) {
      await app.row(title, { kind }, list => list.getByText(title, { exact: true }))
      if (!app.two) await app.back()
    }
    await app.row('an agent', { kind: 'agent', id: 'builder-1', ticket: 't-1951' }, list => list.getByTestId('home-agent-builder-1'))
    await app.tab('landings')
    if (!app.two) await app.back()
    await app.row('a landing of three', MANY, list => list.getByRole('button', { name: /ov-1940/ }))
    // Up: from the item to its list, which has no arrow: the strip is the way to the chat, and its button leads to what
    // needs the person. A list and what is beside it have no arrow at all.
    if (!app.two) await app.back()
    await app.strip()
    await app.button()
  },
  'A link in the chat and on a page': async app => {
    await app.does('a question in the chat', () => app.page.getByTestId('chat').getByText(/^ov-1949 asks/).tap(), s => model.follow(s, { workspace: null, thing: need(DECISION) }))
    await app.does('the ticket named in a question', () => app.on('need-page').getByText(/ov-1949/).last().tap(), s => model.follow(s, { workspace: null, thing: { kind: 'ticket', id: 't-1949' } }))
    await app.tab('landings')
    await app.row('a landing of three', MANY, list => list.getByRole('button', { name: /ov-1940/ }))
    await app.does('a commit of a landing', () => app.on('landing-page').getByText(/ov-1941/).last().tap(), s => model.follow(s, { workspace: null, thing: { kind: 'ticket', id: 't-1941' }, look: { part: 'changes' } }))
    // Back goes up, to the ticket's own list, and the landing is still open under its tab.
    await app.tab('landings')
  },
  'The strip, the finger, and Ask': async app => {
    await app.button()
    await app.tab('board')
    await app.scroll('board-list', 240)
    await app.ticketRow('Pane: remember docked or folded', 't-1952')
    await app.on('ticket-box').fill('Keep these words')
    app.nav = model.type(app.nav, 'ticket:t-1952', 'Keep these words')
    await app.rest()
    const was = await app.kept(), { height } = SIZES[app.name]
    assert.ok(was.length >= (app.two ? 2 : 1), JSON.stringify(was))
    const same = async what => assert.deepEqual(await app.kept(), was, `${what}: both sides as they were`)
    await app.strip()
    await app.down()
    await same('a swipe down, from the tap')
    // The finger is held still meanwhile, and a busy machine may draw the chat there a little later.
    const follows = async part => {
      let at
      for (let tries = 0; tries < 20; tries++) {
        at = await app.chatAt()
        if (Math.abs(at - height * part) <= 26) return
        await app.page.waitForTimeout(50)
      }
      assert.fail(`the chat is under the finger: ${at} of ${height}`)
    }
    // With the finger: it is where that is, goes back when let go near where it was, and on when let go past.
    await app.does('a short drag up', () => app.drag('strip', -height * 0.15, () => follows(0.85)), s => s)
    await same('a short drag up')
    await app.does('a drag up', () => app.drag('strip', -height * 0.5), model.tapStrip)
    await app.does('a short drag down', () => app.drag('chat-head', height * 0.15, () => follows(0.15)), s => s)
    await app.does('a swipe down', () => app.drag('chat-head', height * 0.5), model.swipeDown)
    await same('a swipe down')
    // Ask starts the message with the ticket on show, once, and with nothing where there is none.
    await app.ask()
    assert.match((await seen(app.page)).typed, /^ov-1952 $/)
    await app.down()
    await app.ask()
    assert.match((await seen(app.page)).typed, /^ov-1952 $/)
    await app.down()
    // Elsewhere it is the tap: the message stays as it is, whether it still starts with that ticket or is all one's own.
    const types = async (text, says) => {
      await app.on('pane-box').fill(text)
      app.nav = model.type(app.nav, 'chat', text)
      await app.down()
      await app.ask()
      assert.equal((await seen(app.page)).typed, says)
      await app.down()
    }
    await app.tab('home')
    await app.ask()
    assert.equal((await seen(app.page)).typed, 'ov-1952 ')
    await types('ov-1952 why?', 'ov-1952 why?')
    await app.ask()
    await types('my own words', 'my own words')
    await app.tab('landings')
    await app.row('a landing of three', MANY, list => list.getByRole('button', { name: /ov-1940/ }))
    await app.ask()
    assert.equal((await seen(app.page)).typed, 'my own words')
    await app.down()
    // On a ticket again it starts with that one, before one's own words, and with another in its place.
    await app.tab('board')
    await app.ask()
    assert.equal((await seen(app.page)).typed, 'ov-1952 my own words')
    await app.down()
    if (!app.two) await app.back()
    await app.ticketRow('Relay regions', 't-1956')
    await app.ask()
    assert.equal((await seen(app.page)).typed, 'ov-1956 my own words')
    await app.down()
    // With the list alone, or nothing beside it, its ticket is no longer on show.
    if (!app.two) {
      await app.back()
      await app.ask()
      assert.equal((await seen(app.page)).typed, 'ov-1956 my own words')
      await app.down()
    }
  },
  'An answer': async app => {
    await app.button()
    await app.needRow(DECISION)
    await app.answers('Drop it now', 'n-decision')
    // The next is a review, whose answer is on its Changes. One that isn't the first goes to the one after it too.
    const other = NEEDS.find(({ id }) => id === 'n-other')
    if (!app.two) await app.back()
    await app.needRow(other)
    await app.answers('Frankfurt', 'n-other')
    // What is open on another list stays.
    await app.tab('board')
    await app.ticketRow('Relay regions', 't-1956')
    await app.tab('needs')
  },
  'The last answer': async app => {
    await app.button()
    if (!app.two) await app.needRow(DECISION)
    await app.answers('Keep it', 'n-decision')
    await app.tab('board')
    await app.tab('needs')
    // With nothing waiting the button says the list last open, and opens it as it was left.
    await app.tab('board')
    await app.strip()
    await app.button()
  },
  'Fold, open and turn': async app => {
    const { name } = app, { other } = SIZES[name]
    // The chat stays the chat, the first question shown unasked is only beside a list, and what was opened stays open.
    await app.turn(other)
    await app.turn(name)
    await app.button()
    await app.turn(other)
    await app.turn(name)
    await app.needRow(NEEDS[2])
    await app.turn(other)
    await app.turn(name)
    await app.tab('board')
    await app.turn(other)
    await app.ticketRow('Pane: remember docked or folded', 't-1952')
    await app.on('ticket-box').fill('Keep these words')
    app.nav = model.type(app.nav, 'ticket:t-1952', 'Keep these words')
    await app.turn(name)
    assert.equal(await app.on('ticket-box').inputValue(), 'Keep these words')
    await app.strip()
    await app.turn(other)
    await app.turn(name)
    await app.down()
    assert.equal(await app.on('ticket-box').inputValue(), 'Keep these words')
  },
  // What is opened is made again as it goes from one column to the other: it is read on from the same words.
  'A ticket read half-way, folded and opened': async app => {
    const { name } = app, { other } = SIZES[name]
    await app.button()
    await app.tab('board')
    await app.ticketRow('Pane: remember docked or folded', 't-1952')
    // `moved`: the system scrolls it to its start as it resizes its views, and the app hears of the new shape only after that (ov-2341).
    // `late`: the app hears of a few rows, and of the rest 3 s later (ov-2351). Read past the first ten, which are made at once.
    for (const [part, id, to, moved, late] of [[null, 'ticket-activity', 900], [null, 'ticket-activity', 900, true], [null, 'ticket-activity', 2200, false, true], ['brief', 'ticket-brief', 700], ['brief', 'ticket-brief', 700, true]]) {
      if (part) await app.does(`its ${part}`, () => app.on(`ticket-tab-${part}`).tap(), s => model.showPart(s, part))
      await app.page.waitForTimeout(300)
      await app.scroll(id, to)
      await app.page.waitForTimeout(1300) // until it is no scroll of the last moment (left-at.ts's STOOD_MS)
      const was = await app.reads(id)
      assert.ok(was, `${id} has a numbered line at its top`)
      if (app.two) {
        // The list goes to its top, and the ticket stays as it is read (ov-2335).
        await app.tab('board')
        assert.equal(await app.reads(id), was, `${id}: the same tab, and the ticket is read on`)
      }
      // An iPad is turned too: it has two columns both ways, and the page is the same one at another width.
      const turned = { ipad: 'ipad-turned', 'ipad-turned': 'ipad' }[name]
      for (const size of [other, name, ...turned ? [turned, name] : []]) {
        await app.page.evaluate(late => {
          window.rowsLate = late ? performance.now() : 0
          window.rowsHeld = 0
          for (const list of document.querySelectorAll('[data-testid="ticket-activity"]')) list.stays = true
          const look = window.starts = { on: true, seen: 0 }
          const frame = () => {
            const list = [...document.querySelectorAll('[data-testid="ticket-activity"]')].findLast(each => each.getClientRects().length)
            if (list?.clientHeight && list.scrollTop < 100 && list.checkVisibility({ opacityProperty: true })) look.seen++
            if (look.on) requestAnimationFrame(frame)
          }
          requestAnimationFrame(frame)
        }, !!late)
        await app.turn(size, moved ? () => app.scroll(id, 0) : undefined)
        await app.page.waitForTimeout(3200 + (late ? LATE + 800 : 0)) // until the list is let go (kept-list.tsx)
        const starts = await app.page.evaluate(() => { window.starts.on = false; return window.starts.seen })
        // One that stays made, between two sizes of as many columns, has all its rows.
        if (late) assert.ok(await app.on(id).evaluate(list => list.stays || window.rowsHeld), `${size}: made again, and no row was late`)
        // Where the system scrolled it there, the frames before the new shape are at its start.
        if (!part && !moved) assert.equal(starts, 0, `${size}: the Activity made again is drawn at its start, in ${starts} frames, before it is where it was`)
        const is = await app.reads(id)
        // Between two lines, either may be the first with its number on show.
        assert.ok(is !== null && Math.abs(is - was) <= 1, `${id}, ${size}: read from line ${is}, and it was ${was}`)
      }
    }
    // Closed and opened again it is a new page, at its newest.
    if (app.two) return
    await app.back()
    await app.ticketRow('Pane: remember docked or folded', 't-1952')
    assert.equal(await app.topOf('ticket-activity'), 0, 'opened again, it is at its newest')
  },
  // The question, the tabs and the Activity are one page (ov-2362): it is read on from the same line of whichever part.
  'A question\'s page read half-way, folded and opened': async app => {
    const { name } = app, { other } = SIZES[name], id = 'ticket-activity'
    await app.button()
    await app.needRow(DECISION)
    assert.equal(await app.topOf(id), 0, 'it opens at the question')
    await app.on('ticket-earlier').tap()
    await app.page.waitForTimeout(700)
    await app.scroll(id, 1500)
    await app.page.waitForTimeout(1300)
    const under = () => app.page.locator(`[data-testid="${id}"]:visible`).last().evaluate(node => {
      const top = [...node.querySelectorAll('[data-testid="ticket-tabs"]')].at(-1).getBoundingClientRect().bottom, { left, bottom } = node.getBoundingClientRect()
      for (let y = top + 4; y < bottom; y += 6) for (const each of document.elementsFromPoint(left + 80, y)) { const line = node.contains(each) && !each.childElementCount && /^Note (\d+):/.exec(each.textContent.trim()); if (line) return Number(line[1]) }
      return null
    })
    const was = await under()
    assert.ok(was, 'a numbered note is under the tabs')
    for (const size of [other, name]) {
      await app.turn(size)
      await app.page.waitForTimeout(3200)
      const is = await under()
      assert.ok(is !== null && Math.abs(is - was) <= 1, `${size}: read from note ${is}, and it was ${was}`)
    }
    // Another of its parts, and back.
    await app.does('its brief', () => app.on('ticket-tab-brief').tap(), s => model.showPart(s, 'brief'))
    await app.does('its activity', () => app.on('ticket-tab-activity').tap(), s => model.showPart(s, null))
    await app.page.waitForTimeout(700)
    const is = await under()
    assert.ok(is !== null && Math.abs(is - was) <= 1, `back on its Activity: read from note ${is}, and it was ${was}`)
  },
  // Only a build on the stand-in for the system's split view has a list that the person can hide (test/split/app-metro.config.js).
  'The list hidden, with the strip on what is opened': async app => {
    if (!app.two || !await app.page.getByTestId('system-split').count()) return
    await app.button()
    await app.tab('board')
    const at = id => app.on(id).boundingBox(), foot = box => box.y + box.height
    const within = async column => {
      const strip = await at('list-strip'), box = await at(column)
      assert.ok(strip.x >= box.x && strip.x + strip.width <= box.x + box.width && foot(strip) <= foot(box), `the strip is over ${column}'s foot: ${JSON.stringify([strip, box])}`)
      return strip
    }
    // Over the list's foot, whose last row ends above it.
    await app.scroll('board-list', 1e6)
    await app.rest()
    const last = Math.max(...await app.on('board-list').locator('[data-testid^="ticket:"]:visible').evaluateAll(all => all.map(node => node.getBoundingClientRect().bottom)))
    assert.ok(last <= (await within('column-list')).y, `the last row ends at ${last}, under the strip`)
    // Read half-way, no row is on show from the strip's top to the column's foot: round its ends, under it or through it.
    await app.scroll('board-list', 200)
    await app.rest()
    const { y } = await within('column-list'), column = await at('column-list')
    const rows = await app.page.evaluate(({ x, width, top, end }) => {
      const list = document.querySelector('[data-testid="board-list"]'), found = []
      let under = 0
      for (let down = top + 2; down < end; down += 5) for (let along = x + 3; along < x + width; along += 9) {
        const all = document.elementsFromPoint(along, down), row = all.findIndex(node => list.contains(node) && node !== list)
        if (row < 0) continue
        under++
        // Something over the row has to be solid.
        if (!all.slice(0, row).some(node => /^rgb\(/.test(getComputedStyle(node).backgroundColor))) found.push([along, down])
      }
      return { under, found }
    }, { x: column.x, width: column.width, top: y, end: foot(column) })
    assert.ok(rows.under > 0, 'rows are behind the strip, or this shows nothing')
    assert.deepEqual(rows.found, [], 'a row shows round the strip')
    if (shots) await app.page.screenshot({ path: join(shots, `strip-${app.name}.png`) })
    await app.scroll('board-list', 0)
    await app.ticketRow('Pane: remember docked or folded', 't-1952')
    await app.on('ticket-box').fill('Keep these words')
    app.nav = model.type(app.nav, 'ticket:t-1952', 'Keep these words')
    // Half folded across, they are one over the other in one column, and no list is hidden. The list is the lower one, at
    // the column's foot, where the strip and the room for it are. What is opened has its own half to the fold.
    const { fold } = SIZES[app.name]
    if (fold?.active) {
      const strip = await within('column-list'), list = await at('column-list'), open = await at('column-open'), end = foot(await at('ticket-field'))
      const all = JSON.stringify({ strip, list, open, end })
      assert.ok(list.y >= fold.y + fold.height - 1 && foot(list) - foot(strip) < strip.height, `the list is under the fold, and the strip at its foot: ${all}`)
      assert.ok(Math.abs(foot(open) - fold.y) <= 1 && foot(open) - end < strip.height, `the ticket has the half over the fold, and its box is at its foot: ${all}`)
      assert.equal((await seen(app.page)).strips, 1)
      if (shots) await app.page.screenshot({ path: join(shots, `stacked-${app.name}.png`) })
      return
    }
    assert.ok(await app.page.getByTestId('system-hide').count(), 'the list can be hidden')
    const key = on => app.does(`the list ${on ? 'hidden' : 'shown'} by the system`, () => app.on('system-hide').evaluate(node => node.click()), s => model.listHides(s, s.spaces[s.at].place, on))
    const hide = async () => {
      await key(true)
      const is = await seen(app.page)
      assert.deepEqual([is.list, is.strips, is.chat, is.open.ticket], [null, 1, false, true], JSON.stringify(is))
      const strip = await within('column-open')
      assert.ok(foot(await at('ticket-box')) <= strip.y, 'the ticket\'s box is under the strip')
    }
    await hide()
    // The way to the chat, by a tap, by the finger and by Ask, and down from it to the ticket as it was.
    for (const by of [app.strip, () => app.does('a drag up', () => app.drag('strip', -SIZES[app.name].height * 0.5), model.tapStrip), app.ask]) {
      await by()
      await app.down()
      assert.equal(await app.on('ticket-box').inputValue(), 'Keep these words')
    }
    if (shots) await app.page.screenshot({ path: join(shots, `hidden-${app.name}.png`) })
    // Each tab has its own, in every workspace, and each keeps it.
    await app.tab('home')
    await within('column-list')
    await app.tab('board')
    await within('column-open')
    await key(false)
    await within('column-list')
    // With nothing open the button is on the page. A ticket has it in its bar, which only iOS draws (screens/header.tsx).
    await app.tab('landings')
    await key(true)
    await within('column-open')
    await app.does('the button that shows the list', () => app.on('show-list').tap(), s => model.listHides(s, 'landings', false))
    await within('column-list')
    await app.tab('board')
    // Narrowed while it is hidden there is one column, and the ticket is over its list.
    await hide()
    await app.turn(SIZES[app.name].other)
    // Wide again, it is as it was.
    await app.turn(app.first)
  },
  'Typing in the first question\'s ticket opens it': async app => {
    if (!app.two) return
    await app.button()
    await app.on('ticket-box').fill('A note')
    app.nav = model.type(app.nav, `ticket:${NEEDS[0].ticket}`, 'A note')
    await app.turn(SIZES[app.name].other)
  },
}

/// The chat in the last column, whatever is done beside it, and hidden and shown by its button.
const beside = async app => {
  await app.check('opening the app')
  await app.does('a question in the chat', () => app.page.getByTestId('chat').getByText(/^ov-1949 asks/).tap(), s => model.follow(model.used(s, true), { workspace: null, thing: need(DECISION) }))
  for (const place of ['board', 'landings', 'home']) await app.tab(place)
  await app.row('Plan', { kind: 'plan' }, list => list.getByText('Plan', { exact: true }))
  await app.tab('board')
  await app.ticketRow('Pane: remember docked or folded', 't-1952')
  await app.on('ticket-box').fill('Keep these words')
  app.nav = model.type(app.nav, 'ticket:t-1952', 'Keep these words')
  await app.on('pane-box').fill('why?')
  await app.does('Ask', () => app.on('beside-ask').tap(), model.ask)
  assert.equal((await seen(app.page)).typed, 'ov-1952 why?')
  const { name } = app, { other } = SIZES[name]
  // Used last, the chat is what is over the lists where there is no room for both.
  await app.turn(other)
  await app.turn(name)
  await app.does('a touch on the ticket', () => app.on('ticket-box').tap(), s => model.used(s, false))
  await app.turn(other)
  await app.turn(name)
  // Another workspace, and back: each has its own list, item, chat and typed words.
  const spaces = () => app.does('the workspaces in the chat\'s head', () => app.on('chat-spaces').tap(), model.holdStrip)
  await spaces()
  await app.does('a press beside the menu', () => app.page.touchscreen.tap(200, 500), s => model.back(s))
  await spaces()
  await app.pick('kitchen')
  assert.equal((await seen(app.page)).typed, '')
  await spaces()
  await app.pick('w')
  assert.deepEqual([await app.on('ticket-box').inputValue(), (await seen(app.page)).typed], ['Keep these words', 'ov-1952 why?'])
  // Hidden, it is gone from the window, though it was used last.
  await app.does('a touch on the chat', () => app.on('pane-box').tap(), s => model.used(s, true))
  await app.does('the column hidden', () => app.on('hide-beside').tap(), s => model.besides(model.used(s, false), false))
  await app.strip()
  await app.down()
  await app.ask()
  await app.does('the column shown', () => app.on('show-beside').tap(), s => model.besides(s, true))
  assert.deepEqual([await app.on('ticket-box').inputValue(), (await seen(app.page)).typed], ['Keep these words', 'ov-1952 why?'])
}

const OPENED = ['Hold a wet plate', 'kr-10']
Object.assign(WALKS, {
  'Workspaces, its chats, and each as it was left': async app => {
    if (!app.two) await app.back()
    await app.space('kitchen')
    // Its words are its own: the box is empty, and what is typed there stays there.
    await app.on('pane-box').fill('Longer, please')
    app.nav = model.type(app.nav, 'chat', 'Longer, please')
    await app.check('typing in the chat')
    await app.button()
    await app.tab('board')
    await app.ticketRow(...OPENED)
    if (!app.two) await app.back()
    await app.strip()
    assert.equal((await seen(app.page)).typed, 'Longer, please')
    await app.down()
    await app.sideways(1)
    await app.strip()
    assert.equal((await seen(app.page)).typed, '')
    await app.down()
    await app.sideways(-1)
    await app.strip()
    assert.equal((await seen(app.page)).typed, 'Longer, please')
  },
  // The owner's, on an open iPhone Duo on its side (ov-2366): only the strip's long press led on from there.
  'The lists, the strip, the chat, and another workspace by its arrow': async app => {
    await app.button()
    await app.tab('board')
    await app.ticketRow('Pane: remember docked or folded', 't-1952')
    await app.strip()
    await app.out()
    await app.space('kitchen')
    await app.button()
    await app.strip()
    await app.out()
    // The first one's lists are as they were left, behind its chat, which its button opens.
    await app.space('w')
    await app.button()
    await app.tab('board')
    if (!app.two) return
    // With the whole display chosen for the chat, the arrow has Workspaces beside it again.
    await app.strip()
    await app.out()
    await app.full()
    await app.button()
    await app.strip()
    await app.out()
  },
  // One conversation, never made again: what a fold, the full screen, the way to Workspaces and another workspace leave as it was (ov-2370).
  'The chat part-way, with words typed, through folds and Workspaces': async app => {
    const thread = () => app.page.locator('[data-testid="pane-thread"]:visible')
    await app.on('pane-box').fill('Keep these words')
    await app.scroll('pane-thread', 700)
    await app.rest()
    await thread().evaluate(node => { window.threadWas = node })
    /// Which row is read, by the number of its question (src/fixture.ts). The width wraps the words anew, so after a fold it may be the next.
    const row = () => thread().evaluate(node => {
      const { left, width, top } = node.getBoundingClientRect(), at = document.elementsFromPoint(left + width / 2, top + 200).find(each => node.contains(each) && each !== node && each.textContent.length > 20)
      return Number(/ov-(\d+)/.exec(at?.textContent ?? '')?.[1] ?? NaN)
    })
    const was = await row()
    assert.ok(was > 0, 'a numbered question is on show')
    const kept = async (what, { same = true, place = true } = {}) => {
      assert.equal(await app.on('pane-box').inputValue(), 'Keep these words', `${what}: what is typed`)
      if (same) assert.ok(await thread().evaluate(node => node === window.threadWas), `${what}: the conversation was made again`)
      if (place) { const now = await row(); assert.ok(Math.abs(now - was) <= 1, `${what}: read at ${now}, and was at ${was}`) }
    }
    await kept('at first')
    if (app.two) {
      await app.full()
      await kept('the full screen')
      await app.back()
      await kept('beside Workspaces again')
    } else {
      await app.back()
      await app.space('w')
      await kept('back from Workspaces')
      const swipe = app.on('system-swipe')
      if (await swipe.count()) {
        await app.does('the system\'s swipe back', () => swipe.tap(), model.toWorkspaces)
        await app.space('w')
        await kept('back from the system\'s swipe')
      }
    }
    await app.turn(SIZES[app.name].other)
    await kept('folded or opened', { place: false })
    await app.turn(app.first)
    await kept('as it was')
    if (!app.two) await app.back()
    await app.space('kitchen')
    if (!app.two) await app.back()
    await app.space('w')
    await kept('another workspace and back', { same: false })
  },
  'The chat on the whole display, and back beside the list': async app => {
    if (!app.two) return
    await app.space('shop')
    await app.full()
    await app.turn(SIZES[app.name].other)
    await app.turn(app.first)
    await app.back()
    await app.space('notes')
  },
  'The strip swiped sideways and held': async app => {
    await app.button()
    await app.tab('board')
    await app.scroll('board-list', 300)
    await app.ticketRow('Pane: remember docked or folded', 't-1952')
    if (!app.two) await app.back()
    await app.rest()
    const was = await app.topOf('board-list')
    assert.ok(was > 200, `${was}`)
    await app.sideways(1)
    await app.tab('board')
    await app.sideways(1)
    await app.sideways(1)
    await app.sideways(1)
    const close = async what => { const now = await app.topOf('board-list'); assert.ok(Math.abs(now - was) <= 2, `${what}: the Board is where it was left: ${now} of ${was}`) }
    await close('round from the end')
    await app.hold()
    await app.does('a press beside the menu', () => app.page.touchscreen.tap(SIZES[app.name].width - 12 - (SIZES[app.name].insets.right ?? 0), 60), s => model.back(s))
    await app.hold()
    await app.pick('kitchen')
    await app.hold()
    await app.pick('w')
    await close('from the menu')
    // Short of a swipe, it stays. Its first move is already one, so that a busy computer doesn't make it a long press.
    await app.does('a short swipe', () => app.drag('strip-chat', -30, null, 2, 'x'), s => s)
  },
  'The app closed and opened again': async app => {
    const thread = '[data-testid="pane-thread"]:visible', from = () => app.page.locator(thread).evaluate(node => node.scrollTop)
    await app.scroll('pane-thread', 700)
    await app.rest()
    const was = await from()
    await app.button()
    // Two lists are left with something open.
    await app.tab('home')
    await app.row('Plan', { kind: 'plan' }, list => list.getByText('Plan', { exact: true }))
    await app.tab('board')
    await app.scroll('board-list', 300)
    await app.ticketRow('Pane: remember docked or folded', 't-1952')
    if (!app.two) await app.back()
    if (!app.two) await app.ticketRow('Pane: remember docked or folded', 't-1952')
    const board = app.two ? await app.topOf('board-list') : null
    await app.sideways(1)
    await app.tab('board')
    await app.ticketRow(...OPENED)
    await app.page.waitForTimeout(2600)
    await app.page.reload()
    app.nav = app.read(model.launch({ workspaces: app.nav.order, last: 'w', columns: app.nav.columns, kept: app.nav }), true)
    await app.opens()
    await app.check('the app opened again')
    await app.page.waitForTimeout(700)
    assert.ok(Math.abs(await from() - was) <= 2, `the chat is where it was left: ${await from()} of ${was}`)
    await app.does('the list last open', () => app.on('to-work').tap(), s => model.toWork(s, true))
    await app.tab('board')
    if (board !== null) assert.ok(Math.abs(await app.topOf('board-list') - board) <= 2, `the Board is where it was left: ${await app.topOf('board-list')} of ${board}`)
    await app.sideways(1)
  },
  'Ten switches, each under 100 ms to its first row': async app => {
    if (!app.two) await app.back()
    // Each has been opened once: from here on the device has its words.
    for (const id of Object.keys(NAMES)) { await app.space(id); if (!app.two) await app.back() }
    // By the clock, so a busy computer counts against the app: ten that aren't all in time are done again, twice at most,
    // and each ten is said.
    for (let go = 1; ; go++) {
      const took = []
      for (let i = 0; i < 10; i++) {
        const id = Object.keys(NAMES)[(i + 1) % 4]
        took.push(await app.page.evaluate(([id, name]) => new Promise(done => {
          const start = performance.now(), chat = document.querySelector('[data-testid="chat"]')
          const look = () => {
            const rows = chat.querySelector('[data-testid="pane-thread"]')?.textContent ?? ''
            if (chat.querySelector('[role="heading"]')?.textContent === name && rows.length > 40 && chat.getAttribute('aria-hidden') !== 'true') done(Math.round(performance.now() - start))
            else if (performance.now() - start > 5000) done(5000)
            else requestAnimationFrame(look)
          }
          document.querySelector(`[data-testid="workspace-${id}"]`).click()
          requestAnimationFrame(look)
        }), [id, NAMES[id]]))
        app.nav = app.read(model.tapWorkspace(app.nav, id))
        await app.rest()
        await app.check(`switch ${i + 1}`)
        if (!app.two) await app.back()
      }
      times.push(`${app.name}: ${took.join(', ')} ms${go > 1 ? `, try ${go}` : ''}`)
      if (Math.max(...took) < 100) break
      assert.ok(go < 3, `the switches took ${took.join(', ')} ms`)
    }
  },
  'A row is swiped': async app => {
    if (!app.two) await app.back()
    const marks = () => app.page.evaluate(() => [...document.querySelectorAll('[data-testid^="unread-"]')].map(node => node.dataset.testid.slice(7)))
    assert.deepEqual(await marks(), ['kitchen'])
    const width = (await app.on('swipe-kitchen').boundingBox()).width
    await app.does('kitchen-robot swiped left', () => app.drag('swipe-kitchen', -width * 0.45, null, 10, 'x'), s => s)
    assert.deepEqual(await marks(), [], 'read, and not opened')
    app.order = ['flower-shop', 'notes-app', 'farcooler', 'kitchen-robot']
    await app.does('flower-shop swiped right', () => app.drag('swipe-shop', width * 0.45, null, 10, 'x'), s => ({ ...s, order: ['shop', 'notes', 'w', 'kitchen'] }))
    app.order = Object.values(NAMES)
    await app.does('flower-shop swiped right again', () => app.drag('swipe-shop', width * 0.45, null, 10, 'x'), s => ({ ...s, order: Object.keys(NAMES) }))
    await app.does('a row pushed a little', () => app.drag('swipe-shop', width * 0.15, null, 30, 'x'), s => s)
  },
})
const times = []

/// Every other size but the one that a wide one turns to.
const NARROW = Object.keys(SIZES).filter(name => !WIDE.includes(name) && name !== 'ipad-13')
const TIMED = 'Ten switches, each under 100 ms to its first row'
const jobs = [...WIDE.map(name => () => walk(name, 'The chat in a column of its own', beside)), ...NARROW.flatMap(name => [
  ...Object.entries(WALKS).filter(([title]) => title !== TIMED).map(([title, run]) => () => walk(name, title, run, { 'The last answer': { quiet: 'one' }, 'A ticket read half-way, folded and opened': { quiet: 'long' }, 'A question\'s page read half-way, folded and opened': { quiet: 'long' } }[title])),
  // A link, or a notification, that opened the app.
  () => walk(name, 'Opened by a link to a ticket', async app => { app.nav = app.read(model.follow(app.nav, { workspace: null, thing: { kind: 'ticket', id: 't-1951' } })); await app.check('the link'); if (!app.two) await app.back(); await app.strip() }, { at: 'ticket/t-1951' }),
  () => walk(name, 'Opened by a link to a list, and to a page of Home', async app => { app.nav = app.read(model.follow(app.nav, { workspace: null, thing: { kind: 'plan' } })); await app.check('the link'); await app.tab('needs') }, { at: 'plan' }),
])]
await Promise.all([1, 2, 3, 4, 5, 6].map(async () => { while (jobs.length) await jobs.shift()() }))
// What is timed has the browser to itself.
for (const name of NARROW) await walk(name, TIMED, WALKS[TIMED])
await browser.close()
server.close()
for (const time of times.sort()) console.log(`to the first row, ${time}`)
console.log(`${checks} actions, each compared with the model`)
if (failures.length) { console.log(`${failures.length} failed`); process.exit(1) }
