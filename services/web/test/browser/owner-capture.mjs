#!/usr/bin/env node
// Screenshots of the app's frame on a state like the owner's runner (ov-1778, owner-harness.ts): at 1280 and
// 390 px, light and dark, and with --sheets the places the old footer's controls moved to.
//
//   WEB_WASM_DIR=<built wasm directory> node test/browser/owner-capture.mjs --label after OUT_DIR [--sheets]
//
// Run from services/web. The Agents list and the frame's words are the built core's (`glacierAgents`,
// `glacierWords`), so the same capture run in a checkout of an older commit, against that commit's wasm, shows
// what that build drew (`--label before`).

import { mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'

import { harnessHtml, styles } from '../../scripts/styles.mjs'

const args = process.argv.slice(2)
const flag = name => { const at = args.indexOf(name); return at < 0 ? null : args.splice(at, 2)[1] }
const label = flag('--label') ?? 'after'
const sheets = args.includes('--sheets')
const out = resolve(args.filter(a => !a.startsWith('--'))[0] ?? 'owner-captures')
const wasmDir = process.env.WEB_WASM_DIR
if (!wasmDir) throw new Error('Set WEB_WASM_DIR to the built crates/web wasm directory')
mkdirSync(out, { recursive: true })

// The core, in node: the same answers the page gets from the wasm module.
const core = await import(pathToFileURL(resolve(wasmDir, 'farcooler_web.js')).href)
core.initSync({ module: readFileSync(join(wasmDir, 'farcooler_web.wasm')) })

// The owner's workspace: ten orchestrator terminals (four running, six exited), fifteen lost agents, two old tickets
// that failed, one live agent and a shell; 60 items need them.
const terminal = (id, title, state, extra = {}) => ({ id, title, state, agent: true, orchestrator: false, workspace: 'farcooler', worktree: '', columns: 80, rows: 24, ...extra })
const terminals = [
  ...Array.from({ length: 10 }, (_, i) => terminal(`orch-${i}`, 'Orchestrator', i < 4 ? 'running' : 'exited', { orchestrator: true })),
  ...Array.from({ length: 15 }, (_, i) => terminal(`lost-${i}`, `ov-${1700 + i} builder`, 'lost')),
  terminal('ov-788', 'ov-788 builder', 'error'),
  terminal('ov-1021', 'ov-1021 builder', 'error'),
  terminal('ov-1778', 'ov-1778 builder', 'running'),
  terminal('shell', 'Shell · main', 'running', { agent: false }),
]
const needs = { items: Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, kind: 'ask', question: `Question ${i + 1}`, since: 0, task: { key: `ov-${1600 + i}` } })) }
const owner = {
  words: core.glacierWords(),
  agents: core.glacierAgents(JSON.stringify({ workspace: 'farcooler', terminals, needs: { items: [] } })),
  needs: core.glacierNeeds(JSON.stringify(needs)),
  page: label === 'before' ? 'terminals' : 'board',
  terminals,
}

const origin = 'https://owner.test'
const html = harnessHtml().replaceAll('{{app.css}}', '/app.css').replaceAll('{{app.js}}', '/owner.js')
const css = styles().toString()
const bundle = await build({
  entryPoints: ['test/browser/owner-harness.ts'], bundle: true, write: false, format: 'esm', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
// Where #page=terminals lands: the old app showed Terminals; app.ts now resolves it to the Board (view=board).
const query = label === 'before' ? '/?workspace=farcooler#page=terminals' : '/?workspace=farcooler&view=board#page=board'
const saved = []
for (const scheme of ['light', 'dark']) {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: width < 500, colorScheme: scheme })
    await context.route(origin + '/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/owner.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: css })
      return route.fulfill({ contentType: 'text/html', body: html })
    })
    await context.addInitScript(o => { window.owner = o }, owner)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(origin + query)
    await page.waitForFunction(() => window.ready)
    await page.waitForSelector('.g-shell[data-workspace]')
    // The Agents list arrives over the push transport.
    if (width >= 1100) await page.waitForSelector('.g-agent')
    await page.waitForTimeout(300)
    const shot = async name => {
      const file = join(out, `${label}-${name}.png`)
      await page.screenshot({ path: file, fullPage: true })
      saved.push(file)
    }
    await shot(`${width}-${scheme}`)
    if (sheets && scheme === 'light' && width === 1280) {
      for (const [name, open] of [
        ['runner', () => page.locator('.g-sb-foot [data-stop="runner"]').click()],
        ['settings', () => page.locator('.g-sb-foot [data-stop="settings"]').click()],
        ['lost', () => page.locator('[data-stop="lost"]').click()],
      ]) {
        await open()
        await page.locator('dialog[open]').waitFor()
        await shot(`${width}-${scheme}-${name}`)
        await page.keyboard.press('Escape')
        await page.locator('dialog[open]').waitFor({ state: 'detached' }).catch(() => {})
        await page.waitForFunction(() => !document.querySelector('dialog[open]'))
      }
      await page.keyboard.press('Control+k')
      await page.getByRole('dialog').waitFor()
      await page.keyboard.type('runner')
      await shot(`${width}-${scheme}-palette`)
      await page.keyboard.press('Escape')
    }
    if (errors.length) throw new Error(`the page threw: ${errors.join('; ')}`)
    await context.close()
  }
}
await browser.close()
for (const file of saved) console.log(file)
