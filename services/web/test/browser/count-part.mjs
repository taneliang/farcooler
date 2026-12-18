#!/usr/bin/env node
// One Needs-you count, and one question at a time (ov-1933), in Chromium over the real stylesheets and
// frame-harness.tsx, with a runner that has a ticket ready for review. The words and rows are the core's own:
// ../fixtures/core-needs.json is what glacier_shell.rs and glacier_board.rs make for it, and fail if it drifts.
//
// - the sidebar, the tab bar and the Board's Needs you group say the same number;
// - the open item says its question once (the row's title, then what comes after it) and a question from the
//   CLI is named by its ticket: "wo-1 asks", in the pane's card.
//
//   node test/browser/walk-needs-you.mjs count [--shots DIR]
//
// With a directory it saves the Needs you page and the Board at 1280 and 390 px.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { build } from 'esbuild'
import { finish, openChromium, shots } from './journey.mjs'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const out = shots()
const core = JSON.parse(readFileSync(new URL('../fixtures/core-needs.json', import.meta.url), 'utf8'))
const bundle = await build({
  entryPoints: ['test/browser/frame-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://count.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }\n.g-composer { flex: none; padding: var(--sp-3); } .g-composer textarea { width: 100%; box-sizing: border-box; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/frame.js; style-src 'self'; img-src data:`
const browser = await openChromium()
const failures = []

async function open(view, size) {
  const context = await browser.newContext({ viewport: size, reducedMotion: 'reduce' })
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
  await page.goto(`${origin}/?workspace=w&view=${view}`)
  await page.waitForFunction(() => window.__frame?.ready)
  // The runner is the one the core described: its tickets and its Needs you, and nothing else.
  await page.evaluate(core => {
    const { runner, store } = window.__frame
    const { server } = store.read()
    runner.push({ kind: 'needs' }, { need: { drop: [...server.need.byId.keys()] } })
    runner.push({ kind: 'board', workspace: 'w' }, { ticket: { drop: [...server.ticket.byId.keys()] } })
    runner.push({ kind: 'needs' }, core.needs)
    runner.push({ kind: 'board', workspace: 'w' }, { ticket: core.board.ticket.put.length ? { put: core.board.ticket.put } : {} })
  }, core)
  if (view === 'needs') {
    // The first item opened was the old runner's, and it left; open the first of this one's.
    await page.locator('.g-need[data-need="decision:wo-1"] .g-need-line').click()
    await page.waitForSelector('.g-need[data-open]')
  } else await page.waitForSelector('.g-group[data-group="needs"]')
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  return { context, page, problems }
}

async function test(name, view, size, run) {
  const { context, page, problems } = await open(view, size)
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

const text = (page, selector) => page.locator(selector).first().innerText().then(t => t.replace(/\s+/g, ' ').trim())

for (const [width, size] of [['1280', { width: 1280, height: 800 }], ['390', { width: 390, height: 844 }]]) {
  const phone = width === '390'
  await test(`${width}: the Board's Needs you group, ${phone ? 'the tab bar' : 'the sidebar'} and the count agree`, 'board', size, async page => {
    const group = Number(await text(page, '.g-group[data-group="needs"] .g-group-count'))
    const shown = Number(await text(page, phone ? '.g-tab-count' : '.ui-sidebar-count'))
    assert.equal(group, 2, 'the ticket in review is in the group')
    assert.equal(shown, group)
    if (out) await page.screenshot({ path: join(out, `board-${width}.png`) })
  })
  await test(`${width}: the open item says its question once`, 'needs', size, async page => {
    const open = page.locator('.g-need[data-open]')
    const body = await open.innerText()
    assert.equal(body.split('Run the deployment checks?').length - 1, 1, `the question is said once in: ${body}`)
    assert.match(body, /They take 4 minutes\./)
    if (out) await page.screenshot({ path: join(out, `needs-open-${width}.png`) })
  })
}

await test('1280: the pane names the CLI\'s question by its ticket', 'board', { width: 1280, height: 800 }, async page => {
  assert.equal(await text(page, '.g-question-who'), 'wo-1 asks')
  if (out) await page.screenshot({ path: join(out, 'board-asks-1280.png') })
})

await browser.close()
finish(failures)
