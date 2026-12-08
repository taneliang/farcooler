#!/usr/bin/env node
// The conversation view in headless Chromium (ov-776), under the CSP the shell
// is served with (Trusted Types included), against a scripted runner.
//
//   WEB_WASM_DIR=<built wasm directory> node test/browser/chat-check.mjs [--screenshots DIR] [--measure FILE]
//
// It checks, in a real browser:
// - the rows of a long conversation are drawn as the Mac's kinds: the person's
//   bubbles, plain replies, a folded tool run, cards, a task list;
// - a row the runner changes is on screen within a second (acceptance 1);
// - a typed message goes out as one compose, leaves the box, and is drawn as
//   the person's turn (acceptance 2); a message that fails stays in the box;
// - images (ov-871): an attached, pasted or dropped image waits beside the box
//   as a thumbnail, can be taken out, and goes with the words as one compose;
//   one past the runner's limit is refused with the apps' sentence;
// - Stop is one interrupt and the working line goes (acceptance 3);
// - no CSP violation; no horizontal scroll at phone width.
//
// With --screenshots, writes desktop and phone captures in light and dark. The
// phone is Chromium's mobile emulation (CDP Emulation.setDeviceMetricsOverride
// with mobile=true), since headless --window-size can't go below about 500 px.

import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { scrolling } from './measure.mjs'
import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'

const args = process.argv.slice(2)
const shots = args.includes('--screenshots') ? args[args.indexOf('--screenshots') + 1] : null
if (shots) mkdirSync(shots, { recursive: true })

const wasmDir = process.env.WEB_WASM_DIR
if (!wasmDir) throw new Error('Set WEB_WASM_DIR to the built crates/web wasm directory')
const wasm = readFileSync(join(wasmDir, 'farcooler_web.wasm'))
const bundle = await build({ alias: { 'fc-web': resolve(wasmDir, 'farcooler_web.js') }, entryPoints: ['test/browser/chat-page.ts'], bundle: true, format: 'esm', target: 'es2022', write: false })
const css = styles().toString()
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title>
<link rel="stylesheet" href="/app.css"><script type="module" src="/app.js"></script></head><body>
${readFileSync(SPRITE, 'utf8')}
<header class="bar"><span class="title">Far Cooler</span><span class="who">owner@example.com</span><button class="quiet" type="button">Sign Out</button></header>
<main><section class="work" id="work"><nav class="sidebar" aria-label="Terminals"><span class="runner">studio</span><div class="terminal-list">
<button class="terminal-choice" aria-current="true" type="button">Fix the web build</button><button class="terminal-choice" type="button">Plan the release</button><button class="terminal-choice" type="button">shell</button></div></nav>
<div class="pane"><div class="terminal" id="terminal"></div></div></section></main></body></html>`
const files = { '/': [html, 'text/html'], '/app.js': [bundle.outputFiles[0].text, 'text/javascript'], '/app.css': [css, 'text/css'], '/farcooler_web.wasm': [wasm, 'application/wasm'] }
// img-src as the shell's own policy has it (src/headers.ts): thumbnails of
// attached images are blob: URLs.
const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; require-trusted-types-for 'script'; trusted-types fc"
const server = createServer((req, res) => {
  const hit = files[req.url]
  if (!hit) return void res.writeHead(404).end()
  res.writeHead(200, { 'content-type': hit[1], 'content-security-policy': csp }).end(hit[0])
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const origin = `http://127.0.0.1:${server.address().port}/`

const failures = []
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined })
const violations = []

async function open(options) {
  const context = await browser.newContext(options)
  const page = await context.newPage()
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => window.__violations = [...(window.__violations ?? []), e.effectiveDirective]))
  page.on('pageerror', e => violations.push(`pageerror ${e.message}`))
  await page.goto(origin)
  await page.waitForSelector('.chat-list .bubble')
  return { context, page }
}

const desktop = { viewport: { width: 1280, height: 800 }, colorScheme: 'light' }
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark' }

// --measure FILE (ov-1510): wheel through the long conversation and record
// wheel-to-frame and frame lengths (measure.mjs), before any other check.
if (args.includes('--measure')) {
  const { context, page } = await open(desktop)
  const log = page.getByRole('log', { name: 'Conversation' })
  await log.evaluate(node => { node.scrollTop = node.scrollHeight })
  const result = { chatScroll: await scrolling(page, log, 60) }
  writeFileSync(args[args.indexOf('--measure') + 1], JSON.stringify(result, null, 2))
  await context.close()
}

// The behavior, on the desktop.
{
  const { context, page } = await open(desktop)
  const count = sel => page.locator(sel).count()
  check((await count('.bubble')) >= 3, 'the person’s messages are bubbles')
  check((await count('.disclosure')) >= 2, 'tool calls are lines that open')
  check((await page.locator('.tool-name', { hasText: 'Ran 1 commands' }).count()) === 0, 'a lone call is not called a run')
  check((await page.locator('.tool-name', { hasText: /^Used 3 tools$/ }).count()) === 1, 'a run of three calls is one line')
  check((await count('.card.subagent')) === 1 && (await count('.card.tasks')) === 1 && (await count('.card.ask')) === 1, 'subagent, ask and task list are cards')
  await page.getByRole('button', { name: 'Open Transcript', exact: true }).click()
  const child = page.getByRole('dialog', { name: 'Agent Transcript', exact: true })
  await child.getByText('Only the child transcript is shown here.', { exact: true }).waitFor()
  check(await child.locator('.chat-composer').isHidden() && await child.locator('.chat-stop').isHidden(), 'child transcript has no parent composer or Stop')
  check(!await child.getByText('Also check the size gate while you are there.', { exact: true }).count(), 'parent rows never enter the child ledger')
  await page.evaluate(() => window.__chat.child.put({ id: 'child:live', turn: 'child:turn', provisional: false, kind: { Prose: { text: 'Live child update', conclusion: false } } }))
  await child.getByText('Live child update', { exact: true }).waitFor()
  check(true, 'child follows its own live updates')
  if (shots) await page.screenshot({ path: join(shots, 'child-desktop.png') })
  await child.getByRole('button', { name: 'Close Transcript', exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('.chat-child'))
  check(await page.locator('.chat-composer').isVisible(), 'closing returns to the parent composer')
  await page.getByRole('button', { name: 'Open Transcript', exact: true }).click()
  await page.evaluate(() => window.__chat.view.attach(new Proxy(window.__chat.runner, { get: (runner, key) => typeof runner[key] === 'function' ? runner[key].bind(runner) : runner[key] }), 'term-1', () => {}))
  await page.waitForFunction(() => !document.querySelector('.chat-child'))
  check(true, 'reconnecting closes a child that followed the previous runner')


  check((await page.locator('.turn-end', { hasText: 'Took 2:22' }).count()) === 1, 'a finished turn says how long it took')
  check(await page.locator('.chat-working').isVisible(), 'the working line shows while the newest turn is busy')
  check((await page.locator('.prose code', { hasText: 'build.mjs' }).count()) === 1 && (await count('.prose pre')) === 1, 'inline code and a code block are drawn as such')

  // Acceptance 1: a row changed on the runner is on screen within a second.
  const seen = await page.evaluate(async () => {
    const { runner } = window.__chat
    const started = performance.now()
    runner.put({ id: 'p:live', turn: 'turn:2', provisional: false, kind: { Prose: { text: 'The size gate passes at 412 KB.', conclusion: false } } })
    const list = document.querySelector('.chat-list')
    while (!list.textContent.includes('412 KB')) {
      if (performance.now() - started > 3000) return -1
      await new Promise(r => setTimeout(r, 5))
    }
    const first = performance.now() - started
    runner.put({ id: 'p:live', turn: 'turn:2', provisional: false, kind: { Prose: { text: 'The size gate passes at 412 KB, under the limit.', conclusion: false } } })
    const second = performance.now()
    while (!list.textContent.includes('under the limit')) {
      if (performance.now() - second > 3000) return -1
      await new Promise(r => setTimeout(r, 5))
    }
    return Math.max(first, performance.now() - second)
  })
  check(seen >= 0 && seen < 1000, `a new row and a changed row are drawn in step with the runner (${seen.toFixed(0)} ms)`)

  // Acceptance 2: a message is one compose, leaves the box, shows as the person's.
  const receipt = page.getByText('Message received and queued.', { exact: true }).filter({ visible: true })
  const existingReceipts = await receipt.count()
  const bubbles = await count('.bubble')
  await page.fill('.chat-input', '  Run the whole suite when you are done  ')
  check(!(await page.locator('.chat-send').isDisabled()), 'Send is on once there are words')
  await page.press('.chat-input', 'Enter')
  await page.waitForFunction(n => document.querySelectorAll('.bubble').length > n, bubbles)
  const sent = await page.evaluate(() => window.__chat.runner.composed)
  check(JSON.stringify(sent) === JSON.stringify(['Run the whole suite when you are done']), 'Return sends the trimmed words as one message')
  check((await page.inputValue('.chat-input')) === '' && (await page.locator('.chat-send').isDisabled()), 'the box empties and Send goes off once it is taken')
  check(await page.locator('.chat-working').isVisible() && await receipt.count() === existingReceipts, 'the working line alone does not mean the runner queued the send')
  await page.fill('.chat-input', 'Line one')
  await page.press('.chat-input', 'Shift+Enter')
  check((await page.inputValue('.chat-input')).includes('\n') && (await page.evaluate(() => window.__chat.runner.composed.length)) === 1, 'Shift+Return is a new line, not a send')

  // A split can return before its writer claim does.
  const setWriter = state => page.evaluate(state => window.__chat.view.setInput(state), state)
  const draft = 'Keep these words for me'
  await page.fill('.chat-input', draft)
  for (const [state, reason] of [['claiming', /waiting for terminal input/i], ['viewing', /read-only/i]]) {
    await setWriter(state)
    await page.press('.chat-input', 'Enter')
    check(await page.locator('.chat-problem').isVisible() && reason.test(await page.textContent('.chat-problem')), `Return explains ${state}`)
    check(await page.inputValue('.chat-input') === draft, `Return preserves the ${state} draft`)
  }
  check((await page.evaluate(() => window.__chat.runner.composed.length)) === 1, 'a pending claim and read-only Return never compose')
  await setWriter('writable')

  await page.evaluate(() => {
    window.__chat.runner.composeGate = new Promise(resolve => { window.__finishCompose = resolve })
  })
  await page.press('.chat-input', 'Enter')
  await page.fill('.chat-input', 'Next draft')
  await page.press('.chat-input', 'Enter')
  check(await page.locator('.chat-problem').isVisible() && /still sending/i.test(await page.textContent('.chat-problem')), 'Return explains a send in flight')
  check(await page.inputValue('.chat-input') === 'Next draft', 'Return preserves the draft during a send')
  await page.evaluate(() => {
    window.__finishCompose()
    window.__chat.runner.composeGate = null
  })
  await page.waitForFunction(() => window.__chat.runner.composed.length === 2)
  check(await page.inputValue('.chat-input') === 'Next draft', 'finishing the first send leaves the next draft')
  check(!await page.locator('.chat-problem').isVisible(), 'the send-in-flight notice clears when the send finishes')

  await page.evaluate(() => window.__chat.view.detach())
  await page.press('.chat-input', 'Enter')
  check(await page.locator('.chat-problem').isVisible() && /isn’t connected/i.test(await page.textContent('.chat-problem')), 'Return explains a disconnected composer')
  check(await page.inputValue('.chat-input') === 'Next draft' && (await page.evaluate(() => window.__chat.runner.composed.length)) === 2,
    'Return preserves the disconnected draft without composing')
  await page.evaluate(() => window.__chat.view.attach(window.__chat.runner, 'term-1', () => {}))

  for (const replyFirst of [true, false]) {
    for (const state of ['Sent', 'Withdrawn']) {
      const order = replyFirst ? 'compose first' : 'rows first'
      const text = `Check the release notes (${state}, ${order})`
      const putQueueRow = state => page.evaluate(({ text, state }) => window.__chat.runner.put({
        id: `queued:${text}`, turn: null, provisional: false, kind: { Queued: { text, state } },
      }), { text, state })
      await page.evaluate(replyFirst => {
        const { runner } = window.__chat
        runner.queueNext = true
        runner.queuedComposeReply = replyFirst ? null : new Promise(resolve => { window.__finishCompose = resolve })
      }, replyFirst)
      await page.fill('.chat-input', text)
      await page.click('.chat-send')
      await page.waitForFunction(text => window.__chat.runner.composed.at(-1) === text, text)
      if (replyFirst) {
        await page.waitForFunction(() => document.querySelector('.chat-input').value === '')
        check(await receipt.count() === existingReceipts, 'the compose reply alone does not add a queue acknowledgement')
      }
      await putQueueRow('Waiting')
      const queued = page.locator('.bubble-row', { hasText: text })
      await queued.locator('.state-waiting').waitFor()
      check(await queued.getByText('Message received and queued.', { exact: true }).isVisible(), `the runner’s Waiting row acknowledges the message (${state}, ${order})`)

      await putQueueRow(state)
      await queued.getByText(state === 'Sent' ? 'Sent mid-turn' : state, { exact: true }).waitFor()
      check(await receipt.count() === existingReceipts, `the queue acknowledgement retires when the runner reports ${state} (${order})`)
      if (state === 'Sent') {
        const response = `I’ll check the release notes (${order}).`
        await reply(page, `p:${order}`, response)
        await page.getByText(response, { exact: true }).waitFor()
      }
      if (!replyFirst) {
        await page.evaluate(() => window.__finishCompose())
        await page.waitForFunction(() => document.querySelector('.chat-input').value === '')
      }
      check(await receipt.count() === existingReceipts, `the acknowledgement stays retired after the compose and transcript settle (${state}, ${order})`)
    }
  }

  // A message that fails stays in the box with a sentence, not a Rust word.
  await page.evaluate(() => (window.__chat.runner.failing = 'closed'))
  await page.fill('.chat-input', 'This one will not go')
  await page.click('.chat-send')
  await page.waitForSelector('.chat-problem:not([hidden])')
  check(await receipt.count() === existingReceipts, 'a failed send adds no queue acknowledgement')
  check((await page.inputValue('.chat-input')) === 'This one will not go', 'a message that failed is still in the box')
  check(!/closed/.test(await page.textContent('.chat-problem')) && /studio/.test(await page.textContent('.chat-problem')), 'and the page says why in its own words')
  await page.evaluate(() => (window.__chat.runner.failing = null))
  await page.fill('.chat-input', '')

  // Images: attach, paste and drop wait beside the box; Send sends them with the words.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const chooser = page.waitForEvent('filechooser')
  await page.click('.chat-attach')
  await (await chooser).setFiles([{ name: 'pixel.png', mimeType: 'image/png', buffer: png }])
  await page.waitForSelector('.chat-thumb')
  check((await count('.chat-thumb')) === 1 && !(await page.locator('.chat-send').isDisabled()), 'an attached image waits beside the box, and Send is on with no words')
  check((await page.locator('.chat-thumb img').getAttribute('alt')) === 'pixel.png', 'the thumbnail is named for the screen reader')
  await page.evaluate(
    async b64 => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
      const box = document.querySelector('.chat-input')
      const paste = new DataTransfer()
      paste.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: paste, bubbles: true, cancelable: true }))
      const drop = new DataTransfer()
      drop.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }))
      const host = document.querySelector('.chat-host')
      host.dispatchEvent(new DragEvent('dragover', { dataTransfer: drop, bubbles: true, cancelable: true }))
      window.__dropping = host.dataset.dropping
      host.dispatchEvent(new DragEvent('drop', { dataTransfer: drop, bubbles: true, cancelable: true }))
    },
    png.toString('base64'),
  )
  await page.waitForFunction(() => document.querySelectorAll('.chat-thumb').length === 3)
  check((await page.evaluate(() => window.__dropping)) === 'true', 'a file dragged over the conversation shows the drop target')
  check((await page.evaluate(() => document.querySelector('.chat-host').dataset.dropping)) === undefined, 'and the target goes when it is dropped')
  await page.click('.chat-thumb-remove >> nth=1')
  check((await count('.chat-thumb')) === 2, 'an image can be taken out before it is sent')
  await page.fill('.chat-input', 'What is in these?')
  await page.press('.chat-input', 'Enter')
  await page.waitForFunction(() => window.__chat.runner.composedImages.length === 1)
  const sentImages = await page.evaluate(() => window.__chat.runner.composedImages[0])
  check(JSON.stringify(sentImages) === JSON.stringify([`image/png:${png.length}`, `image/png:${png.length}`]), 'both images went with the words as one compose')
  check((await count('.chat-thumb')) === 0 && (await page.inputValue('.chat-input')) === '', 'the thumbnails and the box empty once it is taken')
  check((await page.evaluate(() => window.__chat.runner.composed.at(-1))) === 'What is in these?', 'the words went with them')

  // Pasted text is left to the box.
  await page.evaluate(() => {
    const t = new DataTransfer()
    t.setData('text/plain', 'just words')
    const e = new ClipboardEvent('paste', { clipboardData: t, bubbles: true, cancelable: true })
    window.__textPasteHeld = !document.querySelector('.chat-input').dispatchEvent(e)
  })
  check((await page.evaluate(() => window.__textPasteHeld)) === false, 'pasting text is left to the box')

  // Past the runner's limit: refused with the apps' sentence, nothing waits.
  await page.evaluate(() => (window.__chat.runner.limits = { images: true, each: 50, total: 80 }))
  const recount = await page.evaluate(() => window.__chat.runner.composedImages.length)
  const big = page.waitForEvent('filechooser')
  await page.click('.chat-attach')
  await (await big).setFiles([{ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(200, 1) }])
  await page.waitForSelector('.chat-problem:not([hidden])')
  check((await page.textContent('.chat-problem')) === 'That image is too large to send. Use a smaller one.', 'an image past the runner’s limit is refused with the apps’ sentence')
  check((await count('.chat-thumb')) === 0 && (await page.evaluate(() => window.__chat.runner.composedImages.length)) === recount, 'and nothing waits or goes')
  const nonImage = page.waitForEvent('filechooser')
  await page.click('.chat-attach')
  await (await nonImage).setFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }])
  await page.waitForFunction(() => document.querySelector('.chat-problem').textContent.includes('Only PNG'))
  check((await count('.chat-thumb')) === 0, 'a file that is not an image is left out, with a sentence')
  await page.evaluate(() => (window.__chat.runner.limits = { images: true, each: 1_000_000, total: 3_000_000 }))

  // A runner that refuses an image for size says so in the apps' words and keeps the box.
  const refused = page.waitForEvent('filechooser')
  await page.click('.chat-attach')
  await (await refused).setFiles([{ name: 'pixel.png', mimeType: 'image/png', buffer: png }])
  await page.waitForSelector('.chat-thumb')
  await page.evaluate(() => Object.assign(window.__chat.runner, { failing: 'refused', failingWhat: 'images_too_large' }))
  await page.fill('.chat-input', 'Will not go')
  await page.click('.chat-send')
  await page.waitForFunction(() => document.querySelector('.chat-problem').textContent.includes('too large to send together'))
  check((await count('.chat-thumb')) === 1 && (await page.inputValue('.chat-input')) === 'Will not go', 'an image the runner refused stays beside the box, with the words')
  await page.evaluate(() => Object.assign(window.__chat.runner, { failing: null, failingWhat: '' }))
  await page.click('.chat-thumb-remove')
  await page.fill('.chat-input', '')

  // Acceptance 3: Stop is one interrupt, and the turn ends.
  await page.click('.chat-stop')
  await page.waitForSelector('.chat-working', { state: 'hidden' })
  check((await page.evaluate(() => window.__chat.runner.interrupts)) === 1, 'Stop asks the runner to interrupt, once')
  check((await page.locator('.turn-end', { hasText: 'Interrupted' }).count()) >= 1, 'and the turn is shown interrupted')

  check((await page.evaluate(() => window.__violations ?? [])).length === 0, 'no CSP violation')
  await context.close()
}

// Replay the owner's passkey table alongside the rest of the Mac reply syntax.
const markdown = readFileSync('test/browser/chat-markdown.md', 'utf8')
async function reply(page, id, text) {
  await page.evaluate(({ id, text }) => window.__chat.runner.put({
    id, turn: 'turn:2', provisional: false, kind: { Prose: { text, conclusion: false } },
  }), { id, text })
}

for (const width of [320, 1280]) {
  const { context, page } = await open({
    ...desktop, viewport: { width, height: width === 320 ? 1230 : 1050 }, isMobile: width === 320, hasTouch: width === 320,
  })
  await reply(page, 'p:markdown', markdown)
  const message = page.locator('.prose', { hasText: 'Two different logins happen' })
  await message.waitFor()
  const table = message.locator('table')
  check(await table.count() === 1, `the passkey reply renders a table at ${width}px`)
  if (await table.count()) {
    check((await table.locator('thead th[scope=col]').allTextContents()).join('|') === '|Account sign-in|Passkey' &&
      await table.locator('tbody tr').count() === 3, 'the header and body cells keep their columns')
    check(await table.evaluate(node => {
      const head = [...node.tHead.rows[0].cells].map(cell => cell.offsetLeft)
      const body = [...node.tBodies[0].rows]
      return body.every(row => [...row.cells].every((cell, i) => cell.offsetLeft === head[i])) &&
        node.rows[1].cells[2].clientHeight > node.tHead.rows[0].cells[2].clientHeight
    }), 'the columns align across rows and the long cell wraps')
    if (width === 320) {
      check(await table.evaluate(node => {
        const scroller = node.parentElement
        scroller.scrollLeft = scroller.scrollWidth
        return scroller.scrollLeft > 0 && getComputedStyle(scroller).overflowX === 'auto'
      }), 'the table scrolls sideways inside the reply at 320px')
    }
  }
  check(await message.locator('h2').count() === 1 && await message.locator('ul > li > ul > li').count() === 1 &&
    await message.locator('ol[start="3"] > li').count() === 2, 'headings, nested bullets and numbered lists keep their structure')
  check(await message.locator('blockquote').count() === 1 && await message.locator('strong', { hasText: 'passkey provider' }).count() === 1 &&
    await message.locator('em', { hasText: 'enrolled device' }).count() === 1 &&
    await message.locator('li code', { hasText: 'authorized_keys' }).count() === 1, 'quotes, bold, italics and inline code render')
  const link = message.locator('a[href="https://www.openssh.com/"]', { hasText: 'SSH documentation' })
  check(await link.count() === 1 && await link.evaluate(node => node.target === '_blank' &&
    node.relList.contains('noopener') && node.relList.contains('noreferrer')),
  'the HTTPS link renders with a new tab target and opener and referrer protection')
  const code = message.locator('pre > code')
  check(await code.count() === 1 && (await code.textContent()).includes('farcooler@runner.example.com') &&
    await code.evaluate(node => getComputedStyle(node).whiteSpace === 'pre' && node.parentElement.scrollWidth > node.parentElement.clientWidth),
  'a long fenced command stays on one line and scrolls within its block')
  check(await page.evaluate(() => [document.documentElement, document.querySelector('.chat-scroll')]
    .every(node => node.scrollWidth <= node.clientWidth)), `the page and chat stay within ${width}px`)

  if (shots && await table.count()) {
    await message.evaluate(node => {
      node.querySelector('.prose-table').scrollLeft = 0
      node.scrollIntoView({ block: 'start' })
    })
    await page.screenshot({ path: join(shots, `markdown-${width}.png`) })
  }

  if (width === 1280) {
    await reply(page, 'p:untrusted-markdown', [
      'Safety fixture: <img src="missing.png" alt="literal"> and &lt;b&gt;text&lt;/b&gt;',
      '<script>window.__agentScriptRan = true</script>',
      'Dangerous [plain](javascript:void) and [encoded](jav&#x61;script:void) and [mixed](JaVaScRiPt:void).',
      'Left | Middle | Right\n:--- | :---: | ---:\nA | B | C',
    ].join('\n\n'))
    const untrusted = page.locator('.prose', { hasText: 'Safety fixture:' })
    await untrusted.waitFor()
    const words = await untrusted.textContent()
    check(words.includes('<img src="missing.png" alt="literal">') && words.includes('<b>text</b>') &&
      words.includes('<script>window.__agentScriptRan = true</script>') &&
      await untrusted.locator('img, b, script').count() === 0 && !await page.evaluate(() => window.__agentScriptRan),
    'raw HTML and script are displayed literally')
    check(await untrusted.locator('a').count() === 0 && words.includes('plain') && words.includes('encoded') && words.includes('mixed'),
      'javascript URLs, including encoded and mixed-case forms, cannot become links')
    check((await untrusted.locator('tbody td').evaluateAll(cells => cells.map(cell => getComputedStyle(cell).textAlign))).join() === 'left,center,right',
      'table delimiter alignment applies to each column')
  }
  check((await page.evaluate(() => window.__violations ?? [])).length === 0, 'Markdown renders without a CSP violation')
  await context.close()
}

// Phone width: nothing overflows sideways.
{
  const { context, page } = await open(phone)
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth || document.querySelector('.chat-scroll').scrollWidth > document.querySelector('.chat-scroll').clientWidth)
  check(!wide, 'no sideways scroll at phone width')
  check(await page.locator('.chat-input').isVisible(), 'the box is on screen on a phone')
  await page.getByRole('button', { name: 'Open Transcript', exact: true }).click()
  const child = page.getByRole('dialog', { name: 'Agent Transcript', exact: true })
  await child.getByText('Only the child transcript is shown here.', { exact: true }).waitFor()
  await page.evaluate(() => document.documentElement.style.fontSize = '200%')
  check(await child.evaluate(node => node.scrollWidth <= node.clientWidth), 'child transcript fits phone width at enlarged text size')
  if (shots) await page.screenshot({ path: join(shots, 'child-phone-large.png') })
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.chat-child'))
  check(await page.locator('.chat-input').isVisible(), 'Escape returns to the parent on a phone')

  await context.close()
}

if (shots) {
  for (const [name, options] of [
    ['desktop-light', desktop],
    ['desktop-dark', { ...desktop, colorScheme: 'dark' }],
    ['phone-dark', phone],
    ['phone-light', { ...phone, colorScheme: 'light' }],
  ]) {
    const { context, page } = await open(options)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(shots, `chat-${name}.png`) })
    // The tool run opened.
    await page.locator('.disclosure > summary', { hasText: 'Used 3 tools' }).click()
    await page.waitForTimeout(100)
    await page.screenshot({ path: join(shots, `chat-${name}-open.png`) })
    await context.close()
  }
}

await browser.close()
server.close()
for (const v of violations) failures.push(v)
if (failures.length) {
  console.error(`chat-check: ${failures.length} failed`)
  process.exit(1)
}
console.log('chat-check: all passed')
