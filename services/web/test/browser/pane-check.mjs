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
// - no console error and no CSP violation.
//
//   node test/browser/pane-check.mjs [screenshot dir]

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const out = process.argv[2] ? resolve(process.argv[2]) : null
if (out) mkdirSync(out, { recursive: true })

const bundle = await build({
  entryPoints: ['test/browser/pane-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://pane.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/pane.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/pane.js; style-src 'self'; img-src data:`
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const failures = []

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
const writes = page => page.evaluate(() => window.__pane.writes())
const route = page => page.evaluate(() => Object.fromEntries(new URL(location.href).searchParams))
const text = (page, selector) => page.locator(selector).first().innerText()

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
  await page.evaluate(() => { window.__pane.refuse = false })
  await page.keyboard.press('Enter')
  await settled(page)
  assert.deepEqual((await writes(page)).pop(), { action: 'say', terminal: 't-orch', text: typed, pasted: [pasted] })
  assert.equal(await box.inputValue(), '')
  assert.equal(await page.locator(`${pane} .g-not-sent`).count(), 0)
}))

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
  const needs = await open({ query: '?state=question&view=needs' })
  await needs.page.screenshot({ path: `${out}/pane-question-on-needs-light.png` })
  await needs.context.close()
}

await browser.close()
if (failures.length) {
  console.log(`pane-check: ${failures.length} failed`)
  process.exit(1)
}
console.log('pane-check: ok')
