#!/usr/bin/env node
// The orchestrator pane (ov-1743) in Glacier's frame, in Chromium, under the
// app's strict style policy, over the real stylesheets (styles.mjs):
//
// - ov-1751's five states: talking; an agent working (one live line, updated
//   in place, the faint last line, Send become Stop); a question card with
//   its answer buttons and the window's one primary; a landing line that
//   opens Landings; first run with three asks;
// - a question open on Needs you is one line in the thread, and answering it
//   in either place clears both;
// - a turn nobody typed (the orchestrator woken by a task or a schedule)
//   turns Send into Stop too, and a Stop that fails says why;
// - a thread draws only its own workspace's questions, and another's takes
//   neither the primary nor a new workspace's first run;
// - a refused answer says why on its card; the filled answer is the one the
//   core marks primary, and none where it marks none;
// - the composer sends the words as typed, with what was pasted said so, and
//   keeps them when the runner refuses; Stop stops the turn;
// - a 10,000-row thread opens with its newest 100 rows, keeps fewer than 120
//   in the DOM, pages history in 200 at a time from the newest, and folding
//   and reopening the pane reads nothing again;
// - after a workspace switch the thread, its agent lines, landings, Stop and
//   the message are the new workspace's, at once, while the one left is still
//   held; the words typed stay with their workspace through folding the pane,
//   closing its sheet and switching; and an Agents list not read yet is not
//   first run;
// - a reply's Markdown is drawn (a heading, a table, code, a list, links that
//   open in a tab of their own and only to the web), with its HTML shown as
//   written and no address it names loaded; a call opens to its input, its
//   diff and its answer, by a press and by Enter, and stays open; a picture
//   the agent sent is drawn and opens over the page, and a file downloads
//   (ov-1895);
// - files chosen, pasted and dropped wait in the composer and go with the
//   message; one past the runner's limits, and a message it refuses, say why
//   and lose nothing (ov-1895);
// - a half-written message survives a reload, its paste still one, and a sent
//   one doesn't come back (ov-1895);
// - no console error and no CSP violation.
//
//   node test/browser/walk-chat.mjs page --part pane [--shots DIR] [--measure FILE]
//
// With --measure it only times typing in the composer, beside a 10,000-row thread and what it remembers, five times, and
// writes the results to FILE, for comparing two builds.

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

import { build } from 'esbuild'
import { finish, flag, openChromium, shots } from './journey.mjs'
import { typing } from './measure.mjs'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const out = shots()

const bundle = await build({
  entryPoints: ['test/browser/pane-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://pane.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/pane.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/pane.js; style-src 'self'; img-src data: blob:`
const browser = await openChromium()
const failures = []
/// What the core says of a box that keeps messages out.
const BOX_HELD = /const BOX_HELD: &str = "(.*)";/.exec(readFileSync('../../crates/client/src/glacier_shell.rs', 'utf8'))[1]

async function open({ width = 1280, height = 800, colorScheme = 'light', query = '' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce' })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  await context.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/pane.js') return route.fulfill({ contentType: 'text/javascript', body: script })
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
  await page.goto(`${origin}/${query}`)
  await page.waitForFunction(() => window.__pane?.ready)
  await page.waitForSelector('.g-orch')
  await settled(page)
  return { context, page, problems }
}

async function test(name, run) {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.message).split('\n').slice(0, 6).join('\n     ')}`)
  }
}

const settled = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0)))))
const withPage = async (options, run) => {
  const { context, page, problems } = await open(options)
  try {
    await run(page)
    assert.deepEqual(problems, [], 'no console error or CSP violation')
  } finally {
    await context.close()
  }
}
const pane = '[data-region="pane"]'
/// What was written, each message without its key, which is new every time (ov-2239).
const writes = async page => (await page.evaluate(() => window.__pane.writes())).map(({ key, ...write }) => {
  assert.equal(typeof key, write.action === 'say' ? 'string' : 'undefined')
  return write
})
const route = page => page.evaluate(() => Object.fromEntries(new URL(location.href).searchParams))
const text = (page, selector) => page.locator(selector).first().innerText()

if (flag('--measure')) {
  const runs = []
  for (let i = 0; i < 5; i++) {
    await withPage({ query: '?rows=10000&keep' }, async page => {
      runs.push(await typing(page, page.locator(`${pane} [data-composer]`), 'the quick brown fox jumps over the lazy dog 0123456789'.repeat(2)))
    })
  }
  writeFileSync(flag('--measure'), JSON.stringify(runs, null, 1) + '\n')
  console.log(`typing in the pane, key to frame (ms): ${runs.map(r => `${r.median} median ${r.p95} p95`).join('; ')}`)
  await browser.close()
  process.exit(0)
}

await test('talking: the person\'s words and the answer, the composer waiting with Send', () => withPage({ query: '?state=talking' }, async page => {
  assert.equal(await page.locator(`${pane} .g-thread-row[data-kind="turn"]`).count(), 2)
  assert.equal(await page.locator(`${pane} .g-thread-row[data-kind="prose"]`).count(), 2)
  assert.equal(await page.locator(`${pane} .g-question`).count(), 0)
  assert.equal(await page.locator(`${pane} .g-send`).getAttribute('aria-label'), 'Send')
  assert.equal(await page.locator(`${pane} .g-send`).isDisabled(), true, 'nothing to send yet')
  // The thread opens at its newest row.
  const list = await page.locator(`${pane} .v-list`).evaluate(n => n.scrollHeight - n.clientHeight - n.scrollTop)
  assert.ok(list < 4, `at the bottom (${list})`)
}))

await test('an agent working: one live line, updated in place; the faint last line; Send is Stop', () => withPage({ query: '?state=working' }, async page => {
  const live = page.locator(`${pane} .g-live[data-kind="agent"]`)
  assert.equal(await live.count(), 1)
  assert.equal(await text(page, `${pane} .g-live .g-live-line`), 'ov-1743 is working')
  assert.equal(await text(page, `${pane} .g-doing`), 'Reading the gate log for ov-1744…')
  assert.equal(await page.locator(`${pane} .g-send`).getAttribute('aria-label'), 'Stop')
  // The same element takes the agent's next step: nothing else in the thread is touched.
  await live.evaluate(node => { node.dataset.marked = '1' })
  const changes = await page.evaluate(() => {
    const list = document.querySelector('[data-region="pane"] .v-list')
    let n = 0
    const observer = new MutationObserver(records => { n += records.length })
    observer.observe(list, { subtree: true, childList: true, characterData: true, attributes: true })
    window.__changes = () => { observer.disconnect(); return n }
  })
  void changes
  await page.evaluate(() => window.__pane.step(0.62, 'ov-1743 is drawing the question card'))
  await settled(page)
  assert.equal(await text(page, `${pane} .g-live[data-marked] .g-live-line`), 'ov-1743 is drawing the question card')
  const mutations = await page.evaluate(() => window.__changes())
  assert.ok(mutations <= 6, `the line alone changed (${mutations} mutations)`)
  // Stop stops the turn.
  await page.locator(`${pane} .g-send[data-stop]`).click()
  assert.deepEqual((await writes(page)).pop(), { action: 'stop', terminal: 't-orch' })
  // A message typed while it works still sends (and waits its turn): the button is Send again.
  await page.locator(`${pane} [data-composer]`).fill('And then ov-1744.')
  assert.equal(await page.locator(`${pane} .g-send`).getAttribute('aria-label'), 'Send')
  await page.locator(`${pane} [data-composer]`).fill('')
  // When the turn ends, Stop is Send again and the faint line goes.
  await page.evaluate(() => window.__pane.work(false))
  await settled(page)
  assert.equal(await page.locator(`${pane} .g-send`).getAttribute('aria-label'), 'Send')
  assert.equal(await page.locator(`${pane} .g-doing`).count(), 0)
}))

await test('a turn nobody typed: Send is Stop and the faint line says what it does; a Stop that fails says why', () => withPage({ query: '?state=talking' }, async page => {
  const send = page.locator(`${pane} .g-send`)
  assert.equal(await send.getAttribute('aria-label'), 'Send')
  await page.evaluate(() => window.__pane.wake())
  await settled(page)
  assert.equal(await send.getAttribute('aria-label'), 'Stop')
  assert.equal(await text(page, `${pane} .g-doing`), 'Reading what ov-1744 changed…')
  await page.evaluate(() => { window.__pane.refuseStop = 'refused' })
  await send.click()
  await settled(page)
  assert.equal(await text(page, `${pane} .g-not-sent`), 'The agent didn’t stop. It may be showing a dialog only the terminal can answer.')
  await page.evaluate(() => { window.__pane.refuseStop = 'closed' })
  await send.click()
  await settled(page)
  assert.equal(await text(page, `${pane} .g-not-sent`), 'Stop didn’t reach studio. Try again.')
  // A Stop the runner takes says nothing.
  await page.evaluate(() => { window.__pane.refuseStop = '' })
  await send.click()
  await settled(page)
  assert.equal(await page.locator(`${pane} .g-not-sent`).count(), 0)
  assert.deepEqual((await writes(page)).pop(), { action: 'stop', terminal: 't-orch' })
  // What was said about one turn's Stop is not said of the next.
  await page.evaluate(() => { window.__pane.refuseStop = 'closed' })
  await send.click()
  await settled(page)
  await page.evaluate(() => window.__pane.rest())
  await settled(page)
  assert.equal(await send.getAttribute('aria-label'), 'Send', 'the finished turn ends the walk')
  assert.equal(await page.locator(`${pane} .g-doing`).count(), 0)
  assert.equal(await page.locator(`${pane} .g-not-sent`).count(), 0)
}))

await test('another workspace\'s question: in its thread alone, with its own primary, and no bar to first run', () => withPage({ query: '?state=question&two&new&ask=b' }, async page => {
  const who = () => page.locator(`${pane} .g-question-who`).allInnerTexts()
  assert.deepEqual(await who(), ['ov-1747\'s agent asks'])
  await page.evaluate(() => window.__pane.go('b'))
  await settled(page)
  assert.deepEqual(await who(), ['bi-9\'s agent asks'])
  assert.equal(await page.locator(`${pane} .ui-button[data-variant="primary"]`).innerText(), 'Charge it')
  // A workspace with nothing of its own shows first run, though others are asking.
  await page.evaluate(() => window.__pane.go('c'))
  await settled(page)
  assert.equal(await page.locator(`${pane} .g-first-asks .ui-button`).count(), 3)
  assert.equal(await page.locator(`${pane} .g-question`).count(), 0)
  // Needs you still lists them all.
  await page.evaluate(() => window.__pane.nav.go({ workspace: 'c', screen: 'needs', ticket: null, tab: null }))
  await settled(page)
  assert.equal(await page.locator('[data-need]').count(), 3)
}))

await test('a question: the one filled card, its answer buttons, the window\'s one primary', () => withPage({ query: '?state=question' }, async page => {
  const card = page.locator(`${pane} .g-question`)
  assert.equal(await card.count(), 1)
  assert.equal(await text(page, `${pane} .g-question-who`), 'ov-1747\'s agent asks')
  const buttons = await card.locator('.ui-button').allInnerTexts()
  assert.deepEqual(buttons, ['Run 50 times', 'Run 10', 'Skip', 'Reply…'])
  assert.equal(await page.locator('.ui-button[data-variant="primary"]:visible').count(), 1, 'one primary in the window')
  // A review on Needs you is not a question: it has no card.
  assert.equal(await page.locator(`${pane} [data-kind="question"]`).count(), 1)
  // Reply goes to the composer.
  await card.getByText('Reply…').click()
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-composer')), true)
  // Answered here: the card goes, and Needs you no longer lists it.
  await card.getByText('Run 10').click()
  await settled(page)
  assert.deepEqual((await writes(page)).pop(), { action: 'answer', need: 'n1747', runner: '', press: { how: 'ask', terminal: 't-orch', ask: 'n1747', option: 'run10' } })
  assert.equal(await page.locator(`${pane} .g-question`).count(), 0)
  await page.evaluate(() => window.__pane.nav.go({ workspace: 'w', screen: 'needs', ticket: null, tab: null }))
  await settled(page)
  assert.equal(await page.locator('[data-need="n1747"]').count(), 0, 'cleared on Needs you too')
}))

await test('a refused answer: the card is back, saying why in the core\'s words, and can be answered again', () => withPage({ query: '?state=question' }, async page => {
  const card = page.locator(`${pane} .g-question`)
  await page.evaluate(() => { window.__pane.refuseAnswer = 'not_delivered' })
  await card.getByText('Run 10').click()
  await settled(page)
  assert.equal(await card.count(), 1, 'the card is back')
  assert.equal(await text(page, `${pane} .g-question-refused`), 'Couldn’t reach the agent. Try again.')
  assert.equal(await card.getByText('Run 10').isDisabled(), false)
  await page.evaluate(() => { window.__pane.refuseAnswer = '' })
  await card.getByText('Run 10').click()
  await settled(page)
  assert.equal(await card.count(), 0)
  assert.equal((await writes(page)).filter(w => w.action === 'answer').length, 2)
}))

await test('a choice the core marks no answer primary on has no filled button', () => withPage({ query: '?state=chrome' }, async page => {
  const card = page.locator(`${pane} .g-question`)
  assert.deepEqual(await card.locator('.ui-button').allInnerTexts(), ['Keep Browser Off', 'Use My Browser', 'Reply…'])
  assert.equal(await page.locator(`${pane} .ui-button[data-variant="primary"]`).count(), 0)
}))

await test('a question open on Needs you is one line in the thread; answered there, both clear', () => withPage({ query: '?state=question&view=needs' }, async page => {
  assert.equal(await page.locator(`${pane} .g-question`).count(), 0, 'no second card')
  const line = page.locator(`${pane} .g-question-line`)
  assert.equal(await line.count(), 1)
  assert.match(await line.innerText(), /ov-1747's agent asks: Run the dead-hold test 50 times on studio to confirm the fix\?\s+Open on Needs you/)
  // Leaving Needs you gives the card back.
  await page.evaluate(() => window.__pane.nav.go({ workspace: 'w', screen: 'board', ticket: null, tab: null }))
  await settled(page)
  assert.equal(await page.locator(`${pane} .g-question`).count(), 1)
  // The one line opens Needs you.
  await page.evaluate(() => window.__pane.nav.go({ workspace: 'w', screen: 'needs', ticket: null, tab: null }))
  await settled(page)
  await page.locator('[data-need="n1747"] .ui-button').first().click()
  await settled(page)
  assert.equal(await page.locator('[data-need="n1747"]').count(), 0)
  assert.equal(await page.locator(`${pane} [data-kind="question"]`).count(), 0, 'cleared in the thread too')
}))

await test('a landing: one line per landing or failed gate, placed by time; it opens Landings', () => withPage({ query: '?state=landing' }, async page => {
  const lines = page.locator(`${pane} .g-landing`)
  assert.equal(await lines.count(), 2)
  assert.match(await lines.first().innerText(), /ov-1748 landed on main\s+1 commit · 2 files · \+85 −1 · checks passed\s+05:08/)
  assert.equal(await lines.nth(1).getAttribute('data-failed'), 'true')
  // 05:08 and 05:31 come before the 05:09 prose and the morning's talk, in time order.
  const order = await page.locator(`${pane} .v-row`).evaluateAll(rows => rows
    .sort((a, b) => Number(a.id.split('-').pop()) - Number(b.id.split('-').pop())).map(r => r.querySelector('.g-thread-row')?.dataset.kind))
  assert.deepEqual(order.slice(0, 3), ['landing', 'prose', 'landing'])
  await lines.first().locator('button').click()
  await settled(page)
  const at = await route(page)
  assert.equal(at.view, 'landings')
  assert.equal(at.ticket, 'ov-1748')
  assert.equal(await page.locator('.g-shell').getAttribute('data-screen'), 'landings')
}))

await test('first run: two sentences and three asks; an ask is sent as the first message', () => withPage({ query: '?state=first' }, async page => {
  assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'takeover')
  const asks = await page.locator(`${pane} .g-first-asks .ui-button`).allInnerTexts()
  assert.deepEqual(asks, ['Plan this week from the open tickets', 'Write a ticket from an idea', 'What landed on main this week?'])
  assert.match(await text(page, `${pane} .g-first`), /^I'm the orchestrator for this workspace\./)
  await page.locator(`${pane} .g-first-asks .ui-button`).nth(2).click()
  assert.deepEqual((await writes(page)).pop(), { action: 'say', terminal: 't-orch', text: 'What landed on main this week?', pasted: [] })
}))

await test('first run with no orchestrator yet: an ask waits in the box', () => withPage({ query: '?state=first&none' }, async page => {
  assert.equal(await page.locator(`${pane} .g-first-note`).count(), 1)
  await page.locator(`${pane} .g-first-asks .ui-button`).first().click()
  assert.equal(await page.locator(`${pane} [data-composer]`).inputValue(), 'Plan this week from the open tickets')
  assert.equal(await page.locator(`${pane} .g-send`).isDisabled(), true)
  assert.deepEqual(await writes(page), [])
}))

await test('the composer sends the words as typed, with what was pasted, and keeps them when refused', () => withPage({ query: '?state=talking' }, async page => {
  const box = page.locator(`${pane} [data-composer]`)
  await box.click()
  await page.keyboard.type('Plan it like this:')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('  1. the shell  ')
  await page.keyboard.press('Shift+Enter')
  // A paste, as the browser reports one: the box's selection is read first, then an input of type insertFromPaste.
  const pasted = 'line a\nline b\nline c\nline d'
  await box.evaluate((node, text) => {
    node.dispatchEvent(new Event('paste', { bubbles: true }))
    const at = node.selectionStart
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    set.call(node, node.value.slice(0, at) + text + node.value.slice(node.selectionEnd))
    node.setSelectionRange(at + text.length, at + text.length)
    node.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }))
  }, pasted)
  await settled(page)
  const typed = 'Plan it like this:\n\n  1. the shell  \n' + pasted
  assert.equal(await box.inputValue(), typed)
  // The runner refuses: the words stay, and the pane says so.
  await page.evaluate(() => { window.__pane.refuse = true })
  await page.keyboard.press('Enter')
  await page.waitForSelector(`${pane} .g-not-sent`)
  assert.equal(await box.inputValue(), typed)
  // Retry sends what the box holds (ov-1908).
  await page.evaluate(() => { window.__pane.refuse = false })
  await page.getByRole('button', { name: 'Retry' }).click()
  await settled(page)
  assert.deepEqual((await writes(page)).pop(), { action: 'say', terminal: 't-orch', text: typed, pasted: [pasted] })
  assert.equal(await box.inputValue(), '')
  assert.equal(await page.locator(`${pane} .g-not-sent`).count(), 0)
}))

for (const how of ['by CSS', 'by its own height, in a browser without field-sizing']) {
  await test(`the message box grows with its words, ${how}, then scrolls (ov-2094)`, async () => {
    const { context, page } = await open({ query: '?state=talking' })
    if (how !== 'by CSS') {
      await page.addInitScript(() => {
        const { supports } = CSS
        CSS.supports = (...of) => of[0] !== 'field-sizing' && supports.apply(CSS, of)
        document.addEventListener('DOMContentLoaded', () => {
          const sheet = new CSSStyleSheet()
          sheet.replaceSync('.g-composer textarea { field-sizing: fixed !important }')
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
        })
      })
      await page.reload()
      await page.locator(`${pane} [data-composer]`).waitFor()
      assert.equal(await page.locator(`${pane} [data-composer]`).evaluate(n => getComputedStyle(n).fieldSizing), 'fixed')
    }
    const field = page.locator(`${pane} [data-composer]`)
    const tall = async words => { await field.fill(words); await settled(page); return field.evaluate(n => n.offsetHeight) }
    const one = await tall('One')
    const two = await tall('One\nTwo')
    const three = await tall('One\nTwo\nThree')
    assert.equal(one, 32, 'one line is as tall as Send')
    assert.ok(two > one && Math.abs(three - two - 13 * 1.45) <= 1, `${one}, ${two}, ${three}`)
    assert.equal(await tall('A line\n'.repeat(30)), 200)
    assert.equal(await field.evaluate(n => n.scrollHeight > n.clientHeight), true)
    assert.equal(await tall(''), one, 'and it is one line again once they are sent')
    await context.close()
  })
}

for (const width of [390, 1280]) {
  await test(`scrolled words keep clear of the message box's round corners, ${width} px (ov-2094)`, async () => {
    const { context, page } = await open({ width, query: '?state=talking' })
    const field = page.locator(`${width < 600 ? '' : `${pane} `}[data-composer]`)
    await field.fill('Main line\n'.repeat(30))
    await settled(page)
    // Where the outline is at the height the words are first seen, from the box's own left edge, and where they start.
    const { curve, words } = await field.evaluate(n => {
      const form = n.closest('.g-composer'), [box, own] = [form.getBoundingClientRect(), n.getBoundingClientRect()]
      const style = getComputedStyle(form), down = Math.min(own.top - box.top, box.bottom - own.bottom)
      const of = Math.min(parseFloat(style.borderTopLeftRadius), box.height / 2)
      return { curve: of - Math.sqrt(of ** 2 - Math.max(0, of - down) ** 2), words: own.left - box.left }
    })
    assert.ok(words - curve >= 3, `the outline is ${curve} in, the words ${words}`)
    if (out) await page.screenshot({ path: `${out}/composer-full-${width}.png` })
    await context.close()
  })
}

await test('a 10,000-row thread: the newest page, under 120 rows drawn, history paged from the newest, nothing read again on reopening', () => withPage({ query: '?rows=10000', height: 900 }, async page => {
  const held = () => page.evaluate(() => window.__pane.store.read().server.row.byId.size)
  assert.equal(await held(), 100, 'opens with the newest 100 rows')
  const opens = await page.evaluate(() => window.__pane.opens())
  const list = page.locator(`${pane} .v-list`)
  for (let i = 0; i < 6; i++) {
    await list.evaluate(n => { n.scrollTop = 0 })
    await settled(page)
    await page.waitForTimeout(30)
  }
  const after = await held()
  assert.ok(after > 100 && after <= 100 + 6 * 200 + 200, `paged in 200 at a time (${after})`)
  assert.ok(await page.locator(`${pane} .v-row`).count() < 120, 'virtualized')
  // Fold the pane and open it again: the thread's topic stayed open, so nothing is read.
  await page.keyboard.press('Meta+Shift+J')
  await settled(page)
  assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'collapsed')
  await page.keyboard.press('Meta+Shift+J')
  await settled(page)
  assert.equal(await page.locator('.g-shell').getAttribute('data-pane'), 'docked')
  assert.equal(await page.evaluate(() => window.__pane.opens()), opens, 'no topic opened again')
  assert.equal(await held(), after, 'the rows held stay held')
  // A new row while at the bottom keeps the thread at the bottom.
  for (let i = 0; i < 4; i++) {
    await list.evaluate(n => { n.scrollTop = n.scrollHeight })
    await settled(page)
  }
  await page.evaluate(() => window.__pane.append('A new line at the bottom.'))
  for (let i = 0; i < 4; i++) await settled(page)
  const from = await list.evaluate(n => n.scrollHeight - n.clientHeight - n.scrollTop)
  assert.ok(from < 4, `still at the bottom (${from})`)
}))

// Rows drawn over each other: each row's top is where the one above it ends.
const overlaps = list => list.evaluate(node => {
  const rows = [...node.querySelectorAll('.v-row')].map(row => row.getBoundingClientRect()).sort((a, b) => a.top - b.top)
  return rows.slice(1).map((row, i) => rows[i].bottom - row.top).filter(px => Math.abs(px) > 1)
})
const fromBottom = list => list.evaluate(n => n.scrollHeight - n.clientHeight - n.scrollTop)

await test('a thread squeezed to nothing by the draft: the rows that arrived meanwhile are in place when it shows again (ov-1824)', () => withPage({ query: '?state=talking&rows=300', height: 260 }, async page => {
  const list = page.locator(`${pane} .v-list`)
  await page.locator(`${pane} [data-composer]`).click()
  for (let i = 0; i < 14; i++) {
    await page.keyboard.type(`line ${i + 1}`)
    if (i < 13) await page.keyboard.press('Shift+Enter')
  }
  await settled(page)
  assert.equal(await list.evaluate(n => n.clientHeight), 0, 'the draft takes the thread\'s whole height')
  const long = 'A long reply that wraps over several lines of the thread, so that it is much taller than the estimate. '.repeat(6)
  for (let i = 0; i < 3; i++) {
    await page.evaluate(text => window.__pane.append(text), `${i + 1}. ${long}`)
    await settled(page)
  }
  await page.locator(`${pane} [data-composer]`).fill('')
  for (let i = 0; i < 4; i++) await settled(page)
  assert.ok(await list.evaluate(n => n.clientHeight) > 0, 'the thread shows again')
  assert.deepEqual(await overlaps(list), [], 'no row drawn over another')
  assert.ok(await fromBottom(list) < 4, `at the bottom (${await fromBottom(list)})`)
}))

await test('a hidden thread at its bottom takes a new row, and shows it in place (ov-1824)', () => withPage({ query: '?state=talking&rows=300' }, async page => {
  const list = page.locator(`${pane} .v-list`)
  await list.evaluate(n => { n.style.display = 'none' })
  await settled(page)
  for (let i = 0; i < 3; i++) {
    await page.evaluate(n => window.__pane.append(`A new line while hidden, ${n}.`), i)
    await settled(page)
  }
  assert.equal(await page.locator(`${pane} .g-orch`).count(), 1, 'the pane is still drawn')
  await list.evaluate(n => { n.style.display = '' })
  for (let i = 0; i < 4; i++) await settled(page)
  assert.equal(await list.locator('.v-row').last().innerText(), 'A new line while hidden, 2.')
  assert.deepEqual(await overlaps(list), [], 'no row drawn over another')
  assert.ok(await fromBottom(list) < 4, `at the bottom (${await fromBottom(list)})`)
}))

const fold = async page => {
  await page.keyboard.press('Meta+Shift+J')
  await settled(page)
}
const box = page => page.locator(`${pane} [data-composer]`)
const go = async (page, workspace) => {
  await page.evaluate(id => window.__pane.go(id), workspace)
  await settled(page)
}

await test('a workspace switch: the thread, its lines and a message are the new workspace\'s at once', () => withPage({ query: '?state=all&two' }, async page => {
  assert.deepEqual(await page.locator(`${pane} .g-live .g-live-line`).allInnerTexts(), ['ov-1743 is working'])
  assert.equal(await page.locator(`${pane} .g-landing`).count(), 2)
  await go(page, 'b')
  // The one left is still held (sync's linger): none of it shows here, and nothing is written to it.
  assert.ok(await page.evaluate(() => [...window.__pane.store.read().server.agent.byId.values()].some(a => a.terminal === 't-orch')))
  assert.equal(await text(page, `${pane} .g-thread-row[data-kind="turn"] .g-row-text`), 'Start the invoices.')
  assert.equal(await page.locator(`${pane} .g-thread-row[data-kind="turn"]`).count(), 1)
  assert.deepEqual(await page.locator(`${pane} .g-live .g-live-line`).allInnerTexts(), ['bi-9 is working'])
  assert.equal(await page.locator(`${pane} .g-landing`).count(), 0)
  await page.locator(`${pane} .g-send[data-stop]`).click()
  assert.deepEqual((await writes(page)).pop(), { action: 'stop', terminal: 't-orch-b' })
  await box(page).fill('For billing.')
  await page.keyboard.press('Enter')
  await settled(page)
  assert.deepEqual((await writes(page)).pop(), { action: 'say', terminal: 't-orch-b', text: 'For billing.', pasted: [] })
}))

await test('the words typed stay through folding, the sheet and a switch, each workspace its own', () => withPage({ query: '?state=talking&two' }, async page => {
  await box(page).click()
  await page.keyboard.type('For Far Cooler: ')
  await page.evaluate(() => navigator.clipboard.writeText('one\ntwo'))
  await page.keyboard.press('Control+V')
  // The caret stays where it is put.
  await box(page).evaluate(n => n.setSelectionRange(4, 4))
  await page.keyboard.type('the ')
  const typed = 'For the Far Cooler: one\ntwo'
  assert.equal(await box(page).inputValue(), typed)
  await fold(page)
  assert.equal(await box(page).count(), 0, 'folded: no composer')
  // Opened as a sheet from the rail, then closed, then docked again.
  await page.keyboard.press('Meta+J')
  await settled(page)
  assert.equal(await box(page).inputValue(), typed, 'in the sheet')
  await page.keyboard.press('Escape')
  await settled(page)
  assert.equal(await box(page).count(), 0, 'the sheet closed')
  await fold(page)
  assert.equal(await box(page).inputValue(), typed, 'docked again')
  await go(page, 'b')
  assert.equal(await box(page).inputValue(), '', 'the other workspace\'s box is its own')
  await box(page).fill('For billing.')
  await go(page, 'w')
  assert.equal(await box(page).inputValue(), typed)
  await box(page).focus()
  await page.keyboard.press('Enter')
  await settled(page)
  assert.deepEqual((await writes(page)).pop(), { action: 'say', terminal: 't-orch', text: typed, pasted: ['one\ntwo'] })
  assert.equal(await box(page).inputValue(), '')
  await go(page, 'b')
  assert.equal(await box(page).inputValue(), 'For billing.')
}))

await test('before the Agents list is read the pane is opening, not first run', () => withPage({ query: '?state=talking&late' }, async page => {
  assert.equal(await page.locator(`${pane} .g-first`).count(), 0)
  assert.equal(await page.locator(`${pane} .g-orch[data-first-run]`).count(), 0)
  await page.evaluate(() => window.__pane.read())
  await settled(page)
  await settled(page)
  assert.equal(await page.locator(`${pane} .g-thread-row[data-kind="turn"]`).count(), 2)
  assert.equal(await page.locator(`${pane} .g-first`).count(), 0)
}))

await test('a reply is drawn from its Markdown; its links go only to the web, and nothing it names is loaded (ov-1895)', () => withPage({ query: '?state=rich' }, async page => {
  const reply = page.locator(`${pane} .g-thread-row[data-kind="prose"]`)
  assert.equal(await reply.locator('h2').innerText(), 'Gate results')
  assert.equal(await reply.locator('strong').innerText(), 'failed')
  assert.deepEqual(await reply.locator('table tr').first().locator('th').allInnerTexts(), ['Ticket', 'State', 'Minutes'])
  assert.equal(await reply.locator('td').nth(2).evaluate(n => getComputedStyle(n).textAlign), 'end')
  assert.equal((await reply.locator('pre code').innerText()).trim(), 'farcooler gate retry ov-1736 --after ov-1744')
  assert.equal(await reply.locator('ol > li').count(), 2)
  // The web link alone is a link; the other's words stay.
  const links = await reply.locator('a').evaluateAll(all => all.map(a => [a.textContent, a.href, a.target, a.rel]))
  assert.deepEqual(links, [['on GitHub (github.com)', 'https://github.com/example/runs/1', '_blank', 'noopener noreferrer']])
  const words = await reply.innerText()
  assert.match(words, /Read the script first, not \[this\]\(javascript:alert\(1\)\)/)
  assert.match(words, /<script>alert\(1\)<\/script>/, 'HTML is shown as written')
  // The picture it sent is drawn from the runner's bytes, by the name the reply gives it; the other is its words.
  await reply.locator('.g-picture img').waitFor()
  assert.deepEqual(await reply.locator('img').evaluateAll(all => all.map(i => [i.alt, i.src.startsWith('blob:')])), [['Load overnight', true]])
  assert.match(words, /Not sent/)
}))

await test('the thread stays one tab stop: the active reply\'s link is the next, and Enter opens it (ov-1895)', () => withPage({ query: '?state=rich' }, async page => {
  const link = page.locator(`${pane} .g-prose a`)
  assert.equal(await link.getAttribute('tabindex'), '-1')
  await page.locator(`${pane} .v-list`).focus()
  await page.keyboard.press('End')
  await settled(page)
  assert.equal(await link.getAttribute('tabindex'), '0')
  await link.focus()
  const opened = page.context().waitForEvent('page', { timeout: 5_000 })
  await page.context().route('https://github.com/**', route => route.fulfill({ contentType: 'text/html', body: 'the run' }))
  await page.keyboard.press('Enter')
  assert.equal(await (await opened).evaluate(() => window.opener), null)
}))

await test('a call opens to its input, its diff and its answer, its line kept in view, and stays open (ov-1895)', () => withPage({ query: '?state=rich', height: 620 }, async page => {
  const list = page.locator(`${pane} .v-list`)
  const calls = page.locator(`${pane} .g-call-line`)
  await list.evaluate(n => { n.scrollTop = 0 })
  await settled(page)
  assert.equal(await calls.count(), 2, 'a call with nothing behind it is not a button')
  await calls.first().click()
  await settled(page)
  assert.equal(await calls.first().getAttribute('aria-expanded'), 'true')
  assert.equal(await text(page, `${pane} .g-detail-name`), 'Bash')
  assert.match(await page.locator(`${pane} .g-detail pre`).first().innerText(), /^ls gate/)
  assert.match(await page.locator(`${pane} .g-detail pre`).nth(1).innerText(), /^1700\.log/)
  // Scrolled out of the DOM and back, it is as it was left.
  await list.evaluate(n => { n.scrollTop = n.scrollHeight })
  for (let i = 0; i < 4; i++) await settled(page)
  await list.evaluate(n => { n.scrollTop = 0 })
  for (let i = 0; i < 4; i++) await settled(page)
  assert.equal(await calls.first().getAttribute('aria-expanded'), 'true')
  // Enter on the line closes it once, whether focus is on the thread or on the line.
  await list.focus()
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal(await calls.first().getAttribute('aria-expanded'), 'false')
  await page.keyboard.press('j')
  await page.keyboard.press('Enter')
  await settled(page)
  assert.deepEqual(await page.locator(`${pane} .g-diff > span`).evaluateAll(all => all.map(n => n.dataset.side ?? '')), ['del', 'add', ''])
  await calls.nth(1).focus()
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal(await calls.nth(1).getAttribute('aria-expanded'), 'false')
}))

await test('check-ins in a row are one quiet line, which a press or Enter opens to their words (ov-2229)', () => withPage({ query: '?state=rich', height: 620 }, async page => {
  await page.evaluate(() => window.__pane.quiet('First look.', 'Second look.'))
  await settled(page)
  const line = page.locator(`${pane} .g-call-line`).last()
  assert.match(await line.innerText(), /^2 check-ins, \d/)
  assert.equal(await page.locator(pane).getByText('Second look.').count(), 0, 'folded')
  await line.click()
  await settled(page)
  assert.equal(await line.getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator(`${pane} .g-quiet`).getByText(/^(First|Second) look\.$/).count(), 2)
  // One more joins the line, which stays open; an answer after it ends the run.
  await page.evaluate(() => window.__pane.quiet('Third look.'))
  await settled(page)
  assert.match(await line.innerText(), /^3 check-ins, \d/)
  assert.equal(await page.locator(`${pane} .g-quiet`).getByText('Third look.').count(), 1)
  await line.focus()
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal(await line.getAttribute('aria-expanded'), 'false')
  await page.evaluate(() => { window.__pane.append('Nothing to do.'); window.__pane.quiet('Fourth look.') })
  await settled(page)
  assert.match(await line.innerText(), /^Check-in, \d/)
}))

await test('history that ends in a check-in joins the first line without moving the view or closing it (ov-2229)', () => withPage({ query: '?state=rich', height: 420 }, async page => {
  const list = page.locator(`${pane} .v-list`)
  await page.evaluate(() => window.__pane.before(-100, { text: 'Newer look.', quiet: true }))
  await settled(page)
  await list.evaluate(n => { n.scrollTop = 0 })
  for (let i = 0; i < 4; i++) await settled(page)
  const line = page.locator(`${pane} .g-call-line`).filter({ hasText: /heck-in/ }).last()
  await line.click()
  for (let i = 0; i < 4; i++) await settled(page)
  const was = (await line.boundingBox()).y
  await page.evaluate(() => window.__pane.before(-200, ...Array.from({ length: 40 }, (_, i) => ({ text: `Old answer ${i}.` })), { text: 'Older look.', quiet: true }))
  for (let i = 0; i < 4; i++) await settled(page)
  assert.match(await line.innerText(), /^2 check-ins/)
  assert.equal(await line.getAttribute('aria-expanded'), 'true')
  const is = (await line.boundingBox()).y
  assert.ok(Math.abs(is - was) < 2, `the line stays at ${was}, and is at ${is}`)
}))

await test('a call opened at the bottom of the thread keeps its line in view (ov-1895)', () => withPage({ query: '?state=rich', height: 420 }, async page => {
  const list = page.locator(`${pane} .v-list`)
  await page.evaluate(() => window.__pane.call(Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')))
  for (let i = 0; i < 4; i++) await settled(page)
  const line = page.locator(`${pane} .g-call-line`).last()
  assert.ok(await fromBottom(list) < 4, 'the thread is at its bottom')
  await line.click()
  for (let i = 0; i < 4; i++) await settled(page)
  const [view, at] = await Promise.all([list.boundingBox(), line.boundingBox()])
  assert.ok(at.y >= view.y - 1 && at.y + at.height <= view.y + view.height, `the line at ${at.y} is inside ${view.y}..${view.y + view.height}`)
  assert.ok(await page.locator(`${pane} .g-detail pre`).last().isVisible())
  assert.deepEqual(await overlaps(list), [], 'no row drawn over another')
}))

await test('what an agent sent: a picture is drawn and opens over the page, a large one waits, a file downloads, and one that fails can be tried again (ov-1895)', () => withPage({ query: '?state=rich' }, async page => {
  const list = page.locator(`${pane} .v-list`)
  await list.evaluate(n => { n.scrollTop = 0 })
  for (let i = 0; i < 4; i++) await settled(page)
  // The person's own picture, under their words.
  await page.locator(`${pane} .g-thread-row[data-kind="turn"] .g-picture img`).waitFor()
  const sent = page.locator(`${pane} .g-thread-row[data-kind="files"]`)
  await sent.scrollIntoViewIfNeeded()
  assert.match(await sent.innerText(), /^The load overnight, and the log\./)
  await sent.locator('img[alt="load.png"]').waitFor()
  // Drawn twice (the send and the reply that names it), asked for once; the large one not until it is pressed.
  let asked = await page.evaluate(() => window.__pane.fetched())
  assert.equal(asked.filter(key => key === 'file sent#0').length, 1)
  assert.equal(asked.includes('file sent#1'), false)
  await page.evaluate(() => { window.__pane.failFile = true })
  await sent.getByRole('button', { name: 'Load image (9 MB)' }).click()
  await sent.getByText('Couldn’t load this file.').waitFor()
  await page.evaluate(() => { window.__pane.failFile = false })
  await sent.getByRole('button', { name: 'Try again' }).click()
  await sent.locator('img[alt="huge.png"]').waitFor()
  // Over the page, fitted, then at its own size; Escape puts it away and focus goes back.
  await sent.getByRole('button', { name: 'Open huge.png at full size' }).click()
  const viewer = page.locator('.ui-viewer')
  await viewer.locator('img').waitFor()
  const wide = () => viewer.locator('img').evaluate(n => Math.round(n.getBoundingClientRect().width))
  const fitted = await wide()
  assert.ok(fitted < 1280, `fitted (${fitted})`)
  await viewer.getByRole('button', { name: 'Actual size' }).click()
  assert.equal(await wide(), 1600)
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'detached' })
  // A file is saved under its own name, its bytes untouched; one too large has no button.
  const saved = page.waitForEvent('download')
  await sent.getByRole('button', { name: 'Download' }).click()
  const download = await saved
  assert.equal(download.suggestedFilename(), '1736.log')
  assert.equal(readFileSync(await download.path(), 'utf8'), '<script>alert(1)</script>')
  assert.match(await sent.locator('.g-file').last().innerText(), /core\.dump\s+2 GB · Too large to download here/)
  assert.equal(await sent.getByRole('button', { name: 'Download' }).count(), 1)
  assert.deepEqual(await overlaps(list), [], 'no row drawn over another')
}))

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
/// Files pasted into the box, or dropped on the thread, as the browser hands them over.
const give = (page, how, files) => page.evaluate(({ how, files, pane }) => {
  const data = new DataTransfer()
  for (const [name, type, size] of files) data.items.add(new File([new Uint8Array(size).fill(7)], name, { type }))
  if (how === 'paste') return void document.querySelector(`${pane} [data-composer]`).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  const on = document.querySelector(`${pane} .g-orch-thread`)
  for (const type of how === 'over' ? ['dragenter', 'dragover'] : ['dragenter', 'dragover', 'drop']) on.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }))
}, { how, files, pane })
const waiting = page => page.locator(`${pane} .g-waiting`)

await test('files chosen, pasted and dropped wait in the composer and go with the message (ov-1895)', () => withPage({ query: '?state=talking' }, async page => {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach files' }).click()])
  await chooser.setFiles([{ name: 'chosen.png', mimeType: 'image/png', buffer: PNG }, { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes') }])
  await waiting(page).nth(1).waitFor()
  await give(page, 'paste', [['pasted.png', 'image/png', 30]])
  await waiting(page).nth(2).waitFor()
  await give(page, 'over', [['dropped.csv', 'text/csv', 40]])
  await page.locator(`${pane} .g-drop`).waitFor()
  await give(page, 'drop', [['dropped.csv', 'text/csv', 40]])
  await waiting(page).nth(3).waitFor()
  assert.equal(await page.locator(`${pane} .g-drop`).count(), 0)
  assert.equal(await waiting(page).first().locator('img').evaluate(n => n.naturalWidth), 1, 'a picture shows itself')
  await page.getByRole('button', { name: 'Remove pasted.png' }).click()
  assert.equal(await waiting(page).count(), 3)
  // Files alone are a message: Send is there with no words.
  assert.equal(await page.locator(`${pane} .g-send`).isDisabled(), false)
  await box(page).fill('What is in these?')
  await page.keyboard.press('Enter')
  await settled(page)
  assert.deepEqual(await page.evaluate(() => window.__pane.sent()), [[`chosen.png image/png true ${PNG.length}`, 'notes.md text/markdown false 7', 'dropped.csv text/csv false 40']])
  const said = (await writes(page)).pop()
  assert.deepEqual([said.action, said.terminal, said.text], ['say', 't-orch', 'What is in these?'])
  assert.equal(await waiting(page).count(), 0, 'they went with it')
  assert.equal(await box(page).inputValue(), '')
}))

await test('a file past the runner\'s limits, and a message it refuses, say why and lose nothing (ov-1895)', () => withPage({ query: '?state=talking' }, async page => {
  const said = () => text(page, `${pane} .g-not-sent span`)
  await page.evaluate(() => window.__pane.takes({ each: 100, total: 150 }))
  await give(page, 'paste', [['ok.png', 'image/png', 90], ['big.png', 'image/png', 101]])
  await waiting(page).first().waitFor()
  assert.equal(await waiting(page).count(), 1, 'the one that fits waits')
  assert.equal(await said(), 'That image is too large to send. Use a smaller one.')
  await give(page, 'paste', [['two.png', 'image/png', 90]])
  await page.getByText('These images are too large to send together.').waitFor()
  await give(page, 'drop', Array.from({ length: 11 }, (_, i) => [`f${i}.txt`, 'text/plain', 1]))
  await page.getByText('A message takes at most 10 files.').waitFor()
  assert.equal(await waiting(page).count(), 11)
  // An older runner takes images only.
  await page.evaluate(() => window.__pane.takes({ files: false }))
  await give(page, 'drop', [['late.txt', 'text/plain', 1]])
  await page.getByText('This runner needs a newer Far Cooler to take that.').waitFor()
  // Refused as it is sent: the runner's own reason, the words and the files still there, and it goes the next time.
  await box(page).fill('Read these.')
  await page.evaluate(() => { window.__pane.refuseSay = 'typing' })
  await page.keyboard.press('Enter')
  await page.locator(`${pane} .g-not-sent`).waitFor()
  assert.equal(await said(), 'Not sent. The words are still in the box.', 'a word the harness has no sentence for')
  await page.evaluate(() => { window.__pane.refuseSay = 'file' })
  await page.keyboard.press('Enter')
  await page.getByText('One of the files didn’t reach the runner, so nothing was sent.').waitFor()
  assert.equal(await box(page).inputValue(), 'Read these.')
  assert.equal(await waiting(page).count(), 11)
  await page.evaluate(() => { window.__pane.refuseSay = '' })
  await page.keyboard.press('Enter')
  await settled(page)
  assert.equal(await waiting(page).count(), 0)
  assert.equal(await page.locator(`${pane} .g-not-sent`).count(), 0)
}))

await test('words left in the orchestrator\'s box are sent first or put aside, each asked once (ov-2235)', () => withPage({ query: '?state=talking' }, async page => {
  const { length: before } = await writes(page)
  const said = async () => (await writes(page)).slice(before).filter(w => w.action === 'say').map(w => [w.text, w.over?.expected])
  const press = name => page.locator(`${pane} .g-not-sent`).getByRole('button', { name, exact: true }).click()
  const refused = async (text, left) => {
    await page.evaluate(words => { window.__pane.takes({ over: true }); window.__pane.leave(words) }, left)
    await box(page).fill(text)
    await page.keyboard.press('Enter')
    await page.getByText('already has words in it that nobody sent.').waitFor()
  }
  await refused('What is next?', 'Ship it on Friday')
  await press('Put it aside')
  assert.equal(await text(page, `${pane} .g-not-sent blockquote`), 'Ship it on Friday', 'its words are shown first')
  assert.deepEqual(await said(), [['What is next?', undefined]], 'nothing goes before the answer')
  if (out) await page.screenshot({ path: `${out}/box-over.png` })
  await press('Cancel')
  assert.equal(await box(page).inputValue(), 'What is next?')
  await press('Put it aside')
  await press('Send mine')
  await page.locator(`${pane} .g-not-sent`).waitFor({ state: 'detached' })
  assert.deepEqual((await said()).slice(1), [['What is next?', 'Ship it on Friday']])
  assert.equal(await box(page).inputValue(), '')

  await refused('And after that?', 'Ship it on Monday')
  await press('Send it first')
  // Someone types more there while the question is up: neither goes.
  await page.evaluate(() => { window.__pane.leave('Ship it on Monday, no') })
  await press('Send both')
  await page.getByText('changed after you saw them.').waitFor()
  assert.equal(await box(page).inputValue(), 'And after that?')
  await press('Send it first')
  await press('Send both')
  await page.locator(`${pane} .g-not-sent`).waitFor({ state: 'detached' })
  assert.deepEqual((await said()).slice(-2), [['Ship it on Monday, no', 'Ship it on Monday, no'], ['And after that?', undefined]])

  // One that can't be shown is put aside, never sent first.
  await refused('Then this?', 'Hidden')
  await page.evaluate(() => { window.__pane.hide('pasted') })
  await press('Send it first')
  await page.waitForFunction(() => document.querySelectorAll('[data-region="pane"] .g-not-sent button').length === 1)
  assert.deepEqual(await page.locator(`${pane} .g-not-sent button`).allTextContents(), ['Put it aside'])
  await box(page).fill('')

  // A runner from before this offers a retry alone, and one whose box was blocked for ten minutes says so.
  await page.evaluate(held => { window.__pane.takes({ over: false }); window.__pane.leave('Old', held) }, BOX_HELD)
  await page.locator(`${pane} [data-box-held]`).waitFor()
  assert.equal(await text(page, '[data-kind="orchestrator"] [data-note]'), 'Box blocked')
  // Said whole, over the box, at every width.
  for (const width of [390, 1024, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const line = page.locator('[data-box-held]')
    assert.equal(await line.innerText(), BOX_HELD)
    const [cut, over] = await line.evaluate(n => [n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight, n.getBoundingClientRect().bottom <= n.parentElement.querySelector('.g-composer').getBoundingClientRect().top])
    assert.deepEqual([cut, over], [false, true], `${width}: cut short, or under the box`)
    if (out) await page.screenshot({ path: `${out}/box-held-${width}.png` })
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await box(page).fill('Hello?')
  await page.keyboard.press('Enter')
  await page.locator(`${pane} .g-not-sent`).waitFor()
  assert.deepEqual(await page.locator(`${pane} .g-not-sent button`).allTextContents(), ['Retry'])
}))

await test('asking about words left in the box takes no second primary beside a question card (ov-2235)', async () => {
  for (const colorScheme of out ? ['light', 'dark'] : ['light']) {
    for (const width of [390, 768, 1024, 1280]) {
      await withPage({ width, height: 844, colorScheme, query: '?state=question' }, async page => {
        if (!await box(page).isVisible()) await page.evaluate(() => window.__pane.nav.go({ workspace: 'w', screen: 'orchestrator', ticket: null, tab: null }))
        const press = name => page.locator(`${pane} .g-not-sent`).getByRole('button', { name, exact: true })
        const primaries = () => page.locator('.ui-button[data-variant="primary"]:visible').allInnerTexts()
        await page.evaluate(() => { window.__pane.takes({ over: true }); window.__pane.leave('Ship it on Friday') })
        await box(page).fill('What is next?')
        await page.keyboard.press('Enter')
        for (const [way, yes, shot] of [['Send it first', 'Send both', 'first'], ['Put it aside', 'Send mine', 'aside']]) {
          await press(way).click()
          await press(yes).waitFor()
          assert.deepEqual(await primaries(), ['Run 50 times'], `${width}: ${yes}`)
          if (out) await page.screenshot({ path: `${out}/pane-question-ask-${shot}-${width}-${colorScheme}.png` })
          await press('Cancel').click()
        }
      })
    }
  }
})

await test('a half-written message survives a reload, its paste still one; a sent one does not come back (ov-1895)', () => withPage({ query: '?state=talking&two&keep' }, async page => {
  const reload = async () => {
    await page.reload()
    await page.waitForFunction(() => window.__pane?.ready)
    await page.waitForSelector(`${pane} [data-composer]`)
    await settled(page)
  }
  await box(page).click()
  await page.keyboard.type('Plan this: ')
  await page.evaluate(() => navigator.clipboard.writeText('one\ntwo'))
  await page.keyboard.press('Control+V')
  await go(page, 'b')
  await box(page).fill('For billing.')
  await reload()
  assert.equal(await box(page).inputValue(), 'Plan this: one\ntwo')
  await go(page, 'b')
  assert.equal(await box(page).inputValue(), 'For billing.', 'each workspace its own')
  await go(page, 'w')
  await box(page).focus()
  await page.keyboard.press('Enter')
  await settled(page)
  assert.deepEqual((await writes(page)).pop(), { action: 'say', terminal: 't-orch', text: 'Plan this: one\ntwo', pasted: ['one\ntwo'] })
  await reload()
  assert.equal(await box(page).inputValue(), '')
  await go(page, 'b')
  assert.equal(await box(page).inputValue(), 'For billing.')
}))

// Screenshots: the five states at 1280, light and dark; the phone's Home, light and dark.
if (out) {
  for (const colorScheme of ['light', 'dark']) {
    for (const state of ['talking', 'working', 'question', 'landing', 'first']) {
      const { context, page } = await open({ colorScheme, query: `?state=${state}` })
      await page.waitForTimeout(100)
      await page.screenshot({ path: `${out}/pane-${state}-${colorScheme}.png` })
      await context.close()
    }
    const phone = await open({ width: 390, height: 844, colorScheme, query: '?state=question' })
    await phone.page.evaluate(() => window.__pane.nav.go({ workspace: 'w', screen: 'home', ticket: null, tab: null }))
    await phone.page.waitForTimeout(100)
    await phone.page.screenshot({ path: `${out}/pane-phone-${colorScheme}.png` })
    await phone.context.close()
  }
  // ov-1895: a reply in Markdown, a call opened, what an agent sent, files waiting to go and the viewer.
  for (const colorScheme of ['light', 'dark']) {
    const { context, page } = await open({ colorScheme, height: 1000, query: '?state=rich' })
    const list = page.locator(`${pane} .v-list`)
    await page.locator(`${pane} .g-prose img`).waitFor()
    await page.waitForTimeout(100)
    await page.screenshot({ path: `${out}/pane-reply-${colorScheme}.png` })
    await list.evaluate(n => { n.scrollTop = 0 })
    await settled(page)
    await page.locator(`${pane} .g-call-line`).nth(1).click()
    await give(page, 'drop', [['notes.md', 'text/markdown', 9]])
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach files' }).click()])
    await chooser.setFiles([{ name: 'photo.png', mimeType: 'image/png', buffer: readFileSync(`${out}/pane-talking-light.png`) }])
    await waiting(page).nth(1).waitFor()
    await page.waitForTimeout(200)
    await page.screenshot({ path: `${out}/pane-files-${colorScheme}.png` })
    await page.locator(`${pane} .g-picture-open`).first().click()
    await page.locator('.ui-viewer img').waitFor()
    await page.screenshot({ path: `${out}/pane-viewer-${colorScheme}.png` })
    await context.close()
  }
  const needs = await open({ query: '?state=question&view=needs' })
  await needs.page.screenshot({ path: `${out}/pane-question-on-needs-light.png` })
  await needs.context.close()
}

await browser.close()
finish(failures)
