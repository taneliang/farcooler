// Terminals, conversations and panes over one real sshd, in front of the fake
// daemon:
//
// - twelve terminals opened one after another hold no more than sshd's
//   channels, one left attaches again, Japanese IME text commits once, and a
//   keystroke's echo stays quick while others are loaded (ov-774). With
//   --echo-only the part ends there, with the echo recorded (ov-1842): the Perf
//   workflow measures that and nothing after it, so a later step can't turn
//   Perf red;
// - the shortcuts and their rebinding, and a draft that outlives tickets,
//   sheets, a phone's width, history and a reload (ov-1445);
// - images attached, pasted and dropped reach the agent as one compose; an
//   agent's page switches between its Activity and its terminal (ov-871);
// - in the orchestrator's pane, a half-written message survives a reload, a
//   reply in Markdown draws the picture the agent sent, a call opens, a sent
//   file downloads, and an image and a file go with the message (ov-1895).
//
// With --max-sessions below 10 it is the low-limit check alone (ov-846). With
// --measure FILE, typing and scrolling are written there as JSON, for comparing
// two builds (ov-1510).
//
//   node test/browser/walk-chat.mjs daemon --fake-daemon BINARY [--tunnel-delay MS] [--echo-only] [--max-sessions N] [--measure FILE]

import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { LIVE, appWalk, delay, enrolled, failures, maxSessions, oneFilled, openStudio, runner, session, shoot, studio, throttle, touches, waitForFile } from './app-host.mjs'
import { openScreen, openTerminal, pickSpace, pickedSpace, runCommand, showBoard, showPlan, spaceOptions, terminalRows, waitForOptions } from './frame-steps.mjs'
import { flag, has } from './journey.mjs'
import { scrolling, typing } from './measure.mjs'
import { record } from './perf.mjs'
import { connectIfAsked } from './walk-parts.mjs'

const measureFile = flag('--measure')
const measured = {}

/// Channels sshd has open for sessions from its log: the most at once after
/// log offset `from`, and every refusal logged. A channel is counted from the
/// line that opens it to the line that frees it.
function channels(from = 0) {
  const text = readFileSync(runner.log, 'utf8')
  const held = new Set()
  let peak = 0
  const refused = []
  let at = 0
  for (const line of text.split('\n')) {
    const opened = /channel (\d+): new session|channel (\d+): new \[server-session\]/.exec(line)
    const freed = /channel (\d+): free: server-session/.exec(line) ?? /session open failed, free channel (\d+)/.exec(line)
    if (at >= from) peak = Math.max(peak, held.size)
    if (opened) held.add(opened[1] ?? opened[2])
    else if (freed) held.delete(freed[1])
    // One line for each refusal ("session open failed" follows it).
    if (/no more sessions|administratively prohibited/.test(line)) refused.push(line.trim())
    at += line.length + 1
  }
  return { peak, open: held.size, refused, end: text.length }
}

const sorted = xs => [...xs].sort((a, b) => a - b)
const percentile = (xs, p) => sorted(xs)[Math.min(xs.length - 1, Math.ceil(xs.length * p) - 1)]

/// A runner whose sshd allows fewer sessions than usual (ov-846): eight terminals opened in a row, one at a time
/// on the page, are never refused.
async function lowLimit(page) {
  const buttons = terminalRows(page)
  const mark = channels().end
  for (let i = 0; i < 8; i++) {
    await openScreen(page, buttons.nth(i))
    await page.waitForSelector(LIVE, { timeout: 60_000 })
  }
  await page.waitForTimeout(500)
  const opened = channels(mark)
  if (opened.refused.length) failures.push(`MaxSessions ${maxSessions} refused a channel: ${opened.refused[0]}`)
  console.log(`eight terminals on MaxSessions ${maxSessions}: no refusal, at most ${opened.peak} channels`)
}

/// How many `seq 1 2000000` are started at once in the loaded pane.
const LOADS = 4


/// Many terminals on one connection (ov-774, ov-1760): twelve opened one after another, one on the page at a
/// time, never hold more than a few of sshd's channels, one left attaches again when it is returned to, Japanese
/// IME text commits once and whole, and a keystroke's echo stays quick while `seq 1 2000000` runs in others.
async function panes(page) {
  const buttons = terminalRows(page)
  const total = await buttons.count()
  if (total !== 12) failures.push(`the runner lists ${total} terminals, not 12`)
  await page.evaluate(() => {
    const fc = (globalThis.__fc = { downs: [], echoes: [] })
    document.addEventListener('keydown', e => fc.downs.push(e.timeStamp), true)
    // Told by the terminal after each chunk is parsed.
    globalThis.__fcMeasure = () => fc.echoes.push(performance.now())
  })
  const open = async i => {
    await openScreen(page, buttons.nth(i))
    await page.waitForSelector(LIVE, { timeout: 60_000 })
    await page.locator('.g-term-host .xterm-helper-textarea').focus()
  }
  const mark = channels().end

  for (let i = 0; i < 12; i++) await open(i)
  await page.waitForTimeout(500)
  const opened = channels(mark)
  // A floor, so that a log wording the patterns don't match (peak 0) cannot pass.
  if (opened.peak < 1) failures.push(`sshd's log showed no channel for twelve terminals, so the log wording may have changed`)
  if (opened.peak > 6) failures.push(`twelve terminals opened in turn held ${opened.peak} channels at once: a left terminal keeps its channel`)
  if (opened.refused.length) failures.push(`sshd refused a channel: ${opened.refused[0]}`)
  const hosts = await page.evaluate(() => document.querySelectorAll('.g-term-host .terminal-host').length)
  if (hosts !== 1) failures.push(`${hosts} terminals are on the page, not 1`)
  console.log(`twelve terminals opened one after another held at most ${opened.peak} of sshd's 10 channels, with ${opened.refused.length} refusals`)

  // The first was left; going back attaches it again.
  await open(0)
  await page.waitForTimeout(500)
  const echoes = await page.evaluate(() => __fc.echoes.length)
  await page.keyboard.type('x')
  const back = await page
    .waitForFunction(n => __fc.echoes.length > n, echoes, { timeout: 10_000 })
    .then(
      () => true,
      () => false,
    )
  if (!back) failures.push('a terminal that was left did not echo after it was returned to')
  else console.log('the first terminal, left and returned to, attached again and echoed')

  // IME: composition sends nothing, and the commit sends the text once.
  const cdp = await session.context.newCDPSession(page)
  const before = runner.typed()
  for (const text of ['に', 'にほ', '日本']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  await page.waitForTimeout(300)
  const composing = runner.typed().slice(before.length)
  await cdp.send('Input.insertText', { text: '日本語' })
  const deadline = Date.now() + 10_000
  while (runner.typed().length === before.length + composing.length && Date.now() < deadline) await new Promise(r => setTimeout(r, 100))
  await page.waitForTimeout(300)
  const committed = runner.typed().slice(before.length)
  if (composing !== '') failures.push(`composition sent ${JSON.stringify(composing)} before it was committed`)
  if (committed !== '日本語') failures.push(`IME committed ${JSON.stringify(committed)}, not "日本語"`)
  else console.log('Japanese IME composition sent nothing, and its commit sent 日本語 once (Chromium; Safari is checked by hand)')

  // A load on the runner in one terminal, typing in another. The page streams only the one on screen.
  await open(1)
  await page.waitForTimeout(500)
  // The command takes about three seconds to print, and a keystroke's echo
  // takes a round trip, so one run would leave too few samples. Four at once
  // make a load four times heavier than the one asked for, for about twelve.
  for (let i = 0; i < LOADS; i++) {
    await page.keyboard.type('seq 1 2000000')
    await page.keyboard.press('Enter')
  }
  await open(2)
  await page.waitForTimeout(500)
  const samples = []
  let loaded = 0
  for (let i = 0; i < 100; i++) {
    const n = await page.evaluate(() => __fc.echoes.length)
    await page.keyboard.press('a')
    const ok = await page.waitForFunction(n => __fc.echoes.length > n, n, { timeout: 10_000 }).then(
      () => true,
      () => false,
    )
    if (!ok) {
      failures.push('a keystroke under load was never echoed')
      break
    }
    const got = await page.evaluate(n => {
      const down = __fc.downs[__fc.downs.length - 1]
      return { ms: __fc.echoes[n] - down }
    }, n)
    // The delay asked for (--tunnel-delay, both ways) is the network's.
    samples.push(got.ms - 2 * delay)
    await page.waitForTimeout(40 + Math.floor(Math.random() * 40))
  }
  if (samples.length < 100) failures.push(`only ${samples.length} keystrokes were echoed`)
  else {
    const p95 = percentile(samples, 0.95)
    console.log(
      `echo after ${LOADS} x seq 1 2000000 was started in another terminal, keydown to xterm's parse callback, not paint, with the configured 2 x tunnel delay (${2 * delay} ms) taken off, not a measured one, cpu throttle ${throttle}x: ` +
        `n=${samples.length} p50=${percentile(samples, 0.5).toFixed(1)} ms p95=${p95.toFixed(1)} ms max=${Math.max(...samples).toFixed(1)} ms`,
    )
    // Recorded, not judged here (ov-1773): it measures the machine's load as
    // much as the pane's, and the landing gate's Mac runs at loads of 30 to
    // 66. The Perf workflow judges it against its baseline in perf-baseline.json.
    record('echo', 'keystroke echo under load, p95', Math.round(p95 * 10) / 10, 'ms', `n=${samples.length}`)
  }
}

/// ov-1445, ov-1760: real WASM and one authenticated session: a shell's page, the shortcuts and their rebinding,
/// and the orchestrator's draft through tickets, sheets, a phone's width, history and a reload.
async function workstationWalk(page) {
  const assert = (ok, message) => { if (!ok) throw new Error(message) }
  const pane = page.locator('[data-region="pane"]')
  const draft = pane.locator('[data-composer]')

  await openTerminal(page, 'billing shell')
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  if (measureFile) {
    // Echoed lines give the terminal scrollback to scroll through.
    const keys = page.locator('.g-term-host .xterm-helper-textarea')
    await keys.focus()
    for (let i = 0; i < 80; i++) {
      await page.keyboard.type(`line ${i}`)
      await page.keyboard.press('Enter')
    }
    await page.waitForTimeout(500)
    measured.terminalTyping = await typing(page, keys, 'the quick brown fox jumps over the lazy dog 0123456789')
    measured.terminalScroll = await scrolling(page, page.locator('.g-term-host .xterm'))
  }

  await runCommand(page, 'Keyboard Shortcuts')
  const dialog = page.locator('#shortcuts')
  const shortcut = dialog.getByRole('textbox', { name: 'Board', exact: true })
  // J is Tickets on Screen's, so it is refused until that command gives it up.
  await shortcut.fill('J')
  await shortcut.press('Tab')
  await dialog.getByText('That shortcut is already assigned.').waitFor()
  await shortcut.fill('Q')
  await shortcut.press('Tab')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  // A terminal keeps the key; the page takes it.
  await page.locator('.g-term-host .xterm-helper-textarea').focus()
  await page.keyboard.press('Alt+Shift+Q')
  await page.locator('.g-ticket-page[data-terminal]').waitFor()
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.keyboard.press('Alt+Shift+Q')
  await page.locator('.g-board').waitFor()

  const planned = page.locator('.g-plan-row[data-row="bil-7"]')
  await showPlan(page)
  await planned.waitFor()
  await draft.fill('Keep the invoice export draft here.')
  if (measureFile) {
    measured.chatTyping = await typing(page, draft, 'the quick brown fox jumps over the lazy dog 0123456789')
    await draft.fill('Keep the invoice export draft here.')
    writeFileSync(measureFile, JSON.stringify(measured, null, 2) + '\n')
    console.log(`measured typing and scrolling into ${measureFile}`)
  }
  await shoot(page, 'workstation-plan')
  await showBoard(page)
  // The Board's list is Glacier's (ov-1756): a ticket is a row of its listbox; an opened ticket is its page (ov-1757).
  const row = page.locator('.g-board .g-ticket[data-ticket="bil-7"]', { hasText: 'Invoice export' })
  await row.waitFor()
  await shoot(page, 'workstation-board')
  await row.click()
  await page.locator('.g-ticket-page').getByRole('heading', { name: 'Invoice export', exact: true }).waitFor()
  assert(await draft.inputValue() === 'Keep the invoice export draft here.', 'the board ticket hid the orchestrator draft')
  await page.goBack()
  await row.waitFor()
  await page.goBack()
  await planned.waitFor()
  await page.setViewportSize({ width: 390, height: 560 })
  // On a phone the frame has a tab bar and no beside pane: the page fits, and Home is the orchestrator, with its draft.
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the phone page scrolls sideways')
  await page.locator('.g-tabbar').waitFor()
  await draft.waitFor({ state: 'hidden' }).catch(() => assert(false, 'the phone showed the orchestrator beside the page'))
  await page.locator('.g-tabbar a').filter({ hasText: /^Home/ }).click()
  await draft.waitFor()
  assert(await draft.inputValue() === 'Keep the invoice export draft here.', 'Home lost the orchestrator draft')
  await showPlan(page)

  // The ticket is the keyboard's row, so Back returns to it in view (ov-1758).
  await page.locator('.g-plan .v-list').focus()
  for (let i = 0; i < 5 && !await page.locator('.g-plan-row[data-row="bil-7"][data-active]').count(); i++) await page.keyboard.press('j')
  await page.keyboard.press('Enter')
  await page.locator('.g-ticket-page .g-activity').waitFor()
  await runCommand(page, 'Workflow Runs')
  await page.locator('#workflow-runs[open]').getByText('No workflow runs.').waitFor()
  await oneFilled(page, 'workflow runs')
  await page.goBack()
  await page.locator('.g-ticket-page').waitFor()
  await page.goBack()
  await planned.waitFor()
  assert(await planned.evaluate(row => {
    const { top, bottom } = row.getBoundingClientRect()
    const list = row.closest('.v-list').getBoundingClientRect()
    return row.dataset.active === 'true' && top >= list.top && bottom <= list.bottom
  }), 'Back from a ticket did not return to its line of the Plan')
  await page.goForward()
  await page.locator('.g-ticket-page').waitFor()
  await page.goForward()
  await page.locator('#workflow-runs[open]').getByText('No workflow runs.').waitFor()

  // The reload is checked beside the pane again: a phone shows one of the two at a time.
  await page.setViewportSize({ width: 1280, height: 800 })
  const before = touches
  await page.reload()
  await connectIfAsked(page)
  await page.locator('#workflow-runs[open]').getByText('No workflow runs.').waitFor()
  await draft.waitFor()
  assert(await draft.inputValue() === 'Keep the invoice export draft here.', 'reload lost the orchestrator draft')
  assert(touches === before, 'restoring the page after a reload needed a passkey touch')
  await page.keyboard.press('Escape')
  await openTerminal(page, 'billing shell')
  const billing = await pickedSpace(page)
  await pickSpace(page, (await spaceOptions(page))[0])
  await page.goBack()
  await page.waitForFunction(id => document.querySelector('.g-shell')?.dataset.workspace === id, billing)
  await page.goForward()
  await page.waitForFunction(id => document.querySelector('.g-shell')?.dataset.workspace !== id, billing)
  await page.goBack()
  console.log('shortcuts and their rebinding, history and draft restoration passed')
}

/// An agent's page (ov-871, ov-1760): its Activity takes images with a message, and its Terminal tab keystrokes.
async function agentWalk(page) {
  await openTerminal(page, 'billing agent')
  const activity = page.locator('.g-ticket-page .g-ticket-activity')
  const box = activity.locator('textarea')
  await box.waitFor({ timeout: 30_000 })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const chooser = page.waitForEvent('filechooser')
  await activity.locator('.g-attach').click()
  await (await chooser).setFiles([{ name: 'pixel.png', mimeType: 'image/png', buffer: png }])
  await activity.locator('.g-waiting').first().waitFor()
  await page.evaluate(async b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    const pasted = new DataTransfer()
    pasted.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
    const activity = document.querySelector('.g-ticket-page .g-ticket-activity')
    activity.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: pasted, bubbles: true, cancelable: true }))
    const dropped = new DataTransfer()
    dropped.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }))
    activity.dispatchEvent(new DragEvent('drop', { dataTransfer: dropped, bubbles: true, cancelable: true }))
  }, png.toString('base64'))
  await activity.locator('.g-waiting').nth(2).waitFor()
  await shoot(page, 'workspace-images')
  await box.fill('What is in these?')
  await box.press('Enter')
  await waitForFile(join(runner.dir, 'composed'), 'What is in these?')
  await waitForFile(join(runner.dir, 'images'), `image/png ${png.length}`)
  // The runner has the message once its file says so; the page clears what waited when the answer arrives.
  await activity.locator('.g-waiting').first().waitFor({ state: 'detached', timeout: 30_000 })
  const images = readFileSync(join(runner.dir, 'images'), 'utf8').trim().split('\n')
  if (images.length !== 3 || images.some(i => i !== `image/png ${png.length}`)) failures.push(`the runner got images ${JSON.stringify(images)}`)
  else console.log('an attached, a pasted and a dropped image reached the agent with the words as one compose')

  await page.locator('.g-ticket-page').getByRole('tab', { name: 'Terminal', exact: true }).click()
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  const before = runner.typed()
  await page.locator('.g-term-host .xterm-helper-textarea').focus()
  await page.keyboard.type('whoami')
  const deadline = Date.now() + 30_000
  while (!runner.typed().endsWith('whoami') && Date.now() < deadline) await new Promise(r => setTimeout(r, 100))
  if (!runner.typed().endsWith('whoami')) failures.push(`the agent's terminal got ${JSON.stringify(runner.typed().slice(before.length))}`)
  await shoot(page, 'workspace-agent-terminal')
  await page.locator('.g-ticket-page').getByRole('tab', { name: 'Activity', exact: true }).click()
  await activity.waitFor()
  if (await page.locator(LIVE).count()) failures.push('the terminal kept its channel after switching back to Activity')
  console.log('an agent switched from its Activity to its terminal, took keystrokes there, and came back')
  await shoot(page, 'workspace-agent')
}

/// The orchestrator's pane over the real core and sshd (ov-1895), on Billing's
/// agent, which holds the seat. Every other state of it is pane-part.mjs's.
async function orchestratorWalk(page) {
  const pane = page.locator('[data-region="pane"]')
  const box = pane.locator('[data-composer]')
  await showBoard(page)
  await box.fill('Half a message, ')
  // From here the runner takes files, and has some to show: it says so as the page connects again.
  writeFileSync(join(runner.dir, 'uploads'), '')
  await page.reload()
  await connectIfAsked(page)
  await box.waitFor({ timeout: 60_000 })
  if (await box.inputValue() !== 'Half a message, ') failures.push(`after a reload the pane's box held ${JSON.stringify(await box.inputValue())}`)
  // Billing's two questions answered, so the thread ends with the reply and Send is the window's one filled button.
  for (const answer of ['Allow', 'PDF']) {
    const card = pane.locator('.g-question').filter({ has: page.getByRole('button', { name: answer, exact: true }) })
    await card.getByRole('button', { name: answer, exact: true }).click()
    await card.waitFor({ state: 'detached', timeout: 30_000 })
  }
  await pane.locator('.g-prose strong', { hasText: 'two' }).waitFor({ timeout: 30_000 })
  for (const name of ['First page', 'invoice.png']) {
    await page.waitForFunction(alt => document.querySelector(`[data-region="pane"] .g-picture img[alt="${alt}"]`)?.naturalWidth === 1, name, { timeout: 30_000 })
  }
  await pane.locator('.g-call-line', { hasText: 'Render the invoice' }).click()
  await pane.locator('.g-detail pre', { hasText: 'wrote invoice.png' }).waitFor()
  const saved = page.waitForEvent('download')
  await pane.locator('.g-file', { hasText: 'invoice.log' }).getByRole('button', { name: 'Download' }).click()
  if (readFileSync(await (await saved).path(), 'utf8') !== 'wrote invoice.png\n') failures.push('the downloaded file is not what the agent sent')
  await shoot(page, 'orchestrator-reply')
  await box.evaluate(node => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(1_500_000)], 'photo.png', { type: 'image/png' }))
    data.items.add(new File(['a,b'], 'rows.csv', { type: 'text/csv' }))
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await pane.locator('.g-waiting').nth(1).waitFor()
  await shoot(page, 'orchestrator-files')
  await box.focus()
  await page.keyboard.press('End')
  await page.keyboard.type('and the rest.')
  await page.keyboard.press('Enter')
  await waitForFile(join(runner.dir, 'composed'), 'Half a message, and the rest.')
  await waitForFile(join(runner.dir, 'images'), 'image/png 1500000')
  await waitForFile(join(runner.dir, 'files'), 'rows.csv 3')
  await pane.locator('.g-waiting').first().waitFor({ state: 'detached', timeout: 30_000 })
  if (await box.inputValue()) failures.push(`the sent message stayed in the box: ${JSON.stringify(await box.inputValue())}`)
  console.log('the orchestrator pane kept a draft through a reload, drew a reply and what the agent sent, and sent an image and a file')
}

/// ov-1760: the connection's toast holds Reconnect, so it has no Dismiss, and it leaves with the work screen. The last
/// step: the runner's sshd is stopped for good.
async function lostLinkWalk(page) {
  // The listener first, so no try gets back in; then the sessions it left running.
  const sessions = spawnSync('/usr/bin/pgrep', ['-P', String(runner.pid)]).stdout.toString().split('\n').filter(Boolean)
  process.kill(runner.pid)
  for (const pid of sessions) spawnSync('/bin/kill', [pid])
  const link = page.locator('.ui-toast[data-notice="link"]')
  // Reconnect is asked for only after 9 s of silence and AUTO_FOR_MS (60 s) of tries by itself (reconnect.ts).
  await link.waitFor({ timeout: 150_000 })
  if (await link.locator('[aria-label="Dismiss"]').count()) failures.push('the link toast can be dismissed, which loses its Reconnect')
  await runCommand(page, 'Add a New Runner')
  await page.locator('#work').waitFor({ state: 'hidden', timeout: 30_000 })
  await link.waitFor({ state: 'detached', timeout: 10_000 }).then(
    () => console.log('a lost link raised a toast, which left with the work screen for Add Runner'),
    () => failures.push('the link toast outlived the work screen'),
  )
}

await appWalk(async () => {
  const page = await enrolled()
  await openStudio(page)
  await openScreen(page, terminalRows(page).first())
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  if (maxSessions < 10) return lowLimit(page)
  await panes(page)
  if (has('--echo-only')) return console.log('--echo-only: the walk ends here, after the echo under load')

  // Billing has a shell and an agent, whose conversation the rest uses.
  writeFileSync(join(runner.dir, 'billing'), '')
  await openStudio(page)
  await waitForOptions(page, options => options.includes('Billing · Studio'))
  await pickSpace(page, 'Billing · Studio')
  await openTerminal(page, 'billing shell')
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await workstationWalk(page)
  await agentWalk(page)
  await orchestratorWalk(page)
  await lostLinkWalk(page)
})
