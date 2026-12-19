#!/usr/bin/env node
// The orchestrator pane docked beside the page (ov-1981), drawn: the app's
// own React Native tree through react-native-web (`expo export --platform
// web`), in headless Chrome, on a real runner (the disposable workday core
// behind `farcooler web`, with its stub orchestrator started), at the
// smallest iPad upright (744 x 1133), turned landscape (1133 x 744) without a
// reload, the 13-inch iPad (1376 x 1032), and a phone (390 x 844), where the
// pane is a screen of its own instead (shot on Needs you, and on its own).
//
//   node scripts/pane-shots.mjs <web export dir> --cli farcooler --workday-runner web_workday_runner --out DIR [--chrome PATH]
//
// This is not a device: React Native's layout is react-native-web's flexbox
// here, and the text is Chrome's. It shows the frame's rule (where the pane
// goes at each width, and that turning the window keeps it) on the app's own
// components and a real runner; the device screenshots are a device's.
//
// `farcooler web` takes a session and a channel only from its own origin, so
// the page is served from a small proxy that passes /local/session and /wire
// to the bridge as from the bridge's origin, as the app's native sockets do
// (src/runner/wire.ts).
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const dir = process.argv[2] && resolve(process.argv[2])
const cli = flag('--cli') && resolve(flag('--cli'))
const workdayRunner = flag('--workday-runner') && resolve(flag('--workday-runner'))
const out = flag('--out') && resolve(flag('--out'))
if (!dir || !cli || !workdayRunner || !out) { console.error('usage: pane-shots.mjs <web export dir> --cli farcooler --workday-runner BINARY --out DIR [--chrome PATH]'); process.exit(2) }
if (!existsSync(join(dirname(cli), 'farcoolerd'))) throw new Error(`no farcoolerd beside ${cli}`)
const chrome = flag('--chrome', process.env.CHROME ?? 'google-chrome')
mkdirSync(out, { recursive: true })

const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH && process.env.FARCOOLER_SCRATCH.length < 60 ? process.env.FARCOOLER_SCRATCH : tmpdir(), 'fc-ps-'))
const stopping = []
const failures = []
const check = (what, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`)
  if (!ok) failures.push(what)
}
const sleep = ms => new Promise(done => setTimeout(done, ms))
async function firstLine(child, what) {
  const lines = createInterface({ input: child.stdout })
  const [line] = await Promise.race([once(lines, 'line'), once(child, 'exit').then(([code]) => { throw new Error(`${what} exited with ${code}`) })])
  lines.close()
  child.stdout.resume()
  return line
}
const stopper = (child, signal) => async () => {
  if (child.exitCode !== null || child.signalCode) return
  child.kill(signal)
  await once(child, 'exit')
}
function assets() {
  const dist = join(scratch, 'dist')
  mkdirSync(join(dist, 'a'), { recursive: true })
  const put = (name, bytes) => {
    const [stem, ext] = name.split('.')
    const path = `/a/${stem}.${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${ext}`
    writeFileSync(join(dist, path), bytes)
    return path
  }
  const files = Object.fromEntries(['app.js', 'shared-worker.js', 'app.css', 'app.webmanifest'].map(name => [name, put(name, Buffer.from(name.endsWith('webmanifest') ? '{}' : ''))]))
  writeFileSync(join(dist, 'version.json'), JSON.stringify({ files }))
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Far Cooler</title>')
  return dist
}

/// The export, and the bridge's two doors as from its own origin.
async function proxy(bridge) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.wasm': 'application/wasm' }
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x')
    if (pathname === '/local/session') {
      const ahead = request(`${bridge}${req.url}`, { method: req.method, headers: { ...req.headers, host: new URL(bridge).host, origin: bridge } }, answer => {
        res.writeHead(answer.statusCode, answer.headers)
        answer.pipe(res)
      })
      return void req.pipe(ahead)
    }
    let path = join(dir, decodeURIComponent(pathname))
    if (!path.startsWith(dir)) return res.writeHead(403).end()
    if (!existsSync(path) || pathname === '/' || !extname(path)) path = join(dir, 'index.html')
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path))
  })
  server.on('upgrade', (req, socket, head) => {
    const { port, hostname } = new URL(bridge)
    const ahead = connect(Number(port), hostname, () => {
      const headers = { ...req.headers, host: `${hostname}:${port}`, origin: bridge }
      ahead.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`)
      if (head.length) ahead.write(head)
      ahead.pipe(socket)
      socket.pipe(ahead)
    })
    ahead.on('error', () => socket.destroy())
    socket.on('error', () => ahead.destroy())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  stopping.push(async () => server.close())
  return `http://127.0.0.1:${server.address().port}`
}

async function browser() {
  const profile = mkdtempSync(join(scratch, 'chrome-'))
  const child = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--hide-scrollbars', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  stopping.push(stopper(child, 'SIGTERM'))
  const wsUrl = await new Promise((done, fail) => {
    let err = ''
    child.stderr.on('data', d => { err += d; const m = /DevTools listening on (ws:\S+)/.exec(err); if (m) done(m[1]) })
    child.once('exit', code => fail(new Error(`chrome exited ${code}: ${err}`)))
  })
  const target = await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json/new?about:blank`, { method: 'PUT' })).json()
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await once(ws, 'open')
  stopping.push(async () => ws.close())
  let seq = 0
  const pending = new Map()
  const errors = []
  const logs = []
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
    if (msg.method === 'Runtime.consoleAPICalled') logs.push(`${msg.params.type}: ${msg.params.args.map(a => a.value ?? a.description).join(' ')}`)
  })
  const send = (method, params = {}) => new Promise(done => { const id = ++seq; pending.set(id, done); ws.send(JSON.stringify({ id, method, params })) })
  await send('Runtime.enable')
  await send('Page.enable')
  const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  return { send, evaluate, errors, logs }
}

/// The page's own measure of the pane: its left edge and width, from the composer's box, or null with none drawn.
const PANE = `(() => {
  const boxes = [...document.querySelectorAll('textarea')].filter(t => t.offsetParent)
  if (!boxes.length) return null
  let pane = boxes[0]
  // Up to the docked pane: the element as tall as the window, beside the page.
  while (pane.parentElement && pane.getBoundingClientRect().height < innerHeight - 1) pane = pane.parentElement
  const r = pane.getBoundingClientRect()
  return { left: Math.round(r.left), width: Math.round(r.width), window: innerWidth, boxes: boxes.length }
})()`

const report = { where: 'the app\'s React Native tree through react-native-web in headless Chrome, a real workday core behind farcooler web' }
try {
  const core = join(scratch, 'core')
  const runtime = join(core, 'state')
  mkdirSync(join(core, '.ssh'), { recursive: true })
  const runner = spawn(workdayRunner, [core, runtime, join(core, '.ssh', 'authorized_keys')], { stdio: ['ignore', 'pipe', 'inherit'] })
  stopping.push(stopper(runner, 'SIGINT'))
  if ((await firstLine(runner, 'the workday core')) !== 'ready') throw new Error('the workday core did not become ready')
  const env = { ...process.env, FARCOOLER_HOME: runtime }
  for (const name of Object.keys(env)) if (name.startsWith('FARCOOLER_') && name !== 'FARCOOLER_HOME') delete env[name]
  const farcooler = (...args) => execFileSync(cli, args, { env, encoding: 'utf8' })
  const listed = JSON.parse(farcooler('--json', 'workspace', 'list'))
  const workspace = (Array.isArray(listed) ? listed : listed.workspaces)?.[0]
  farcooler('workspace', 'start-orchestrator', workspace.id)
  const bridgeProcess = spawn(cli, ['web', '--no-open', '--assets', assets()], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  stopping.push(stopper(bridgeProcess, 'SIGTERM'))
  const address = await firstLine(bridgeProcess, 'farcooler web')
  const bridge = new URL(address).origin
  const front = await proxy(bridge)
  // The launch token, offered at the proxy's door: the page trades it there.
  const launch = `${front}/${new URL(address).hash}`

  const page = await browser()
  const size = async (width, height) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true })
    await sleep(800)
  }
  const shot = async name => {
    const { result } = await page.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(out, name), Buffer.from(result.data, 'base64'))
  }
  await size(744, 1133)
  await page.send('Page.navigate', { url: `${front}/needs?at=${encodeURIComponent(launch)}` })
  // Live: the pane's box is drawn and the runner's Needs you item is on the page.
  const end = Date.now() + 60_000
  while (Date.now() < end && !(await page.evaluate(`document.body.innerText.includes('Run the deployment checks?') && !!document.querySelector('textarea')`))) await sleep(250)
  check('the page opened on the runner: Needs you has its item, and the pane is drawn', await page.evaluate(`document.body.innerText.includes('Run the deployment checks?')`), page.errors.slice(0, 2).join('; '))

  // A message from the pane, typed and sent as a person would.
  const said = 'What landed overnight?'
  await page.evaluate(`document.querySelector('textarea').focus()`)
  await page.send('Input.insertText', { text: said })
  await sleep(300)
  await page.evaluate(`(() => { const b = document.querySelector('textarea').parentElement.querySelector('[role="button"]'); b && b.click() })()`)
  // The workday core's orchestrator is its stub (a sleep, not claude), so the runner's gate refuses the message
  // (runner-walk.mjs says why): the pane says so in the core's words, and the words stay in the box for Retry.
  const answered = `(() => {
    const alert = document.querySelector('[role="alert"]')
    const drawn = [...document.querySelectorAll('*')].some(e => e.tagName !== 'TEXTAREA' && !e.children.length && e.textContent === ${JSON.stringify(said)})
    return alert ? { refused: alert.innerText, kept: document.querySelector('textarea').value } : drawn ? { drawn: true, kept: document.querySelector('textarea').value } : null
  })()`
  const sentEnd = Date.now() + 15_000
  let outcome = null
  while (Date.now() < sentEnd && !(outcome = await page.evaluate(answered))) await sleep(250)
  report.sent = outcome
  if (outcome?.drawn) check('the message sent from the pane is drawn in its thread, and the box is empty', outcome.kept === '')
  else check('the runner\'s refusal is said in the pane, and the words stay in the box', !!outcome?.refused && outcome.kept === said, JSON.stringify(outcome))

  const widths = [['744-upright.png', 744, 1133, 340], ['1133-landscape.png', 1133, 744, 400], ['1376-landscape.png', 1376, 1032, 456], ['390-phone.png', 390, 844, null]]
  report.shots = []
  for (const [name, width, height, pane] of widths) {
    await size(width, height)
    const measured = await page.evaluate(PANE)
    await shot(name)
    report.shots.push({ name, width, height, pane: measured })
    if (pane === null) check(`${width} x ${height}: no pane beside the page (a phone: its own screen)`, measured === null, JSON.stringify(measured))
    else check(`${width} x ${height}: the pane is docked at the right edge, ${pane} wide`, measured?.width === pane && measured.left === width - pane, JSON.stringify(measured))
  }
  // On the phone the pane is a screen of its own: opened by the app's own link (react-navigation's, on the web the path).
  await page.evaluate(`(() => { history.pushState(null, '', '/orchestrator'); dispatchEvent(new PopStateEvent('popstate')) })()`)
  await sleep(800)
  const phonePane = await page.evaluate(`(() => { const t = document.querySelector('textarea'); return t && t.offsetParent ? { width: Math.round(t.getBoundingClientRect().width), kept: t.value } : null })()`)
  await shot('390-phone-orchestrator.png')
  report.shots.push({ name: '390-phone-orchestrator.png', width: 390, height: 844, pane: phonePane })
  check('390 x 844: the pane is a screen of its own, the whole width, with the same box', !!phonePane && phonePane.width > 300 && phonePane.kept === said, JSON.stringify(phonePane))
  await page.evaluate(`(() => { history.pushState(null, '', '/needs'); dispatchEvent(new PopStateEvent('popstate')) })()`)
  await sleep(500)
  // Back upright: the pane is still there, and its thread with it (nothing was reloaded).
  await size(744, 1133)
  check('turned upright again, the pane is as it was, its box and what it said kept', (await page.evaluate(PANE))?.width === 340 && JSON.stringify(await page.evaluate(answered)) === JSON.stringify(outcome))
  report.errors = page.errors
  check('no page errors', page.errors.length === 0, page.errors.slice(0, 3).join('; '))
  writeFileSync(join(out, 'pane-shots.json'), JSON.stringify({ ...report, failures }, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} catch (e) {
  failures.push(String(e?.stack ?? e))
  console.error(e)
} finally {
  for (const stop of stopping.reverse()) await stop().catch(() => {})
  rmSync(scratch, { recursive: true, force: true })
}
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1) }
console.log('shot')
