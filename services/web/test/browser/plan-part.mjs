#!/usr/bin/env node
// The Plan (ov-1758) in Chromium, in the frame (frame-harness.tsx), over the
// real stylesheets and the icon sprite, under the strict style policy:
//
// - the four sections in order and nothing else: Running now with the agent
//   slots and each ticket's step, Next with why each waits, Initiatives, and
//   Decided for you;
// - a ticket opens its page, an initiative its Next line to change in place,
//   a ruling what would reverse it and Keep; a refusal is said at its line;
// - Reorder gives each ticket that is next and each initiative a button up
//   and one down, a finger tall on a phone or a tablet, and Alt with the
//   arrows moves the keyboard's row without them; a reader has no button;
// - the keyboard walks every line, opens it and reaches its buttons;
// - one changed row redraws alone, one that starts moves to Running now, and
//   nothing is read on a clock;
// - 400 tickets in Next keep about a screen of rows in the DOM;
// - a phone draws rows of 48 px or more; no sideways scroll at 1280 or 390,
//   light or dark; no console error or CSP violation.
//
//   node test/browser/walk-ticket.mjs page --part plan [--shots DIR]
//
// With a directory it also draws the page at 1280, 744 and phone width, light
// and dark, each beside ov-1751's drawing of it
// (.claude/agent/reports/ov-1751/plan.html).

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { build } from 'esbuild'
import { finish, openChromium, shots } from './journey.mjs'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const out = shots()
const design = resolve('../../.claude/agent/reports/ov-1751/plan.html')

const bundle = await build({
  entryPoints: ['test/browser/frame-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://plan.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }\n.g-composer { flex: none; padding: var(--sp-3); } .g-composer textarea { width: 100%; box-sizing: border-box; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/frame.js; style-src 'self'; img-src data:`
const browser = await openChromium()
const failures = []
const PLAN = '?view=plan&workspace=w'

async function open({ width, height = 800, colorScheme = 'light', query = PLAN, clock = false, platform = 'MacIntel', touch = false }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce', ...(touch ? { hasTouch: true, isMobile: true } : {}) })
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
  await page.waitForSelector('.g-plan .g-body[aria-busy="false"]', boot)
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

const row = (page, name) => page.locator(`.g-plan-row[data-row="${name}"]`)
const line = (page, name) => row(page, name).locator('.g-plan-line')
const list = page => page.locator('.g-plan .v-list')
const said = async at => (await at.innerText()).replace(/\s+/g, ' ').trim()
const heads = page => page.locator('.g-plan-head').evaluateAll(nodes => nodes.map(n => n.innerText.replace(/\s+/g, ' ').trim()))
const writes = page => page.evaluate(() => window.__frame.runner.writes)

await test('the four sections in order, each ticket with its step or why it waits', () => withPage({ width: 1280, height: 1000 }, async page => {
  assert.deepEqual(await heads(page), ['Running now 3 of 4 agent slots', 'Next, in order 5', 'Initiatives 2', 'Decided for you 2 Keep all'])
  assert.deepEqual(await page.locator('.g-plan-row').evaluateAll(nodes => nodes.map(n => n.dataset.row)), [
    'ov-1744', 'ov-1743', 'ov-1751', 'ov-1747', 'ov-1741', 'ov-1742', 'ov-1738', 'ov-1739', 'Calm UI', 'The gate under load', 'ov-1748', 'ov-1746'])
  assert.equal(await said(line(page, 'ov-1744')), 'ov-1744 Gate: one compile serves the binaries and the tests Lander · in the gate, CI · 14m in this step 22m')
  assert.equal(await said(row(page, 'ov-1742').locator('.g-plan-sub')), 'Starts when ov-1741 lands')
  assert.equal(await said(line(page, 'Calm UI')), 'Calm UI Next: ov-1742, the shell 4 of 9')
  // Stale words are a line under the ask, which is said whole (ov-2028).
  const gate = row(page, 'The gate under load')
  assert.equal(await said(gate.locator('.g-plan-sub')), 'Waiting on you: ov-1747’s test run')
  assert.equal(await said(gate.locator('.g-plan-stale')), 'Stale: the Next line names closed ov-1980 and ov-2011')
  const [ask, stale] = await Promise.all(['.g-plan-sub', '.g-plan-stale'].map(of => gate.locator(of).evaluate(n => ({ top: n.getBoundingClientRect().top, bottom: n.getBoundingClientRect().bottom, cut: n.scrollWidth > n.clientWidth }))))
  assert.deepEqual([stale.top >= ask.bottom, ask.cut, stale.cut], [true, false, false])
  assert.deepEqual(await page.locator('.g-plan-row .ui-status').evaluateAll(nodes => nodes.map(n => n.dataset.status)), ['run', 'run', 'run', 'ask', 'ask', 'todo', 'todo', 'todo'])
}))

const names = page => page.locator('.g-plan-row').evaluateAll(nodes => nodes.map(n => n.dataset.row))
const inNext = async page => (await names(page)).slice(3, 8)
const becomes = (page, key, at) => page.waitForFunction(([k, n]) => document.querySelectorAll('.g-plan-row')[n]?.dataset.row === k, [key, at])
const move = (page, name) => page.getByRole('button', { name, exact: true })

await test('a ticket opens its page, and Reorder moves tickets and initiatives by their buttons', () => withPage({ width: 1280, height: 1000 }, async page => {
  await line(page, 'ov-1743').click()
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), ['ticket ov-1743'])
  assert.equal(await page.locator('.g-plan-moves').count(), 0, 'no move buttons until asked for')
  await move(page, 'Reorder').click()
  // What runs and what was decided have no order to change.
  assert.equal(await page.locator('.g-plan-moves').count(), 7)
  // One step stays in its rank: those that ask, then the rest.
  assert.equal(await move(page, 'Move ov-1742 up').getAttribute('aria-disabled'), 'true')
  await move(page, 'Move ov-1742 down').click()
  await becomes(page, 'ov-1738', 5)
  assert.deepEqual(await inNext(page), ['ov-1747', 'ov-1741', 'ov-1738', 'ov-1742', 'ov-1739'])
  assert.deepEqual((await writes(page)).at(-1), { action: 'moveTicket', workspace: 'w', ticket: 't-ov-1742', anchor: 't-ov-1738', after: true })
  await move(page, 'Move Calm UI down').click()
  await becomes(page, 'Calm UI', 9)
  assert.deepEqual((await writes(page)).at(-1), { action: 'moveTheme', workspace: 'w', initiative: 'i-calm', to: 2 })
  await page.evaluate(() => window.__frame.refusePlan({ message: 'refused', code: 'scope-denied' }))
  await move(page, 'Move ov-1741 up').click()
  await row(page, 'ov-1741').getByRole('alert').getByText('The order: scope-denied').waitFor()
  await move(page, 'Done').click()
  assert.equal(await page.locator('.g-plan-moves').count(), 0)
}))

await test('the keyboard reorders: Alt and the arrows move the chosen line, and Tab reaches its buttons', () => withPage({ width: 1280, height: 1000 }, async page => {
  await list(page).focus()
  const active = () => page.locator('.g-plan-row[data-active]').getAttribute('data-row')
  for (let i = 0; i < 20 && !await page.locator('.g-plan-row[data-row="ov-1742"][data-active]').count(); i++) await page.keyboard.press('j')
  await page.keyboard.press('Alt+ArrowDown')
  await becomes(page, 'ov-1738', 5)
  await settled(page)
  assert.equal(await active(), 'ov-1742', 'the row keeps the keyboard')
  await page.keyboard.press('Alt+ArrowUp')
  await becomes(page, 'ov-1742', 5)
  assert.ok(await list(page).evaluate(n => n === document.activeElement))
  // The first of its rank stays where it is, and nothing is sent.
  const sent = (await writes(page)).length
  await page.keyboard.press('Alt+ArrowUp')
  await settled(page)
  assert.equal((await writes(page)).length, sent)
  await move(page, 'Reorder').focus()
  await page.keyboard.press('Enter')
  await list(page).focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  const focused = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'))
  for (let i = 0; i < 6 && await focused() !== 'Move ov-1742 down'; i++) await page.keyboard.press('Tab')
  assert.equal(await focused(), 'Move ov-1742 down')
  await page.keyboard.press('Enter')
  await becomes(page, 'ov-1738', 5)
  await settled(page)
  assert.equal(await focused(), 'Move ov-1742 down', 'the button keeps the focus as its row moves')
}))

await test('moves pressed before the last one’s read arrives are made in turn, from where it left the row', () => withPage({ width: 1280, height: 1000 }, async page => {
  await page.evaluate(() => window.__frame.lagPlan(150))
  await list(page).focus()
  for (let i = 0; i < 20 && !await page.locator('.g-plan-row[data-row="ov-1738"][data-active]').count(); i++) await page.keyboard.press('j')
  const press = async (...keys) => {
    const sent = (await writes(page)).length
    for (const key of keys) {
      await page.keyboard.press(key)
      await page.waitForTimeout(40)
    }
    await page.waitForFunction(n => window.__frame.runner.writes.length === n, sent + keys.length)
    await page.waitForTimeout(400)
    return (await writes(page)).slice(sent).map(write => [write.anchor, write.after])
  }
  const start = ['ov-1747', 'ov-1741', 'ov-1742', 'ov-1738', 'ov-1739']
  // Down, then Up to undo it: it is back where it started.
  assert.deepEqual(await press('Alt+ArrowDown', 'Alt+ArrowUp'), [['t-ov-1739', true], ['t-ov-1739', false]])
  assert.deepEqual(await inNext(page), start)
  // Down twice is two places.
  await page.keyboard.press('k')
  assert.deepEqual(await press('Alt+ArrowDown', 'Alt+ArrowDown'), [['t-ov-1738', true], ['t-ov-1739', true]])
  assert.deepEqual(await inNext(page), ['ov-1747', 'ov-1741', 'ov-1738', 'ov-1739', 'ov-1742'])
  // The same by the buttons, and the button keeps the focus through both.
  await move(page, 'Reorder').click()
  const up = move(page, 'Move ov-1742 up')
  await up.focus()
  await press('Enter', 'Enter')
  assert.deepEqual(await inNext(page), start)
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Move ov-1742 up')
  // A refused move drops the ones pressed behind it.
  await page.evaluate(() => window.__frame.refusePlan({ message: 'refused', code: 'scope-denied' }))
  const sent = (await writes(page)).length
  const down = move(page, 'Move ov-1742 down')
  await down.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await row(page, 'ov-1742').getByRole('alert').waitFor()
  await page.waitForTimeout(400)
  assert.equal((await writes(page)).length, sent + 1)
}))

await test('an initiative’s Next is changed in place; a refusal is said there with what was typed', () => withPage({ width: 1280, height: 1000 }, async page => {
  await line(page, 'Calm UI').click()
  const field = row(page, 'Calm UI').getByLabel('Next', { exact: true })
  assert.equal(await field.inputValue(), 'ov-1742, the shell')
  // The list's keys are letters here.
  await field.fill('')
  await page.keyboard.type('jk: the Plan')
  assert.equal(await field.inputValue(), 'jk: the Plan')
  await page.evaluate(() => window.__frame.refusePlan({ message: 'refused', code: 'not-yours' }))
  await page.keyboard.press('Enter')
  await row(page, 'Calm UI').getByRole('alert').getByText('The Next line: not-yours').waitFor()
  assert.equal(await field.inputValue(), 'jk: the Plan')
  await page.evaluate(() => window.__frame.refusePlan(null))
  await field.press('Enter')
  await field.waitFor({ state: 'detached' })
  assert.equal(await said(row(page, 'Calm UI').locator('.g-plan-sub')), 'Next: jk: the Plan')
  assert.equal(await row(page, 'Calm UI').getByRole('alert').count(), 0)
  assert.deepEqual((await writes(page)).at(-1), { action: 'next', workspace: 'w', initiative: 'i-calm', text: 'jk: the Plan' })
  // Escape leaves it as it was, and the list has the keys again.
  await line(page, 'Calm UI').click()
  await field.fill('never mind')
  await field.press('Escape')
  await field.waitFor({ state: 'detached' })
  assert.equal((await writes(page)).length, 2)
  assert.ok(await list(page).evaluate(n => n === document.activeElement))
}))

await test('a ruling opens to what would reverse it; Keep takes it off, and a refusal brings it back', () => withPage({ width: 1280, height: 1000 }, async page => {
  await line(page, 'ov-1748').click()
  const keep = row(page, 'ov-1748').getByRole('button', { name: 'Keep', exact: true })
  assert.match(await row(page, 'ov-1748').innerText(), /To reverse it: Revert ov-1745 by hand\./)
  await page.evaluate(() => window.__frame.refusePlan({ message: 'refused', code: 'scope-denied' }))
  await keep.click()
  await row(page, 'ov-1748').getByRole('alert').getByText('The decision: scope-denied').waitFor()
  await page.getByRole('button', { name: 'Keep all' }).click()
  await page.getByRole('alert').getByText('The decisions: scope-denied').waitFor()
  assert.equal(await page.locator('.g-plan-row').count(), 12)
  await page.evaluate(() => window.__frame.refusePlan(null))
  await row(page, 'ov-1748').getByRole('button', { name: 'Keep', exact: true }).click()
  await row(page, 'ov-1748').waitFor({ state: 'detached' })
  assert.equal(await row(page, 'ov-1746').count(), 1)
  await page.getByRole('button', { name: 'Keep all' }).click()
  await row(page, 'ov-1746').waitFor({ state: 'detached' })
  assert.deepEqual((await writes(page)).slice(-2), [{ action: 'keep', workspace: 'w', ruling: 'p-ov-1748' }, { action: 'keepAll', workspace: 'w' }])
}))

await test('the keyboard: J and K through the lines, Enter opens, Tab reaches a line’s button', () => withPage({ width: 1280, height: 1000 }, async page => {
  const active = () => page.locator('.g-plan-row[data-active]').getAttribute('data-row')
  const until = async name => {
    for (let i = 0; i < 20 && !await page.locator(`.g-plan-row[data-row="${name}"][data-active]`).count(); i++) await page.keyboard.press('j')
    await settled(page)
    assert.equal(await active(), name)
  }
  await list(page).focus()
  await until('ov-1743')
  await page.keyboard.press('k')
  await settled(page)
  assert.equal(await active(), 'ov-1744')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), ['ticket ov-1744'])
  await until('ov-1746')
  await page.keyboard.press('Enter')
  await row(page, 'ov-1746').locator('.g-plan-open').waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep')
  await page.keyboard.press('Enter')
  await row(page, 'ov-1746').waitFor({ state: 'detached' })
  assert.ok(await list(page).evaluate(n => n === document.activeElement), 'the list has the keys when the row goes')
}))

await test('one changed row redraws alone, one that starts moves, and nothing is read on a clock', () => withPage({ width: 1280, height: 1000 }, async page => {
  await page.evaluate(() => {
    window.__seen = new Set()
    new MutationObserver(records => {
      for (const r of records) {
        const at = (r.target.nodeType === 3 ? r.target.parentElement : r.target).closest('[data-row]')
        window.__seen.add(at?.dataset.row ?? 'the list')
      }
    }).observe(document.querySelector('.g-plan'), { subtree: true, childList: true, characterData: true, attributes: true })
    window.__frame.changePlan('p-ov-1743', { sub: 'Builder · step 4 of 8, review', progress: 0.5 })
  })
  await row(page, 'ov-1743').getByText('step 4 of 8').waitFor()
  await settled(page)
  assert.deepEqual(await page.evaluate(() => [...window.__seen]), ['ov-1743'])
  await page.evaluate(() => window.__frame.startNext())
  await page.waitForFunction(() => document.querySelectorAll('.g-plan-row')[3]?.textContent.includes('step 1 of 8'))
  assert.equal(await row(page, 'ov-1747').count(), 1, 'the ticket is drawn once')
  const before = await page.evaluate(() => window.__frame.runner.bytesIn)
  await page.waitForTimeout(3000)
  assert.equal(await page.evaluate(() => window.__frame.runner.bytesIn), before)
}))

await test('a long line: Show more brings the rest, with about a screen of rows in the DOM', () => withPage({ width: 1280, query: `${PLAN}&plan=long` }, async page => {
  const held = () => page.evaluate(() => window.__frame.store.read().server.planRow.byId.size)
  const more = page.getByRole('button', { name: 'Show more' })
  const sizes = [await held()]
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 400 && !await more.count(); j++) {
      await list(page).evaluate(n => { n.scrollTop += 500 })
      await settled(page)
    }
    const was = await held()
    await more.click()
    await page.waitForFunction(n => window.__frame.store.read().server.planRow.byId.size > n, was)
    sizes.push(await held())
  }
  assert.deepEqual(sizes, [57, 257, 407])
  await settled(page)
  assert.equal(await more.count(), 0)
  assert.ok(await page.locator('.g-plan .v-row').count() < 70)
  assert.equal(await page.evaluate(() => window.__loads), 1)
}))

await test('an empty board says so and offers no Reorder; an old runner says what to do', async () => {
  await withPage({ width: 1280, query: `${PLAN}&plan=none` }, async page => {
    assert.deepEqual(await page.locator('.g-plan-empty').allInnerTexts(), ['Nothing is running.', 'Nothing is queued. Move a ticket to To Do to put it in line.'])
    assert.equal(await page.getByRole('button', { name: 'Reorder', exact: true }).count(), 0)
  })
  await withPage({ width: 1280, query: `${PLAN}&plan=old` }, async page => {
    assert.equal(await page.locator('.g-plan .ui-empty').innerText(), 'Update needed\n\nThis runner is too old to show the plan here. Update Far Cooler on it.')
  })
})

await test('a phone: rows of 48 px or more without the id, buttons a finger tall, no sideways scroll', () => withPage({ width: 390, height: 844, touch: true }, async page => {
  const heights = await page.locator('.g-plan-line').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height))
  assert.ok(heights.length > 5 && heights.every(h => h >= 48), JSON.stringify(heights))
  assert.equal(await row(page, 'ov-1743').locator('.g-key').isVisible(), false)
  await move(page, 'Reorder').tap()
  for (const name of ['Move ov-1741 up', 'Move ov-1741 down']) {
    const box = await move(page, name).boundingBox()
    assert.ok(box.height >= 44 && box.width >= 44, `${name} is ${box.width} by ${box.height}`)
  }
  const edges = await page.evaluate(() => ['.g-plan-moves .ui-icon-button:last-child svg', '.g-plan-time'].map(of => Math.round(Math.max(...[...document.querySelectorAll(of)].map(n => n.getBoundingClientRect().right)))))
  assert.ok(Math.abs(edges[0] - edges[1]) <= 2, `arrows end at ${edges[0]}, times at ${edges[1]}`)
  assert.deepEqual(await move(page, 'Move ov-1747 up').evaluate(n => [getComputedStyle(n).opacity, getComputedStyle(n.firstElementChild).opacity]), ['1', '0.45'])
  await move(page, 'Move ov-1741 up').tap()
  await becomes(page, 'ov-1741', 3)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll while reordering')
  await move(page, 'Done').tap()
  await line(page, 'Calm UI').click()
  assert.ok((await row(page, 'Calm UI').getByRole('button', { name: 'Save' }).boundingBox()).height >= 44)
  const keepAll = page.getByRole('button', { name: 'Keep all' })
  await keepAll.scrollIntoViewIfNeeded()
  assert.ok((await keepAll.boundingBox()).height >= 44, `Keep all is ${(await keepAll.boundingBox()).height} px tall`)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.g-plan .v-row')].every(n => n.scrollWidth <= n.clientWidth)))
}))

// Beside the docked orchestrator a small tablet's page is a phone's width, but it is not a phone (ov-2025).
for (const [width, height] of [[744, 1133], [834, 1194]]) {
  await test(`a tablet at ${width}, the orchestrator docked: a phone’s rows, and Reorder a finger tall`, () => withPage({ width, height, touch: true }, async page => {
    assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'docked')
    assert.equal(await row(page, 'ov-1743').locator('.g-key').isVisible(), false)
    const reorder = page.getByRole('button', { name: 'Reorder', exact: true })
    const [button, head] = await Promise.all([reorder.boundingBox(), page.locator('.g-plan > .g-head').boundingBox()])
    assert.ok(button.height >= 44, `Reorder is ${button.height} px tall`)
    assert.ok(button.y >= head.y && button.y + button.height <= head.y + head.height && button.x + button.width <= head.x + head.width, JSON.stringify({ button, head }))
    await reorder.tap()
    const up = await move(page, 'Move ov-1741 up').boundingBox()
    assert.ok(up.height >= 44 && up.width >= 44, JSON.stringify(up))
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }))
}

await test('a row opened at the list’s edge is brought in view, with its buttons', () => withPage({ width: 1280 }, async page => {
  await list(page).focus()
  for (let i = 0; i < 30 && !await page.locator('.g-plan-row[data-row="ov-1746"][data-active]').count(); i++) await page.keyboard.press('j')
  await page.keyboard.press('Enter')
  await settled(page)
  const keep = await row(page, 'ov-1746').getByRole('button', { name: 'Keep', exact: true }).boundingBox()
  const box = await list(page).boundingBox()
  assert.ok(keep.y >= box.y && keep.y + keep.height <= box.y + box.height, `Keep is at ${keep.y}, the list ends at ${box.y + box.height}`)
}))

for (const colorScheme of ['light', 'dark']) {
  for (const width of [390, 744, 1024, 1280]) {
    await test(`no sideways scroll at ${width}, ${colorScheme}, reordering`, () => withPage({ width, colorScheme }, async page => {
      await move(page, 'Reorder').click()
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      assert.ok(await page.evaluate(() => [...document.querySelectorAll('.g-plan .v-row')].every(n => n.scrollWidth <= n.clientWidth)))
    }))
  }
}

// Screenshots: the Plan beside ov-1751's drawing of it, at each width and theme.
if (out) {
  const shots = []
  for (const colorScheme of ['light', 'dark']) {
    for (const [name, width, height] of [['1280', 1280, 800], ['744', 744, 1133], ['phone', 390, 844]]) {
      const { context, page } = await open({ width, height, colorScheme, touch: name === '744' })
      const ours = `${out}/plan-${name}-${colorScheme}.png`
      await page.mouse.move(0, 0)
      // The drawing shows no focus; the frame puts it on the list at start.
      await page.evaluate(() => document.activeElement?.blur())
      await settled(page)
      await page.screenshot({ path: ours })
      if (name === '1280' && colorScheme === 'light') {
        await line(page, 'ov-1748').click()
        await settled(page)
        await page.screenshot({ path: `${out}/plan-1280-ruling-light.png` })
        await line(page, 'Calm UI').click()
        await settled(page)
        await page.screenshot({ path: `${out}/plan-1280-next-light.png` })
      }
      await context.close()
      shots.push({ name, colorScheme, ours, width, height })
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
      await page.setContent(`<!doctype html><style>body{margin:0;padding:16px;display:flex;gap:24px;align-items:flex-start;background:${shot.colorScheme === 'dark' ? '#0E1012' : '#EDEFF2'};color:${shot.colorScheme === 'dark' ? '#E5E7EA' : '#15181C'};font:13px system-ui}figure{margin:0}figcaption{margin-bottom:8px}img{display:block;border-radius:12px}</style>${pair(theirs, 'ov-1751 (design)')}${pair(shot.ours, 'ov-1758 (built)')}`)
      await page.screenshot({ path: `${out}/compare-${shot.name}-${shot.colorScheme}.png`, fullPage: true })
      await context.close()
    }
  }
}

await browser.close()
finish(failures)
