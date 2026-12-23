// A ticket's page before and after ov-2072, measured as budget-check.mjs measures the Board: the page alone in a section,
// its data in memory, main-thread CPU (CDP ThreadTime) from the render to the frame after its first lines. First show,
// then a switch back with the data held. The content is the ticket walk's ov-1743: about a screen of calls, replies, a
// note and a failed call's output. N fresh pages a side, interleaved, one browser. Medians.
//
//   WEB_WASM_DIR=DIR node ticket-paint.mjs N NAME=WEB_DIR [NAME=WEB_DIR ...]   (each a services/web with node_modules)
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { loadavg } from 'node:os'
import { join, resolve } from 'node:path'
const [n, ...pairs] = process.argv.slice(2)
const sides = pairs.map(pair => pair.split('=')).map(([name, dir]) => [name, resolve(dir)])
const web = sides[0][1]
const wasm = resolve(process.env.WEB_WASM_DIR)
const { build } = await import(join(web, 'node_modules/esbuild/lib/main.js'))
const { chromium } = await import(join(web, 'node_modules/playwright-core/index.mjs'))
const entry = `
import init, { glacierTicketWords } from 'fc-web'
import { flushSync } from 'react-dom'
import { MemoryRunner, mountGlacier, Ticket } from './src/client/glacier/app'
import { THREAD_WORDS } from './test/browser/thread-words'
import { useTopic } from '@farcooler/glacier-core/select/hooks'
await init({ module_or_path: '/farcooler_web.wasm' })
const words = JSON.parse(glacierTicketWords())
const now = Date.now(), min = 60000, runner = new MemoryRunner(), t = 't1'
runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: [{ id: 'a1', v: 1, terminal: t, label: 'Claude', glyph: 'run', rank: 0, ticket: 'ov-1743', doing: 'Building · step 3 of 8', progress: 0.4 }] } })
runner.push({ kind: 'ticket', id: 'ov-1743' }, {
  page: { put: [{ id: 'ov-1743', v: 1, key: 'ov-1743', title: 'Web: the orchestrator pane, its questions and landings', glyph: 'run', state: 'In progress', live: true, control: true, workspace: 'w', seen: now, branch: 'ov-1743-orch-pane', worktree: 'wt',
    since: { at: now - 38 * min, ago: 'started {age} ago', now: 'started just now' }, brief: [], tabs: ['activity', 'terminal', 'brief', 'changes'].map(id => ({ id, label: id })) }] },
  note: { put: [{ id: 'n1', v: 1, ticket: 'ov-1743', at: now - 21 * min, text: 'Step 2 of 8 done: the core sends a question as its own row, with the recommended answer marked', by: 'Note · progress', done: true }] },
})
const row = (i, ago, kind, text, extra) => ({ id: 'r' + i, v: 1, thread: t, ord: i, kind, text, at: now - ago * min, ...extra })
runner.push({ kind: 'thread', terminal: t }, { row: { put: [
  ...Array.from({ length: 200 }, (_, i) => i % 5 ? row(i, 1000 - i, 'tool', 'test/part-' + i + '.ts', { icon: 'file-text', verb: 'Read', state: 'ok', detail: { name: 'Read', result: 'line ' + i } }) : row(i, 1000 - i, 'prose', 'Part ' + i + ' reads as it did.')),
  row(1000, 38, 'turn', 'Build the orchestrator pane: its questions and landings.', { turn: true, working: true }),
  row(1001, 36, 'tool', 'chat-draw.ts', { icon: 'file-text', verb: 'Read', state: 'ok', detail: { name: 'Read', result: 'x' } }),
  row(1002, 15, 'prose', 'The question card needs the answer buttons in one row, so I am putting the recommended answer first and the rest after it in the order the runner sends.'),
  row(1003, 9, 'tool', 'chat-draw.ts, chat.css', { icon: 'pencil', verb: 'Edited', state: 'ok' }),
  row(1004, 4, 'tool', 'npm test -- chat', { icon: 'square-terminal', verb: 'Ran', state: 'fail', detail: { name: 'Bash', result: '41 passed, 1 failed' } }),
  row(1005, 2, 'prose', 'One layout test fails: with four answers the row wraps at 456 px.'),
] } })
const glacier = mountGlacier(document.getElementById('page'), runner, { linger: 60000 })
const none = () => {}, age = at => Math.floor((now - at) / min) + 'm'
const props = { ticket: 'ov-1743', tab: null, onTab: none, agent: t, onTerminal: none, words, thread: THREAD_WORDS, crumb: { label: 'Board', go: none }, back: { label: 'Back', go: none }, age, onMenu: async () => true, terminal: () => null, changes: () => null }
const agents = { kind: 'agents', workspace: 'w' }
// The frame reads the agents list and stays; the page comes and goes.
function Frame({ on }) { useTopic(agents); return on ? <Ticket {...props} /> : null }
const frame = () => new Promise(done => requestAnimationFrame(() => setTimeout(done, 0)))
window.show = async on => {
  flushSync(() => glacier.render(<Frame on={on} />))
  for (let left = 600; on && (document.querySelectorAll('.g-activity .g-act-line').length < 10); left--) { if (!left) throw new Error('no lines'); await frame() }
  await frame()
}
await window.show(false)
window.ready = true`
const files = { '/farcooler_web.wasm': [readFileSync(join(wasm, 'farcooler_web.wasm')), 'application/wasm'] }
for (const [name, dir] of sides) {
  const out = await build({
    alias: { 'fc-web': join(wasm, 'farcooler_web.js') }, stdin: { contents: entry, resolveDir: dir, loader: 'tsx' }, absWorkingDir: dir, bundle: true, write: false, format: 'esm',
    target: 'es2022', jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
  })
  process.chdir(dir)
  const css = (await import(join(dir, 'scripts/styles.mjs'))).styles()
  files[`/${name}.js`] = [out.outputFiles[0].text, 'text/javascript']
  files[`/${name}`] = [`<!doctype html><meta charset="utf-8"><style>${css}html,body{margin:0;height:100%}#page{height:100vh;width:584px;display:flex;flex-direction:column}#page>*{flex:1;min-height:0}</style><div id="page"></div><script type="module" src="/${name}.js"></script>`, 'text/html']
}
const server = createServer((q, r) => { const f = files[new URL(q.url, 'http://x').pathname]; f ? r.writeHead(200, { 'content-type': f[1] }).end(f[0]) : r.writeHead(404).end() }).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
const got = Object.fromEntries(sides.map(([name]) => [name, { cold: [], warm: [] }]))
console.log(`load ${loadavg()[0].toFixed(1)}`)
for (let i = 0; i < Number(n); i++) for (let k = 0; k < sides.length; k++) {
  const name = sides[(i + k) % sides.length][0]
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  await page.goto(`http://127.0.0.1:${server.address().port}/${name}`)
  await page.waitForFunction(() => window.ready)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const cpu = async () => (await cdp.send('Performance.getMetrics')).metrics.find(m => m.name === 'ThreadTime').value * 1000
  const show = async on => { const from = await cpu(); await page.evaluate(on => window.show(on), on); return (await cpu()) - from }
  got[name].cold.push(await show(true))
  await show(false)
  got[name].warm.push(await show(true))
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${name}.png` })
  got[name].drawn = await page.locator('.g-activity .g-act-line').count()
  await context.close()
}
await browser.close()
server.close()
const median = v => [...v].sort((a, b) => a - b)[v.length >> 1].toFixed(1)
const most = v => Math.max(...v).toFixed(1)
for (const [name, v] of Object.entries(got)) console.log(`${name.padEnd(8)} first ${median(v.cold)}  switched back ${median(v.warm)} (most ${most(v.warm)})  lines ${v.drawn}`)
