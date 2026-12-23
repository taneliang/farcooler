#!/usr/bin/env node
// The component gallery (ov-1741) in Chromium, under the app's strict style
// policy:
//
// - every component with input states shows hover, focus, active, disabled and
//   loading, and each looks different from rest;
// - Menu, Tabs, Dialog, Command Palette, Select, Tooltip and Toast answer the
//   keyboard, and focus comes back to the opener;
// - at 1280 and 390 px, light and dark: no sideways scroll, no console error,
//   and no CSP violation.
//
//   node test/browser/layout-check.mjs page --part gallery [--shots DIR] [--html FILE]
//
// --html writes the gallery as one self-contained page to open by hand.
// Chromium comes from playwright-core (CHROME_PATH overrides it).

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'
import { finish, flag, openChromium, shots } from './journey.mjs'
import { styles } from '../../scripts/styles.mjs'
import { SPRITE } from '../../scripts/sprite.mjs'

const htmlOut = flag('--html')
const out = shots()

const bundle = await build({
  entryPoints: ['test/browser/gallery-harness.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
// The app's stylesheet, then the page's own layout.
const css = `${styles()}\n${readFileSync('test/browser/gallery.css', 'utf8')}`
const page_ = (head, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler components</title>${head}</head><body>${readFileSync(SPRITE, 'utf8')}<div id="gallery"></div>${body}</body></html>`
if (htmlOut) {
  writeFileSync(htmlOut, page_(`<style>${css}\n:root, body { height: auto; } body { display: block; }</style>`,
    `<script type="module">${script.replaceAll('</script', '<\\/script')}</script>`))
}

const origin = 'https://gallery.test'
const html = page_('<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/page.css">', '<script type="module" src="/gallery.js"></script>')
const csp = `default-src 'none'; script-src ${origin}/gallery.js; style-src 'self'; img-src data:`
const browser = await openChromium()
const failures = []

async function test(name, run, { width = 1280, colorScheme = 'light' } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, reducedMotion: 'reduce' })
  await context.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/gallery.js') return route.fulfill({ contentType: 'text/javascript', body: script })
    // The app sets body to fill the window; this page scrolls.
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: styles().toString() })
    if (path === '/page.css') return route.fulfill({ contentType: 'text/css', body: `html, body { height: auto; } body { display: block; }\n${readFileSync('test/browser/gallery.css', 'utf8')}` })
    return route.fulfill({ contentType: 'text/html', body: html, headers: { 'content-security-policy': csp } })
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  page.setDefaultTimeout(5000)
  try {
    await page.goto(origin + '/')
    await page.locator('#button').waitFor()
    await run(page, context)
    assert.deepEqual(errors, [], 'the page reported errors')
    console.log('ok  ', name)
  } catch (e) {
    failures.push(name)
    console.error('FAIL', name, '-', e.message)
  } finally {
    await context.close()
  }
}

const PSEUDO = { hover: ['hover'], focus: ['focus', 'focus-visible'], active: ['hover', 'active'] }
const LOOK = ['backgroundColor', 'color', 'borderTopColor', 'outlineStyle', 'outlineWidth', 'opacity', 'cursor']

/// Force each hover, focus and active specimen's pseudo-class, as DevTools does.
async function forceStates(page, context) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
  const parts = await page.$$eval('.g-specimen', els => els.map(el => el.dataset.part))
  for (const [state, forcedPseudoClasses] of Object.entries(PSEUDO)) {
    for (const part of new Set(parts)) {
      const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: `.g-specimen[data-state="${state}"][data-part="${part}"] ${part}` })
      for (const nodeId of nodeIds) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses })
    }
  }
}

for (const colorScheme of ['light', 'dark']) {
  await test(`every state looks different from rest, ${colorScheme}`, async (page, context) => {
    await forceStates(page, context)
    const rows = await page.evaluate(look => [...document.querySelectorAll('.g-states')].map(row => {
      const states = {}
      let part = ''
      for (const specimen of row.querySelectorAll('.g-specimen')) {
        part = specimen.dataset.part
        const el = specimen.querySelector(part)
        const style = el && getComputedStyle(el)
        states[specimen.dataset.state] = el && {
          look: look.map(p => style[p]).join('|'), busy: el.getAttribute('aria-busy'), spinner: !!specimen.querySelector('.ui-spinner'),
          disabled: el.matches(':disabled, [data-disabled], [aria-disabled="true"]'), height: el.getBoundingClientRect().height,
          outline: parseFloat(style.outlineWidth) >= 2 && style.outlineStyle !== 'none',
        }
      }
      return { part, section: row.closest('section').id, states }
    }), LOOK)
    const parts = new Set(rows.map(r => r.section))
    assert.deepEqual([...parts].sort(), ['button', 'icon-button', 'input', 'list-row', 'select', 'sidebar-item', 'tabs'])
    for (const { section, part, states } of rows) {
      for (const [state, got] of Object.entries(states)) assert.ok(got, `${section} ${part} has no ${state} specimen`)
      for (const state of ['hover', 'focus', 'active', 'disabled', 'loading']) {
        const differs = states[state].look !== states.rest.look || (state === 'loading' && states[state].spinner)
        assert.ok(differs, `${section}: ${state} looks like rest`)
      }
      assert.ok(states.focus.outline, `${section}: focus draws no ring`)
      assert.ok(states.disabled.disabled, `${section}: the disabled specimen isn't disabled`)
      assert.equal(states.loading.busy, 'true', `${section}: loading doesn't say it is busy`)
      assert.ok(states.loading.spinner, `${section}: loading draws no spinner`)
      assert.equal(states.loading.height, states.rest.height, `${section}: loading changes the height`)
    }
  }, { colorScheme })
}

await test('Menu opens on Enter, not hover, moves by arrows and gives focus back', async page => {
  const trigger = page.getByRole('button', { name: 'Agent actions' })
  await trigger.hover()
  await page.waitForTimeout(300)
  assert.equal(await page.getByRole('menu').count(), 0, 'hover opened the menu')
  await trigger.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('ArrowDown')
  const highlighted = page.locator('.ui-menu-item[data-highlighted]')
  assert.match(await highlighted.textContent(), /Show terminal/)
  if (out) await page.screenshot({ path: join(out, 'menu-open.png') })
  await page.keyboard.press('Enter')
  await page.getByRole('menu').waitFor({ state: 'detached' })
  assert.equal(await page.textContent('.g-ran'), 'Ran: terminal')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Agent actions')
})

await test('Tabs move by arrows and choose with Enter', async page => {
  const active = page.locator('#tabs .g-line').getByRole('tab', { name: /Active/ })
  await active.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('#tabs .g-line [role="tab"][aria-selected="true"]').textContent(), 'Backlog12')
})

await test('Select opens and chooses from the keyboard', async page => {
  const select = page.locator('#select .g-specimen[data-state="rest"] .ui-select')
  await select.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('listbox').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('listbox').waitFor({ state: 'detached' })
  assert.ok(await select.evaluate(el => el === document.activeElement), 'focus did not come back')
})

await test('Dialog takes focus, submits with Control+Enter, and gives focus back', async page => {
  await page.focus('#open-dialog')
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Start work' })
  await dialog.waitFor()
  assert.ok(await dialog.evaluate(el => el.contains(document.activeElement)), 'the dialog did not take focus')
  assert.equal(await dialog.locator('[data-variant="primary"]').count(), 1)
  if (out) await page.screenshot({ path: join(out, 'dialog-open.png') })
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open-dialog')
  await page.keyboard.press('Enter')
  await dialog.waitFor()
  await dialog.getByLabel('Ticket').focus()
  await page.keyboard.press('Control+Enter')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.textContent('.g-ran'), 'Ran: start')
})

await test('the command palette filters, skips disabled commands, and runs with Enter', async page => {
  await page.click('#open-palette')
  const input = page.getByRole('combobox', { name: 'Search commands' })
  await input.waitFor()
  assert.ok(await input.evaluate(el => el === document.activeElement), 'the search box did not take focus')
  if (out) await page.screenshot({ path: join(out, 'palette-open.png') })
  const chosen = () => page.locator('.ui-palette-item[aria-selected="true"]').textContent()
  assert.match(await chosen(), /Answer the design agent/)
  await page.keyboard.press('ArrowUp')
  assert.match(await chosen(), /Go to Board/, 'the disabled command was not skipped')
  await input.fill('orch')
  assert.equal(await page.locator('.ui-palette-item').count(), 1)
  await page.keyboard.press('Enter')
  await input.waitFor({ state: 'detached' })
  assert.equal(await page.textContent('.g-ran'), 'Ran: orchestrator')
  await page.click('#open-palette-loading')
  await input.waitFor()
  assert.equal(await page.getAttribute('.ui-palette-list', 'aria-busy'), 'true')
  assert.ok(await page.locator('.ui-palette-search .ui-spinner').count())
  if (out) await page.screenshot({ path: join(out, 'palette-loading.png') })
})

await test('Tooltip shows at once on keyboard focus and after a rest of the pointer', async page => {
  const target = page.locator('#tip-target')
  await page.focus('#toast-loading')
  await target.scrollIntoViewIfNeeded()
  await page.focus('#open-palette-loading')
  for (let i = 0; i < 12 && !(await target.evaluate(el => el === document.activeElement)); i++) await page.keyboard.press('Tab')
  const tip = page.getByRole('tooltip')
  await tip.waitFor({ timeout: 400 })
  assert.match(await tip.textContent(), /Hide orchestrator.*Ctrl\+Shift\+J/)
  if (out) await page.screenshot({ path: join(out, 'tooltip-open.png') })
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'detached' })
  await page.evaluate(() => document.activeElement.blur())
  // Past the moment in which a tooltip just closed opens again at once.
  await page.waitForTimeout(600)
  await target.hover()
  await page.waitForTimeout(150)
  assert.equal(await tip.count(), 0, 'it showed before the pointer rested')
  await tip.waitFor({ timeout: 2000 })
})

await test('Toast shows one at a time, an error stays and carries its fix', async page => {
  await page.click('#toast-loading')
  await page.locator('.ui-toast', { hasText: 'Reconnecting to studio' }).waitFor()
  assert.ok(await page.locator('.ui-toast .ui-spinner').count())
  await page.click('#toast-error')
  const error = page.locator('.ui-toast:not([data-limited])', { hasText: 'Lost the runner' })
  await error.waitFor()
  assert.equal(await page.locator('.ui-toast:visible').count(), 1)
  if (out) await page.screenshot({ path: join(out, 'toast-error.png') })
  // By role: its box and buttons are in the accessibility tree without focus (ov-1928). Its title is the one alert,
  // and the box around it is no live region, so the polite viewport doesn't say it again.
  const alert = page.getByRole('alert').filter({ hasText: 'Lost the runner' })
  assert.equal(await alert.count(), 1)
  assert.equal(await alert.textContent(), 'Lost the runner. Reconnecting…')
  assert.equal(await error.getAttribute('aria-live'), 'off')
  await page.getByRole('button', { name: 'Dismiss' }).waitFor()
  // Covered by a newer toast and shown again, it isn't announced again.
  await page.click('#toast-loading')
  const loading = page.locator('.ui-toast:not([data-limited])', { hasText: 'Reconnecting to studio' })
  await loading.getByRole('button', { name: 'Dismiss' }).click()
  await error.waitFor()
  assert.equal(await alert.count(), 0, 'an error shown again is an alert again')
  await page.getByRole('button', { name: 'Retry now' }).click()
  assert.equal(await page.textContent('.g-ran'), 'Ran: retry')
})

for (const colorScheme of ['light', 'dark']) {
  for (const width of [1280, 390]) {
    await test(`${width} ${colorScheme}: the whole gallery fits`, async (page, context) => {
      const wide = await page.evaluate(() => document.scrollingElement.scrollWidth)
      assert.ok(wide <= width, `the page is ${wide} px wide`)
      await forceStates(page, context)
      await page.waitForTimeout(100)
      if (out) await page.screenshot({ path: join(out, `gallery-${colorScheme}-${width}.png`), fullPage: true })
    }, { width, colorScheme })
  }
}

await browser.close()
finish(failures)
