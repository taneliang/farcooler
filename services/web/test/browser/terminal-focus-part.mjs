#!/usr/bin/env node
// A terminal takes the focus as it opens and again when the runner answers its
// attach, and never from what someone is using by then (ov-2196): ⌘K's palette,
// or a draft while a dropped connection comes back. The app's own terminal and
// palette in Chromium, over a runner that answers when told to.
//
//   node test/browser/layout-check.mjs page --part terminal-focus

import assert from 'node:assert/strict'

import { build } from 'esbuild'
import { finish, openChromium } from './journey.mjs'
import { styles } from '../../scripts/styles.mjs'

const bundle = await build({
  entryPoints: ['test/browser/terminal-focus-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const origin = 'https://focus.test'
const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head>'
  + '<body><div id="root"></div><div id="terminal"></div><script type="module" src="/focus.js"></script></body></html>'
const browser = await openChromium()
const failures = []

async function check(name, run) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  try {
    await context.route(origin + '/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/focus.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: styles() })
      return route.fulfill({ contentType: 'text/html', body: html })
    })
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    await page.goto(origin + '/')
    await page.locator('#row').waitFor()
    const inTerminal = page.locator('#terminal .xterm-helper-textarea:focus')
    await run({
      page,
      inTerminal: () => inTerminal.waitFor({ state: 'attached' }),
      /// The runner answers the attach, and the terminal has done all it does then.
      answer: async () => {
        await page.waitForFunction(() => __focus.asked())
        await page.evaluate(() => __focus.answer())
        await page.locator('#terminal[data-attached="true"]').waitFor({ state: 'attached' })
      },
      sent: () => page.evaluate(() => __focus.sent()),
    })
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(`${name}: ${error.message}`)
  } finally {
    await context.close()
  }
}

await check('a terminal opened takes the focus, and what is typed', async ({ page, inTerminal, answer, sent }) => {
  await page.click('#row')
  await inTerminal()
  await answer()
  await inTerminal()
  await page.keyboard.type('ls')
  assert.equal(await sent(), 'ls')
})

await check('the palette opened before the runner answers keeps the focus', async ({ page, answer, sent }) => {
  await page.click('#row')
  await page.click('#palette')
  await page.locator('.ui-palette-input:focus').waitFor()
  await answer()
  await page.keyboard.type('open')
  assert.equal(await page.inputValue('.ui-palette-input'), 'open')
  assert.equal(await sent(), '')
})

await check('a terminal opened from the palette takes the focus', async ({ page, inTerminal, answer, sent }) => {
  await page.click('#palette')
  await page.locator('.ui-palette-input:focus').waitFor()
  await page.keyboard.press('Enter')
  await answer()
  await page.locator('.ui-palette').waitFor({ state: 'detached' })
  await inTerminal()
  await page.keyboard.type('ls')
  assert.equal(await sent(), 'ls')
})

await check('a draft being written keeps the focus when the connection comes back', async ({ page, answer, sent }) => {
  await page.click('#row')
  await answer()
  await page.click('#draft')
  await page.evaluate(() => __focus.resume())
  await answer()
  await page.keyboard.type('words')
  assert.equal(await page.inputValue('#draft'), 'words')
  assert.equal(await sent(), '')
})

await browser.close()
finish(failures)
