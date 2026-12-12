#!/usr/bin/env node
// Needs you in Glacier (ov-1755), in Chromium under the app's strict style
// policy, over the real stylesheets and frame-harness.tsx's in-memory runner
// with ov-1751's content:
//
// - 36 px rows (48 on a phone, without the id), one item open inline with its
//   answers, and one accent button in the page;
// - J / K move the open item; 1–9 press its answers; R writes a reply that
//   Enter sends; Enter on the list opens the ticket; an Open answer opens
//   the agent's terminal and sends nothing;
// - an answer drops the item and opens the next at once, clears the asking
//   agent's glyph in the sidebar, and reads nothing: no topic is opened again
//   and no byte arrives;
// - a refused answer puts the item back and says so;
// - a draft's Approve is the primary and sends its approve answer;
// - at 1280 and 390 px, light and dark: no sideways scroll, no console
//   error, no CSP violation.
//
//   node test/browser/needs-check.mjs [screenshot dir]
//
// With a directory it also draws ov-1751's Needs you page (its report's
// needs.html) at the same sizes, and each pair side by side: ours on the
// left, ov-1751's on the right.
//
// Chromium comes from playwright-core (CHROME_PATH overrides it).

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const out = process.argv[2] ? resolve(process.argv[2]) : null
if (out) mkdirSync(out, { recursive: true })

const bundle = await build({
  entryPoints: ['test/browser/frame-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://needs.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }\n.g-composer { flex: none; padding: var(--sp-3); } .g-composer textarea { width: 100%; box-sizing: border-box; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/frame.js; style-src 'self'; img-src data:`
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const failures = []

const PHONE = { width: 390, height: 844 }

async function open({ width, height = 800, colorScheme = 'light' }) {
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
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e => console.error(`CSP ${e.effectiveDirective}`))
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' })
  })
  await page.goto(`${origin}/?workspace=w&view=needs`)
  await page.waitForFunction(() => window.__frame?.ready)
  await page.waitForSelector('.g-need[data-open]')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  return { context, page, problems }
}

async function test(name, run, options = { width: 1280 }) {
  const { context, page, problems } = await open(options)
  try {
    await run(page)
    assert.deepEqual(problems, [], 'console errors')
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`)
  } finally {
    await context.close()
  }
}

const openId = page => page.locator('.g-need[data-open]').getAttribute('data-need')
const writes = page => page.evaluate(() => window.__frame.runner.writes)
const wire = page => page.evaluate(() => ({ opens: window.__frame.runner.opens, bytes: window.__frame.runner.bytesIn }))
const glyph = (page, terminal) => page.locator(`.g-agent[data-terminal="${terminal}"] [data-status]`).first().getAttribute('data-status')
const focusList = page => page.locator('.g-needs [role="listbox"]').focus()

await test('36 px rows, one open item with its answers, and one accent button', async page => {
  const heights = await page.$$eval('.g-need:not([data-open]) .g-need-line', rows => rows.map(r => r.getBoundingClientRect().height))
  assert(heights.length >= 3, `${heights.length} closed rows`)
  assert(heights.every(h => h === 36), `closed rows are ${heights.join(', ')} px`)
  assert.equal(await page.locator('.g-need[data-open]').count(), 1)
  assert.equal(await openId(page), 'decision:ov-1747', 'the first item is open')
  assert.equal(await page.locator('.g-page .ui-button[data-variant="primary"]').count(), 1)
  assert.equal(await page.locator('.g-need[data-open] .ui-button[data-variant="primary"]').innerText(), 'Run 50 times')
  assert.equal(await page.locator('.g-need-head').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' '))).then(t => t.join('|')), 'Runner 1',
    'only the runner\'s own items have a head while the list doesn\'t split')
  assert.equal(await page.locator('.g-need[data-need="review:ov-1741"] .g-need-meta').innerText(), '+1,140 −612')
})

await test('J and K move the open item; Enter opens its ticket; an Open answer opens the terminal and sends nothing', async page => {
  await focusList(page)
  await page.keyboard.press('j')
  assert.equal(await openId(page), 'ask:1742')
  await page.keyboard.press('j')
  assert.equal(await openId(page), 'review:ov-1741')
  await page.keyboard.press('k')
  assert.equal(await openId(page), 'ask:1742')
  await page.keyboard.press('Enter')
  await page.keyboard.press('3')
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), ['ticket t1742', 'terminal t-a1742'], 'the ticket opens by its id')
  assert.deepEqual(await writes(page), [])
  assert.equal(await openId(page), 'ask:1742', 'Open leaves the item where it is')
})

await test('1–9 answer: the item goes, the next opens, its agent\'s glyph clears, and nothing is read', async page => {
  await focusList(page)
  const before = await wire(page)
  assert.equal(await glyph(page, 't-a1747'), 'ask')
  await page.keyboard.press('1')
  await page.waitForFunction(() => !document.querySelector('.g-need[data-need="decision:ov-1747"]'))
  assert.equal(await openId(page), 'ask:1742', 'the next item opens')
  assert.equal(await glyph(page, 't-a1747'), 'run', 'the asking agent still shows its ask')
  assert.deepEqual(await writes(page), [{ action: 'answer', need: 'decision:ov-1747', runner: '', press: { how: 'decide', task: 't1747', body: 'Run 50 times' } }])
  await page.keyboard.press('1')
  await page.waitForFunction(() => !document.querySelector('.g-need[data-need="ask:1742"]'))
  assert.equal(await glyph(page, 't-a1742'), 'run')
  assert.deepEqual((await writes(page))[1].press, { how: 'ask', terminal: 't-a1742', ask: 'ask-1742', option: 'allow' })
  assert.deepEqual(await wire(page), before, 'an answer read the list again')
  assert.equal(await page.locator('.g-sidebar .ui-sidebar-count').first().innerText(), '3')
})

await test('a held key answers once: the item it opens waits to be read', async page => {
  await focusList(page)
  // A key down again without coming up is what a held key sends (`event.repeat`).
  for (let i = 0; i < 5; i++) await page.keyboard.down('1')
  await page.keyboard.up('1')
  assert.deepEqual((await writes(page)).map(w => w.need), ['decision:ov-1747'])
  assert.equal(await openId(page), 'ask:1742', 'the held key answered the next item too')
  // Enter held: one ticket.
  for (let i = 0; i < 3; i++) await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), ['ticket t1742'])
  // Enter held on an answer's button presses it, and opens nothing.
  await page.getByRole('button', { name: 'Allow', exact: true }).first().focus()
  for (let i = 0; i < 3; i++) await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  assert.deepEqual((await writes(page)).map(w => w.need), ['decision:ov-1747', 'ask:1742'])
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), ['ticket t1742'])
})

await test('R held opens the reply empty', async page => {
  await focusList(page)
  for (let i = 0; i < 5; i++) await page.keyboard.down('r')
  await page.keyboard.up('r')
  const field = page.getByRole('textbox', { name: 'Your reply' })
  assert.equal(await field.inputValue(), '', 'the held key typed into the reply')
  await page.keyboard.type('rr')
  assert.equal(await field.inputValue(), 'rr')
})

await test('an Open is offered, and numbered, only where this page can open the terminal', async page => {
  const answers = [
    { id: 'open', title: 'Open', press: { how: 'open', terminal: 't-x' } },
    { id: 'wait', title: 'Wait', press: { how: 'decide', task: 't9', body: 'wait' } },
  ]
  await page.evaluate(answers => {
    window.__frame.addNeed('here', -2, { answers })
    window.__frame.addNeed('r2|there', -1, { answers, runner: 'r2', group: 'elsewhere', groupTitle: 'On other runners' })
  }, answers)
  const offered = async id => {
    await page.locator(`.g-need[data-need="${id}"] .g-need-line`).click()
    return page.locator('.g-need[data-open] .g-need-answers .ui-button').allInnerTexts()
  }
  assert.deepEqual(await offered('here'), ['Open', 'Wait'])
  assert.deepEqual(await offered('r2|there'), ['Wait'])
  await focusList(page)
  await page.keyboard.press('1')
  await page.waitForFunction(() => !document.querySelector('.g-need[data-need="r2|there"]'))
  assert.deepEqual(await writes(page), [{ action: 'answer', need: 'r2|there', runner: 'r2', press: { how: 'decide', task: 't9', body: 'wait' } }])
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), [])
})

await test('ages move on while the screen stays open, on one right edge', async page => {
  const age = id => page.locator(`.g-need[data-need="${id}"] .g-age`).innerText()
  assert.deepEqual([await age('decision:ov-1747'), await age('review:ov-1741')], ['6m', '52m'])
  await page.evaluate(() => window.__frame.pass(8 * 60_000))
  await page.waitForFunction(() => document.querySelector('.g-need[data-need="decision:ov-1747"] .g-age').textContent === '14m')
  assert.equal(await age('review:ov-1741'), '1h')
  const edges = await page.$$eval('.g-need-line .g-age', ages => ages.map(a => a.getBoundingClientRect().right))
  assert.equal(new Set(edges).size, 1, `the ages end at ${edges.join(', ')}`)
})

await test('a draft waiting for approval: Approve is the primary and sends its approve answer', async page => {
  await focusList(page)
  for (let i = 0; i < 3; i++) await page.keyboard.press('j')
  assert.equal(await openId(page), 'decision:ov-1760')
  const buttons = page.locator('.g-need[data-open] .ui-button')
  assert.deepEqual(await buttons.allInnerTexts(), ['Approve', 'Decline'])
  assert.equal(await buttons.first().getAttribute('data-variant'), 'primary')
  await page.keyboard.press('1')
  await page.waitForFunction(() => !document.querySelector('.g-need[data-need="decision:ov-1760"]'))
  assert.deepEqual((await writes(page))[0].press, { how: 'decide', task: 't1760', body: 'approve 4f2a9c' })
})

await test('R writes a reply that Enter sends; Esc leaves it unsent', async page => {
  await focusList(page)
  await page.keyboard.press('r')
  const field = page.getByRole('textbox', { name: 'Your reply' })
  await field.waitFor()
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA')
  await page.keyboard.type('Run it 20 times')
  await page.keyboard.press('Escape')
  await field.waitFor({ state: 'detached' })
  assert.deepEqual(await writes(page), [])
  await page.keyboard.press('r')
  await field.fill('Run it 20 times, then land')
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => !document.querySelector('.g-need[data-need="decision:ov-1747"]'))
  assert.deepEqual(await writes(page), [{ action: 'answer', need: 'decision:ov-1747', runner: '', press: { how: 'decide', task: 't1747', body: 'Run it 20 times, then land' } }])
  // R on an ask, which takes no free reply, does nothing.
  await page.keyboard.press('r')
  assert.equal(await field.count(), 0)
})

await test('a refused answer puts the item back, open, and says so', async page => {
  await page.evaluate(() => { window.__frame.runner.onWrite = async () => { throw new Error('ask_gone') } })
  await focusList(page)
  await page.keyboard.press('2')
  await page.locator('.g-needs-note').waitFor()
  assert.equal(await openId(page), 'decision:ov-1747')
  assert.equal(await page.locator('.g-need').count(), 5)
})

await test('a phone: 48 px rows without the id, 40 px answers', async page => {
  const heights = await page.$$eval('.g-need:not([data-open]) .g-need-line', rows => rows.map(r => r.getBoundingClientRect().height))
  assert(heights.every(h => h === 48), `rows are ${heights.join(', ')} px`)
  assert.equal(await page.locator('.g-need .g-key').first().isVisible(), false)
  const buttons = await page.$$eval('.g-need[data-open] .ui-button', b => b.map(x => x.getBoundingClientRect().height))
  assert(buttons.every(h => h === 40), `answers are ${buttons.join(', ')} px`)
}, PHONE)

// Each width and theme: nothing scrolls sideways, and a screenshot beside ov-1751's.
const ov1751 = pathToFileURL(resolve('../../.claude/agent/reports/ov-1751/needs.html')).href
for (const [name, size, frame] of [['1280', { width: 1280, height: 800 }, 0], ['phone', PHONE, 1]]) {
  for (const colorScheme of ['light', 'dark']) {
    await test(`${name} ${colorScheme}: no sideways scroll`, async page => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the page scrolls sideways')
      if (!out) return
      const ours = join(out, `needs-${name}-${colorScheme}.png`)
      await page.screenshot({ path: ours })
      const context = await browser.newContext({ viewport: size, colorScheme })
      const theirs = await context.newPage()
      await theirs.goto(`${ov1751}?frame=${frame}`)
      const mock = join(out, `ov-1751-${name}-${colorScheme}.png`)
      await theirs.screenshot({ path: mock })
      const pair = await context.newPage()
      await pair.setViewportSize({ width: size.width * 2 + 24, height: size.height })
      const img = path => `data:image/png;base64,${readFileSync(path).toString('base64')}`
      await pair.setContent(`<body style="margin:0;display:flex;gap:24px;background:#888"><img src="${img(ours)}"><img src="${img(mock)}"></body>`)
      await pair.screenshot({ path: join(out, `pair-${name}-${colorScheme}.png`) })
      await context.close()
    }, { ...size, colorScheme })
  }
}

await browser.close()
if (failures.length) {
  console.log(`\n${failures.length} failed`)
  process.exit(1)
}
console.log('\nall passed')
