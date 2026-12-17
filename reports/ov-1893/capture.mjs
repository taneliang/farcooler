// ov-1893's screenshots: the built web app, headless, over a scratch sshd in front of gaps_daemon.rs beside this file.
// It is not a test: a step that can't be taken is printed and the rest go on. ../ov-1893.md says how to run it.
//
//   node reports/ov-1893/capture.mjs --dist DIST --fake-daemon BINARY --out DIR
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { appWalk, enrolled, openStudio, origin, runner, statusSays } from '../../services/web/test/browser/app-host.mjs'
import { openTerminal, runCommand, showBoard, showNeeds, showPlan } from '../../services/web/test/browser/frame-steps.mjs'

const out = resolve(process.argv[process.argv.indexOf('--out') + 1])
mkdirSync(out, { recursive: true })

let page
const wide = [1280, 800]
const phone = [390, 844]
const size = ([width, height]) => page.setViewportSize({ width, height })
const snap = async name => {
  await page.waitForTimeout(700)
  await page.screenshot({ path: join(out, `${name}.png`) })
}
const step = async (name, run) => {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    console.log(`MISS ${name}: ${String(error.message).split('\n').slice(0, 3).join(' ')}`)
    await snap(`miss-${name}`).catch(() => {})
  }
  // Whatever the step opened is closed, so the next starts clean.
  await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(d => d.close())).catch(() => {})
  await page.keyboard.press('Escape').catch(() => {})
}
const text = selector => page.locator(selector).first().innerText().catch(() => '')

await appWalk(async () => {
  page = await enrolled()
  await size(wide)
  await openStudio(page)
  await page.waitForTimeout(2500)

  await step('board', async () => { await showBoard(page); await snap('board') })
  await step('pane', async () => {
    await snap('pane')
    console.log('pane text:', JSON.stringify((await text('.g-pane')).slice(0, 1500)))
    console.log('pane controls:', JSON.stringify(await page.$$eval('.g-pane button, .g-pane a, .g-pane input, .g-pane textarea', els => els.map(e => e.getAttribute('aria-label') || e.textContent.trim() || e.tagName))))
  })
  await step('needs', async () => {
    await showNeeds(page)
    await page.locator('.g-needs .g-need', { hasText: 'Ready for review' }).locator('.g-need-line').click()
    await snap('needs-review')
    console.log('review row:', JSON.stringify(await page.locator('.g-needs .g-need', { hasText: 'Ready for review' }).innerText()),
      'buttons:', await page.locator('.g-needs .g-need', { hasText: 'Ready for review' }).locator('button').allInnerTexts())
  })
  // Before anything has opened stu-12: its agent's row names it by key alone.
  await step('agent-first', async () => {
    await openTerminal(page, 'stu-12 builder')
    await page.waitForTimeout(1500)
    await snap('agent-first')
    console.log('the asking agent, its ticket not yet opened:', JSON.stringify((await text('.g-page')).slice(0, 200)))
  })
  await step('agent-working', async () => {
    await openTerminal(page, 'stu-14 builder')
    await page.waitForTimeout(2500)
    await snap('agent-working')
    console.log('a working agent goes to', new URL(page.url()).search)
  })
  await step('ticket', async () => {
    await showBoard(page)
    await page.locator('.g-ticket[data-ticket="stu-12"]').click()
    await page.getByRole('button', { name: 'Activity and Notes' }).waitFor()
    await snap('ticket')
    await page.getByRole('button', { name: 'Activity and Notes' }).click()
    await snap('ticket-activity')
  })
  await step('plan', async () => { await showPlan(page); await snap('plan') })
  await step('landings', async () => {
    await page.locator('.g-sb-group a').filter({ hasText: /^Landings/ }).first().click()
    await snap('landings')
  })
  await step('palette-ticket', async () => {
    await showBoard(page)
    await page.keyboard.press('Control+k')
    await page.keyboard.type('stu-12')
    await snap('palette-ticket')
    console.log('palette for stu-12:', await page.getByRole('dialog').getByRole('option').allInnerTexts())
    await page.locator('.ui-palette-input').fill('invoice')
    await page.waitForTimeout(300)
    console.log('palette for invoice:', await page.getByRole('dialog').getByRole('option').allInnerTexts())
    await page.locator('.ui-palette-input').fill('')
    await page.waitForTimeout(300)
    console.log('palette, all:', await page.getByRole('dialog').getByRole('option').allInnerTexts())
  })
  await step('agent', async () => {
    await openTerminal(page, 'stu-12 builder')
    await page.waitForTimeout(1500)
    await snap('agent')
    console.log('the asking agent, its ticket opened before:', JSON.stringify((await text('.g-page')).slice(0, 200)))
  })
  await step('agent-menu', async () => {
    await showBoard(page)
    await page.locator('.g-sidebar .g-agent').filter({ hasText: 'stu-12 builder' }).click({ button: 'right' })
    await snap('agent-menu')
    console.log('menus after a right click:', await page.locator('[role=menu]').count())
  })
  await step('draft', async () => {
    await showBoard(page)
    const box = page.locator('.g-pane textarea').first()
    await box.fill('Start with the PDF, then')
    await page.reload()
    await statusSays(page, 'Connect to studio')
    await page.click('#status-action')
    await box.waitFor({ timeout: 60_000 })
    await page.waitForTimeout(1500)
    console.log('draft after a reload:', JSON.stringify(await box.inputValue()))
    await snap('draft-reload')
  })
  await step('image', async () => {
    const box = page.locator('.g-pane textarea').first()
    await box.fill('')
    await box.evaluate(el => {
      const data = new DataTransfer()
      data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'screen.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await snap('image-paste')
    console.log('after pasting an image the pane has', await page.locator('.g-pane img, .g-pane canvas, .g-pane [class*=attach]').count(), 'image elements')
  })
  await step('keys', async () => {
    await page.evaluate(() => document.activeElement?.blur())
    await page.keyboard.press('?')
    await snap('keys')
  })
  for (const [name, command] of [['commands', 'Commands'], ['new-terminal', 'New Terminal'], ['lost', 'Lost'], ['settings', 'Settings'], ['runner', 'Runner']]) {
    await step(name, async () => { await showBoard(page); await runCommand(page, command); await snap(name) })
  }
  await step('old-chat', async () => {
    await showBoard(page)
    await runCommand(page, 'Orchestrator')
    await page.waitForTimeout(2000)
    await snap('old-chat')
    if (await page.locator('#close-split').isVisible()) await page.click('#close-split')
  })
  await step('orchestrator-terminal', async () => {
    console.log('restart offered in the frame:', await page.getByRole('button', { name: /^Restart/ }).count())
    await page.goto(`${origin}/?runner=studio&workspace=stu&terminal=00000001`)
    await statusSays(page, 'Connect to studio')
    await page.click('#status-action')
    await page.waitForSelector('.g-sidebar .g-agent', { timeout: 60_000 })
    await page.waitForTimeout(2500)
    await snap('orchestrator-terminal')
    console.log('at its own address:', await page.locator('button:visible').filter({ hasText: /Restart/ }).allInnerTexts())
  })
  await step('phone', async () => {
    await size(phone)
    await showBoard(page)
    await snap('phone-board')
    console.log('phone tabs:', await page.locator('.g-tabbar a, .g-tabbar button').allInnerTexts())
    await showNeeds(page)
    await snap('phone-needs')
  })
  await step('phone-ticket', async () => {
    await showBoard(page)
    await page.locator('.g-ticket[data-ticket="stu-12"]').click()
    await page.getByRole('button', { name: 'Activity and Notes' }).waitFor()
    await snap('phone-ticket')
  })
  await step('phone-landings', async () => { await page.locator('.g-tabbar a').filter({ hasText: 'Landings' }).click(); await page.waitForTimeout(2000); await snap('phone-landings')
    console.log('lit tab on Landings:', await page.locator('.g-tabbar [aria-current]').allInnerTexts(), new URL(page.url()).search) })
  await step('phone-home', async () => { await page.locator('.g-tabbar a, .g-tabbar button').nth(2).click(); await snap('phone-home') })
  await step('no-orchestrator', async () => {
    writeFileSync(join(runner.dir, 'seat-exited'), '')
    await size(wide)
    await page.reload()
    await statusSays(page, 'Connect to studio')
    await page.click('#status-action')
    await page.waitForSelector('.g-sidebar .g-agent', { timeout: 60_000 })
    await page.waitForTimeout(1500)
    await page.locator('.g-pane textarea').first().fill('Are you there?')
    await snap('no-orchestrator')
    console.log('Send with the orchestrator ended, disabled:', await page.locator('.g-pane').getByRole('button', { name: 'Send' }).isDisabled())
    await runCommand(page, 'Orchestrator')
    await page.waitForTimeout(1500)
    await snap('no-orchestrator-old')
    console.log('the old split then says:', JSON.stringify((await text('.g-pane')).slice(0, 300)))
    console.log('pane with the orchestrator ended:', JSON.stringify((await text('.g-pane')).slice(0, 500)))
  })
  const methods = join(runner.dir, 'methods')
  if (existsSync(methods)) console.log('methods asked:', [...new Set(readFileSync(methods, 'utf8').split('\n').filter(Boolean))].join(' '))
})
