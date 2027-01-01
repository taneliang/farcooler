#!/usr/bin/env node
// Landings (ov-1759) in Chromium, in the frame (frame-harness.tsx), over the
// real stylesheets and the icon sprite, under the strict style policy:
//
// - the gate's card with its five steps, Waiting to land, Failed with its
//   reason and Retry, then what landed by day, newest first;
// - a row opens in place to its commits, each of which opens its ticket's
//   changes; the keyboard walks, opens and closes them;
// - the rare repairs are in the row's ⋯ menu alone, read when it opens, and
//   each asks before it is sent; what came of it is said on the row;
// - older days are read a page at a time as the list scrolls, with about a
//   screen of rows in the DOM;
// - a step moving in the gate redraws the card alone, and nothing is read on
//   a clock;
// - it works at 390, 744, 1024 and 1280 px, light and dark, beside the docked
//   orchestrator (ov-2073);
// - a phone draws 48 px rows without the id; no sideways scroll at 1280 or
//   390, light or dark; no console error or CSP violation.
//
//   node test/browser/walk-ticket.mjs page --part landings [--shots DIR]
//
// With a directory it also draws the page at 1280 and at phone width, light
// and dark, each beside ov-1751's drawing of it
// (.claude/agent/reports/ov-1751/landings.html).

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { build } from 'esbuild'
import { finish, openChromium, shots } from './journey.mjs'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const out = shots()
const design = resolve('../../.claude/agent/reports/ov-1751/landings.html')

const bundle = await build({
  entryPoints: ['test/browser/frame-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://landings.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }\n.g-composer { flex: none; padding: var(--sp-3); } .g-composer textarea { width: 100%; box-sizing: border-box; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/frame.js; style-src 'self'; img-src data:`
const browser = await openChromium()
const failures = []
const LANDINGS = '?view=landings&workspace=w'

async function open({ width, height = 800, colorScheme = 'light', query = LANDINGS, clock = false, platform = 'MacIntel' }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce' })
  await context.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/frame.js') return route.fulfill({ contentType: 'text/javascript', body: script })
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: css })
    return route.fulfill({ contentType: 'text/html', body: html, headers: { 'content-security-policy': csp } })
  })
  const page = await context.newPage()
  const problems = []
  page.on('pageerror', error => problems.push(error.message))
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()) })
  await page.addInitScript(name => {
    Object.defineProperty(navigator, 'platform', { get: () => name })
    document.addEventListener('securitypolicyviolation', e => console.error(`CSP ${e.effectiveDirective}`))
    window.__loads = (window.__loads ?? 0) + 1
  }, platform)
  if (clock) await page.clock.install()
  // The cold boot alone gets a long wait: on a loaded gate host it has taken
  // over 30 s (load 66 on 12 cores). What the cases check keeps the default.
  const boot = { timeout: 120_000 }
  await page.goto(`${origin}/${query}`, boot)
  await page.waitForFunction(() => window.__frame?.ready, undefined, boot)
  await page.waitForSelector(query.includes('landings=none') ? '.g-landings .ui-empty' : '.g-landings .g-landing-row', boot)
  await settled(page)
  return { context, page, problems }
}

const settled = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0)))))
const route = page => page.evaluate(() => Object.fromEntries(new URL(location.href).searchParams))

async function test(name, run) {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`)
  }
}

async function withPage(options, run) {
  const { context, page, problems } = await open(options)
  try {
    await run(page)
    assert.deepEqual(problems, [], 'no console error or CSP violation')
  } finally {
    await context.close()
  }
}

const row = (page, key) => page.locator(`.g-landing-row[data-landing="${key}"]`)
const line = (page, key) => row(page, key).locator('.g-landing-line')
// ov-2018: the Failed row's reason is read without opening it, as ov-1751 draws it.
const whole = (page, key) => line(page, key).locator('.g-landing-note').evaluate(n => n.scrollWidth <= n.clientWidth)
const heads = page => page.locator('.g-landings-head').evaluateAll(nodes => nodes.map(n => n.innerText.replace(/\s+/g, ' ').trim()))
const repaired = page => page.evaluate(() => window.__frame.repaired)
const menu = async (page, key) => {
  await row(page, key).getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('menu').waitFor()
}

await test('the gate card with its five steps, then Waiting to land, Failed and each day', () => withPage({ width: 1280, height: 1000 }, async page => {
  const card = row(page, 'ov-1744')
  assert.deepEqual(await card.locator('.g-gate-steps li').allInnerTexts(), ['Base', 'Rebase', 'Tests', 'Merge', 'CI'])
  assert.deepEqual(await card.locator('.g-gate-steps .ui-status').evaluateAll(nodes => nodes.map(n => n.dataset.status)), ['done', 'done', 'run', 'todo', 'todo'])
  assert.equal(await card.locator('[aria-current="step"]').innerText(), 'Tests')
  assert.equal(await card.locator('.g-landing-time').innerText(), '14m')
  assert.deepEqual((await heads(page)).slice(0, 5), ['Waiting to land 1', 'Failed 1', 'Today 4', 'Yesterday 3', 'Sunday 8'])
  assert.match(await line(page, 'ov-1741').innerText(), /after your review/)
  const failed = row(page, 'ov-1736')
  assert.match(await failed.innerText(), /rust-tests timed out/)
  assert.ok(await failed.getByRole('button', { name: 'Retry' }).isVisible())
  assert.equal(await page.getByRole('button', { name: 'Retry', exact: true }).count(), 1)
  const landed = line(page, 'ov-1748')
  assert.equal(await landed.locator('.ui-status').getAttribute('data-status'), 'done')
  assert.equal(await landed.locator('.g-landing-time').innerText(), '05:08')
  assert.equal((await row(page, 'ov-1748').boundingBox()).height, 40)
  await landed.hover()
  assert.equal(await landed.evaluate(n => getComputedStyle(n).backgroundColor), 'rgba(0, 0, 0, 0)', 'the row alone shows the hover')
  assert.equal(await row(page, 'ov-1748').getByRole('button', { name: 'More actions' }).count(), 0, 'nothing to repair once landed')
  // The cards are the gate's alone.
  assert.equal(await page.locator('.g-landing-row[data-gate]').count(), 1)
}))

await test('an opened landing shows its commits, and each opens its ticket’s changes', () => withPage({ width: 1280, height: 1000 }, async page => {
  await line(page, 'ov-1705').click()
  const open = row(page, 'ov-1705')
  assert.equal(await line(page, 'ov-1705').getAttribute('aria-expanded'), 'true')
  assert.deepEqual(await open.locator('.g-commit').evaluateAll(nodes => nodes.map(n => n.innerText.replace(/\s+/g, ' '))), [
    '770b446 ov-1705 Tests: keep the Chrome prompt fixture where selection maps it',
    '5f2601a ov-1706 Send the trust remedy to a folder that covers the build 2 review rounds',
    '7871670 ov-1707 Name Claude Code’s new first-run prompts',
  ])
  await open.locator('.g-commit').nth(1).click()
  await line(page, 'ov-1748').click()
  await row(page, 'ov-1748').getByRole('button', { name: 'Open changes' }).last().click()
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), ['changes ov-1706', 'changes ov-1748'])
  await line(page, 'ov-1705').click()
  assert.equal(await open.locator('.g-commit').count(), 0)
}))

await test('the keyboard: J to a row past the heads, Enter opens and closes it, Tab reaches its buttons', () => withPage({ width: 1280 }, async page => {
  await page.locator('.g-landings .v-list').focus()
  for (let i = 0; i < 4; i++) await page.keyboard.press('j')
  await settled(page)
  assert.equal(await page.locator('.g-landing-row[data-active]').getAttribute('data-landing'), 'ov-1736')
  await page.keyboard.press('Enter')
  await row(page, 'ov-1736').locator('.g-commit').first().waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Retry')
  await page.keyboard.press('Enter')
  await row(page, 'ov-1736').getByRole('status').waitFor()
  assert.deepEqual(await repaired(page), [{ landing: 'l-ov-1736', kind: null }])
  await page.locator('.g-landings .v-list').focus()
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal(await row(page, 'ov-1736').locator('.g-commit').count(), 0)
}))

await test('Retry says what came of it on its row, and so does a runner that never answered', () => withPage({ width: 1280 }, async page => {
  const failed = row(page, 'ov-1736')
  await failed.getByRole('button', { name: 'Retry' }).click()
  await failed.getByRole('status').getByText('Retried ov-1736.').waitFor()
  await page.evaluate(() => window.__frame.answerRepair(null))
  await failed.getByRole('button', { name: 'Retry' }).click()
  await failed.getByRole('status').getByText('The action wasn’t confirmed.').waitFor()
}))

await test('the rare repairs are in the ⋯ menu alone, and each asks before it is sent', () => withPage({ width: 1280 }, async page => {
  const words = await page.locator('.g-landings').innerText()
  for (const rare of ['Cancel', 'Close', 'Settle', 'Resolve']) assert.ok(!words.includes(rare), `${rare} is on the page`)
  await menu(page, 'ov-1736')
  await page.getByRole('menuitem', { name: 'Resolve Step · ov-1736' }).waitFor()
  await page.getByRole('menuitem', { name: 'Close Landing' }).click()
  const dialog = page.getByRole('dialog')
  assert.match(await dialog.innerText(), /The landing is over\. Its record stays\./)
  const send = dialog.getByRole('button', { name: 'Close Landing' })
  assert.ok(await send.isDisabled(), 'it needs the reason')
  assert.deepEqual(await repaired(page), [])
  await dialog.getByLabel('Why It Is Over').fill('Landed by hand')
  await page.evaluate(() => window.__frame.answerRepair({ ok: true, message: 'The landing was closed.', detail: null }))
  await send.click()
  await row(page, 'ov-1736').getByRole('status').getByText('The landing was closed.').waitFor()
  assert.deepEqual(await repaired(page), [{ landing: 'l-ov-1736', kind: 'close', reason: 'Landed by hand' }])
  // The way out sends nothing.
  await menu(page, 'ov-1744')
  await page.getByRole('menuitem', { name: 'Cancel Landing' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Don’t do it' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  assert.equal((await repaired(page)).length, 1)
  await menu(page, 'ov-1741')
  await page.getByRole('menuitem', { name: 'Nothing to repair' }).waitFor()
}))

await test('older days are read in pages as the list scrolls, with about a screen of rows in the DOM', () => withPage({ width: 1280 }, async page => {
  const held = () => page.evaluate(() => window.__frame.store.read().server.landingRow.byId.size)
  assert.ok(await held() <= 210, `${await held()} landings before any scroll`)
  for (let i = 0; i < 12 && await held() < 410; i++) {
    await page.locator('.g-landings .v-list').evaluate(n => { n.scrollTop = n.scrollHeight })
    await settled(page)
  }
  assert.equal(await held(), 410)
  for (let i = 0; i < 4; i++) {
    await page.locator('.g-landings .v-list').evaluate(n => { n.scrollTop = n.scrollHeight })
    await settled(page)
  }
  assert.ok(await page.locator('.g-landings .v-row').count() < 70)
  await page.locator('.g-landing-row[data-landing="ov-1301"]').waitFor()
  assert.equal(await page.evaluate(() => window.__loads), 1)
}))

await test('a step moving in the gate redraws the card alone, and nothing is read on a clock', () => withPage({ width: 1280 }, async page => {
  await page.evaluate(() => {
    window.__seen = new Set()
    new MutationObserver(records => {
      for (const r of records) {
        const at = (r.target.nodeType === 3 ? r.target.parentElement : r.target).closest('[data-landing]')
        window.__seen.add(at?.dataset.landing ?? 'the list')
      }
    }).observe(document.querySelector('.g-landings'), { subtree: true, childList: true, characterData: true, attributes: true })
    window.__frame.stepGate(3)
  })
  await page.waitForFunction(() => document.querySelector('.g-gate-steps [data-now]')?.textContent === 'Merge')
  await settled(page)
  assert.deepEqual(await page.evaluate(() => [...window.__seen]), ['ov-1744'])
  const before = await page.evaluate(() => window.__frame.runner.bytesIn)
  await page.waitForTimeout(3000)
  assert.equal(await page.evaluate(() => window.__frame.runner.bytesIn), before)
}))

await test('with none, it says so', () => withPage({ width: 1280, query: `${LANDINGS}&landings=none` }, async page => {
  assert.equal(await page.locator('.g-landings .ui-empty').innerText(), 'No landings\n\nNothing is landing, and nothing has landed yet.')
  // With no button the words sit in the middle of the card (ov-2345).
  const [above, below] = await page.locator('.g-landings .ui-empty').evaluate(card => {
    const box = card.getBoundingClientRect()
    return [card.firstElementChild.getBoundingClientRect().top - box.top, box.bottom - card.lastElementChild.getBoundingClientRect().bottom]
  })
  assert.equal(below, above)
}))

await test('a phone: 48 px rows without the id, its buttons a finger wide, no sideways scroll', () => withPage({ width: 390, height: 844 }, async page => {
  assert.equal((await row(page, 'ov-1748').boundingBox()).height, 48)
  assert.equal(await row(page, 'ov-1748').locator('.g-key').isVisible(), false)
  await line(page, 'ov-1705').click()
  await settled(page)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.g-landings .v-row')].every(n => n.scrollWidth <= n.clientWidth)))
  // ov-1978: review rounds are left out on a phone, so the title keeps the row's width.
  assert.equal(await page.locator('.g-landings .g-landing-rounds').evaluateAll(ns => ns.filter(n => n.checkVisibility()).length), 0)
  const width = async key => (await line(page, key).locator('.g-title').boundingBox()).width
  assert.equal(await width('ov-1731'), await width('ov-1737'))
  assert.ok(await width('ov-1741') > 150 && await width('ov-1736') > 60)
  assert.equal(await whole(page, 'ov-1736'), true, 'the Failed reason is drawn whole')
  for (const n of await page.locator('.g-commit-title').all()) assert.ok((await n.boundingBox()).width > 200)
}))

await test('review rounds: on a lone ticket\'s row and on each commit of several', () => withPage({ width: 1280 }, async page => {
  assert.equal(await line(page, 'ov-1736').locator('.g-landing-rounds').innerText(), '5 review rounds')
  assert.equal(await line(page, 'ov-1731').locator('.g-landing-rounds').innerText(), '1 review round')
  await line(page, 'ov-1705').click()
  await settled(page)
  assert.equal(await row(page, 'ov-1705').locator('.g-commit .g-landing-rounds').allInnerTexts().then(t => t.join('|')), '2 review rounds')
}))

// ov-1978's design review: beside the orchestrator a 1024 or 1280 list is 584 px; the rounds
// give way so the title keeps its room, and an opened row says them. 1024's 896 px list,
// with the orchestrator folded, has the room and keeps them.
const listWidth = page => page.locator('.g-landings .g-body').evaluate(n => n.clientWidth)
const shown = (page, key) => line(page, key).locator('.g-landing-rounds').evaluate(n => n.checkVisibility())
for (const width of [1280, 1024]) {
  await test(`at ${width} a narrow list leaves a closed row's rounds out, so the title keeps its room`, () => withPage({ width }, async page => {
    assert.ok(await listWidth(page) < 720)
    assert.deepEqual([await shown(page, 'ov-1736'), await shown(page, 'ov-1741'), await shown(page, 'ov-1731')], [false, false, false])
    const titleWidth = async key => (await line(page, key).locator('.g-title').boundingBox()).width
    assert.ok(await titleWidth('ov-1736') > 200, `ov-1736's title is ${await titleWidth('ov-1736')} px`)
    assert.equal(await line(page, 'ov-1741').locator('.g-title').evaluate(n => n.scrollWidth <= n.clientWidth), true)
    assert.equal(await whole(page, 'ov-1736'), true, 'the Failed reason is drawn whole')
    // ov-2018: a note's width depends on the font, so a long one stands in for a wide font: the note gives way, not the title.
    await line(page, 'ov-1736').locator('.g-landing-note').evaluate(n => { n.textContent = 'rust-tests timed out '.repeat(4) })
    assert.ok(await titleWidth('ov-1736') > 200, `beside a long note, ov-1736's title is ${await titleWidth('ov-1736')} px`)
    await line(page, 'ov-1736').click()
    await settled(page)
    assert.equal(await shown(page, 'ov-1736'), true)
  }))
}
// ov-2093's design review: a title of two lines is clear of the row, the head, the steps and the reason next to it.
for (const width of [1280, 1024, 390]) {
  await test(`at ${width} a title of two lines keeps clear of what is over and under it`, () => withPage({ width, height: 1000 }, async page => {
    await page.locator('.g-landing-line .g-title').evaluateAll(all => { for (const n of all) n.textContent = 'Tests: the many-accounts connect test passes under load on every host we have '.repeat(3) })
    await line(page, 'ov-1736').click()
    await settled(page)
    if (out) await page.screenshot({ path: `${out}/landings-long-${width}.png` })
    const gaps = await page.evaluate(() => {
      const words = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect() }
      const title = key => document.querySelector(`[data-landing="${key}"] .g-title`).getBoundingClientRect()
      const inRow = (key, part) => words(document.querySelector(`[data-landing="${key}"] ${part}`))
      const [gate, failed, one, two] = ['ov-1744', 'ov-1736', 'ov-1748', 'ov-1731'].map(title)
      return {
        lines: Math.round(failed.height / parseFloat(getComputedStyle(document.querySelector('.g-landing-line .g-title')).lineHeight)),
        rows: two.top - one.bottom,
        head: one.top - words([...document.querySelectorAll('.g-landings-head')].find(n => n.textContent.startsWith('Today'))).bottom,
        steps: inRow('ov-1744', '.g-gate-steps').top - gate.bottom,
        fill: failed.top - document.querySelector('[data-landing="ov-1736"]').getBoundingClientRect().top,
        reason: inRow('ov-1736', '.g-landing-said').top - failed.bottom,
      }
    })
    assert.equal(gaps.lines, 2)
    for (const [what, least] of [['rows', 8], ['head', 4], ['steps', 4], ['fill', 4], ['reason', 4]]) assert.ok(gaps[what] >= least - 0.5, `${what}: ${JSON.stringify(gaps)}`)
  }))
}
for (const width of [744, 820, 834, 951]) {
  await test(`at ${width}, beside the orchestrator, the rows are a phone's and the title has the room`, () => withPage({ width, height: 1133 }, async page => {
    assert.equal((await row(page, 'ov-1748').boundingBox()).height, 48)
    const title = (await line(page, 'ov-1736').locator('.g-title').boundingBox()).width
    // The reason gives way whatever its font's width, so the title has all of the line but the glyph (ov-2025).
    assert.equal(await line(page, 'ov-1736').locator('.g-landing-note').isVisible(), false, 'the reason waits until the row is opened')
    assert.ok(title > (width < 800 ? 100 : 200), `ov-1736's title is ${title} px`)
    if (out) await page.screenshot({ path: `${out}/landings-${width}-light.png` })
    await line(page, 'ov-1736').click()
    await settled(page)
    assert.equal(await row(page, 'ov-1736').locator('.g-landing-said').first().isVisible(), true, 'opened, it says why it failed')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }))
}
await test('at 1024 with the orchestrator folded the rounds have the room and stay', () => withPage({ width: 1024 }, async page => {
  await page.getByRole('button', { name: 'Fold the orchestrator' }).click()
  await settled(page)
  assert.ok(await listWidth(page) >= 720)
  assert.deepEqual([await shown(page, 'ov-1736'), await shown(page, 'ov-1741'), await shown(page, 'ov-1731')], [true, true, true])
  assert.ok((await line(page, 'ov-1736').locator('.g-title').boundingBox()).width > 200)
}))

for (const colorScheme of ['light', 'dark']) {
  for (const [width, height, tall, dock] of [[390, 844, 48, null], [744, 1133, 48, 340], [1024, 1366, 40, 360], [1280, 800, 40, 456]]) {
    await test(`${width} px, ${colorScheme}: ${tall} px rows with nothing cut off, ${dock ? `beside the orchestrator's ${dock}` : 'the page alone'}`, () => withPage({ width, height, colorScheme }, async page => {
      const now = await page.evaluate(() => {
        const box = node => { const r = node?.getBoundingClientRect(); return r?.width ? { left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height) } : null }
        const page = document.querySelector('.g-page')
        const landed = document.querySelector('.g-landing-row[data-landing="ov-1748"]')
        const inside = [...document.querySelectorAll('.g-landings :is(.g-landing-time, .ui-status, .g-landing-retry, .g-landing-menu, .g-gate-steps li)')].every(n => n.getBoundingClientRect().right <= page.getBoundingClientRect().right)
        return { page: box(page), pane: box(document.querySelector('.g-pane[data-mode="docked"]')), row: box(landed).height, id: !!box(landed.querySelector('.g-key')), inside,
          back: getComputedStyle(document.querySelector('.g-landings')).backgroundColor, sideways: document.documentElement.scrollWidth > innerWidth }
      })
      assert.equal(now.row, tall)
      assert.equal(now.id, tall !== 48, 'a page a phone wide leaves the id out')
      assert.ok(now.inside, 'a step, a button, a glyph or a time is cut off')
      assert.equal(now.sideways, false)
      assert.equal(now.back, colorScheme === 'dark' ? 'rgb(22, 24, 27)' : 'rgb(255, 255, 255)')
      if (dock) assert.deepEqual([now.pane.right - now.pane.left, now.pane.left >= now.page.right], [dock, true])
      else assert.equal(now.pane, null)
    }))
  }
}

for (const colorScheme of ['light', 'dark']) {
  await test(`no sideways scroll at 1280, ${colorScheme}`, () => withPage({ width: 1280, colorScheme }, async page => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }))
}

// Screenshots: Landings beside ov-1751's drawing of it, at each width and theme.
if (out) {
  const shots = []
  for (const colorScheme of ['light', 'dark']) {
    for (const [name, width, height] of [['1280', 1280, 800], ['beside-1024', 1024, 1366], ['beside-744', 744, 1133], ['phone', 390, 844]]) {
      const { context, page } = await open({ width, height, colorScheme })
      const ours = `${out}/landings-${name}-${colorScheme}.png`
      // As drawn: the landing of three commits is open.
      await line(page, 'ov-1705').click()
      await page.locator('.g-landings .v-list').evaluate(n => { n.scrollTop = 0 })
      await page.mouse.move(0, 0)
      // The drawing shows no focus; the frame puts it on the list at start.
      await page.evaluate(() => document.activeElement?.blur())
      await settled(page)
      await page.screenshot({ path: ours })
      if (name === '1280' && colorScheme === 'light') {
        await row(page, 'ov-1736').getByRole('button', { name: 'More actions' }).click()
        await page.getByRole('menuitem', { name: 'Close Landing' }).waitFor()
        await page.screenshot({ path: `${out}/landings-1280-menu-light.png` })
        await page.getByRole('menuitem', { name: 'Close Landing' }).click()
        await page.getByRole('dialog').waitFor()
        await page.waitForTimeout(300)
        await page.screenshot({ path: `${out}/landings-1280-close-light.png` })
      }
      await context.close()
      if (name === '1280' || name === 'phone') shots.push({ name, colorScheme, ours, width, height })
    }
  }
  if (existsSync(design)) {
    for (const shot of shots) {
      const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, colorScheme: shot.colorScheme })
      const page = await context.newPage()
      await page.goto(`file://${design}`)
      await page.evaluate(theme => document.documentElement.setAttribute('data-theme', theme), shot.colorScheme)
      const theirs = `${out}/ov-1751-${shot.name}-${shot.colorScheme}.png`
      await page.locator(shot.name === 'phone' ? '.win.ph' : '.win:not(.ph)').first().screenshot({ path: theirs })
      // Side by side: ov-1751's drawing on the left, the built page on the right.
      const pair = (file, label) => `<figure><figcaption>${label}</figcaption><img src="data:image/png;base64,${readFileSync(file).toString('base64')}"></figure>`
      await page.setViewportSize({ width: shot.name === 'phone' ? 900 : 2640, height: 1000 })
      await page.setContent(`<!doctype html><style>body{margin:0;padding:16px;display:flex;gap:24px;align-items:flex-start;background:${shot.colorScheme === 'dark' ? '#0E1012' : '#EDEFF2'};color:${shot.colorScheme === 'dark' ? '#E5E7EA' : '#15181C'};font:13px system-ui}figure{margin:0}figcaption{margin-bottom:8px}img{display:block;border-radius:12px}</style>${pair(theirs, 'ov-1751 (design)')}${pair(shot.ours, 'ov-1759 (built)')}`)
      await page.screenshot({ path: `${out}/compare-${shot.name}-${shot.colorScheme}.png`, fullPage: true })
      await context.close()
    }
  }
}

await browser.close()
finish(failures)
