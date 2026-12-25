#!/usr/bin/env node
// Needs you in Glacier (ov-1755), in Chromium under the app's strict style
// policy, over the real stylesheets and frame-harness.tsx's in-memory runner
// with ov-1751's content:
//
// - 36 px rows, taller for a title of two lines (48 on a phone, without the id), one item open inline with its
//   answers, and one accent button in the page;
// - J / K move the open item; 1–9 press its answers; R writes a reply that
//   Enter sends; Enter on the list opens the ticket; an Open answer opens
//   the agent's terminal and sends nothing;
// - an answer drops the item and opens the next at once, clears the asking
//   agent's glyph in the sidebar, and reads nothing: no topic is opened again
//   and no byte arrives;
// - a refused answer puts the item back and says so, a refused reply keeps its
//   words, and neither moves the item opened since;
// - the open item is held by its id: a higher-ranked arrival moves neither it
//   nor a reply being written, and when it leaves without an answer from here
//   nothing is open, so no key answers an item nobody has read;
// - a draft's Approve is the primary and sends its approve answer;
// - a pull request to review links GitHub as its primary, by click, 1 or
//   Enter, in a new tab with no opener; a review thread links it after its
//   answers, and the link is as tall as they are;
// - the list has the keyboard whenever it shows, with no click or Tab: on load,
//   by G I, the sidebar or the palette, and when an item arrives after the last
//   one was answered; but not while someone writes or the palette is open;
// - the second press of a double-click does nothing to the item the first one
//   opened;
// - an empty reply's hint is the browser's muted placeholder;
// - an open item's title wraps where it must, and one line of it is as tall as a
//   closed row, at 390, 1024 (also by touch) and 1280 px; its glyph, id and age
//   are on the title's first line, however many it has;
// - at 1280 and 390 px, light and dark: no sideways scroll, no console
//   error, no CSP violation.
//
//   node test/browser/walk-needs-you.mjs page --part needs [--shots DIR]
//
// With a directory it also draws ov-1751's Needs you page (its report's
// needs.html) at the same sizes, and each pair side by side: ours on the
// left, ov-1751's on the right, and ours with the reply open and empty.
//
// Chromium comes from playwright-core (CHROME_PATH overrides it).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { build } from 'esbuild'
import { finish, openChromium, shots } from './journey.mjs'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const out = shots()

const bundle = await build({
  entryPoints: ['test/browser/frame-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://needs.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }\n.g-composer { flex: none; padding: var(--sp-3); } .g-composer textarea { width: 100%; box-sizing: border-box; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/frame.js; style-src 'self'; img-src data:`
const browser = await openChromium()
const failures = []

const PHONE = { width: 390, height: 844 }

async function open({ width, height = 800, colorScheme = 'light', view = 'needs', touch = false }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce', hasTouch: touch, isMobile: touch })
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
  await page.goto(`${origin}/?workspace=w&view=${view}`)
  await page.waitForFunction(() => window.__frame?.ready)
  await page.waitForSelector(view === 'needs' ? '.g-need[data-open]' : '.g-page .v-list')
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

/// Closed rows that aren't as they should be: a title is on one line in a row `row` tall, or on two in one that grows
/// for them alone (ov-2092).
const offRows = (page, row) => page.$$eval('.g-need:not([data-open]) .g-need-line', (rows, row) => rows.map(line => {
  const title = line.querySelector('.g-title')
  const lines = Math.round(title.clientHeight / parseFloat(getComputedStyle(title).lineHeight))
  return { lines, height: line.getBoundingClientRect().height }
}).filter(({ lines, height }) => !(lines === 1 ? height === row : lines === 2 && height >= row && height <= Math.max(row, 40))), row)

await test('36 px rows, one open item with its answers, and one accent button', async page => {
  const heights = await page.$$eval('.g-need:not([data-open]) .g-need-line', rows => rows.map(r => r.getBoundingClientRect().height))
  assert(heights.length >= 3, `${heights.length} closed rows`)
  assert.deepEqual(await offRows(page, 36), [])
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

// An empty reply's Send is the system's disabled button, as ui/Button's was:
// dimmed by :disabled, and no Tab stop between the reply and Cancel (ov-2005).
await test('an empty reply\'s Send is disabled and out of the tab order', async page => {
  await focusList(page)
  await page.keyboard.press('r')
  const field = page.getByRole('textbox', { name: 'Your reply' })
  await field.waitFor()
  const send = page.locator('.g-need-reply .ui-button', { hasText: 'Send' })
  assert.equal(await send.evaluate(el => el.matches(':disabled')), true, 'an empty reply\'s Send is not :disabled')
  assert.ok(await send.evaluate(el => Number(getComputedStyle(el).opacity) < 1), 'an empty reply\'s Send is not dimmed')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel', 'Tab from an empty reply did not skip Send')
  await field.focus()
  await page.keyboard.type('go')
  assert.equal(await send.evaluate(el => el.matches(':disabled')), false, 'Send stayed disabled with words in the reply')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Send', 'Tab from a written reply did not reach Send')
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

// A pull request waiting for the owner's review has no answer of its own:
// its link to GitHub is the primary, pressed by 1 or Enter, in a new tab with
// no opener. A review thread keeps its answers, and its link comes after them.
const pullRequest = {
  key: '#213', title: 'Add retries to the billing webhook', about: 'Pull request to review',
  body: 'Add retries to the billing webhook\n\nacme/billing #213 · bob', link: 'https://github.com/acme/billing/pull/213',
}
const prThread = {
  key: 'ov-5', ticket: 'ov-5', task: 't5', title: 'bob asked, says the agent: “Why retry twice?”', about: 'Review thread on',
  body: 'bob asked, says the agent: “Why retry twice?”\n\nacme/billing #213', link: 'https://github.com/acme/billing/pull/213#discussion_r1',
  answers: [{ id: 'Retry', title: 'Retry', primary: true, press: { how: 'decide', task: 't5', body: 'Retry' } }], reply: { task: 't5' },
}
async function gitHubTab(page, press) {
  await page.context().route('https://github.com/**', route => route.fulfill({ contentType: 'text/html', body: '<title>GitHub</title>' }))
  const [tab] = await Promise.all([page.context().waitForEvent('page'), press()])
  await tab.waitForLoadState()
  const seen = { url: tab.url(), opener: await tab.evaluate(() => window.opener === null ? 'none' : 'some'), referrer: await tab.evaluate(() => document.referrer) }
  await tab.close()
  return seen
}

await test('a pull request to review: View on GitHub is its primary, by click, 1 or Enter, in a new tab with no opener', async page => {
  await page.evaluate(item => window.__frame.addNeed('pr-review:a', -1, item), pullRequest)
  // The item being read stays open as one ranked above it arrives: open it.
  await page.locator('.g-need[data-need="pr-review:a"] .g-need-line').click()
  assert.equal(await openId(page), 'pr-review:a')
  const link = page.locator('.g-need[data-open] .g-need-answers a[data-link]')
  assert.equal(await link.innerText(), 'View on GitHub')
  assert.deepEqual(await page.locator('.g-need[data-open] .g-need-answers .ui-button').allInnerTexts(), ['View on GitHub'], 'the link is its only way forward')
  assert.deepEqual([await link.getAttribute('href'), await link.getAttribute('target'), await link.getAttribute('rel'), await link.getAttribute('data-variant')],
    [pullRequest.link, '_blank', 'noopener noreferrer', 'primary'])
  assert.equal(await page.locator('.g-page .ui-button[data-variant="primary"]').count(), 1, 'one accent in the page')
  assert.equal(await page.locator('.g-need[data-need="pr-review:a"] .g-key').innerText(), '#213')
  assert.match(await page.locator('.g-need[data-open] .g-need-body').innerText(), /acme\/billing #213 · bob/)
  const expected = { url: pullRequest.link, opener: 'none', referrer: '' }
  assert.deepEqual(await gitHubTab(page, () => link.click()), expected, 'a click')
  await focusList(page)
  assert.deepEqual(await gitHubTab(page, () => page.keyboard.press('1')), expected, 'the key 1')
  assert.deepEqual(await gitHubTab(page, () => page.keyboard.press('Enter')), expected, 'Enter, with no ticket to open')
  assert.equal(await openId(page), 'pr-review:a', 'following the link answers nothing: the item stays until GitHub says so')
  assert.deepEqual(await writes(page), [])
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), [])
})

await test('a review thread keeps its answers, and its link to GitHub comes after them, by click or its number', async page => {
  await page.evaluate(item => window.__frame.addNeed('pr-thread:t5', -1, item), prThread)
  // The item being read stays open as one ranked above it arrives: open it.
  await page.locator('.g-need[data-need="pr-thread:t5"] .g-need-line').click()
  assert.equal(await openId(page), 'pr-thread:t5')
  assert.deepEqual(await page.locator('.g-need[data-open] .g-need-answers .ui-button').allInnerTexts(), ['Retry', 'View on GitHub', 'Reply…'])
  const link = page.locator('.g-need[data-open] .g-need-answers a[data-link]')
  assert.deepEqual([await link.getAttribute('rel'), await link.getAttribute('data-variant'), await link.getAttribute('aria-keyshortcuts')],
    ['noopener noreferrer', 'secondary', '2'], 'Retry stays the primary')
  const expected = { url: prThread.link, opener: 'none', referrer: '' }
  assert.deepEqual(await gitHubTab(page, () => link.click()), expected, 'a click')
  await focusList(page)
  assert.deepEqual(await gitHubTab(page, () => page.keyboard.press('2')), expected, 'the key 2')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), ['ticket t5'], 'Enter still opens its ticket')
  assert.deepEqual(await writes(page), [])
})

// The link is an <a> among <button>s, whose padding the browser counts differently. Heights, not only equal ones: a tall link stretches its line.
for (const [what, id, item, count] of [['a review thread', 'pr-thread:t5', prThread, 3], ['a pull request', 'pr-review:a', pullRequest, 1]]) {
  for (const [width, colorScheme] of [390, 768, 1024, 1280].flatMap(w => [[w, 'light'], [w, 'dark']])) {
    await test(`at ${width}, ${colorScheme}, ${what}'s View on GitHub is as tall as every other answer`, async page => {
      await page.evaluate(([id, item]) => window.__frame.addNeed(id, -1, item), [id, item])
      await page.locator(`.g-need[data-need="${id}"] .g-need-line`).click()
      assert.equal(await openId(page), id)
      const heights = await page.$$eval('.g-need[data-open] .g-need-answers .ui-button', b => b.map(x => x.getBoundingClientRect().height))
      assert.deepEqual(heights, Array(count).fill(width < 1000 ? 44 : 36))
      if (out) await page.screenshot({ path: join(out, `link-${id.replace(':', '-')}-${width}-${colorScheme}.png`) })
    }, { width, colorScheme })
  }
}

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

const refuse = page => page.evaluate(() => { window.__frame.runner.onWrite = async () => { throw new Error('ask_gone') } })
const draft = page => page.getByRole('textbox', { name: 'Your reply' })
const focused = page => page.evaluate(() => { const a = document.activeElement; return a.getAttribute('role') ?? a.tagName })
const allow = [{ id: 'allow', title: 'Allow', primary: true, press: { how: 'ask', terminal: 't-new', ask: 'new', option: 'allow' } }]
/// A permission request the runner ranks above everything listed.
const arrive = async page => {
  await page.evaluate(answers => window.__frame.addNeed('ask:new', -1, { answers }), allow)
  await page.waitForSelector('.g-need[data-need="ask:new"]')
  assert.equal(await page.locator('.g-need').first().getAttribute('data-need'), 'ask:new', 'it is the first row')
}
const drop = async (page, id) => {
  await page.evaluate(id => window.__frame.dropNeed(id), id)
  await page.locator(`.g-need[data-need="${id}"]`).waitFor({ state: 'detached' })
}

await test('a refused answer puts the item back and says so; the item opened since stays open', async page => {
  await refuse(page)
  await focusList(page)
  await page.keyboard.press('2')
  const note = page.locator('.g-needs-note')
  await note.waitFor()
  assert.equal(await page.locator('.g-need').count(), 5)
  assert.equal(await openId(page), 'ask:1742', 'the refusal moved the item being read')
  await note.getByRole('button').click()
  assert.equal(await openId(page), 'decision:ov-1747', 'the note leads back to it')
  assert.equal(await note.getByRole('button').count(), 0)
  await page.keyboard.press('1')
  assert.deepEqual((await writes(page)).map(w => [w.need, w.press.body]), [['decision:ov-1747', 'Run 10'], ['decision:ov-1747', 'Run 50 times']])
})

await test('the only item, refused, comes back open', async page => {
  for (const id of ['ask:1742', 'review:ov-1741', 'decision:ov-1760', 'login']) await drop(page, id)
  await refuse(page)
  await focusList(page)
  await page.keyboard.press('1')
  await page.locator('.g-needs-note').waitFor()
  assert.equal(await openId(page), 'decision:ov-1747')
  assert.equal(await page.locator('.g-needs-gone').count(), 0)
})

await test('a refused reply keeps its words, and sends them again', async page => {
  const taken = await page.evaluateHandle(() => window.__frame.runner.onWrite)
  await refuse(page)
  await focusList(page)
  await page.keyboard.press('r')
  await page.keyboard.type('Keep jobs at 20, then land')
  await page.keyboard.press('Enter')
  const note = page.locator('.g-needs-note')
  await note.waitFor()
  await note.getByRole('button').click()
  assert.equal(await openId(page), 'decision:ov-1747')
  assert.equal(await draft(page).inputValue(), 'Keep jobs at 20, then land')
  assert.equal(await focused(page), 'TEXTAREA', 'writing goes on where it stopped')
  await page.keyboard.type(' it')
  await page.evaluate(onWrite => { window.__frame.runner.onWrite = onWrite }, taken)
  await page.keyboard.press('Enter')
  await page.locator('.g-need[data-need="decision:ov-1747"]').waitFor({ state: 'detached' })
  assert.equal((await writes(page))[1].press.body, 'Keep jobs at 20, then land it')
  // Taken: its words are gone, should the same ticket ask again.
  await page.waitForFunction(() => window.__frame.store.read().ui.replies['decision:ov-1747'] === undefined)
})

await test('a higher-ranked arrival leaves the open item open: 1 answers the one being read', async page => {
  await focusList(page)
  await arrive(page)
  assert.equal(await openId(page), 'decision:ov-1747', 'the arrival took the open item\'s place')
  await page.keyboard.press('1')
  assert.deepEqual((await writes(page)).map(w => [w.need, w.press.body]), [['decision:ov-1747', 'Run 50 times']])
  assert.equal(await openId(page), 'ask:1742', 'the next one down opens')
})

await test('one item leaves as a higher-ranked one arrives: the open item keeps its place, and no row overlaps another', async page => {
  await focusList(page)
  await page.evaluate(answers => window.__frame.store.batch(() => {
    window.__frame.dropNeed('review:ov-1741')
    window.__frame.addNeed('ask:new', -1, { answers })
  }), allow)
  await page.waitForSelector('.g-need[data-need="ask:new"]')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  assert.equal(await openId(page), 'decision:ov-1747')
  const rows = await page.$$eval('.g-needs .v-row', rows => rows.map(r => r.getBoundingClientRect()).sort((a, b) => a.top - b.top).map(r => [r.top, r.bottom]))
  for (let i = 1; i < rows.length; i++) assert(Math.abs(rows[i][0] - rows[i - 1][1]) < 1, `row ${i} starts at ${rows[i][0]}, the one above ends at ${rows[i - 1][1]}`)
})

await test('a higher-ranked arrival leaves a reply being written alone', async page => {
  await focusList(page)
  await page.keyboard.press('r')
  await page.keyboard.type('Run it 20 times, then')
  await arrive(page)
  assert.equal(await focused(page), 'TEXTAREA', 'the reply lost the focus')
  await page.keyboard.type(' land')
  assert.equal(await draft(page).inputValue(), 'Run it 20 times, then land')
  // Away and back by the mouse: the words are still there, and no number key presses an answer that isn't shown.
  await page.locator('.g-need[data-need="ask:new"] .g-need-line').click()
  await page.locator('.g-need[data-need="decision:ov-1747"] .g-need-line').click()
  assert.equal(await draft(page).inputValue(), 'Run it 20 times, then land')
  await focusList(page)
  await page.keyboard.press('1')
  assert.deepEqual(await writes(page), [])
  await page.keyboard.press('r')
  assert.equal(await focused(page), 'TEXTAREA')
  await page.keyboard.press('Enter')
  assert.deepEqual((await writes(page)).map(w => [w.need, w.press.body]), [['decision:ov-1747', 'Run it 20 times, then land']])
})

await test('the open item answered on another device: nothing is open, and no key answers until one is opened', async page => {
  await focusList(page)
  await page.keyboard.press('j')
  await drop(page, 'ask:1742')
  assert.equal(await page.locator('.g-need[data-open]').count(), 0)
  assert.equal(await page.locator('.g-needs-gone').isVisible(), true)
  for (const key of ['1', '2', 'r']) await page.keyboard.press(key)
  await arrive(page)
  await page.keyboard.press('1')
  assert.deepEqual(await writes(page), [])
  assert.equal(await page.locator('.g-need[data-open]').count(), 0, 'an arrival opened itself')
  // J opens the row now in its place, Enter would too; neither opens a ticket.
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('.g-need[data-open]').count(), 1)
  assert.deepEqual(await page.evaluate(() => window.__frame.opened), [])
  assert.equal(await page.locator('.g-needs-gone').count(), 0)
  const at = await openId(page)
  await page.keyboard.press('j')
  assert.notEqual(await openId(page), at, 'J moves on again')
})

await test('the open item goes from under its focused button: the list has the focus, and J opens the next', async page => {
  await page.getByRole('button', { name: 'Run 10', exact: true }).focus()
  await drop(page, 'decision:ov-1747')
  assert.equal(await focused(page), 'listbox')
  await page.keyboard.press('j')
  assert.equal(await openId(page), 'ask:1742')
})

await test('the open item goes while its reply is being written: the next words press nothing, and come back with it', async page => {
  await focusList(page)
  await page.keyboard.press('r')
  await page.keyboard.type('Run it ')
  const item = await page.evaluate(() => window.__frame.store.read().server.need.byId.get('decision:ov-1747'))
  await drop(page, 'decision:ov-1747')
  await page.keyboard.type('j1r1')
  assert.deepEqual(await writes(page), [])
  assert.equal(await page.locator('.g-need[data-open]').count(), 0)
  await page.evaluate(item => window.__frame.addNeed(item.id, item.rank, { ...item, v: item.v + 1 }), item)
  await draft(page).waitFor()
  assert.equal(await draft(page).inputValue(), 'Run it ')
})

await test('J, K and the arrows are the reply\'s own keys while it is written', async page => {
  await focusList(page)
  await page.keyboard.press('r')
  await page.keyboard.type('jk')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('-')
  await page.keyboard.press('ArrowDown')
  assert.equal(await draft(page).inputValue(), 'j-k')
  assert.equal(await openId(page), 'decision:ov-1747')
})

// None of these may call focusList: the keys work because the list took the focus itself.
const ALL = ['decision:ov-1747', 'ask:1742', 'review:ov-1741', 'decision:ov-1760', 'login']
/// J moves on, K back, and 1 answers the first item.
const keysWork = async page => {
  await page.waitForSelector('.g-need[data-open]')
  assert.equal(await openId(page), ALL[0])
  await page.keyboard.press('j')
  assert.equal(await openId(page), ALL[1], 'J did nothing')
  await page.keyboard.press('k')
  await page.keyboard.press('1')
  assert.deepEqual((await writes(page)).map(w => w.need), [ALL[0]], '1 did nothing')
}
const board = { width: 1280, view: 'board' }
const sidebarLink = page => page.locator('.g-sidebar').last().getByRole('link', { name: /Needs you/ })

await test('loaded on Needs you, the keys work at once', keysWork)

await test('the list draws its focus ring when tabbed into, not when the screen gave it the focus', async page => {
  // The ring is on the current row, never on the list around it.
  const ring = () => page.evaluate(() => {
    const list = document.querySelector('.g-needs .v-list')
    const row = list.querySelector('.v-row[aria-selected="true"] [data-active]:not([data-active="false"])')
    return getComputedStyle(list).outlineStyle === 'none' && row ? getComputedStyle(row).outlineStyle : 'list'
  })
  assert.equal(await focused(page), 'listbox')
  assert.equal(await ring(), 'none')
  await page.keyboard.press('Shift+Tab')
  assert.notEqual(await focused(page), 'listbox')
  await page.keyboard.press('Tab')
  assert.equal(await focused(page), 'listbox')
  assert.equal(await ring(), 'solid')
})

await test('reloaded on Needs you, the keys work at once', async page => {
  await page.reload()
  await keysWork(page)
})

await test('G then I from the Board: the keys work at once', async page => {
  await page.keyboard.press('g')
  await page.keyboard.press('i')
  await keysWork(page)
}, board)

await test('Needs you in the sidebar: the keys work at once, and again when it is pressed while showing', async page => {
  await sidebarLink(page).click()
  await keysWork(page)
  await sidebarLink(page).click()
  await page.keyboard.press('j')
  assert.equal(await openId(page), ALL[2])
}, board)

await test('Needs you in the sidebar opened over the page: the keys work at once', async page => {
  await page.keyboard.press('Meta+\\')
  await page.locator('.g-sidebar-over').waitFor()
  // By the keyboard, from Board's item: that item's tooltip covers this one from the pointer.
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await page.locator('.g-sidebar-over').waitFor({ state: 'detached' })
  await keysWork(page)
}, { ...board, width: 1150 })

await test('Needs you from the palette: the keys work at once, and again when it is already showing', async page => {
  const go = async () => {
    await page.locator('.g-sidebar').getByRole('button', { name: /Search/ }).click()
    await page.getByRole('combobox', { name: 'Search commands' }).fill('Needs you')
    await page.keyboard.press('Enter')
    await page.locator('.ui-palette').waitFor({ state: 'detached' })
  }
  await go()
  await keysWork(page)
  await go()
  await page.keyboard.press('j')
  assert.equal(await openId(page), ALL[2])
}, board)

await test('the last item answered, then one arrives: the keys work on it', async page => {
  for (const id of ALL.slice(1)) await drop(page, id)
  await page.keyboard.press('1')
  await page.locator('.g-needs-empty').waitFor()
  await page.evaluate(answers => {
    window.__frame.addNeed('ask:new', 0, { answers })
    window.__frame.addNeed('ask:later', 1, { answers })
  }, allow)
  await page.locator('.g-need[data-need="ask:new"][data-open]').waitFor()
  await page.keyboard.press('j')
  assert.equal(await openId(page), 'ask:later')
  await page.keyboard.press('k')
  await page.keyboard.press('1')
  assert.deepEqual((await writes(page)).map(w => w.need), [ALL[0], 'ask:new'])
})

await test('an item that arrives takes the focus from neither the composer nor the palette', async page => {
  for (const id of ALL) await drop(page, id)
  await page.keyboard.press('Meta+j')
  await page.keyboard.type('Morn')
  await arrive(page)
  await page.keyboard.type('ing 1')
  assert.equal(await page.locator('[data-composer]').inputValue(), 'Morning 1')
  assert.deepEqual(await writes(page), [])
  // ⌘J goes back, to the list that has come since.
  await page.keyboard.press('Meta+j')
  assert.equal(await focused(page), 'listbox')
  await drop(page, 'ask:new')
  await page.keyboard.press('Meta+k')
  const search = page.getByRole('combobox', { name: 'Search commands' })
  await search.waitFor()
  await page.waitForFunction(() => document.activeElement?.closest('.ui-palette'))
  await page.keyboard.type('pl')
  await arrive(page)
  await page.keyboard.type('an')
  assert.equal(await search.inputValue(), 'plan')
  await page.keyboard.press('Escape')
  await page.locator('.ui-palette').waitFor({ state: 'detached' })
  await page.keyboard.press('1')
  assert.deepEqual((await writes(page)).map(w => w.need), ['ask:new'], 'the palette closed and the keys were dead')
})

/// Two presses in one place: as the browser counts a double-click, and as two clicks of their own.
const twice = {
  'a double-click': (page, x, y) => page.mouse.dblclick(x, y),
  'two quick clicks': async (page, x, y) => { await page.mouse.click(x, y); await page.mouse.click(x, y) },
}
const middle = async locator => {
  const b = await locator.boundingBox()
  return [b.x + b.width / 2, b.y + b.height / 2]
}
for (const [how, press] of Object.entries(twice)) {
  await test(`${how} on an answer answers one item: the next waits to be read`, async page => {
    // The same buttons in the same place on the next item.
    const answers = [{ id: 'a', title: 'Run 50 times', primary: true, press: { how: 'decide', task: 't9', body: 'next' } }]
    await page.evaluate(answers => window.__frame.addNeed('next', 0.5, { answers }), answers)
    // The same words above them too, so the second press lands on the next item's answer.
    await page.evaluate(() => window.__frame.runner.push({ kind: 'needs' }, { need: { put: [
      { ...window.__frame.store.read().server.need.byId.get('decision:ov-1747'), v: 2, body: 'next', ticketTitle: '' },
    ] } }))
    await page.waitForFunction(() => document.querySelector('.g-need[data-open] .g-need-text')?.textContent === 'next')
    const at = await middle(page.locator('.g-need[data-open] .g-need-answers .ui-button').first())
    await press(page, ...at)
    await page.waitForFunction(() => document.querySelector('.g-need[data-need="next"][data-open]'))
    // The list places the rows a frame after the next one opens, so wait for it to settle.
    await page.waitForFunction(([x, y]) => document.elementFromPoint(x, y)?.closest('.ui-button')?.textContent === 'Run 50 times', at, { timeout: 2000 })
      .catch(() => { throw new Error('the next answer is not under the pointer') })
    assert.deepEqual((await writes(page)).map(w => w.need), [ALL[0]])
    assert.equal(await focused(page), 'listbox')
    // Read, and pressed again: it answers.
    await page.waitForTimeout(600)
    await page.mouse.click(...at)
    assert.deepEqual((await writes(page)).map(w => w.need), [ALL[0], 'next'])
  })
}

await test('a double-click on a closed row opens it, and presses nothing in it', async page => {
  const [x, y] = await middle(page.locator(`.g-need[data-need="${ALL[1]}"] .g-need-line`))
  await page.mouse.dblclick(x, y)
  assert.equal(await openId(page), ALL[1])
  assert.deepEqual(await writes(page), [])
})

await test('a phone: 48 px rows without the id, 44 px answers that share its width', async page => {
  const heights = await page.$$eval('.g-need:not([data-open]) .g-need-line', rows => rows.map(r => r.getBoundingClientRect().height))
  assert(heights.every(h => h === 48), `rows are ${heights.join(', ')} px`)
  assert.equal(await page.locator('.g-need .g-key').first().isVisible(), false)
  const buttons = await page.$$eval('.g-need[data-open] .ui-button', b => b.map(x => x.getBoundingClientRect().height))
  assert(buttons.every(h => h === 44), `answers are ${buttons.join(', ')} px`)
  // Each line of answers starts and ends where the text over it does.
  const { lines, from, to } = await page.locator('.g-need[data-open] .g-need-answers').evaluate(box => {
    const lines = {}
    for (const b of box.children) { const r = b.getBoundingClientRect(); (lines[r.top] ??= []).push([Math.round(r.left), Math.round(r.right)]) }
    const { left, right } = box.getBoundingClientRect()
    return { lines: Object.values(lines), from: Math.round(left), to: Math.round(right) }
  })
  for (const line of lines) assert.deepEqual([line[0][0], line.at(-1)[1]], [from, to])
}, PHONE)

// How far the open item's glyph, id, note and age sit from the middle of its title's first line.
const offFirstLine = page => page.locator('.g-need[data-open] .g-need-line').evaluate(line => {
  const middle = box => box.top + box.height / 2
  const text = document.createRange()
  text.selectNodeContents(line.querySelector('.g-title'))
  const first = middle(text.getClientRects()[0])
  return [...line.querySelectorAll('.ui-status, .g-key, .g-need-meta, .g-age')].filter(n => n.getClientRects().length)
    .map(n => ({ what: n.getAttribute('class'), off: middle(n.getBoundingClientRect()) - first }))
})
async function onFirstLine(page, id) {
  const parts = await offFirstLine(page)
  assert(parts.length >= 2, 'the glyph and the age are here, or this checks nothing')
  assert(parts.every(p => Math.abs(p.off) <= 1), `${id}'s parts are off its title's first line: ${JSON.stringify(parts)}`)
}

// Beside the docked orchestrator the open item's title wraps: it is the question being answered (ov-2025).
for (const [width, colorScheme, touch = false] of [[744, 'light'], [768, 'light'], [768, 'dark'], [1024, 'light'], [1024, 'dark'], [1024, 'light', true], [1280, 'light'], [1280, 'dark'], [390, 'light'], [390, 'dark']]) {
  await test(`at ${width}, ${colorScheme}${touch ? ', by touch' : ''}, the open item's title is whole, also with Reply open; a closed row has at most two`, async page => {
    const cut = () => page.locator('.g-need[data-open] .g-title').evaluate(n => n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight)
    const line = page.locator('.g-need[data-open] .g-need-line')
    const row = width < 1000 ? 48 : touch ? 44 : 36
    const check = async (id, name) => {
      assert.equal(await openId(page), id)
      assert.equal(await cut(), false, `${id}'s title is cut`)
      const inside = await line.evaluate(n => { const [box, title] = [n, n.querySelector('.g-title')].map(x => x.getBoundingClientRect()); return title.top >= box.top + 7 && title.bottom <= box.bottom - 7 })
      assert.equal(inside, true, `${id}'s line grows with its title`)
      await onFirstLine(page, id)
      assert.deepEqual(await offRows(page, row), [])
      if (out) await page.screenshot({ path: join(out, `open-${name}-${width}-${colorScheme}${touch ? '-touch' : ''}.png`) })
    }
    await check(ALL[0], 'question')
    await focusList(page)
    await page.keyboard.press('r')
    await page.getByRole('textbox', { name: 'Your reply' }).waitFor()
    await check(ALL[0], 'reply')
    await page.locator(`.g-need[data-need="${ALL[3]}"] .g-need-line`).click()
    await check(ALL[3], 'approve')
    // The long one is over a line here, or this checks nothing.
    assert((await line.boundingBox()).height > row, 'the long title takes more than one line')
    // A title of two lines at every width, with a note, on an item that takes a reply.
    await page.evaluate(id => window.__frame.runner.push({ kind: 'needs' }, { need: { put: [{
      id, v: 2, text: '', runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: 0, since: Date.now() - 6 * 60_000, counted: true, glyph: 'ask', answers: [],
      key: 'ov-1747', about: 'Decision on', ticket: 'ov-1747', task: 't1747', meta: '+1,140 −612', body: 'It takes about 25 minutes.', reply: { task: 't1747' },
      title: 'Run the dead-hold test 50 times on studio, or 10 times here and the rest after the landing queue is empty?',
    }] } }), ALL[0])
    await page.locator(`.g-need[data-need="${ALL[0]}"] .g-need-line`).click()
    await focusList(page)
    await page.keyboard.press('r')
    await page.getByRole('textbox', { name: 'Your reply' }).waitFor()
    await check(ALL[0], 'long-reply')
    assert((await line.boundingBox()).height > row, 'the long title takes more than one line with Reply open')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  }, { width, height: 1024, colorScheme, touch })
}

// An open item whose title fits on one line keeps the closed row's height, also with
// Reply open: only a wrapped title grows its line (ov-2025).
for (const [width, colorScheme, touch = false] of [[390, 'light'], [390, 'dark'], [1024, 'light'], [1024, 'dark'], [1280, 'light'], [1280, 'dark'], [1024, 'light', true]]) {
  await test(`at ${width}, ${colorScheme}${touch ? ', by touch' : ''}, an open one-line title is as tall as a closed row, also with Reply open`, async page => {
    const row = width < 1000 ? 48 : touch ? 44 : 36
    // Short enough for one line at 390 px in any font (ov-2069).
    await page.evaluate(id => window.__frame.addNeed(id, 0, { v: 2, key: 'ov-1747', title: 'Run it again?', reply: { task: 't1747' } }), ALL[0])
    await page.locator('.g-need[data-open] .g-title', { hasText: 'Run it again?' }).waitFor()
    const check = async () => {
      const lines = await page.locator('.g-need[data-open] .g-title').evaluate(n => {
        const text = document.createRange()
        text.selectNodeContents(n)
        return new Set([...text.getClientRects()].map(r => r.top)).size
      })
      assert.equal(lines, 1, 'the title is on one line here, or this checks nothing')
      assert.equal((await page.locator('.g-need[data-open] .g-need-line').boundingBox()).height, row)
      assert.deepEqual(await offRows(page, row), [])
      await onFirstLine(page, 'the open item')
    }
    await check()
    await focusList(page)
    await page.keyboard.press('r')
    await page.getByRole('textbox', { name: 'Your reply' }).waitFor()
    await check()
    if (out) await page.screenshot({ path: join(out, `oneline-reply-${width}-${colorScheme}${touch ? '-touch' : ''}.png`) })
  }, { width, height: 844, colorScheme, touch })
}

// An empty reply's hint is the browser's muted placeholder, as the DOM
// screen's was, not the field's text colour (ov-2005): read off a plain
// textarea outside the shared screen, in both themes.
for (const colorScheme of ['light', 'dark']) {
  await test(`${colorScheme}: an empty reply's hint is the browser's placeholder`, async page => {
    await focusList(page)
    await page.keyboard.press('r')
    const field = page.getByRole('textbox', { name: 'Your reply' })
    await field.waitFor()
    const [hint, text, browsers] = await field.evaluate(el => {
      const plain = document.body.appendChild(document.createElement('textarea'))
      plain.placeholder = 'x'
      const colours = [getComputedStyle(el, '::placeholder').color, getComputedStyle(el).color, getComputedStyle(plain, '::placeholder').color]
      plain.remove()
      return colours
    })
    assert.notEqual(hint, text, 'the hint is drawn in the text colour, as though typed')
    assert.equal(hint, browsers, 'the hint is not the browser\'s placeholder colour')
  }, { width: 1280, colorScheme })
}

// Each width and theme: nothing scrolls sideways, and a screenshot beside ov-1751's;
// then one of the reply open and empty (R), the hint showing.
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
      await focusList(page)
      await page.keyboard.press('r')
      await page.getByRole('textbox', { name: 'Your reply' }).waitFor()
      await page.screenshot({ path: join(out, `needs-replyempty-${name}-${colorScheme}.png`) })
    }, { ...size, colorScheme })
  }
}

await browser.close()
finish(failures)
