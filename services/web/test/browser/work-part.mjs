#!/usr/bin/env node
// Run from services/web with WEB_WASM_DIR set. Playwright uses its installed
// Chromium unless CHROME_PATH is set. --shots DIR saves screenshots.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { finish, openChromium, shots } from './journey.mjs'
import { harnessHtml, styles } from '../../scripts/styles.mjs'
import { pickSpace } from './frame-steps.mjs'
import { filledButtons } from './shell-audit.mjs'

const out = shots()
const wasmDir = process.env.WEB_WASM_DIR
if (!wasmDir) throw new Error('Set WEB_WASM_DIR to the built crates/web wasm directory')
const wasm = readFileSync(join(wasmDir, 'farcooler_web.wasm'))
const bundle = await build({ alias: { 'fc-web': resolve(wasmDir, 'farcooler_web.js') }, entryPoints: ['test/browser/work-harness.ts'], bundle: true, write: false, format: 'esm' })
const html = harnessHtml()
  .replaceAll('{{app.css}}', '/app.css').replaceAll('{{app.js}}', '/harness.js')
const css = styles().toString()
const origin = 'https://work.test'
const browser = await openChromium()
const failures = []

async function test(name, run, { query = '', width = 1280, sharedWriter = false } = {}) {
  if (process.env.WALK_ONLY && !name.includes(process.env.WALK_ONLY)) return
  const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: width < 500 })
  const writers = new Map()
  const displaced = new Map()
  await context.route(origin + '/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/writer') {
      const { client, terminal, action } = JSON.parse(route.request().postData())
      const key = sharedWriter ? terminal : `${client}:${terminal}`
      const owner = writers.get(key)
      if (action === 'write') return route.fulfill({ status: owner === client ? 200 : 409 })
      if (action === 'take-over' || (['claim', 'watch'].includes(action) && !owner)) {
        if (owner && owner !== client) displaced.set(key, owner)
        writers.set(key, client)
      } else if (action === 'release' && owner === client) writers.delete(key)
      if (sharedWriter && owner !== writers.get(key)) {
        await Promise.allSettled(context.pages().filter(page => page !== route.request().frame().page())
          .map(page => page.evaluate(terminal => window.writerChanged?.(terminal), terminal)))
      }
      const writable = writers.get(key) === client
      const occupied = writers.has(key)
      return route.fulfill({ json: {
        writable,
        label: writable ? 'Writer' : 'Viewer',
        reason: writable ? '' : displaced.get(key) === client ? 'Another client took over this terminal.'
          : occupied ? 'Another client is writing to this terminal.' : 'This terminal is available for input.',
        action: writable ? null : occupied ? { label: 'Take Over', intent: 'take-over' } : { label: 'Request Input', intent: 'claim' },
      } })
    }
    if (path === '/harness.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
    if (path === '/farcooler_web.wasm') return route.fulfill({ contentType: 'application/wasm', body: wasm })
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: css })
    await route.fulfill({ contentType: 'text/html', body: html })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  if (process.env.WALK_LOG) page.on('console', m => console.log('console', m.text())).on('pageerror', e => console.log('pageerror', e.stack))
  try {
    await page.goto(origin + '/' + query)
    await run(page, context)
    console.log('PASS', name)
  } catch (e) {
    failures.push(name)
    console.error('FAIL', name, e.message)
    if (process.env.WALK_LOG) console.log('STATE', await page.evaluate(() => JSON.stringify({ url: location.href,  t: window.shell?.read().terminal, p: window.shell?.read().page, s: window.shell?.read().screen, calls: window.calls, note: document.getElementById('work-status')?.textContent })))
  } finally {
    await context.close()
  }
}

/// Run a command from the frame's palette (⌘K), with focus out of the terminal.
const palette = async (page, name) => {
  // A key pressed before the frame is up is lost, and a loaded machine is slow to draw it (ov-1807).
  await page.locator('.g-shell').waitFor({ state: 'attached' })
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.keyboard.press('Control+k')
  // The palette's own dialog: the command may open another.
  const dialog = page.getByRole('dialog').filter({ has: page.locator('.ui-palette-input') })
  await dialog.waitFor()
  await page.keyboard.type(name)
  await dialog.getByRole('option', { name: new RegExp(`^${name}`) }).first().click()
  await page.locator('.ui-palette-input').waitFor({ state: 'detached' })
}
// New Terminal is the palette's (ov-1778): a terminal's page has no old page head.
const work = async page => {
  await palette(page, 'New Terminal')
  return page.getByRole('dialog', { name: 'New Terminal' })
}
const rpc = async (page, action) => page.evaluate(a => window.calls.filter(c => c.action === a).at(-1), action)
// The workspace picker is the frame's palette (⌘O): see frame-steps.mjs.

try {
  /// Open a terminal's page, as a row of Agents or a link does.
  const open = async (page, id) => {
    await page.waitForFunction(() => window.openTerminal)
    await page.evaluate(id => window.openTerminal(id), id)
    await page.locator(`.g-ticket-page[data-terminal="${id}"]`).waitFor()
  }
  const state = (page, word) => page.locator('.g-ticket-state').filter({ hasText: new RegExp(`^${word}$`) }).waitFor()
  const typing = page => page.locator('.g-term[data-typing]').waitFor()
  const watching = page => page.locator('.terminal-writer-status').filter({ hasText: 'Viewer' }).waitFor()
  /// An agent's page opens on its Activity: its screen is the other tab.
  const screenTab = page => page.getByRole('tab', { name: 'Terminal', exact: true }).click()
  /// The terminal page's card has the same space over its button as under it.
  const evenCard = async page => {
    const [card, button] = await Promise.all([page.locator('.g-ticket-stopped').boundingBox(), page.locator('#terminal-recover').boundingBox()])
    assert.equal(Math.round(button.y - card.y), Math.round(card.y + card.height - button.y - button.height))
  }
  /// Report pictures only, at the widths a design review draws.
  const pictures = async (page, name, widths = [390, 768, 1024, 1280]) => {
    if (!out) return
    const before = page.viewportSize()
    for (const width of widths) for (const scheme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 850 })
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(400) // the tabs' colour transition
      await page.screenshot({ path: join(out, `${name}-${scheme}-${width}.png`) })
    }
    await page.setViewportSize(before)
  }
  const attaches = (page, n) => page.waitForFunction(n => window.calls.filter(c => c.action === 'attach').length === n, n)

  for (const width of [390, 768, 1024, 1280]) await test(`a link to a terminal that is gone says so once, across the page, at ${width}px`, async page => {
    const note = page.locator('.g-term-note').filter({ hasText: 'This terminal is no longer on the runner.' })
    await note.waitFor()
    assert.equal(await page.getByText('This terminal is no longer on the runner.').filter({ visible: true }).count(), 1)
    const panel = await page.locator('.g-ticket-page').boundingBox()
    const line = await note.boundingBox()
    assert.ok(Math.abs(line.width - panel.width) <= 1, `the note is ${line.width}px of ${panel.width}px`)
    assert.ok(line.y - panel.y < 100 && line.height < 80, `the note is ${line.height}px tall, ${line.y - panel.y}px down`)
    // It starts as far under the head as a live page's first line.
    const top = await note.evaluate(p => ({ gap: p.getBoundingClientRect().top + parseFloat(getComputedStyle(p).paddingTop) - p.previousElementSibling.getBoundingClientRect().bottom,
      want: parseFloat(getComputedStyle(p).getPropertyValue('--sp-3')) }))
    assert.ok(top.want > 0 && Math.abs(top.gap - top.want) <= 1, `the sentence starts ${top.gap}px under the head, not ${top.want}px`)
    for (const scheme of out ? ['light', 'dark'] : []) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.screenshot({ path: join(out, `missing-${scheme}-${width}.png`) })
    }
    // The way back: the arrow where the page is a phone's width (a phone, or 768 beside the docked pane), the crumb elsewhere.
    const head = page.locator('.g-ticket-head')
    await (width < 1000 ? head.getByRole('button').first() : head.locator('.g-crumb')).click()
    await page.waitForURL(/view=board/)
  }, { width, query: '?sidebar&terminal=closed-elsewhere' })

  for (const width of [320, 1280]) await test(`lost terminals: their sheet, and Recover, at ${width}px`, async page => {
    await page.locator('.g-ticket-page, .g-sidebar, .g-tabbar').first().waitFor()
    await page.waitForFunction(() => window.shell?.read().lost === 1)
    // As a person opens it: the sidebar's line. A phone has no sidebar, so there it is search's command, from a tab
    // (a terminal page's own head is its top bar).
    if (width > 320) await page.locator('[data-stop="lost"]').click()
    else {
      await page.locator('.g-tabbar').getByText('Board', { exact: true }).click()
      await page.locator('.g-phonetop').getByRole('button', { name: 'Search' }).click()
      await page.getByRole('option', { name: 'Lost Terminals (1)' }).click()
    }
    const sheet = page.locator('#lost-sheet')
    assert.equal(await sheet.getByRole('link', { name: 'orchestrator', exact: true }).getAttribute('aria-description'), 'Lost')
    if (out) await page.screenshot({ path: join(out, `lost-${width}.png`) })
    await sheet.getByRole('button', { name: 'Recover orchestrator', exact: true }).click()
    await page.waitForURL(/terminal=recovered/)
    assert.equal((await rpc(page, 'restart')).terminal, 'lost-seat')
    await sheet.waitFor({ state: 'hidden' })
  }, { width, query: '?sidebar' })

  await test('pick workspace and repository, then create and start a shell', async page => {
    await pickSpace(page, 'Cross-platform application delivery and release coordination · Cross-platform Far Cooler Client Applications')
    await page.waitForURL('**workspace=next')
    const dialog = await work(page)
    await dialog.getByLabel('Repository').selectOption('platform')
    await page.waitForURL('**workspace=delivery')
    await dialog.getByRole('button', { name: 'New Worktree' }).click()
    await dialog.getByLabel('Worktree Name').fill('Verify deployment compatibility')
    await dialog.getByLabel('Branch', { exact: true }).fill('release/verify-deployment-compatibility')
    await dialog.getByRole('button', { name: 'Create Worktree', exact: true }).click()
    await dialog.getByLabel('Worktree', { exact: true }).locator('option[value=created]').waitFor({ state: 'attached' })
    assert.deepEqual(await rpc(page, 'create'), {
      action: 'create', repository: 'platform', workspace: 'delivery', name: 'Verify deployment compatibility', branch: 'release/verify-deployment-compatibility',
    })
    await dialog.getByRole('button', { name: 'Start Terminal' }).click()
    await page.waitForURL('**terminal=shell')
    assert.equal((await rpc(page, 'start')).worktree, 'created')
  })

  await test('resume an existing worktree and start an agent', async page => {
    const dialog = await work(page)
    await dialog.getByLabel('Worktree', { exact: true }).selectOption('release')
    await dialog.getByLabel('Terminal Type').selectOption('codex')
    await dialog.getByRole('button', { name: 'Start Terminal' }).click()
    await page.waitForURL('**terminal=codex')
    assert.deepEqual(await rpc(page, 'start'), { action: 'start', worktree: 'release', preset: 'codex', model: '' })
  })

  /// Starts Codex with the page's poll reading the runner while the start's own read is out, and answers the start's
  /// read, which the poll's has replaced (ov-1808). The poll's is still out.
  const startUnderAPoll = async page => {
    const dialog = await work(page)
    await dialog.getByLabel('Worktree', { exact: true }).selectOption('release')
    await dialog.getByLabel('Terminal Type').selectOption('codex')
    await page.evaluate(() => window.holdReads())
    await dialog.getByRole('button', { name: 'Start Terminal' }).click()
    await page.waitForFunction(() => window.heldReads() === 1)
    await page.evaluate(() => window.poll())
    await page.waitForFunction(() => window.heldReads() === 2)
    await page.evaluate(() => window.answerRead())
    await page.locator('#start-work[aria-busy="false"]').waitFor({ state: 'attached' })
  }
  await test('a started terminal opens when the page’s poll read the runner over the start’s own read', async page => {
    await startUnderAPoll(page)
    await page.evaluate(() => window.answerRead())
    await page.waitForURL('**terminal=codex')
    await screenTab(page)
    await page.waitForFunction(() => window.calls.some(c => c.action === 'attach' && c.terminal === 'codex'))
  })
  await test('a terminal picked after a start, before the poll answers, is the one that stays', async page => {
    await startUnderAPoll(page)
    await page.evaluate(() => window.openTerminal('shell'))
    await page.evaluate(() => window.answerRead())
    await page.locator('.g-ticket-page[data-terminal="shell"]').waitFor()
    assert.equal(new URL(page.url()).searchParams.get('terminal'), 'shell')
    assert.equal(await page.evaluate(() => window.calls.some(c => c.action === 'attach' && c.terminal === 'codex')), false)
  })

  const options = select => select.locator('option').allTextContents()
  await test('start an agent with the Mac app’s choices of agent, model and worktree', async page => {
    const dialog = await work(page)
    await dialog.getByLabel('Worktree', { exact: true }).selectOption('release')
    const agent = dialog.getByLabel('Terminal Type')
    const model = dialog.getByLabel('Model', { exact: true })
    assert.deepEqual(await options(agent), ['Shell', 'Claude Code', 'Codex', 'Cursor · Not Installed'])
    assert.equal(await agent.locator('option[value=cursor]').getAttribute('disabled'), '')
    assert.equal(await model.isVisible(), false, 'a shell has no model')
    await agent.selectOption('claude')
    assert.deepEqual(await options(model), ['Default Model', 'opus', 'sonnet', 'haiku'])
    await model.selectOption('sonnet')
    await agent.selectOption('codex')
    assert.equal(await model.inputValue(), '', 'a model belongs to one agent')
    assert.deepEqual(await options(model), ['Default Model', 'gpt-5.6-sol', 'gpt-5.6-sol-high'])
    await agent.selectOption('claude')
    await model.selectOption('sonnet')
    await dialog.getByRole('button', { name: 'Start Terminal' }).click()
    await page.waitForURL('**terminal=claude')
    assert.deepEqual(await rpc(page, 'start'), { action: 'start', worktree: 'release', preset: 'claude', model: 'sonnet' })
  }, { query: '?agents' })

  await test('restart a terminal whose process exited, in place', async page => {
    await open(page, 'exited-seat')
    await page.getByRole('button', { name: 'Restart Orchestrator', exact: true }).waitFor()
    await open(page, 'ended')
    await page.locator('.g-term-note').filter({ hasText: 'This terminal’s process ended. Restart it to continue.' }).waitFor()
    assert.deepEqual(await filledButtons(page), ['#terminal-recover Restart Terminal'])
    await evenCard(page)
    await pictures(page, 'exited')
    await page.getByRole('button', { name: 'Restart Terminal', exact: true }).click()
    await page.waitForURL('**terminal=recovered')
    assert.equal((await rpc(page, 'restart')).terminal, 'ended')
  }, { query: '?sidebar' })

  await test('restart the running orchestrator after confirming', async page => {
    await open(page, 'seat')
    await typing(page)
    // Restarting a running orchestrator interrupts it, so it is in ⋯ and not a card (ov-1751 §5).
    assert.equal(await page.locator('#terminal-recover').count(), 0)
    const restart = async () => {
      await page.locator('.g-ticket-head').getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitem', { name: 'Restart Orchestrator', exact: true }).click()
    }
    const dialog = page.getByRole('dialog')
    await restart()
    assert.match(await dialog.innerText(), /stops/)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    assert.equal(await rpc(page, 'restart_orchestrator'), undefined)
    await restart()
    await dialog.getByRole('button', { name: 'Restart Orchestrator', exact: true }).click()
    await page.waitForFunction(() => window.calls.some(c => c.action === 'restart_orchestrator'))
    assert.equal((await rpc(page, 'restart_orchestrator')).terminal, 'seat')
  }, { query: '?sidebar' })

  /// A running orchestrator's Restart, in the ⋯ menu (opened if it is not).
  const restartItem = async page => {
    const item = page.getByRole('menuitem', { name: 'Restart Orchestrator', exact: true })
    if (!(await item.isVisible())) await page.locator('.g-ticket-head').getByRole('button', { name: 'More', exact: true }).click()
    return item
  }
  const itemDisabled = (page, disabled) => page.waitForFunction(want => {
    const item = [...document.querySelectorAll('[role="menuitem"]')].find(e => e.textContent.includes('Restart Orchestrator'))
    return !!item && (item.getAttribute('aria-disabled') === 'true' || item.hasAttribute('data-disabled')) === want
  }, disabled)
  const disabledBecause = async (page, button, reason) => {
    await button.waitFor()
    assert.equal(await button.isDisabled(), true)
    await page.getByText(reason, { exact: true }).filter({ visible: true }).first().waitFor()
  }
  for (const width of [320, 1280]) {
    await test(`a read-only browser sees the controls disabled with the reason at ${width}px`, async page => {
      const reason = 'This browser has read-only access to the runner. A device with control access can open the terminal and make changes.'
      await open(page, 'seat')
      await disabledBecause(page, await restartItem(page), reason)
      assert.deepEqual(await filledButtons(page), [])
      if (out) await page.screenshot({ path: join(out, `restart-read-only-${width}.png`) })
      await page.keyboard.press('Escape')
      const dialog = await work(page)
      for (const name of ['Start Terminal', 'New Worktree']) {
        assert.equal(await dialog.getByRole('button', { name, exact: true }).isDisabled(), true, name)
      }
      assert.equal(await dialog.getByLabel('Terminal Type').isDisabled(), true)
      assert.equal(await dialog.getByText(reason, { exact: true }).filter({ visible: true }).count(), 1, 'said once')
      assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true)
      if (out) await page.screenshot({ path: join(out, `new-terminal-read-only-${width}.png`) })
      assert.equal(await rpc(page, 'attach'), undefined)
    }, { width, query: '?sidebar&read' })

    await test(`a member who doesn’t lead can’t restart the orchestrator at ${width}px`, async page => {
      await open(page, 'seat')
      await disabledBecause(page, await restartItem(page), 'Only this workspace’s lead or the runner’s owner can restart its orchestrator.')
      if (out) await page.screenshot({ path: join(out, `restart-not-lead-${width}.png`) })
    }, { width, query: '?sidebar&member' })

    await test(`new terminal and restart controls at ${width}px`, async page => {
      await open(page, 'seat')
      await typing(page)
      await (await restartItem(page)).waitFor()
      await page.keyboard.press('Escape')
      // Restarting a running orchestrator interrupts it, so nothing is filled.
      assert.deepEqual(await filledButtons(page), [])
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
      if (out) await page.screenshot({ path: join(out, `restart-orchestrator-${width}.png`) })
      const dialog = await work(page)
      await dialog.getByLabel('Terminal Type').selectOption('claude')
      assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true)
      if (out) await page.screenshot({ path: join(out, `new-terminal-${width}.png`) })
    }, { width, query: '?sidebar' })

    await test(`a viewer who isn’t the writer can’t restart the orchestrator at ${width}px`, async (first, context) => {
      await open(first, 'seat')
      await typing(first)
      const second = await context.newPage()
      second.setDefaultTimeout(5000)
      try {
        await second.goto(origin + '/?sidebar&terminal=seat')
        await watching(second)
        await disabledBecause(second, await restartItem(second), 'Another client is writing to this terminal. Only the writer can restart it.')
        if (out) await second.screenshot({ path: join(out, `restart-viewer-${width}.png`) })
        await second.keyboard.press('Escape')
        await second.getByRole('button', { name: 'Take Over' }).click()
        await typing(second)
        await restartItem(second)
        await itemDisabled(second, false)
        await second.keyboard.press('Escape')
        await restartItem(first)
        await itemDisabled(first, true)
      } finally {
        await second.close()
      }
    }, { width, query: '?sidebar', sharedWriter: true })
  }

  await test('rename and close a terminal', async page => {
    await open(page, 'shell')
    const menu = async name => {
      await page.locator('.g-ticket-head').getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitem', { name }).click()
      return page.getByRole('dialog')
    }
    const rename = await menu('Rename terminal…')
    await rename.getByRole('textbox').fill('Reviewed deployment logs')
    await rename.getByRole('button', { name: 'Rename', exact: true }).click()
    await page.getByRole('heading', { name: 'Reviewed deployment logs' }).waitFor()
    assert.equal((await rpc(page, 'rename')).terminal, 'shell')
    const cancel = await menu('Close terminal…')
    await cancel.getByRole('button', { name: 'Cancel' }).click()
    assert.equal(await rpc(page, 'close'), undefined)
    const close = await menu('Close terminal…')
    await close.getByRole('button', { name: 'Close Terminal', exact: true }).click()
    await page.locator('.g-ticket-page[data-terminal="shell"]').waitFor({ state: 'detached' })
    assert.equal((await rpc(page, 'close')).terminal, 'shell')
  })

  // A command that was never sent must not look done: the dialog stays and says why.
  for (const [how, sentence, make] of [
    ['with the link lost', /^Not sent\. There’s no connection to the runner\./, page => page.evaluate(() => window.loseLink(true))],
    ['while another command runs', /^Not sent\. Another command is still running\./, page => page.evaluate(() => {
      window.holdIntents()
      void window.shell.handlers.renameTerminal('lost-agent', 'Held')
    })],
  ]) await test(`rename and close ${how} say they were not sent`, async page => {
    await open(page, 'shell')
    await make(page)
    const sent = await page.evaluate(() => window.calls.filter(c => c.action === 'rename' || c.action === 'close').length)
    for (const [item, button] of [['Rename terminal…', 'Rename'], ['Close terminal…', 'Close Terminal']]) {
      await page.locator('.g-ticket-head').getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitem', { name: item }).click()
      const dialog = page.getByRole('dialog')
      if (button === 'Rename') await dialog.getByRole('textbox').fill('Never sent')
      await dialog.getByRole('button', { name: button, exact: true }).click()
      await dialog.getByText(sentence).waitFor()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await dialog.waitFor({ state: 'detached' })
    }
    assert.equal(await page.evaluate(() => window.calls.filter(c => c.action === 'rename' || c.action === 'close').length), sent)
  })

  // Every work page is a Glacier screen, which hides the old page's status line: a Recover that fails says so where
  // it was pressed, and a failed read is a toast.
  const refused = /This browser has read-only access/
  await test('a refused Recover says why on the terminal page', async page => {
    await open(page, 'lost-agent')
    await page.getByRole('button', { name: 'Recover Terminal' }).click()
    await page.locator('.g-ticket-page [role=alert]').filter({ hasText: refused }).waitFor()
    assert.equal((await rpc(page, 'restart')).terminal, 'lost-agent')
  }, { query: '?refuse&terminal=lost-agent' })

  await test('a Recover with the link lost says it was not sent', async page => {
    await open(page, 'lost-agent')
    await page.evaluate(() => window.loseLink(true))
    await page.getByRole('button', { name: 'Recover Terminal' }).click()
    await page.locator('.g-ticket-page [role=alert]').filter({ hasText: /^Not sent\. There’s no connection to the runner\./ }).waitFor()
    assert.equal(await rpc(page, 'restart'), undefined)
  })

  await test('a refused orchestrator Restart keeps its dialog, which says why', async page => {
    await open(page, 'seat')
    await (await restartItem(page)).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Restart Orchestrator', exact: true }).click()
    await dialog.getByRole('alert').filter({ hasText: refused }).waitFor()
    assert.equal((await rpc(page, 'restart_orchestrator')).terminal, 'seat')
  }, { query: '?sidebar&refuse' })

  await test('a refused Recover from the lost terminals sheet says why in the sheet', async page => {
    await page.waitForFunction(() => window.shell?.read().lost === 1)
    await page.locator('[data-stop="lost"]').click()
    const sheet = page.locator('#lost-sheet')
    await sheet.getByRole('button', { name: 'Recover orchestrator', exact: true }).click()
    await sheet.getByRole('alert').filter({ hasText: refused }).waitFor()
    // The note is as far from the row under it as from the sentence over it.
    const [said, note, row] = await Promise.all(['p:not(.note)', '#lost-note', '#lost-terminals'].map(part => sheet.locator(part).boundingBox()))
    assert.equal(Math.round(row.y - note.y - note.height), Math.round(note.y - said.y - said.height))
    await pictures(page, 'lost-refused')
    // Opened again, it doesn't repeat the last try's sentence.
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()
    await page.locator('[data-stop="lost"]').click()
    await sheet.getByRole('button', { name: 'Recover orchestrator', exact: true }).waitFor()
    assert.equal(await sheet.getByRole('alert').count(), 0)
  }, { query: '?sidebar&refuse' })

  await test('a failed inventory read is a toast until a read succeeds', async page => {
    await open(page, 'shell')
    await page.evaluate(() => { window.failReads(true); window.poll() })
    const toast = page.locator('.ui-toast[data-notice="work"]')
    await toast.filter({ hasText: refused }).waitFor()
    await page.evaluate(() => { window.failReads(false); window.poll() })
    await toast.waitFor({ state: 'detached' })
  })

  await test('the tabs can be pressed while a toast shows on a phone', async page => {
    await page.locator('.g-tabbar').waitFor()
    await page.evaluate(() => window.shell.notices.say('update', { title: 'A new version is ready.', sticky: true, action: { label: 'Restart to Update', run: () => {} } }))
    const toast = page.locator('.ui-toast[data-notice="update"]')
    await toast.waitFor()
    const tabs = page.locator('.g-tabbar .g-tab')
    assert.equal(await tabs.count(), 5)
    for (let n = 0; n < 5; n++) await tabs.nth(n).click({ trial: true })
    const [shown, bar] = await Promise.all([toast.boundingBox(), page.locator('.g-tabbar').boundingBox()])
    assert.ok(shown.y + shown.height <= bar.y, `the toast ends at ${shown.y + shown.height}, the tab bar starts at ${bar.y}`)
    // The page's long terminal name leaves its ⋯ on the screen.
    const more = await page.locator('.g-ticket-head').getByRole('button', { name: 'More', exact: true }).boundingBox()
    assert.ok(more.x + more.width <= 390, `⋯ ends at ${more.x + more.width}`)
    for (const scheme of out ? ['light', 'dark'] : []) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.screenshot({ path: join(out, `toast-${scheme}-390.png`) })
    }
  }, { width: 390, query: '?terminal=shell' })

  // Report pictures only: the same toast on the desktop screen.
  if (out) await test('a toast pictured at 1280px', async page => {
    await page.evaluate(() => window.shell.notices.say('update', { title: 'A new version is ready.', sticky: true, action: { label: 'Restart to Update', run: () => {} } }))
    await page.locator('.ui-toast[data-notice="update"]').waitFor()
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.screenshot({ path: join(out, `toast-${scheme}-1280.png`) })
    }
  }, { width: 1280, query: '?terminal=shell' })

  await test('recover a lost agent using the returned terminal identity', async page => {
    await open(page, 'lost-agent')
    await page.getByRole('button', { name: 'Recover Terminal' }).click()
    await page.waitForURL('**terminal=recovered')
    assert.equal((await rpc(page, 'restart')).terminal, 'lost-agent')
    await screenTab(page)
    await page.locator('[data-attached=true]:visible').waitFor()
    assert.equal((await rpc(page, 'attach')).terminal, 'recovered')
  })

  await test('reconnect a stream without restarting the running process', async page => {
    await open(page, 'shell')
    await typing(page)
    await page.locator('[data-attached=true]:visible').waitFor()
    // A stream that stops is asked for again by itself; one that keeps stopping is offered back to the person.
    for (let n = 1; n <= 3; n++) {
      await page.evaluate(() => window.dropStream())
      await attaches(page, n + 1)
    }
    await page.evaluate(() => window.dropStream())
    await page.getByRole('button', { name: 'Reconnect Terminal' }).waitFor()
    // Nothing typed arrives, so the bar doesn't say where typing goes and the writer's own bar doesn't take its place.
    await page.locator('.g-term:not([data-typing])').waitFor()
    assert.equal(await page.getByText('Typing goes to').count(), 0)
    assert.equal(await page.locator('.terminal-writer:visible').count(), 0)
    await evenCard(page)
    await pictures(page, 'dropped')
    await page.getByRole('button', { name: 'Reconnect Terminal' }).click()
    await page.getByRole('button', { name: 'Reconnect Terminal' }).waitFor({ state: 'hidden' })
    await typing(page)
    await page.getByText('Typing goes to the shell').waitFor()
    assert.equal(await rpc(page, 'restart'), undefined)
    await attaches(page, 5)
  }, { query: '?terminal=shell' })

  await test('restore a writer after its runner connection is freed', async page => {
    await typing(page)
    await page.locator('[data-attached=true]:visible').waitFor()
    await page.evaluate(() => window.reconnectWriter())
    await typing(page)
    await page.locator('.xterm-helper-textarea:visible').press('r')
    await page.waitForFunction(() => window.calls.some(c => c.action === 'write' && c.text === 'r'))
  }, { query: '?terminal=shell' })

  await test('hold keystrokes while the initial writer claim is pending', async (_first, context) => {
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    let grant
    const waiting = new Promise(resolve => { grant = resolve })
    try {
      await page.route('**/writer', async route => {
        if (['claim', 'watch'].includes(JSON.parse(route.request().postData()).action)) await waiting
        await route.fallback()
      })
      await page.goto(origin + '/?terminal=shell')
      await page.locator('[data-attached=true]:visible').waitFor()
      await page.locator('.xterm-helper-textarea:visible').press('e')
      assert.equal(await rpc(page, 'write'), undefined)
      grant()
      await typing(page)
      await page.waitForFunction(() => window.calls.some(c => c.action === 'write' && c.text === 'e'))
    } finally {
      grant()
      await page.close()
    }
  })

  await test('visibly refuse keystrokes if a pending claim is denied', async (first, context) => {
    await typing(first)
    const page = await context.newPage()
    let grant
    const waiting = new Promise(resolve => { grant = resolve })
    try {
      await page.route('**/writer', async route => {
        if (['claim', 'watch'].includes(JSON.parse(route.request().postData()).action)) await waiting
        await route.fallback()
      })
      await page.goto(origin + '/?terminal=shell')
      await page.locator('[data-attached=true]:visible').waitFor()
      await page.locator('.xterm-helper-textarea:visible').press('Enter')
      grant()
      await watching(page)
      await page.getByText('Keys typed while waiting for terminal input were not sent.', { exact: true }).waitFor({ timeout: 1500 })
      assert.equal(await rpc(page, 'write'), undefined)
    } finally {
      grant()
      await page.close()
    }
  }, { sharedWriter: true })

  await test('an idle pane makes no lease status requests in one minute', async page => {
    await typing(page)
    await page.clock.install()
    await page.clock.runFor(60_000)
    assert.equal(await rpc(page, 'status'), undefined)
  }, { query: '?terminal=shell' })

  // One read can time out while the runner is stalled. With no poll behind it,
  // the pane has to ask again by itself.
  await test('a pane recovers from one failed lease read', async page => {
    await typing(page)
    await page.locator('[data-attached=true]:visible').waitFor()
    let failed = false
    await page.route('**/writer', async route => {
      if (!failed && JSON.parse(route.request().postData()).action === 'status') {
        failed = true
        return route.fulfill({ body: 'not an answer' })
      }
      await route.fallback()
    })
    await page.evaluate(() => window.writerChanged('lost-agent') ?? window.writerChanged('shell'))
    await page.locator('.g-term[data-typing]').waitFor({ state: 'detached' })
    await page.locator('.g-term[data-typing]').waitFor({ timeout: 8000 })
    assert.equal(failed, true)
  }, { query: '?terminal=shell' })

  await test('read-only grant explains why terminal commands are unavailable', async page => {
    await page.getByText('Read-only', { exact: true }).waitFor()
    await page.locator('.g-term-note').filter({ hasText: /This browser has read-only access/ }).waitFor()
    assert.equal(await page.locator('.g-ticket-head').getByRole('button', { name: 'More', exact: true }).count(), 0)
    assert.equal(await page.locator('#lost-terminals a').count(), 1)
    assert.equal(await page.locator('#lost-terminals button:disabled').count(), 1)
    assert.equal(await rpc(page, 'attach'), undefined)
  }, { query: '?read&terminal=shell' })

  await test('an actual scope refusal is explained in plain words', async page => {
    await page.locator('.g-ticket-head').getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Rename terminal…' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox').fill('Refused rename')
    await dialog.getByRole('button', { name: 'Rename', exact: true }).click()
    await dialog.getByText(/This browser has read-only access/).waitFor()
  }, { query: '?refuse&terminal=shell' })

  await test('terminal links survive reload, a new tab and Back', async (page, context) => {
    await page.locator('#lost-terminals a').waitFor({ state: 'attached' })
    const href = await page.locator('#lost-terminals a').getAttribute('href')
    const tab = await context.newPage()
    tab.setDefaultTimeout(5000)
    await tab.goto(new URL(href, origin).href)
    await tab.getByRole('button', { name: 'Recover Terminal' }).waitFor()
    await tab.reload()
    await tab.getByRole('button', { name: 'Recover Terminal' }).waitFor()
  })

  // The report's pictures of a shell's page and the orchestrator's, from the real client: light and dark, 1280 and a phone.
  if (out) for (const width of [390, 1280]) for (const [name, terminal] of [['shell', 'shell'], ['orchestrator', 'seat']]) {
    await test(`${name}'s page pictured at ${width}px`, async page => {
      await open(page, terminal)
      await typing(page)
      await page.locator('[data-attached=true]:visible').waitFor()
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme })
        await page.screenshot({ path: join(out, `${name}-${scheme}-${width}.png`) })
      }
    }, { width, query: '?sidebar' })
  }

  // An agent's page opens on its Activity (ov-1760): it says it is loading until the thread is read, then that there is
  // nothing yet, and neither once there are rows.
  const agentRow = { row: { put: [{ id: 'billing-1', v: 1, thread: 'billing-agent', ord: 1, kind: 'prose', text: 'The invoices reconcile.' }] } }
  for (const width of [390, 768, 1024, 1280]) await test(`an agent’s Activity says it is loading, then that it is empty, at ${width}px`, async page => {
    await open(page, 'billing-agent')
    const loading = page.getByRole('status', { name: 'Loading the conversation', exact: true })
    const empty = page.locator('.g-activity-list > .ui-empty').filter({ hasText: /^No messages yet\. Send one below\.$/ })
    /// `box` is at the top of the space between the tabs and the message box, inside the page.
    const placed = async box => {
      const [at, list, panel] = await Promise.all([box, page.locator('.g-activity-list'), page.locator('.g-ticket-page')].map(part => part.boundingBox()))
      assert.ok(Math.abs(at.y - list.y) <= 1 && at.y + at.height <= list.y + list.height, `${at.y} to ${at.y + at.height}, in ${list.y} to ${list.y + list.height}`)
      assert.ok(at.x > panel.x && Math.abs(at.x - panel.x - (panel.x + panel.width - at.x - at.width)) <= 1, `${at.x} and ${at.width}px wide, in ${panel.x} and ${panel.width}px`)
    }
    await loading.waitFor()
    await placed(loading)
    assert.equal(await empty.count(), 0)
    await pictures(page, 'agent-loading', [width])
    await page.evaluate(() => window.answerRows({}))
    await empty.waitFor()
    await placed(empty)
    assert.equal(await loading.count(), 0)
    await pictures(page, 'agent-empty', [width])
    await page.reload()
    await loading.waitFor()
    await page.evaluate(rows => window.answerRows(rows), agentRow)
    await page.getByText('The invoices reconcile.').waitFor()
    assert.equal(await loading.count() + await empty.count(), 0)
  }, { width, query: '?sidebar&agent' })

  // An agent with no ticket: its page's Activity and its Terminal tab, set beside ov-1751's ticket.html (ov-1760's README).
  if (out) for (const width of [390, 1280]) {
    await test(`an agent's Activity and Terminal pictured at ${width}px`, async page => {
      await open(page, 'billing-agent')
      await page.evaluate(rows => window.answerRows(rows), agentRow)
      await page.getByText('The invoices reconcile.').waitFor()
      for (const [tab, name] of [['Activity', 'activity'], ['Terminal', 'terminal']]) {
        if (name === 'terminal') {
          await screenTab(page)
          await typing(page)
          await page.locator('[data-attached=true]:visible').waitFor()
        } else await page.getByRole('tab', { name: tab, exact: true }).waitFor()
        for (const scheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme: scheme })
          await page.waitForTimeout(400) // the tabs' colour transition
          await page.screenshot({ path: join(out, `agent-${name}-${scheme}-${width}.png`) })
        }
      }
    }, { width, query: '?sidebar&agent' })
  }

  await test('a worktree link opens the exact checkout without selecting a different terminal', async page => {
    const dialog = page.getByRole('dialog', { name: 'New Terminal' })
    await dialog.waitFor()
    assert.equal(await dialog.getByLabel('Worktree', { exact: true }).inputValue(), 'release')
    await page.reload()
    await dialog.waitFor()
    assert.equal(await dialog.getByLabel('Worktree', { exact: true }).inputValue(), 'release')
    assert.equal(new URL(page.url()).searchParams.get('terminal'), null)
  }, { query: '?runner=paired-runner&workspace=delivery&worktree=release' })

  for (const width of [320, 1280]) await test(`long labels at ${width}px`, async page => {
    await open(page, 'shell')
    await typing(page)
    await page.locator('[data-attached=true]:visible').waitFor()
    if (out) await page.screenshot({ path: join(out, `terminal-${width}.png`) })
    const dialog = await work(page)
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    assert.equal(await page.evaluate(() => window.visualViewport.offsetLeft), 0)
    if (out) await page.screenshot({ path: join(out, `start-work-${width}.png`) })
  }, { width })

  // Each page has its own session, even when both use the same grant.
  for (const width of [320, 1280]) {
    await test(`exclusive writer and explicit takeover at ${width}px`, async (first, context) => {
      const second = await context.newPage()
      try {
        await open(first, 'shell')
        await typing(first)
        await second.goto(origin + '/?terminal=shell')
        await second.getByText('Another client is writing to this terminal.', { exact: true }).waitFor({ timeout: 2500 })
        await typing(first)
        for (const page of [first, second]) await page.locator('[data-attached=true]:visible').waitFor()
        const input = page => page.locator('.xterm-helper-textarea:visible')
        await input(first).press('a')
        await first.waitForFunction(() => window.calls.some(c => c.action === 'write'))
        await input(second).press('b')
        assert.equal(await rpc(second, 'write'), undefined)
        await second.getByRole('button', { name: 'Take Over' }).click()
        await typing(second)
        await first.getByText('Another client took over this terminal.', { exact: true }).waitFor()
        assert.equal(await first.locator('.g-term[data-typing]').count(), 0)
        await input(second).press('c')
        await second.waitForFunction(() => window.calls.some(c => c.action === 'write' && c.text === 'c'))
        await input(first).press('d')
        assert.equal((await rpc(first, 'write')).text, 'a')
        for (const page of [first, second]) {
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        }
        if (out) {
          await first.screenshot({ path: join(out, `viewer-${width}.png`) })
          await second.screenshot({ path: join(out, `writer-${width}.png`) })
        }
      } finally {
        await second.close()
      }
    }, { width, sharedWriter: true })
  }
} finally {
  await browser.close()
}
finish(failures)
