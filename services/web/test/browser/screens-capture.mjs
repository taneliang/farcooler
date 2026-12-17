#!/usr/bin/env node
// Photographs the screens and dialogs that no other capture draws (ov-1741):
// status, Open Your Runners, Add a New Runner, Connect, enrollment, the code comparison, Join,
// Devices, Sign Out, Saved Copies, the view's changes, the banners, and Start
// Work and Commands. Each is index.html's own markup under the real
// stylesheets and shell, filled with sample words, at 1280 and 320 px in light
// and dark, so a change to the shared tokens or components can be compared
// before and after. The run fails if a page scrolls sideways or throws.
//
//   node test/browser/screens-capture.mjs OUT_DIR
//
// Chromium comes from playwright-core (CHROME_PATH overrides it).

import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { harnessHtml, styles } from '../../scripts/styles.mjs'

const out = resolve(process.argv[2] ?? 'screen-shots')
mkdirSync(out, { recursive: true })
const origin = 'https://screens.test'
const html = harnessHtml().replaceAll('{{app.css}}', '/app.css').replaceAll('{{app.js}}', '/screens.js')
const css = styles().toString()
const bundle = await build({ entryPoints: ['test/browser/shell-harness.ts'], bundle: true, write: false, format: 'esm', logLevel: 'error' })
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })

/// Run in the page: show one full-page screen (`section`) or one dialog.
function arrange(name) {
  const $ = id => document.getElementById(id)
  const say = (id, words) => { const el = $(id); el.textContent = words; el.hidden = false }
  const show = id => { for (const s of ['status', 'runners', 'door', 'connect', 'enroll', 'compare', 'join', 'work']) $(s).hidden = s !== id }
  const open = id => $(id).showModal()
  const row = (list, title, detail, action) => {
    const li = document.createElement('li')
    const strong = document.createElement('strong')
    strong.textContent = title
    const span = document.createElement('span')
    span.textContent = detail
    li.append(strong, span)
    if (action) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'quiet'
      b.textContent = action
      li.append(b)
    }
    $(list).append(li)
  }
  switch (name) {
    case 'status':
      show('status')
      say('status-title', 'Far Cooler couldn’t reach studio')
      say('status-detail', 'The runner didn’t answer. Check that it is awake and connected, then try again.')
      say('status-action', 'Try Again')
      $('status-cancel').hidden = false
      break
    case 'runners':
      show('runners')
      $('unenrolled').hidden = false
      row('unenrolled-list', 'build-box', 'Last seen 3 hours ago', 'Open in This Browser')
      break
    case 'door':
      show('door')
      say('door-title', 'Add a New Runner')
      say('door-lead', 'For a computer that isn’t in your account yet. You do this once for each computer.')
      $('door-install').hidden = false
      say('join-where', 'Run this in a terminal on the runner:')
      say('join-command', 'farcooler-canary join fcj1Ab3xAb3xAb3xAb3xAb3xAb3xAb3xAb3xAb3x')
      $('join-copy').disabled = false
      say('join-fingerprint', 'SHA256:2pXn1m0rY8sUuYkq0aVQ5k6m8T0wPz3sJ2u7bN9cD4E')
      break
    case 'connect':
      show('connect')
      $('connect-asking').hidden = false
      say('connect-name', 'studio')
      say('connect-origin', 'Asked from Singapore, 3 minutes ago.')
      say('connect-does', 'Connecting lists this runner in your account and lets it send you notifications.')
      break
    case 'enroll':
      show('enroll')
      say('offer-fingerprint', 'SHA256:2pXn1m0rY8sUuYkq0aVQ5k6m8T0wPz3sJ2u7bN9cD4E')
      $('enroll-back').hidden = false
      break
    case 'compare':
      show('compare')
      say('compare-code', '482 913')
      $('compare-passkey').hidden = false
      break
    case 'join':
      show('join')
      say('join-title', 'Join this browser?')
      say('join-detail', 'This browser will open these runners.')
      row('join-runners', 'studio', '', '')
      $('join-passkey').hidden = false
      break
    case 'devices':
      open('devices')
      say('devices-detail', 'Devices that open studio.')
      row('devices-list', 'Safari on iPhone', 'Last seen 2 hours ago', 'Remove')
      row('devices-list', 'Firefox at home', 'Last seen yesterday', 'Remove')
      break
    case 'sign-out':
      open('sign-out')
      say('sign-out-title', 'Couldn’t sign out cleanly')
      say('sign-out-detail', 'This browser couldn’t tell studio it is leaving.')
      say('sign-out-retry', 'Try Again')
      say('sign-out-anyway', 'Sign Out Anyway')
      break
    case 'saved-copies': {
      const dialog = $('saved-copies')
      dialog.innerHTML = '<div class="account-bar"><h2>Saved Copies</h2><button class="quiet" type="button">Close</button></div><p>Recovery copies saved with your passkeys.</p><ul><li><p>This browser’s passkey</p><code>c2f9a1b7d4e8f0a6b3c5d7e9f1a2b4c6</code><button class="quiet danger" type="button">Clear Copy</button></li></ul>'
      open('saved-copies')
      break
    }
    case 'changes':
      $('work-changes-title').textContent = 'Changes in ov-1741-glacier-tokens'
      $('work-changes').querySelector('pre').textContent = ' services/web/src/client/tokens.css | 120 +++++-----\n services/web/src/client/app.css    |  88 ++++---'
      open('work-changes')
      break
    case 'banners':
      for (const id of ['update', 'notify-invite', 'copy-note']) $(id).hidden = false
      say('copy-note-text', 'Copied the command.')
      $('link-note').hidden = false
      say('link-title', 'Lost the connection to studio')
      say('link-detail', 'Far Cooler is trying again.')
      $('link-action').hidden = false
      break
    case 'start-work':
      document.getElementById('show-start-work').click()
      break
    case 'commands':
      document.getElementById('show-commands').click()
      break
  }
}

const SCREENS = ['status', 'runners', 'door', 'connect', 'enroll', 'compare', 'join', 'devices', 'sign-out', 'saved-copies', 'changes', 'banners', 'start-work', 'commands']
const failures = []
for (const scheme of ['light', 'dark']) {
  for (const width of [1280, 320]) {
    for (const name of SCREENS) {
      const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme, isMobile: width < 500 })
      await context.route(origin + '/**', route => {
        const path = new URL(route.request().url()).pathname
        if (path === '/screens.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
        if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: css })
        return route.fulfill({ contentType: 'text/html', body: html })
      })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      await page.goto(origin + '/')
      await page.locator('.g-shell[data-workspace]').waitFor()
      await page.evaluate(arrange, name)
      const wide = await page.evaluate(() => document.scrollingElement.scrollWidth)
      if (wide > width) failures.push(`${name} ${scheme} ${width}: ${wide} px wide`)
      if (errors.length) failures.push(`${name} ${scheme} ${width}: ${errors.join('; ')}`)
      await page.screenshot({ path: join(out, `${name}-${scheme}-${width}.png`) })
      await context.close()
    }
  }
}
await browser.close()
if (failures.length) {
  console.error(failures.join('\n'))
  process.exit(1)
}
console.log(`screens-capture: ${SCREENS.length} screens`)
