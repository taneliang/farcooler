// Terminals, conversations and panes over one real sshd, in front of the fake
// daemon:
//
// - twelve panes opened one after another hold no more than sshd's channels,
//   one let go of attaches again, Japanese IME text commits once, and a
//   keystroke's echo stays quick while another pane is loaded (ov-774). With
//   --echo-only the part ends there, with the echo recorded (ov-1842): the Perf
//   workflow measures that and nothing after it, so a later step can't turn
//   Perf red;
// - a split, its focus, palette and shortcuts, and a draft that outlives
//   tickets, sheets, a phone's width, history and a reload (ov-1445);
// - images attached, pasted and dropped reach the agent as one compose, and one
//   past the limit is refused; an agent's pane switches between its
//   conversation and its terminal (ov-871);
// - in the orchestrator's pane, a half-written message survives a reload, a
//   reply in Markdown draws the picture the agent sent, a call opens, a sent
//   file downloads, and an image and a file go with the message (ov-1895).
//
// With --max-sessions below 10 it is the low-limit check alone (ov-846). With
// --measure FILE, typing and scrolling are written there as JSON, for comparing
// two builds (ov-1510).
//
//   node test/browser/walk-chat.mjs daemon --fake-daemon BINARY [--tunnel-delay MS] [--echo-only] [--max-sessions N] [--measure FILE]

import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { LIVE, appWalk, delay, enrolled, failures, maxSessions, oneFilled, openStudio, runner, session, shoot, statusSays, studio, throttle, touches, waitForFile } from './app-host.mjs'
import { openTerminal, pickSpace, pickedSpace, runCommand, showBoard, showPlan, spaceOptions, terminalRows, waitForOptions } from './frame-steps.mjs'
import { flag, has } from './journey.mjs'
import { scrolling, typing } from './measure.mjs'
import { record } from './perf.mjs'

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

/// A runner whose sshd allows fewer sessions than the page assumes (ov-846):
/// eight panes opened in a row cost one refusal, the first, and no more. The
/// page says nothing about it.
async function lowLimit(page) {
  const buttons = terminalRows(page)
  const mark = channels().end
  for (let i = 0; i < 8; i++) {
    await buttons.nth(i).click()
    await page.waitForFunction(rowLit, i)
    await page.waitForSelector(LIVE, { timeout: 60_000 })
  }
  await page.waitForTimeout(500)
  const opened = channels(mark)
  if (opened.refused.length < 1) failures.push(`MaxSessions ${maxSessions} refused nothing for eight panes, so the check proved nothing`)
  if (opened.refused.length > 1) failures.push(`${opened.refused.length} refusals for eight panes, and only the first is expected: ${opened.refused[1]}`)
  // A refused session is opened and freed within a few log lines, so the
  // peak may count it once more.
  if (opened.peak > maxSessions + opened.refused.length) failures.push(`eight panes held ${opened.peak} channels at once, and sshd allows ${maxSessions}`)
  const note = await page.evaluate(() => document.querySelector('#pane-note')?.textContent ?? '')
  if (note.trim()) failures.push(`the page said "${note}" about a refusal it recovered from`)
  console.log(`eight panes on MaxSessions ${maxSessions}: ${opened.refused.length} refusal, at most ${opened.peak} channels, the page silent`)
}

/// How many `seq 1 2000000` are started at once in the loaded pane.
const LOADS = 4

/// Whether the `i`th terminal row of the Agents list is lit (the page shows it).
const rowLit = i => [...document.querySelectorAll('.g-sidebar .g-agent:not([data-kind="orchestrator"])')][i]?.getAttribute('aria-current') === 'page'

/// Many panes on one connection (ov-774): twelve opened one after another
/// never hold more than ten of sshd's channels, a pane let go of attaches
/// again when it is returned to, Japanese IME text commits once and whole,
/// and a keystroke's echo in one pane stays quick while `seq 1 2000000` fills
/// another.
async function panes(page) {
  const buttons = terminalRows(page)
  const total = await buttons.count()
  if (total !== 12) failures.push(`the runner lists ${total} terminals, not 12`)
  await page.evaluate(() => {
    const fc = (globalThis.__fc = { downs: [], echoes: [], load: [] })
    document.addEventListener('keydown', e => fc.downs.push(e.timeStamp), true)
    // Told by the pane after each chunk is parsed: in front, or hidden.
    globalThis.__fcMeasure = inFront => (inFront ? fc.echoes : fc.load).push(performance.now())
  })
  const mark = channels().end

  for (let i = 0; i < 12; i++) {
    await buttons.nth(i).click()
    await page.waitForFunction(rowLit, i)
    await page.waitForSelector(LIVE, { timeout: 60_000 })
  }
  await page.waitForTimeout(500)
  const opened = channels(mark)
  // A floor, so that a log wording the patterns don't match (peak 0) cannot pass.
  if (opened.peak < 7) failures.push(`sshd's log showed ${opened.peak} channels at most for twelve panes, and at least 7 are expected (a control channel and 6 panes), so the log wording may have changed`)
  if (opened.peak > 10) failures.push(`twelve panes held ${opened.peak} channels at once, and sshd allows 10`)
  if (opened.refused.length) failures.push(`sshd refused a channel: ${opened.refused[0]}`)
  const hosts = await page.evaluate(() => document.querySelectorAll('#terminal .terminal-host').length)
  if (hosts !== 12) failures.push(`${hosts} terminals are on the page, not 12`)
  console.log(`twelve panes opened one after another held at most ${opened.peak} of sshd's 10 channels, with ${opened.refused.length} refusals`)

  // The first was let go of for room; going back attaches it again.
  await buttons.nth(0).click()
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await page.waitForTimeout(500)
  const echoes = await page.evaluate(() => __fc.echoes.length)
  await page.keyboard.type('x')
  const back = await page
    .waitForFunction(n => __fc.echoes.length > n, echoes, { timeout: 10_000 })
    .then(
      () => true,
      () => false,
    )
  if (!back) failures.push('a pane that was let go of did not echo after it was returned to')
  else console.log('the first pane, let go of for room, attached again and echoed')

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

  // A load in one pane, typing in another.
  await buttons.nth(1).click()
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await page.waitForTimeout(500)
  // The command takes about three seconds to print, and a keystroke's echo
  // takes a round trip, so one run would leave too few samples. Four at once
  // make a load four times heavier than the one asked for, for about twelve.
  for (let i = 0; i < LOADS; i++) {
    await page.keyboard.type('seq 1 2000000')
    await page.keyboard.press('Enter')
  }
  await buttons.nth(2).click()
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await page.waitForTimeout(500)
  const started = await page
    .waitForFunction(() => __fc.load.length > 20, null, { timeout: 60_000 })
    .then(
      () => true,
      () => false,
    )
  if (!started) {
    failures.push('the load in the hidden pane never started')
    return
  }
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
      const load = __fc.load[__fc.load.length - 1] ?? 0
      return { ms: __fc.echoes[n] - down, underLoad: performance.now() - load < 250, chunks: __fc.load.length }
    }, n)
    // The delay asked for (--tunnel-delay, both ways) is the network's.
    samples.push({ ms: got.ms - 2 * delay, underLoad: got.underLoad })
    await page.waitForTimeout(40 + Math.floor(Math.random() * 40))
  }
  const under = samples.filter(s => s.underLoad).map(s => s.ms)
  const load = await page.evaluate(() => ({ chunks: __fc.load.length, first: __fc.load[0], last: __fc.load.at(-1), now: performance.now() }))
  const chunks = load.chunks
  console.log(`the load parsed ${chunks} chunks from ${load.first.toFixed(0)} to ${load.last.toFixed(0)} ms, ${(load.now - load.last).toFixed(0)} ms before the last sample`)
  if (under.length < 20) failures.push(`only ${under.length} of ${samples.length} keystrokes were typed while the load was running`)
  else {
    const p95 = percentile(under, 0.95)
    console.log(
      `echo while ${LOADS} x seq 1 2000000 ran in another pane, keydown to xterm's parse callback, not paint, with the configured 2 x tunnel delay (${2 * delay} ms) taken off, not a measured one, cpu throttle ${throttle}x: ` +
        `n=${under.length} p50=${percentile(under, 0.5).toFixed(1)} ms p95=${p95.toFixed(1)} ms max=${Math.max(...under).toFixed(1)} ms, ${chunks} chunks of load parsed`,
    )
    // Recorded, not judged here (ov-1773): it measures the machine's load as
    // much as the pane's, and the landing gate's Mac runs at loads of 30 to
    // 66. The Perf workflow judges it against its baseline in perf-baseline.json.
    record('echo', 'keystroke echo under load, p95', Math.round(p95 * 10) / 10, 'ms', `n=${under.length}`)
  }
}

/// ov-1445: real WASM projection, two pane streams and one authenticated session.
async function workstationWalk(page) {
  const assert = (ok, message) => { if (!ok) throw new Error(message) }
  const palette = page.locator('#workspace-commands')
  const main = page.locator('#workspace-main')
  const side = page.locator('#workspace-side')
  const draft = side.getByRole('textbox', { name: 'Message', exact: true })
  const focus = async slot => page.waitForFunction(slot => document.getElementById(`workspace-${slot}`)?.dataset.focused === 'true', slot)
  const commands = () => runCommand(page, 'Commands')
  const action = label => palette.getByRole('button', { name: new RegExp(`^${label}`) })

  await openTerminal(page, 'billing shell')
  await commands()
  await action('Split Pane').click()
  await focus('side')
  await openTerminal(page, 'billing agent')
  await side.getByRole('button', { name: 'Raw Terminal' }).click()
  await side.locator('.xterm').waitFor()
  await page.waitForSelector('#side-stage [data-attached="true"]:not([hidden])')
  assert(await main.locator('.xterm').isVisible(), 'the main terminal disappeared after splitting')
  if (measureFile) {
    // Echoed lines give the terminal scrollback to scroll through.
    const keys = main.locator('.xterm-helper-textarea')
    await keys.focus()
    for (let i = 0; i < 80; i++) {
      await page.keyboard.type(`line ${i}`)
      await page.keyboard.press('Enter')
    }
    await page.waitForTimeout(500)
    measured.terminalTyping = await typing(page, keys, 'the quick brown fox jumps over the lazy dog 0123456789')
    measured.terminalScroll = await scrolling(page, main.locator('.xterm'))
  }

  await main.locator('.xterm').click()
  await focus('main')
  await page.keyboard.press('Alt+Shift+F')
  assert(await main.getAttribute('data-focused') === 'true', 'the shortcut stole focus from xterm')
  await main.focus()
  await page.keyboard.press('Alt+Shift+F')
  await focus('side')

  await commands()
  await action('Keyboard Shortcuts').click()
  const shortcut = palette.getByRole('textbox', { name: 'Focus Other Pane', exact: true })
  // J is Tickets on Screen's, so it is refused until that command gives it up.
  await shortcut.fill('J')
  await shortcut.press('Tab')
  await palette.getByText('That shortcut is already assigned.').waitFor()
  await shortcut.fill('Q')
  await shortcut.press('Tab')
  await palette.getByRole('button', { name: 'Close', exact: true }).click()
  await side.focus()
  await page.keyboard.press('Alt+Shift+Q')
  await focus('main')

  await showPlan(page)
  await page.locator('#plan .plan-ticket').waitFor()
  // The orchestrator into its pane, as the old footer's Orchestrator did: the palette's now (ov-1778). Billing's agent
  // holds the seat; opening its row would put it in the page as a terminal, a history entry of its own.
  await runCommand(page, 'Orchestrator')
  await side.getByRole('button', { name: 'Chat', exact: true }).click()
  if (measureFile) {
    measured.chatTyping = await typing(page, draft, 'the quick brown fox jumps over the lazy dog 0123456789')
    await draft.fill('')
    writeFileSync(measureFile, JSON.stringify(measured, null, 2) + '\n')
    console.log(`measured typing and scrolling into ${measureFile}`)
  }
  await draft.fill('Keep the invoice export draft here.')
  await side.locator('.bubble').first().waitFor()
  await shoot(page, 'workstation-plan')
  await showBoard(page)
  // The Board's list is Glacier's (ov-1756): a ticket is a row of its listbox; an opened ticket is the old board's card.
  const board = page.locator('#board')
  const row = page.locator('.g-board .g-ticket[data-ticket="bil-7"]', { hasText: 'Invoice export' })
  await row.waitFor()
  await shoot(page, 'workstation-board')
  await row.click()
  await board.getByRole('heading', { name: 'Invoice export', exact: true }).waitFor()
  assert(await draft.inputValue() === 'Keep the invoice export draft here.', 'the board ticket hid the orchestrator draft')
  await page.goBack()
  await row.waitFor()
  await page.goBack()
  await page.locator('#plan .plan-ticket').waitFor()
  await page.setViewportSize({ width: 390, height: 560 })
  // On a phone the frame has a tab bar and no beside pane: the page fits, and Home is the orchestrator, with its draft.
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the phone page scrolls sideways')
  await page.locator('.g-tabbar').waitFor()
  await draft.waitFor({ state: 'hidden' }).catch(() => assert(false, 'the phone showed the orchestrator beside the page'))
  await page.locator('.g-tabbar a').filter({ hasText: /^Home/ }).click()
  await draft.waitFor()
  assert(await draft.inputValue() === 'Keep the invoice export draft here.', 'Home lost the orchestrator draft')
  await showPlan(page)
  // While a card or a sheet is up on a phone the orchestrator's pane is not drawn; its draft is still the one it was.
  const kept = side.locator('.chat-input')

  const plan = page.locator('#plan')
  const position = await plan.evaluate(el => {
    el.scrollTop = 85
    return el.scrollTop
  })
  assert(position > 0, 'the narrow Plan fixture has no scroll position to restore')
  await page.waitForFunction(position => {
    const prefix = 'fc-workspace:'
    return Object.keys(localStorage).some(key => key.startsWith(prefix) && key.includes(':scroll:') &&
      key.includes('"plan"') && localStorage.getItem(key) === String(position))
  }, position)
  // The click scrolls the ticket into view itself. Use its keyboard action
  // with preventScroll to preserve the position being tested.
  await page.locator('#plan .plan-ticket').first().evaluate(button => button.focus({ preventScroll: true }))
  await page.keyboard.press('Enter')
  await page.locator('#detail[open] .detail-note').waitFor()
  assert(await kept.inputValue() === 'Keep the invoice export draft here.', 'ticket lost the orchestrator draft')
  await runCommand(page, 'Workflow Runs')
  await page.locator('#workflow-runs[open]').getByText('No workflow runs.').waitFor()
  assert(await kept.inputValue() === 'Keep the invoice export draft here.', 'workflow lost the orchestrator draft')
  await oneFilled(page, 'workflow runs')
  await page.goBack()
  await page.locator('#detail[open]').waitFor()
  await page.goBack()
  await page.locator('#plan .plan-ticket').waitFor()
  await page.waitForFunction(position => document.getElementById('plan').scrollTop === position, position)
  await page.goForward()
  await page.locator('#detail[open]').waitFor()
  await page.goForward()
  await page.locator('#workflow-runs[open]').getByText('No workflow runs.').waitFor()

  // The reload is checked beside the pane again: a phone shows one of the two at a time.
  await page.setViewportSize({ width: 1280, height: 800 })
  await main.focus()
  const before = touches
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.locator('#workflow-runs[open]').getByText('No workflow runs.').waitFor()
  await draft.waitFor()
  assert(await draft.inputValue() === 'Keep the invoice export draft here.', 'reload lost the orchestrator draft')
  assert(await main.getAttribute('data-focused') === 'true', 'reload lost the focused pane')
  assert(touches - before === 1, 'restoring two panes needed more than one passkey touch')
  await main.focus()
  await page.keyboard.press('Alt+Shift+Q')
  await focus('side')
  await page.click('#close-split')
  await openTerminal(page, 'billing shell')
  const billing = await pickedSpace(page)
  await pickSpace(page, (await spaceOptions(page))[0])
  await page.goBack()
  await page.waitForFunction(id => document.querySelector('.g-shell')?.dataset.workspace === id, billing)
  await page.goForward()
  await page.waitForFunction(id => document.querySelector('.g-shell')?.dataset.workspace !== id, billing)
  await page.goBack()
  await page.setViewportSize({ width: 1280, height: 800 })
  console.log('split, pane focus, palette and remapping, history and draft restoration passed')
}

/// An agent's conversation and its images (ov-871).
async function imageWalk(page) {
  await openTerminal(page, 'billing agent')
  await page.waitForSelector('.chat-host:not([hidden]) .bubble', { timeout: 30_000 })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const chooser = page.waitForEvent('filechooser')
  await page.click('.chat-host:not([hidden]) .chat-attach')
  await (await chooser).setFiles([{ name: 'pixel.png', mimeType: 'image/png', buffer: png }])
  await page.evaluate(async b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    const pasted = new DataTransfer()
    pasted.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
    document.querySelector('.chat-host:not([hidden]) .chat-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: pasted, bubbles: true, cancelable: true }))
    const dropped = new DataTransfer()
    dropped.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }))
    document.querySelector('.chat-host:not([hidden])').dispatchEvent(new DragEvent('drop', { dataTransfer: dropped, bubbles: true, cancelable: true }))
  }, png.toString('base64'))
  await page.waitForFunction(() => document.querySelectorAll('.chat-host:not([hidden]) .chat-thumb').length === 3)
  await shoot(page, 'workspace-images')
  await page.fill('.chat-host:not([hidden]) .chat-input', 'What is in these?')
  await page.press('.chat-host:not([hidden]) .chat-input', 'Enter')
  await waitForFile(join(runner.dir, 'composed'), 'What is in these?')
  await waitForFile(join(runner.dir, 'images'), `image/png ${png.length}`)
  // The runner has the message once its file says so; the page clears the thumbnails when the answer arrives.
  await page.waitForFunction(() => !document.querySelector('.chat-host:not([hidden]) .chat-thumb'), null, { timeout: 30_000 })
  const images = readFileSync(join(runner.dir, 'images'), 'utf8').trim().split('\n')
  if (images.length !== 3 || images.some(i => i !== `image/png ${png.length}`)) failures.push(`the runner got images ${JSON.stringify(images)}`)
  else console.log('an attached, a pasted and a dropped image reached the agent with the words as one compose')
  // Past the runner's limit (no compose_upload here: 900 KiB together): refused, nothing sent.
  const big = page.waitForEvent('filechooser')
  await page.click('.chat-host:not([hidden]) .chat-attach')
  await (await big).setFiles([{ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(1024 * 1024, 1) }])
  await page.waitForFunction(() => document.querySelector('.chat-host:not([hidden]) .chat-problem')?.textContent?.includes('too large'), null, { timeout: 10_000 })
  if (await page.locator('.chat-host:not([hidden]) .chat-thumb').count()) failures.push('an image past the limit waited to be sent')
  else console.log('an image past the runner’s limit was refused with a sentence')
}

/// An agent's view switch (ov-871), after `imageWalk`, on the same agent.
async function switchWalk(page) {
  if ((await page.getAttribute('#view-conversation', 'aria-pressed')) !== 'true' || (await page.isHidden('#pane-bar'))) failures.push('an agent did not open as its conversation with the view switch')
  await page.click('#view-terminal')
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  if (await page.locator('.chat-host:not([hidden])').count()) failures.push('the conversation stayed in front of the terminal')
  if ((await page.getAttribute('#view-terminal', 'aria-pressed')) !== 'true') failures.push('the switch does not say Terminal')
  const before = runner.typed()
  await page.keyboard.type('whoami')
  const deadline = Date.now() + 30_000
  while (!runner.typed().endsWith('whoami') && Date.now() < deadline) await new Promise(r => setTimeout(r, 100))
  if (!runner.typed().endsWith('whoami')) failures.push(`the agent's terminal got ${JSON.stringify(runner.typed().slice(before.length))}`)
  await shoot(page, 'workspace-agent-terminal')
  await page.click('#view-conversation')
  await page.waitForSelector('.chat-host:not([hidden]) .bubble', { timeout: 30_000 })
  if (await page.locator('#terminal .terminal-host:not(.chat-host):not([hidden])[data-attached="true"]').count()) failures.push('the terminal kept its channel after switching back to the conversation')
  console.log('an agent switched from its conversation to its terminal, took keystrokes there, and came back')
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
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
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

await appWalk(async () => {
  const page = await enrolled()
  await openStudio(page)
  await terminalRows(page).first().click()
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
  await imageWalk(page)
  await switchWalk(page)
  await orchestratorWalk(page)
})
