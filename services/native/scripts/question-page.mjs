#!/usr/bin/env node
// A ticket opened for a question is one page that scrolls (ov-2362), in the app's web export on the stand-in runner, in
// headless Chromium: at the open iPhone Duo's sizes, folded, an iPad's, a phone's and a Mac's, with a question as long as
// ov-2332's (9,700 characters, 51 line breaks) and the connection lost, which the page then says over it.
//
//   npx expo export --platform web --output-dir DIR
//   node scripts/question-page.mjs DIR --out SHOTS [--look android] [--text largest] [--only REGEX]
//
// The stand-in has neither a long question nor a connection to lose, so both are put in the script as it is served.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'

const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('playwright-core')
const said = (name, or) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : or
const dir = resolve(process.argv[2]), out = resolve(said('--out')), look = said('--look', 'ios'), only = new RegExp(said('--only', '')), text = said('--text', null)
mkdirSync(out, { recursive: true })

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' }
const server = createServer((req, res) => {
  let path = join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname))
  if (!path.startsWith(dir) || !extname(path) || !existsSync(path)) path = join(dir, 'index.html')
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {})

const side = { width: 951, height: 669, insets: { right: 84, bottom: 21 }, fold: { x: 455.5, y: 0, width: 40, height: 669, active: false } }
const SIZES = {
  'duo-side': side,
  'duo-upright': { width: 669, height: 951, insets: { top: 24, bottom: 21 }, fold: { x: 0, y: 455.5, width: 669, height: 40, active: false } },
  'duo-folded': { width: 466, height: 678, insets: { left: 84, bottom: 21 } },
  ipad: { width: 820, height: 1180, insets: { top: 24, bottom: 20 } },
  'ipad-turned': { width: 1180, height: 820, insets: { top: 24, bottom: 20 } },
  iphone: { width: 402, height: 874, insets: { top: 62, bottom: 34 } },
  mac: { width: 1440, height: 900, insets: {} },
  'mac-narrow': { width: 760, height: 700, insets: {} },
}

const ENDS = 'loses the archive until ov-1950 lands.', LAST = 'These are the last words of the question.'
const PART = 'Each reviewer runs only the tests that the change can reach, and the whole suite runs once as it lands. '
const LONG = `${ENDS}${Array.from({ length: 25 }, (_, i) => `\\n\\nPart ${i + 1}. ${PART.repeat(4).slice(0, 375)}`).join('')}\\n\\n${LAST}`
const LOST = "Can't reach carson. Trying again in a moment."

const failures = []
async function walk(name, title, { lost, long, quiet = 'long' }, run) {
  if (!only.test(`${name}: ${title}`)) return
  const { width, height, insets, fold } = SIZES[name]
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 })
  context.setDefaultTimeout(8000)
  const page = await context.newPage(), cdp = await context.newCDPSession(page), errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0, ...insets } })
    await page.addInitScript(([look, quiet, fold, text]) => { localStorage.setItem('fc.look', look); localStorage.setItem('fc.quiet', quiet); if (text) localStorage.setItem('fc.text', text); if (fold) localStorage.setItem('fc.fold', fold) }, [look, quiet, fold && JSON.stringify(fold), text])
    const put = { long: 0, lost: 0 }
    await page.route(/\.js(\?|$)/, async route => {
      const response = await route.fetch()
      let body = await response.text()
      if (long) body = body.replaceAll(ENDS, () => { put.long++; return LONG })
      if (lost) body = body.replace(/line:null,waits:!1,spins:!0/g, () => { put.lost++; return `line:${JSON.stringify(LOST)},waits:!1,spins:!1` })
      await route.fulfill({ response, body })
    })
    await page.goto(`http://127.0.0.1:${server.address().port}/needs`)
    await page.getByTestId('nav-Needs').waitFor({ state: 'attached', timeout: 60_000 })
    assert.ok((!long || put.long) && (!lost || put.lost), `the page as it is served has what this puts in: ${JSON.stringify(put)}`)
    if (lost) await page.getByTestId('connection').filter({ visible: true }).first().waitFor()
    // With one group its rows have no head, and the first was over the workspace's name.
    const over = await page.evaluate(() => {
      const on = [...document.querySelectorAll('[data-testid="needs-workspace"]')].find(each => each.getClientRects().length), words = document.createRange(), list = on.closest('[data-testid="column-list"]')
      words.selectNodeContents(on)
      const { left, right, top, bottom } = words.getBoundingClientRect(), hides = each => list.contains(each) && !/, 0\)$|transparent/.test(getComputedStyle(each).backgroundColor)
      const over = [top + 1, bottom - 1].flatMap(y => { const all = document.elementsFromPoint((left + right) / 2, y), at = all.findIndex(each => on.contains(each)); return all.slice(0, at).filter(hides) })
      return over.length ? over.map(each => each.textContent.slice(0, 60)) : null
    })
    assert.equal(over, null, 'the workspace\'s name is covered')
    await page.getByTestId('column-list').getByRole('button', { name: /^Keep the old Plan screen/ }).first().tap()
    await page.getByTestId('need-page').filter({ visible: true }).getByText('Keep the old Plan screen').waitFor()
    // With one column the page says it itself, once the loss has lasted.
    if (lost) await page.getByTestId('connection').filter({ visible: true }).last().waitFor()
    await page.waitForTimeout(500)
    await run(page, async what => { await page.evaluate(() => document.scrollingElement.scrollTo(0, 0)); await page.screenshot({ path: join(out, `${name}-${what}${look === 'ios' ? '' : `-${look}`}${text ? `-${text}` : ''}.png`) }) })
    assert.deepEqual(errors, [])
    console.log(`ok   ${name}: ${title}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${title}: ${String(error.message).split('\n').slice(0, 10).join(' ')}`)
    await page.screenshot({ path: join(out, `FAIL-${name}-${title.replace(/\W+/g, '-')}.png`) })
  }
  await context.close()
}

/// What is on show of the page, read off it.
const seen = page => page.evaluate(() => {
  const on = (id, under = document) => [...under.querySelectorAll(`[data-testid="${id}"]`)].filter(each => each.getClientRects().length && each.checkVisibility({ visibilityProperty: true }))
  const box = node => { if (!node) return null; const { top, bottom, left, right } = node.getBoundingClientRect(); return { top, bottom, left, right } }
  const list = on('ticket-activity').at(-1), view = box(list)
  // A button is on show where the browser says it is what a finger there meets, top and foot.
  const met = node => { const { top, bottom, left, right } = node.getBoundingClientRect(); return top >= view.top && bottom <= innerHeight && [top + 3, bottom - 3].every(y => { const hit = document.elementFromPoint((left + right) / 2, y); return !!hit && (node.contains(hit) || hit.contains(node)) }) }
  const scrolls = [...list.querySelectorAll('*')].filter(each => /auto|scroll/.test(getComputedStyle(each).overflowY) && each.scrollHeight > each.clientHeight + 1)
  let over = 0
  for (let at = list.parentElement; at; at = at.parentElement) if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight + 1) over++
  return {
    view, y: list.scrollTop, total: list.scrollHeight, scrolls: scrolls.length + over, tabs: box(on('ticket-tab-activity').at(-1)), stuck: box(on('ticket-tabs').at(-1)), foot: on('answers-foot').length, card: box(on('connection').at(-1)),
    page: box(on('ticket-field').at(-1)),
    answers: ['Keep it', 'Drop it now'].map(label => [...document.querySelectorAll('[role="button"], button')].filter(each => each.textContent === label && each.checkVisibility({ visibilityProperty: true }) && met(each)).map(each => each.getAttribute('aria-disabled') === 'true' || each.disabled)),
    text: [...document.querySelectorAll('[data-testid="ticket-activity"], [data-testid="answers-foot"]')].filter(each => each.getClientRects().length).map(each => each.innerText).join('\n'),
  }
})
const scrollTo = async (page, y) => { await page.getByTestId('ticket-activity').filter({ visible: true }).last().evaluate((node, y) => { node.scrollTop = y }, y); await page.waitForTimeout(350) }

const LINES = /(?:Note|Line) (\d+):/
/// Each size has pages of its own, and three go at once.
const sizes = Object.keys(SIZES)
const each = async () => { for (let name; (name = sizes.shift());) await size(name) }
const size = async name => {
  await walk(name, 'a long question, the connection lost', { lost: true, long: true }, async (page, shoot) => {
    const answered = (is, where) => assert.deepEqual(is.answers, [[true], [true]], `${where}: both answers are in view once, and off: ${JSON.stringify({ ...is, text: undefined })}`)
    const first = await seen(page)
    await shoot('opened')
    answered(first, 'as it opens')
    assert.ok(first.text.includes('Not connected') || /connect/i.test(first.text), `why they are off is said: ${first.text.slice(-200)}`)
    assert.equal(first.scrolls, 0, 'no scroll box inside another')
    const all = page.getByTestId('need-all').filter({ visible: true })
    await all.tap()
    await page.waitForTimeout(300)
    const whole = await seen(page)
    await shoot('whole')
    assert.ok(whole.text.includes('These are the last words'), 'all of it is there')
    assert.ok(whole.total > first.total + 1000, `it is longer: ${first.total} to ${whole.total}`)
    assert.equal(await all.count(), 0)
    // All the way down it, and no further: one is the page's own, or its foot's, and never both.
    const end = await page.getByTestId('ticket-top').filter({ visible: true }).evaluate(node => node.getBoundingClientRect().height)
    for (let y = 0; y < end - (whole.view.bottom - whole.view.top); y += 250) { await scrollTo(page, y); answered(await seen(page), `read ${y} points down`) }
    // Past it the tabs stop at the top, and the Activity has the rest.
    const { stuck } = await seen(page)
    await scrollTo(page, (await seen(page)).y + stuck.top - whole.view.top + 150)
    const under = await seen(page)
    await shoot('activity')
    assert.equal(under.foot, 0, 'the answers leave the Activity its room')
    assert.ok(Math.abs(under.stuck.top - under.view.top) <= 1, `the tabs stay at the top: ${under.stuck.top}, of ${under.view.top}`)
    const activity = under.view.bottom - under.stuck.bottom, tall = under.page.bottom - under.card.top
    console.log(`     ${name}: the page is ${Math.round(tall)} tall with the connection's card, and the Activity ${Math.round(activity)}, ${Math.round(activity / tall * 100)}%`)
    assert.ok(activity >= tall / 2, `the Activity has ${activity} of ${tall}`)
    await scrollTo(page, 1e6)
    assert.match((await seen(page)).text, LINES)
    await shoot('newest')
  })
  await walk(name, 'one question, the connection lost', { lost: true, long: false, quiet: 'one' }, async (page, shoot) => shoot('one'))
  await walk(name, 'a short question, connected', { lost: false, long: false }, async (page, shoot) => {
    const is = await seen(page)
    await shoot('short')
    if (text) assert.deepEqual(is.answers, [[false], [false]], 'both answers are in view')
    else assert.deepEqual([is.answers, is.foot, await page.getByTestId('need-all').count()], [[[false], [false]], 0, 0], `it is whole, and its answers in their own place: ${JSON.stringify({ ...is, text: undefined })}`)
    assert.ok(!is.text.includes('Note 1:'), 'only the newest of the Activity at first')
    await page.getByTestId('ticket-earlier').filter({ visible: true }).tap()
    await page.waitForTimeout(400)
    assert.ok((await seen(page)).text.includes('Note 1:'), 'the earlier ones, once asked for')
    // What is sent is at the newest, and in view.
    await page.getByTestId('ticket-box').filter({ visible: true }).fill('A note of mine')
    await page.getByTestId('ticket-send').filter({ visible: true }).tap()
    await page.waitForTimeout(700)
    const sent = await page.getByTestId('outgoing').filter({ visible: true }).last().boundingBox(), { view, y, total } = await seen(page)
    await shoot('sent')
    assert.ok(sent.y >= view.top && sent.y + sent.height <= view.bottom + 1, `the sent note at ${sent.y}, in ${view.top} to ${view.bottom}`)
    assert.ok(y + view.bottom - view.top >= total - 2, 'at the end of the page')
  })
}
await Promise.all([each(), each(), each()])
await browser.close()
server.close()
if (failures.length) { console.log(`failed: ${[...new Set(failures)].join(', ')}`); process.exit(1) }
