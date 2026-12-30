#!/usr/bin/env node
// A ticket's page in Glacier (ov-1757) in Chromium, in the frame
// (frame-harness.tsx, ticket-frame.tsx), over the real stylesheets and the
// icon sprite, under the strict style policy:
//
// - one head (crumb, Stop, ⋯), the title, the state line, four tabs; above
//   1440 px the Brief stands beside the Activity and has no tab;
// - the Activity is virtualized, one line per call, newest at the bottom, and
//   pages back as it scrolls; a line opens to its output, a failed one shows
//   it; one line growing redraws that line alone;
// - the composer messages the agent while one runs, else adds a note; a
//   refused send keeps the words; a reader has none;
// - the terminal is made when its tab opens and gone when it closes, and the
//   pane is a rail meanwhile;
// - the changes are today's review, and Back steps through it;
// - with several agents on a ticket the newest shows, and the one chosen (its
//   sidebar row, a link, a question's Open Terminal) is the one every control acts on;
// - a question on the ticket is answered here, and is one line in the pane;
// - nothing is read on a clock; no sideways scroll at 1280 or 390, light or
//   dark; no console error or CSP violation.
//
//   WEB_WASM_DIR=<built wasm directory> node test/browser/walk-ticket.mjs page --part ticket-glacier [--shots DIR]
//
// With a directory it also draws the page at 1280 and at phone width, light
// and dark, each beside ov-1751's drawing of the same screen
// (.claude/agent/reports/ov-1751/ticket.html).

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { build } from 'esbuild'
import { finish, openChromium, shots } from './journey.mjs'

import { SPRITE } from '../../scripts/sprite.mjs'
import { styles } from '../../scripts/styles.mjs'
import { filledButtons } from './shell-audit.mjs'

const out = shots()
const design = resolve('../../.claude/agent/reports/ov-1751/ticket.html')

const wasmDir = process.env.WEB_WASM_DIR
if (!wasmDir) throw new Error('Set WEB_WASM_DIR to the built crates/web wasm directory')
const wasm = readFileSync(resolve(wasmDir, 'farcooler_web.wasm'))
const bundle = await build({
  alias: { 'fc-web': resolve(wasmDir, 'farcooler_web.js') }, splitting: false,
  entryPoints: ['test/browser/ticket-frame.tsx'], bundle: true, write: false, format: 'esm', target: 'es2022', jsx: 'automatic',
  minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
})
const script = bundle.outputFiles[0].text
const origin = 'https://ticket.test'
const css = `${styles()}\nhtml, body { margin: 0; height: 100%; }`
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Far Cooler</title><link rel="stylesheet" href="/app.css"></head><body>${readFileSync(SPRITE, 'utf8')}<div id="root"></div><script type="module" src="/frame.js"></script></body></html>`
const csp = `default-src 'none'; script-src ${origin}/frame.js 'wasm-unsafe-eval'; style-src 'self'; img-src data: blob:; connect-src 'self'`
const browser = await openChromium()
const failures = []
const at = (ticket, tab) => `?view=board&workspace=w&ticket=${ticket}${tab ? `&tab=${tab}` : ''}`

async function open({ width, height = 800, colorScheme = 'light', query = at('ov-1743') }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] })
  await context.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/frame.js') return route.fulfill({ contentType: 'text/javascript', body: script })
    if (path === '/farcooler_web.wasm') return route.fulfill({ contentType: 'application/wasm', body: wasm })
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: css })
    return route.fulfill({ contentType: 'text/html', body: html, headers: { 'content-security-policy': csp } })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const problems = []
  page.on('pageerror', error => problems.push(error.message))
  page.on('console', message => { if (message.type() === 'error') problems.push(message.text()) })
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e => console.error(`CSP ${e.effectiveDirective}`))
    window.__loads = (window.__loads ?? 0) + 1
  })
  // The cold boot alone gets a long wait: a loaded gate host has taken over 30 s.
  const boot = { timeout: 120_000 }
  await page.goto(`${origin}/${query}`, boot)
  await page.waitForFunction(() => window.__frame?.ready, undefined, boot)
  await page.waitForSelector('.g-ticket-page:not([aria-busy])', boot)
  await settled(page)
  return { context, page, problems }
}

const settled = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0)))))
const route = page => page.evaluate(() => Object.fromEntries(new URL(location.href).searchParams))
const told = page => page.evaluate(() => ({ ...window.__frame.told }))
const tab = (page, name) => page.locator('.g-ticket-tabs').getByRole('tab', { name })
const writes = page => page.evaluate(() => window.__frame.runner.writes)
const paneMode = page => page.locator('.g-pane').getAttribute('data-mode')

async function test(name, run) {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(name)
    console.log(`FAIL ${name}: ${String(error.stack).split('\n').slice(0, 12).join('\n     ')}`)
  }
}

async function withPage(options, run) {
  const { context, page, problems } = await open(options)
  try {
    await run(page)
    assert.deepEqual(problems, [], 'no console error or CSP violation')
  } finally {
    await context.close()
  }
}

await test('one head, the state line and four tabs', () => withPage({ width: 1280 }, async page => {
  assert.equal(await page.locator('.g-ticket-head').innerText().then(text => text.replace(/\s+/g, ' ').trim()), 'Board / ov-1743 Stop')
  assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'ov-1743')
  assert.equal(await page.getByRole('heading', { level: 2, name: 'Web: the orchestrator pane, its questions and landings' }).count(), 1)
  const meta = await page.locator('.g-ticket-meta').innerText()
  assert.match(meta.replace(/\s+/g, ' '), /Building · step 3 of 8 Claude · Opus ov-1743-orch-pane started 38m ago/)
  assert.deepEqual(await page.locator('.g-ticket-tabs [role="tab"]').allInnerTexts().then(all => all.map(text => text.replace(/\s+/g, ' '))), ['Activity', 'Terminal', 'Brief', 'Changes 6'])
  assert.equal(await page.locator('.g-agent[aria-current="page"], .g-agent[data-active="true"]').innerText(), 'The orchestrator pane')
  assert.equal(await paneMode(page), 'docked')
}))

await test('the Activity: a line a call, notes among them, the newest at the bottom, a failed call\'s output shown', () => withPage({ width: 1280, height: 1000 }, async page => {
  const tools = await page.locator('.g-act-line[data-kind="tool"]').evaluateAll(nodes => nodes.slice(-3).map(n => n.innerText.replace(/\s+/g, ' ').trim()))
  assert.equal(tools[0].slice(0, 5), 'Read ')
  assert.equal(tools[1], 'Edited chat-draw.ts, chat.css, question.test.ts 9m')
  assert.match(tools[2], /^Ran npm test -- chat 4m ✓ 41 passed/)
  assert.match(await page.locator('.g-act-line[data-kind="note"]').last().innerText(), /Step 2 of 8 done[\s\S]*Note · progress[\s\S]*21m/)
  assert.equal(await page.locator('.g-activity-doing').innerText(), 'Editing chat.css…')
  const list = page.locator('.g-activity')
  assert.ok(await list.evaluate(n => n.scrollHeight - n.scrollTop - n.clientHeight < 2), 'it starts at the newest line')
  const read = page.locator('.g-act-line[data-kind="tool"] button.g-act', { hasText: 'chat-draw.ts, chat-rows.ts' })
  await read.click()
  await page.locator('.g-act-out', { hasText: 'export function drawRow' }).waitFor()
  assert.equal(await read.getAttribute('aria-expanded'), 'true')
}))

await test('a reply is drawn as Markdown, and what the agent sent as its files, as the pane draws them (ov-1895)', () => withPage({ width: 1280, height: 1000 }, async page => {
  await page.evaluate(async () => {
    const { runner } = window.__frame
    const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 })
    canvas.getContext('2d').fillRect(0, 0, 320, 180)
    const blob = await new Promise(done => canvas.toBlob(done))
    runner.files.set('file s1#0', new Uint8Array(await blob.arrayBuffer()))
    const at = Date.now()
    const file = { from: 'file', row: 's1', index: 0, name: 'row.png', mime: 'image/png', size: '1 KB', image: true, auto: true, fetchable: true }
    const log = { from: 'file', row: 's1', index: 1, name: 'test.log', mime: 'text/plain', size: '2 KB', image: false, auto: false, fetchable: true }
    runner.push({ kind: 'thread', terminal: 't-a1743' }, { row: { put: [
      { id: 's1', v: 1, thread: 't-a1743', ord: 10_007, kind: 'files', text: '', files: [file, log], at },
      { id: 's2', v: 1, thread: 't-a1743', ord: 10_008, kind: 'prose', text: 'It is **one row** now:\n\n![The row](/work/row.png)', files: [{ ...file, src: '/work/row.png' }], at },
    ] } })
  })
  const reply = page.locator('.g-act-line[data-kind="prose"]').last()
  assert.equal(await reply.locator('strong').innerText(), 'one row')
  await reply.locator('img[alt="The row"]').waitFor()
  const sent = page.locator('.g-act-line[data-kind="files"]')
  await sent.locator('img[alt="row.png"]').waitFor()
  assert.match(await sent.locator('.g-file').innerText(), /test\.log\s+2 KB\s+Download/)
  assert.equal(await page.evaluate(() => window.__frame.runner.fetched.join()), 'file s1#0', 'drawn twice, read once')
  await reply.getByRole('button').click()
  await page.locator('.ui-viewer img').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.ui-viewer').waitFor({ state: 'detached' })
}))

await test('the Activity pages back as it scrolls, with about a screen of lines in the DOM', () => withPage({ width: 1280 }, async page => {
  const held = () => page.evaluate(() => [...window.__frame.store.read().server.row.byId.values()].filter(r => r.thread === 't-a1743').length)
  const first = await held()
  for (let i = 0; i < 4; i++) {
    await page.locator('.g-activity').evaluate(n => { n.scrollTop = 0 })
    await settled(page)
    await settled(page)
  }
  assert.ok(await held() > first && first < 500, `${first} rows at first, ${await held()} after scrolling`)
  assert.ok(await page.locator('.g-activity .v-row').count() < 80)
}))

await test('one line growing redraws that line alone; nothing is read on a clock', () => withPage({ width: 1280 }, async page => {
  await page.evaluate(() => {
    window.__seen = new Set()
    new MutationObserver(records => {
      for (const r of records) window.__seen.add((r.target.nodeType === 3 ? r.target.parentElement : r.target).closest('.v-row')?.innerText.slice(0, 22) ?? r.target.className)
    }).observe(document.querySelector('.g-activity .v-space'), { subtree: true, childList: true, characterData: true })
    window.__frame.runner.push({ kind: 'thread', terminal: 't-a1743' }, { row: { put: [{ id: 'a5', v: 2, thread: 't-a1743', ord: 10005, kind: 'prose', at: window.__frame.store.read().server.row.byId.get('a5').at, text: 'One layout test fails: with four answers the row wraps at 456 px. I\'ll let "Reply…" wrap to its own line, not shrink the buttons.' }] } })
  })
  await settled(page)
  assert.deepEqual(await page.evaluate(() => [...window.__seen]), ['One layout test fails:'])
  const before = await page.evaluate(() => window.__frame.runner.bytesIn)
  await page.waitForTimeout(6000)
  assert.equal(await page.evaluate(() => window.__frame.runner.bytesIn), before)
}))

await test('the composer messages the agent; a refused send keeps the words', () => withPage({ width: 1280 }, async page => {
  const box = page.getByRole('textbox', { name: 'Message ov-1743’s agent' })
  await page.evaluate(() => { window.__frame.runner.onWrite = async () => { throw new Error('closed') } })
  await box.fill('Wrap it, please')
  await box.press('Enter')
  await page.getByRole('alert').filter({ hasText: 'closed before it answered. The message may have been sent' }).waitFor()
  assert.equal(await box.inputValue(), 'Wrap it, please')
  await page.evaluate(() => { window.__frame.runner.onWrite = async () => null })
  await box.press('Enter')
  await page.waitForFunction(() => !document.querySelector('.g-ticket-composer textarea').value)
  const last = (await writes(page)).at(-1)
  assert.equal(last.terminal, 't-a1743')
  assert.equal(last.text, 'Wrap it, please')
}))

await test('words left in the agent\'s box: two ways past them on one row, then the words in a block of their own (ov-2235)', async () => {
  const LONG = `Ship it on Friday.\n\n${'And tell the team before the landing, all of them, whoever is on. '.repeat(16)}\n${'x'.repeat(400)}\n${'One more line\n'.repeat(30)}The end`
  const each = [390, 768, 1024, 1280].flatMap(width => ['light', 'dark'].map(colorScheme => ({ width, colorScheme })))
  await Promise.all([0, 1].map(async half => {
    for (const at_ of each.filter((_, i) => i % 2 === half)) for (const own of [false, true]) await withPage({ ...at_, query: at('ov-1743') + (own ? '&own-page' : '') }, async page => {
      const where = `${at_.width} ${at_.colorScheme}${own ? ' own page' : ''}`
      const why = page.locator('.g-ticket-page .g-not-sent')
      const press = name => why.getByRole('button', { name, exact: true })
      const box = page.locator('.g-ticket-composer textarea')
      const refuse = word => page.evaluate(([what, words]) => {
        const { runner } = window.__frame
        runner.boxed = what === 'draft' ? words : Object.assign(new Error('refused'), { code: 'resource-conflict', what })
        runner.onWrite = async write => { if (!write.over) throw Object.assign(new Error('refused'), { code: 'resource-conflict', what: 'draft' }); return null }
      }, [word, LONG])
      const top = locator => locator.evaluate(n => n.getBoundingClientRect().top)
      const shoot = name => out && page.screenshot({ path: resolve(out, `ticket-box-${name}-${at_.width}-${at_.colorScheme}${own ? '-own' : ''}.png`) })
      await refuse('draft')
      await box.fill('What is next?')
      await box.press('Enter')
      await why.getByText('Not sent. The agent’s message box already has words in it that nobody sent.').waitFor()
      assert.equal(await top(press('Send it first')), await top(press('Put it aside')), `${where}: both ways on one row`)
      await shoot('refused')
      await press('Put it aside').click()
      const quote = why.locator('blockquote')
      await quote.waitFor()
      const drawn = await why.evaluate(n => {
        const [ask, words, ways] = n.children
        const [column, block] = [n.closest('.g-ticket-page').getBoundingClientRect(), words.getBoundingClientRect()]
        const danger = document.createElement('i')
        danger.style.color = 'var(--danger-text)'
        n.append(danger)
        const red = getComputedStyle(danger).color
        danger.remove()
        return {
          inside: block.left >= column.left && block.right <= column.right && words.scrollWidth <= words.clientWidth, tall: block.height / innerHeight,
          filled: getComputedStyle(words).backgroundColor !== getComputedStyle(n).backgroundColor, lines: getComputedStyle(words).whiteSpace,
          red: [ask, words].some(each => getComputedStyle(each).color === red),
          stacked: ask.getBoundingClientRect().bottom <= block.top && block.bottom <= ways.getBoundingClientRect().top, sideways: document.documentElement.scrollWidth > innerWidth,
        }
      })
      assert.ok(drawn.tall > 0 && drawn.tall <= 0.31, `${where}: ${drawn.tall} of the page`)
      assert.deepEqual({ ...drawn, tall: 0 }, { inside: true, tall: 0, filled: true, lines: 'pre-wrap', red: false, stacked: true, sideways: false }, where)
      assert.equal(await top(press('Send mine')), await top(press('Cancel')), `${where}: the answers on one row`)
      await shoot('asks')
      await press('Cancel').click()
      // One that can't be shown can't be sent first.
      await refuse('pasted')
      await press('Send it first').click()
      await why.getByText('which can’t be shown here').waitFor()
      assert.deepEqual(await why.getByRole('button').allInnerTexts(), ['Put it aside'], where)
      await press('Put it aside').click()
      await press('Send mine').click()
      await why.waitFor({ state: 'detached' })
    })
  }))
})

await test('with no agent it adds a note; a reader has no composer, Stop, Terminal or Changes', async () => {
  await withPage({ width: 1280, query: at('ov-1737') }, async page => {
    const box = page.getByRole('textbox', { name: 'Add a note to ov-1737' })
    await box.fill('Held for a week')
    await box.press('Enter')
    await page.waitForFunction(() => !document.querySelector('.g-ticket-composer textarea').value)
    const { action, ticket, text } = (await writes(page)).at(-1)
    assert.deepEqual({ action, ticket, text }, { action: 'note', ticket: 'ov-1737', text: 'Held for a week' })
    await tab(page, 'Terminal').click()
    await page.getByText('No agent is working on this ticket, so it has no terminal.').waitFor()
  })
  await withPage({ width: 1280, query: at('ov-1745', 'changes') }, async page => {
    assert.deepEqual(await page.locator('.g-ticket-tabs [role="tab"]').allInnerTexts(), ['Activity', 'Brief'])
    assert.equal(await page.locator('.g-ticket-composer').count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Stop', exact: true }).count(), 0)
    assert.equal(await page.locator('.g-ticket-page').getAttribute('data-tab'), 'activity', 'a link to a tab it has not shows the first')
  })
})

await test('with no agent the Terminal tab starts one, whose terminal takes its place (ov-2033)', () => withPage({ width: 1280, query: at('ov-1760') }, async page => {
  await tab(page, 'Terminal').click()
  const start = page.getByRole('button', { name: 'Start agent' })
  const agent = page.getByRole('combobox', { name: 'Agent' })
  await start.waitFor()
  assert.equal(await agent.getAttribute('data-value'), 'codex', 'the first agent the runner has')
  await page.evaluate(() => { window.__frame.runner.onWrite = async () => { throw new Error('The runner has no Codex.') } })
  await start.click()
  await page.getByRole('alert').filter({ hasText: 'The runner has no Codex.' }).waitFor()
  await page.evaluate(() => { window.__frame.runner.onWrite = () => new Promise(done => { window.__started = () => done(null) }) })
  await agent.click()
  await page.getByRole('option', { name: 'Cursor' }).click()
  await page.waitForFunction(() => document.querySelector('.g-seat-actions .ui-select').dataset.value === 'cursor')
  await start.click()
  await page.waitForFunction(() => document.querySelector('.g-seat-actions .ui-select')?.disabled, undefined)
  assert.equal(await start.isDisabled(), true, 'one start at a time')
  const { action, ticket, agent: asked } = (await writes(page)).at(-1)
  assert.deepEqual({ action, ticket, agent: asked }, { action: 'startAgent', ticket: 'ov-1760', agent: 'cursor' })
  await page.evaluate(() => {
    window.__started()
    const held = window.__frame.store.read().server.page.byId.get('ov-1760')
    window.__frame.runner.push({ kind: 'ticket', id: 'ov-1760' }, { page: { put: [{ ...held, v: held.v + 1, glyph: 'run', state: 'In progress', live: true }] } })
    window.__frame.runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: [{ id: 'a1760', v: 1, terminal: 't-a1750', label: 'ov-1760 Cursor', harness: 'Cursor', glyph: 'run', rank: 9, ticket: 'ov-1760', doing: 'Starting' }] } })
  })
  await page.waitForFunction(() => window.__frame.told.attached === 1)
  assert.equal(await start.count(), 0)
  assert.match((await page.locator('.g-ticket-meta').innerText()).replace(/\s+/g, ' '), /Starting ?Cursor/, 'the head names its agent')
}))

await test('with no agent installed the picker still names one, beside Start agent, and both are off (ov-2033)', async () => {
  for (const width of [390, 768, 1024, 1280]) for (const colorScheme of ['light', 'dark']) await withPage({ width, colorScheme, query: at('ov-1760') }, async page => {
    await page.evaluate(() => {
      const held = window.__frame.store.read().server.page.byId.get('ov-1760')
      const agents = [['claude', 'Claude Code'], ['codex', 'Codex'], ['cursor', 'Cursor']].map(([id, name]) => ({ id, label: `${name} · Not Installed`, unavailable: true }))
      window.__frame.runner.push({ kind: 'ticket', id: 'ov-1760' }, { page: { put: [{ ...held, v: held.v + 1, start: { ...held.start, agents, refused: 'The runner has no agent installed.' } }] } })
    })
    await tab(page, 'Terminal').click()
    await page.getByText('The runner has no agent installed.').waitFor()
    const start = page.getByRole('button', { name: 'Start agent' })
    const agent = page.getByRole('combobox', { name: 'Agent' })
    const where = `${width} ${colorScheme}`
    assert.equal((await agent.innerText()).trim(), 'Claude Code · Not Installed', where)
    assert.deepEqual([await start.isDisabled(), await agent.isDisabled()], [true, true], where)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${where}: no sideways scroll`)
    if (out) await page.screenshot({ path: resolve(out, `ticket-noagents-${width}-${colorScheme}.png`) })
  })
})

await test('the terminal is made when its tab opens and gone when it closes; the pane is a rail meanwhile', () => withPage({ width: 1280 }, async page => {
  assert.equal((await told(page)).attaches, 0, 'no terminal before its tab opens')
  assert.equal(await page.locator('.xterm').count(), 0)
  await tab(page, 'Terminal').click()
  await page.waitForFunction(() => window.__frame.told.attached === 1)
  await page.locator('.xterm').waitFor()
  assert.equal(await paneMode(page), 'collapsed')
  assert.equal((await route(page)).tab, 'terminal')
  await page.waitForFunction(() => /tmux · ov-1743 · \d+ × \d+/.test(document.querySelector('.g-term-bar').innerText))
  await page.getByText('Typing goes to the agent').waitFor()
  await page.locator('.xterm-helper-textarea').focus()
  await page.keyboard.type('y')
  await page.waitForFunction(() => window.__frame.told.typed.includes('y'))
  await tab(page, 'Activity').click()
  await page.waitForFunction(() => window.__frame.told.attached === 0)
  assert.equal(await page.locator('.xterm').count(), 0)
  assert.equal(await paneMode(page), 'docked')
  await page.goBack()
  await page.waitForFunction(() => window.__frame.told.attached === 1)
  // Leaving the ticket closes it too.
  await page.locator('.g-crumb').click()
  await page.locator('.g-board').waitFor()
  await page.waitForFunction(() => window.__frame.told.attached === 0)
  assert.equal(await paneMode(page), 'docked')
  assert.equal(await page.evaluate(() => window.__loads), 1)
}))

await test('the changes are the review, and Back steps through it', () => withPage({ width: 1280 }, async page => {
  await tab(page, 'Changes').click()
  await page.locator('.review-diff', { hasText: 'src/client/chat.css' }).waitFor()
  await page.getByRole('button', { name: 'test/question.test.ts', exact: true }).click()
  await page.locator('.review-diff h2', { hasText: 'test/question.test.ts' }).waitFor()
  await page.reload()
  await page.locator('.review-diff h2', { hasText: 'test/question.test.ts' }).waitFor()
  await page.goBack()
  await page.locator('.review-diff h2', { hasText: 'src/client/chat.css' }).waitFor()
  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await page.getByRole('button', { name: 'README.md' }).waitFor()
  assert.equal((await route(page)).tab, 'files')
  assert.equal(await tab(page, 'Changes').getAttribute('aria-selected'), 'true')
  await page.goBack()
  await page.locator('.review-diff').waitFor()
  await page.goBack()
  await page.locator('.g-activity').waitFor()
}))

await test('the diff has the page\'s width wherever the page is a phone\'s, beside the docked orchestrator too; two columns where it isn\'t (ov-2025)', async () => {
  const boxes = page => page.evaluate(() => {
    const of = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, bottom: r.bottom } }
    return { page: of('.g-page'), files: of('.review-files'), diff: of('.review-diff') }
  })
  for (const colorScheme of ['light', 'dark']) await withPage({ width: 744, height: 1133, colorScheme, query: at('ov-1743', 'changes') }, async page => {
    await page.locator('.review-diff').waitFor()
    for (const [width, stacked] of [[744, true], [768, true], [834, true], [951, true], [390, true], [1024, false], [1280, false]]) {
      await page.setViewportSize({ width, height: 1133 })
      await settled(page)
      if (width >= 744) assert.equal(await paneMode(page), 'docked', `the orchestrator at ${width}`)
      const { page: whole, files, diff } = await boxes(page)
      if (stacked) {
        assert.ok(diff.y >= files.bottom, `the files are over the diff at ${width}`)
        assert.equal(diff.width, whole.width - 32, `the diff's width at ${width}`)
      } else {
        assert.ok(diff.x > files.x + files.width && diff.y < files.bottom, `two columns at ${width}`)
        assert.ok(diff.width >= 300, `the diff is ${diff.width} px at ${width}`)
      }
      // Code breaks between words, not inside them.
      const code = page.locator('.review-line code').nth(1)
      assert.equal(await code.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); return new Set([...range.getClientRects()].map(r => r.y)).size }), 1, `a short line of code breaks at ${width}`)
      if (out && [744, 768].includes(width)) await page.screenshot({ path: `${out}/changes-${width}-${colorScheme}.png` })
    }
  })
})

await test('a question on the ticket is answered here and is one line in the pane, with one primary on the page', () => withPage({ width: 1280 }, async page => {
  await page.evaluate(() => window.__frame.addNeed('q1', 0, {
    task: 'ov-1743', ticket: 'ov-1743', terminal: 't-a1743', who: 'ov-1743’s agent asks', text: 'Wrap the answers, or shrink them?', body: 'Wrap the answers, or shrink them?', since: 1,
    answers: [
      { id: 'wrap', title: 'Wrap', marked: true, press: { how: 'decide', task: 'ov-1743', body: 'Wrap' } },
      { id: 'open', title: 'Open Terminal', press: { how: 'open', terminal: 't-a1743' } },
    ],
  }))
  const card = page.locator('.g-activity .g-question')
  await card.getByText('Wrap the answers, or shrink them?').waitFor()
  assert.equal(await page.locator('.g-pane .g-question', { hasText: 'shrink' }).count(), 0, 'the pane draws no second card')
  assert.deepEqual((await filledButtons(page)).map(words => words.trim()), ['Wrap'])
  await card.getByRole('button', { name: 'Open Terminal' }).click()
  await page.waitForFunction(() => window.__frame.told.attached === 1)
  await tab(page, 'Activity').click()
  await page.locator('.g-activity .g-question').getByRole('button', { name: 'Wrap' }).click()
  await page.locator('.g-activity .g-question').waitFor({ state: 'detached' })
  assert.equal((await writes(page)).at(-1).press.body, 'Wrap')
}))

const current = page => page.locator('.g-agent[aria-current="page"]').allInnerTexts()
const words = (page, which) => page.locator('.g-activity', { hasText: `The ${which} builder’s words.` }).waitFor()

await test('two running agents on a ticket: the newest shows, and everything acts on the one chosen', () => withPage({ width: 1280, query: at('ov-1750') }, async page => {
  const acts = async terminal => {
    const box = page.getByRole('textbox', { name: 'Message ov-1750’s agent' })
    await box.fill(`To ${terminal}`)
    await box.press('Enter')
    await page.waitForFunction(() => !document.querySelector('.g-ticket-composer textarea').value)
    await page.locator('.g-ticket-head').getByRole('button', { name: 'Stop', exact: true }).click()
    await page.waitForFunction(() => window.__frame.runner.writes.at(-1).action === 'stop')
    const [said, stopped] = (await writes(page)).slice(-2)
    assert.deepEqual([said.action, said.terminal, stopped.terminal], ['say', terminal, terminal])
    await page.locator('.g-ticket-head').getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: 'Close terminal…' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Close Terminal' }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    const closed = (await writes(page)).at(-1)
    assert.deepEqual([closed.action, closed.terminal], ['close', terminal])
    await tab(page, 'Terminal').click()
    await page.waitForFunction(() => window.__frame.told.attached === 1)
    assert.equal((await told(page)).terminal, terminal)
    await page.getByText('Typing goes to the agent').waitFor()
    await page.locator('.xterm-helper-textarea').focus()
  }
  await words(page, 'second')
  assert.deepEqual(await current(page), ['Second builder'])
  await acts('t-b1750')
  await page.locator('.g-agent', { hasText: 'First builder' }).click()
  await words(page, 'first')
  assert.deepEqual(await current(page), ['First builder'])
  assert.equal((await route(page)).agent, 't-a1750')
  await acts('t-a1750')
  // The choice is the address's: a reload keeps it, and Back returns to the other one.
  await page.reload()
  await page.waitForFunction(() => window.__frame?.told.terminal === 't-a1750')
  await page.goBack()
  await words(page, 'first')
  await page.goBack()
  await page.waitForFunction(() => window.__frame.told.terminal === 't-b1750')
  assert.deepEqual(await current(page), ['Second builder'])
  // Leaving the ticket leaves the choice behind.
  await page.locator('.g-crumb').click()
  await page.locator('.g-board').waitFor()
  assert.equal((await route(page)).agent, undefined)
}))

await test('the Terminal tab keeps the agent it opened on as others start and stop', () => withPage({ width: 1280, query: at('ov-1750') }, async page => {
  await words(page, 'second')
  await tab(page, 'Terminal').click()
  await page.waitForFunction(() => window.__frame.told.attached === 1)
  assert.equal((await route(page)).agent, 't-b1750')
  const put = extra => page.evaluate(extra => {
    const held = window.__frame.store.read().server.agent.byId.get('b1750')
    window.__frame.runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: [{ ...held, v: held.v + 1, ...extra }] } })
  }, extra)
  await put({ id: 'c1750', terminal: 't-c1750', label: 'Third builder' })
  await page.locator('.g-agent', { hasText: 'Third builder' }).waitFor()
  assert.deepEqual([(await told(page)).terminal, (await told(page)).attaches], ['t-b1750', 1])
  await put({ stopped: { state: 'Exited' } })
  await page.locator('.g-ticket-stopped', { hasText: 'Second builder · Exited' }).waitFor()
  assert.equal((await told(page)).attached, 0, 'no other agent\'s terminal takes its place')
}))

await test('a question\'s Open Terminal opens the one that asked, not the one on show', () => withPage({ width: 1280, query: at('ov-1750') }, async page => {
  await words(page, 'second')
  await page.evaluate(() => window.__frame.addNeed('q2', 0, {
    task: 'ov-1750', ticket: 'ov-1750', terminal: 't-a1750', who: 'ov-1750’s agent asks', text: 'Which way?', body: 'Which way?', since: 1,
    answers: [{ id: 'open', title: 'Open Terminal', press: { how: 'open', terminal: 't-a1750' } }],
  }))
  await page.locator('.g-activity .g-question').getByRole('button', { name: 'Open Terminal' }).click()
  await page.waitForFunction(() => window.__frame.told.attached === 1)
  assert.equal((await told(page)).terminal, 't-a1750')
  assert.deepEqual(await current(page), ['First builder'])
}))

await test('two stopped agents: the newest\'s words and Restart, or the chosen one\'s', () => withPage({ width: 1280, query: at('ov-1752') }, async page => {
  const restart = async () => {
    await page.locator('.g-ticket-stopped').getByRole('button').click()
    await page.waitForFunction(() => window.__frame.runner.writes.at(-1)?.action === 'restart')
    return (await writes(page)).at(-1).terminal
  }
  await words(page, 'second')
  assert.match(await page.locator('.g-ticket-stopped').innerText(), /Second builder · Failed/)
  assert.equal(await restart(), 't-b1752')
  await page.locator('.g-agent', { hasText: 'First builder' }).click({ position: { x: 40, y: 10 } })
  await words(page, 'first')
  assert.match(await page.locator('.g-ticket-stopped').innerText(), /First builder · Failed/)
  assert.equal(await restart(), 't-a1752')
}))

await test('⋯: the worktree, the files, the link, and the terminal renamed and closed', () => withPage({ width: 1280 }, async page => {
  const menu = async name => {
    await page.locator('.g-ticket-head').getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name }).click()
  }
  await menu('Open worktree')
  assert.deepEqual((await told(page)).asked, ['worktree wt-1743'])
  await menu('Copy link')
  await page.getByText('Link copied').waitFor()
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /ticket=ov-1743/)
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('denied') } })
  await menu('Copy link')
  await page.getByText('Link copied').waitFor({ state: 'detached' })
  await menu('Rename terminal…')
  await page.getByRole('dialog').getByLabel('Name').fill('Pane builder')
  await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  const renamed = (await writes(page)).at(-1)
  assert.deepEqual([renamed.action, renamed.terminal, renamed.name], ['rename', 't-a1743', 'Pane builder'])
  await menu('Close terminal…')
  await page.getByRole('dialog').getByRole('button', { name: 'Close Terminal' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  assert.equal((await writes(page)).at(-1).action, 'close')
  await menu('Browse files')
  await page.getByRole('button', { name: 'README.md' }).waitFor()
}))

await test('above 1440 px the Brief stands beside the Activity; at 1440 it is a tab', async () => {
  await withPage({ width: 1600, height: 1000 }, async page => {
    assert.deepEqual(await page.locator('.g-ticket-tabs [role="tab"]').allInnerTexts().then(all => all.map(text => text.replace(/\s+\d+$/, ''))), ['Activity', 'Terminal', 'Changes'])
    const [brief, activity] = await Promise.all(['.g-brief', '.g-ticket-activity'].map(each => page.locator(each).boundingBox()))
    assert.ok(brief.x + brief.width <= activity.x + 1, 'the Brief is on the left')
  })
  await withPage({ width: 1440 }, async page => {
    assert.equal(await page.locator('.g-brief').count(), 0)
    await tab(page, 'Brief').click()
    assert.deepEqual(await page.locator('.g-brief h3').allInnerTexts(), ['Intent', 'Done when', 'Constraints', 'Labels', 'Waiting on'])
  })
})

await test('a ticket the runner can\'t show says why', () => withPage({ width: 1280, query: at('ov-none') }, async page => {
  await page.getByText('No ticket on this runner has the key in this link.').waitFor()
}))

await test('a phone: Back and the key in the top bar\'s place, no sideways scroll on any tab', () => withPage({ width: 390, height: 844 }, async page => {
  assert.equal(await page.locator('.g-phonetop').isVisible(), false)
  assert.equal(await page.locator('.g-crumb').count(), 0)
  assert.equal(await page.locator('.g-tabbar [aria-current="page"]').innerText().then(text => text.split('\n')[0]), 'Board')
  for (const name of ['Activity', 'Terminal', 'Brief', 'Changes']) {
    await tab(page, name).click()
    await settled(page)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} scrolls sideways`)
  }
  await page.locator('.g-ticket-head').getByRole('button', { name: 'Back' }).click()
  await page.waitForFunction(() => !document.querySelector('.g-ticket-page[data-tab="changes"]'))
}))

// ov-2072: the page at the four widths, beside the docked orchestrator from 744 px, in both themes. What it draws stays in
// its own column on every tab (but for a call's line and the diff, which clip or scroll), and the window has one filled button at most.
for (const colorScheme of ['light', 'dark']) for (const [width, height] of [[390, 844], [744, 1133], [1024, 1366], [1280, 800]]) {
  await test(`every tab fits its column at ${width}, ${colorScheme}`, () => withPage({ width, height, colorScheme }, async page => {
    assert.equal(await page.locator('.g-pane').isVisible(), width >= 744, 'the orchestrator is docked from 744 px')
    for (const [name, shows] of [['Activity', '.g-activity .g-act-line'], ['Terminal', '.g-term-host .xterm'], ['Brief', '.g-brief h3'], ['Changes', '.review-diff']]) {
      await tab(page, name).click()
      await page.locator(shows).first().waitFor()
      await settled(page)
      const { sideways, past, filled } = await page.evaluate(() => {
        const box = document.querySelector('.g-ticket-page').getBoundingClientRect()
        return {
          sideways: document.documentElement.scrollWidth > innerWidth,
          past: [...document.querySelectorAll('.g-ticket-page *')].filter(n => {
            const r = n.getBoundingClientRect()
            return r.width && (r.right > box.right + 1 || r.left < box.left - 1) && !n.closest('.xterm, .g-said, .g-act-tool, .review-diff')
          }).map(n => n.outerHTML.slice(0, 120)),
          filled: [...document.querySelectorAll('.ui-button[data-variant="primary"]')].filter(n => n.getClientRects().length).map(n => n.textContent),
        }
      })
      assert.deepEqual([sideways, past], [false, []], name)
      assert.ok(filled.length <= 1, `${name}: ${filled}`)
      if (name !== 'Activity') continue
      const [box, column] = await Promise.all(['.g-ticket-composer', '.g-ticket-page'].map(each => page.locator(each).boundingBox()))
      assert.ok(box.y + box.height <= column.y + column.height, 'the message box is in the page')
    }
  }))
}

// Screenshots: the page beside ov-1751's drawing of it, at each width and theme.
if (out) {
  const drawn = []
  for (const colorScheme of ['light', 'dark']) {
    for (const [name, width, height] of [['1280', 1280, 800], ['phone', 390, 844]]) {
      const { context, page } = await open({ width, height, colorScheme })
      const shoot = async what => {
        await page.evaluate(() => document.activeElement?.blur())
        await settled(page)
        await page.screenshot({ path: `${out}/${what}-${name}-${colorScheme}.png` })
      }
      await shoot('ticket')
      await tab(page, 'Terminal').click()
      // It paints to a canvas, so there are no words to wait for.
      await page.waitForFunction(() => window.__frame.told.attached === 1 && /×/.test(document.querySelector('.g-term-bar').innerText))
      await page.waitForTimeout(300)
      await shoot('terminal')
      await tab(page, 'Brief').click()
      await shoot('brief')
      await tab(page, 'Changes').click()
      await page.locator('.review-diff').waitFor()
      await shoot('changes')
      await context.close()
      for (const [what, nth] of [['ticket', 0], ['terminal', 1]]) drawn.push({ what, nth, name, colorScheme, ours: `${out}/${what}-${name}-${colorScheme}.png` })
    }
    const { context, page } = await open({ width: 1600, height: 1000, colorScheme })
    await page.evaluate(() => document.activeElement?.blur())
    await page.screenshot({ path: `${out}/ticket-1600-${colorScheme}.png` })
    await context.close()
  }
  if (existsSync(design)) {
    for (const shot of drawn) {
      const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, colorScheme: shot.colorScheme })
      const page = await context.newPage()
      await page.goto(`file://${design}`)
      await page.evaluate(theme => document.documentElement.setAttribute('data-theme', theme), shot.colorScheme)
      const theirs = await page.locator(shot.name === 'phone' ? '.win.ph' : '.win:not(.ph)').nth(shot.nth).screenshot()
      const dark = shot.colorScheme === 'dark'
      const pair = (bytes, label) => `<figure><figcaption>${label}</figcaption><img src="data:image/png;base64,${bytes.toString('base64')}"></figure>`
      await page.setViewportSize({ width: shot.name === 'phone' ? 900 : 2640, height: 1000 })
      await page.setContent(`<!doctype html><style>body{margin:0;padding:16px;display:flex;gap:24px;align-items:flex-start;background:${dark ? '#0E1012' : '#EDEFF2'};color:${dark ? '#E5E7EA' : '#15181C'};font:13px system-ui}figure{margin:0}figcaption{margin-bottom:8px}img{display:block;border-radius:12px}</style>${pair(theirs, 'ov-1751 (design)')}${pair(readFileSync(shot.ours), 'ov-1757 (built)')}`)
      await page.screenshot({ path: `${out}/compare-${shot.what}-${shot.name}-${shot.colorScheme}.png`, fullPage: true })
      await context.close()
    }
  }
}

await browser.close()
finish(failures)
