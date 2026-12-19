#!/usr/bin/env node
// The native screens on a real runner (ov-1964), with no device: the hidden
// DOM component's real page (`expo export`'s www.bundle) in headless Chrome,
// driven as react-native-webview drives it (scripts/webview-cost.mjs says how),
// and the app's own native half in Node: the bridge (src/core/bridge.ts), the
// channels (src/runner/wire.ts, over Node's WebSocket where the app has React
// Native's), the source and its PushTransport (src/runner/source.ts), and
// Glacier's store and sync, as App.tsx makes them. The runner is the
// disposable workday core (crates/daemon/examples/web_workday_runner.rs)
// behind `farcooler web`, as services/web's idle-part.mjs runs it.
//
//   node --import ./test/ts-resolve.mjs --experimental-transform-types \
//     scripts/runner-walk.mjs <export dir> --cli farcooler --workday-runner web_workday_runner [--out FILE] [--chrome PATH]
//
// `farcoolerd` sits beside `farcooler`. What it checks:
//
//   1. the launch token is traded, a session opens in the page, Needs you goes
//      live with the runner's own items, as the Needs you screen would draw them
//   2. a question asked at the runner (`farcooler task ask`) arrives while the
//      screen is open, told by `needs_you_changed`, with only Needs you read again
//   3. answering it from the native side takes it off, and the runner's own
//      Needs you lets it go, with the answer on the ticket
//   4. the Board's first tab for the runner's workspace goes live too
//   5. the orchestrator pane (ov-1981): the Agents list names the workspace's
//      orchestrator (started with `farcooler workspace start-orchestrator`),
//      its thread goes live with what the runner holds, and a message the
//      pane sends reaches the runner's compose gate. The core's orchestrator
//      is a stub (a sleep, not claude), so the gate refuses it as
//      `not_an_agent`: the walk checks the word comes back across the bridge
//      and the pane has the core's sentence for it
//
// What this leaves out is Android's own crossing (evaluateJavascript, then
// onMessage into Hermes) and React Native's WebSocket: only a device has them.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

import { makeBridge, summarize } from '../src/core/bridge.ts'
import { makeWires } from '../src/runner/wire.ts'
import { runnerSource, workspaceOf } from '../src/runner/source.ts'
import { nativeGlacier } from '../src/glacier.ts'
import { answersOf, needLines } from '@farcooler/glacier-core/select/needs'
import { orchestratorTerminal, threadView } from '@farcooler/glacier-core/select/thread'
import { NO_DRAFT } from '@farcooler/glacier-core/store/store'
import { paneSays } from '../src/pane.ts'

const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const dir = process.argv[2]
const cli = flag('--cli') && resolve(flag('--cli'))
const workdayRunner = flag('--workday-runner') && resolve(flag('--workday-runner'))
if (!dir || !cli || !workdayRunner) { console.error('usage: runner-walk.mjs <export dir> --cli farcooler --workday-runner BINARY [--out FILE] [--chrome PATH]'); process.exit(2) }
if (!existsSync(join(dirname(cli), 'farcoolerd'))) throw new Error(`no farcoolerd beside ${cli}`)
const chrome = flag('--chrome', process.env.CHROME ?? 'google-chrome')
const out = flag('--out')

const www = join(dir, 'www.bundle')
const page = readdirSync(www).filter(f => f.endsWith('.html')).find(html => {
  const scripts = [...readFileSync(join(www, html), 'utf8').matchAll(/src="[^"]*?([0-9a-f]{32}\.js)"/g)].map(m => m[1])
  return scripts.some(js => readFileSync(join(www, js), 'utf8').includes('glacierBoardWords'))
})
if (!page) throw new Error(`no DOM page in ${www} loads fc-web`)

// A short base: the daemon's socket path must fit in sun_path.
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH && process.env.FARCOOLER_SCRATCH.length < 60 ? process.env.FARCOOLER_SCRATCH : tmpdir(), 'fc-rw-'))
const stopping = []
const failures = []
const check = (what, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`)
  if (!ok) failures.push(what)
}
const sleep = ms => new Promise(done => setTimeout(done, ms))
async function until(what, test, ms = 30_000) {
  const end = Date.now() + ms
  for (;;) {
    const got = test()
    if (got) return got
    if (Date.now() > end) throw new Error(`${what}: not in ${ms} ms`)
    await sleep(50)
  }
}

async function firstLine(child, what) {
  const lines = createInterface({ input: child.stdout })
  const [line] = await Promise.race([
    once(lines, 'line'),
    once(child, 'exit').then(([code]) => { throw new Error(`${what} exited with ${code}`) }),
  ])
  lines.close()
  child.stdout.resume()
  return line
}
const stopper = (child, signal) => async () => {
  if (child.exitCode !== null || child.signalCode) return
  child.kill(signal)
  await once(child, 'exit')
}

/// The least `farcooler web --assets` serves: no page is loaded from it here.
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

/// The exported page, from localhost, in headless Chrome with a DevTools binding as react-native-webview's bridge.
async function webview(names) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
  const server = createServer((req, res) => {
    const path = join(www, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '').replace(/^www\.bundle\//, ''))
    if (!path.startsWith(www)) return res.writeHead(403).end()
    let body
    try { body = readFileSync(path) } catch { return res.writeHead(404).end() }
    res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  stopping.push(async () => server.close())
  const profile = mkdtempSync(join(scratch, 'chrome-'))
  const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  stopping.push(stopper(browser, 'SIGTERM'))
  const wsUrl = await new Promise((done, fail) => {
    let err = ''
    browser.stderr.on('data', d => { err += d; const m = /DevTools listening on (ws:\S+)/.exec(err); if (m) done(m[1]) })
    browser.once('exit', code => fail(new Error(`chrome exited ${code}: ${err}`)))
  })
  const target = await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json/new?about:blank`, { method: 'PUT' })).json()
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await once(ws, 'open')
  stopping.push(async () => ws.close())
  let seq = 0
  const pending = new Map()
  const listeners = []
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    else listeners.forEach(l => l(msg))
  })
  const send = (method, params = {}) => new Promise(done => { const id = ++seq; pending.set(id, done); ws.send(JSON.stringify({ id, method, params })) })
  const injected = { EXPO_DOM_HOST_OS: 'android', initialProps: { names, props: {} } }
  await send('Runtime.addBinding', { name: '__native' })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.ReactNativeWebView = { postMessage: m => window.__native(m), injectedObjectJson: () => ${JSON.stringify(JSON.stringify(injected))} }
  ` })
  await send('Runtime.enable')
  await send('Page.enable')
  const errors = []
  listeners.push(msg => {
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map(a => a.value ?? a.description).join(' '))
  })
  /// react-native-webview's injectJavaScript, in order.
  const inject = source => send('Runtime.evaluate', { expression: source })
  const result = (uid, actionId, value) => inject(`window.dispatchEvent(new CustomEvent("$$dom_event",${JSON.stringify({ detail: { type: '$$native_action_result', data: { uid, actionId, result: value ?? null } } })}))`)
  /// Each native action the page calls: `act(name, args)` answers it.
  const on = act => listeners.push(msg => {
    if (msg.method !== 'Runtime.bindingCalled') return
    const message = JSON.parse(msg.params.payload)
    if (message.type !== '$$native_action') return
    const { actionId, uid, args } = message.data
    void Promise.resolve(act(actionId, args)).then(value => result(uid, actionId, value))
  })
  return { url: `http://127.0.0.1:${server.address().port}/${page}`, send, inject, on, errors }
}

const report = { where: 'headless Chrome for the WebView, Node for Hermes, a real workday core behind farcooler web' }
try {
  // The runner.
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
  if (!workspace) throw new Error(`no workspace: ${JSON.stringify(listed).slice(0, 300)}`)
  // The pane's orchestrator: the runner's stub agent, as services/web's idle walk starts it.
  farcooler('workspace', 'start-orchestrator', workspace.id)
  const bridgeProcess = spawn(cli, ['web', '--no-open', '--assets', assets()], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  stopping.push(stopper(bridgeProcess, 'SIGTERM'))
  const address = await firstLine(bridgeProcess, 'farcooler web')

  // The WebView, and the app's native half.
  const view = await webview(['answer', 'ready', 'failed', 'wireOpen', 'wireSend', 'wireClose', 'event'])
  // Each topic read, by its key, as the transport asks for it.
  const read = []
  const bridge = makeBridge((id, call, arg) => {
    if (call === 'linkRead') { const { topic } = JSON.parse(arg); read.push(topic.workspace ? `${topic.kind}:…` : topic.kind) }
    void view.inject(`window._domRefProxy.ask(${[id, call, arg].map(a => JSON.stringify(a)).join(',')})`)
  })
  const events = []
  const host = { at: null, events: new Set() }
  host.wires = makeWires(() => host.at, (url, protocols, origin) => new WebSocket(url, { protocols, headers: { origin } }),
    (id, data) => void view.inject(`window._domRefProxy.wire(${id},${JSON.stringify(data)})`))
  view.on((action, args) => {
    if (action === 'answer') return bridge.answer(args[0])
    if (action === 'ready') return bridge.ready(args[0])
    if (action === 'failed') return bridge.fail(args[0])
    if (action === 'wireOpen') return host.wires.open(args[0])
    if (action === 'wireSend') return host.wires.send(args[0], args[1])
    if (action === 'wireClose') return host.wires.close(args[0])
    if (action === 'event') {
      events.push(JSON.parse(args[1]).kind)
      for (const listener of host.events) listener(args[0], args[1])
    }
  })
  const started = performance.now()
  await view.send('Page.navigate', { url: view.url })
  const notes = []
  const source = runnerSource(address, {
    core: bridge, host, fetch: (url, init) => fetch(url, init),
    after: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
    log: (what, detail) => notes.push({ what, ...detail }),
  })
  const glacier = nativeGlacier(source.transport)
  stopping.push(async () => { source.dispose(); glacier.dispose() })
  // What the Needs you screen opens: the `needs` topic (useTopic), and NativeBoard's first tab of the runner's workspace.
  glacier.sync.want({ kind: 'needs' })
  const state = () => glacier.store.read()
  const titles = () => [...state().server.need.byId.values()].map(need => need.title)

  // 1. Connected, and Needs you live with the runner's own items.
  await until('the session', () => source.status.state === 'live' || source.status.state === 'refused' || (source.status.state === 'lost' && source.status), 60_000)
  check('the launch token was traded and a session opened in the page', source.status.state === 'live', JSON.stringify(source.status))
  if (source.status.state !== 'live') throw new Error(`no session: ${JSON.stringify({ status: source.status, notes, errors: view.errors })}`)
  report.connectMs = Math.round(performance.now() - started)
  report.coreLoadMs = bridge.loadMs
  const ws = workspaceOf(source.status)
  check('the runner named its workspace', ws === workspace.id, ws)
  glacier.sync.want({ kind: 'board', workspace: ws })
  await until('Needs you live', () => state().topics.needs?.status === 'live')
  const first = titles()
  check('Needs you is live with the runner\'s items', first.length > 0, JSON.stringify(first))
  report.needsAtOpen = first
  await until('the Board live', () => state().topics[`board:${ws}`]?.status === 'live')
  const tickets = () => [...state().server.ticket.byId.values()].map(t => t.title)
  check('the Board\'s first tab is live with the runner\'s tickets', tickets().length > 0, `${tickets().length} tickets`)

  // 2. A question asked at the runner arrives while the screen is open.
  await sleep(2000)
  events.length = 0
  read.length = 0
  const asked = 'Ship the native runner link?'
  const created = JSON.parse(farcooler('--json', 'task', 'create', '--title', asked, '--workspace', workspace.id))
  const key = created.key ?? created.task?.key ?? created.id
  const askedAt = performance.now()
  farcooler('task', 'ask', key, '--body', `${asked}\n\nThe app reads this through its own transport.`, '--option', 'Ship it', '--option', 'Not yet')
  const arrived = await until('the question', () => [...state().server.need.byId.values()].find(need => need.ticket === key || need.title.includes('Ship the native')), 20_000).catch(() => null)
  report.arrivedMs = arrived ? Math.round(performance.now() - askedAt) : null
  check('a question asked at the runner reached native Needs you', !!arrived, arrived ? `${report.arrivedMs} ms after \`task ask\`, as "${arrived.title}"` : JSON.stringify(titles()))
  check('it was told by needs_you_changed', events.includes('needs_you_changed'), JSON.stringify([...new Set(events)]))
  check('the Needs you screen would draw it: it is one of the lines', !!arrived && needLines(state()).some(line => line.replace(/^\^/, '') === arrived.id))
  report.readsForTheQuestion = [...read]
  check('only the topics its events name were read again', read.every(topic => topic === 'needs' || topic === 'board:…'), JSON.stringify(read))

  // 3. Answered from the native side: it leaves, and the runner agrees.
  if (arrived) {
    const offered = answersOf(arrived, () => false).filter(answer => answer.press.how !== 'open' && answer.press.how !== 'changes')
    report.offered = offered.map(answer => answer.title)
    const choice = offered.find(answer => answer.title === 'Ship it') ?? offered[0]
    const answeredAt = performance.now()
    const ok = await glacier.actions.answer(arrived.id, choice.press)
    check('the answer was taken', ok === true, choice?.title)
    await until('the item gone', () => !state().server.need.byId.has(arrived.id), 10_000).catch(() => {})
    check('the item left native Needs you', !state().server.need.byId.has(arrived.id))
    // Long enough for the runner's own event and the read after it.
    await sleep(3000)
    report.answerMs = Math.round(performance.now() - answeredAt)
    check('it stayed gone after the runner\'s own re-read', !state().server.need.byId.has(arrived.id), JSON.stringify(titles()))
    // An answer is the person's note on the ticket (its agent moves the ticket on): the runner's own list has let it go.
    const listed = farcooler('--json', 'needs-you')
    check('the runner\'s own Needs you no longer lists it', !listed.includes(asked), listed.slice(0, 200))
    const shown = farcooler('--json', 'task', 'show', key)
    check('the answer is on the ticket, as the person\'s', shown.includes('Ship it'))
  }

  // 5. The orchestrator pane: what NativeOrchestrator opens, reads and sends.
  glacier.sync.want({ kind: 'agents', workspace: ws })
  await until('the Agents list live', () => state().topics[`agents:${ws}`]?.status === 'live', 20_000)
  const terminal = await until('the orchestrator', () => orchestratorTerminal(state(), ws), 20_000).catch(() => null)
  check('the Agents list names the workspace\'s orchestrator', !!terminal, terminal ?? JSON.stringify([...state().server.agent.byId.values()].map(a => a.label)))
  if (terminal) {
    const opened = performance.now()
    glacier.sync.want({ kind: 'thread', terminal })
    const live = await until('the thread live', () => state().topics[`thread:${terminal}`]?.status === 'live', 20_000).catch(() => false)
    report.threadOpenMs = Math.round(performance.now() - opened)
    check('its thread is live', !!live, `${report.threadOpenMs} ms`)
    const view = threadView(terminal, ws)
    report.threadAtOpen = view(state()).lines.length
    const seat = state().server.seat.byId.get(ws)
    report.paneAtOpen = paneSays(view(state()), NO_DRAFT, seat, terminal, false, { refused: {}, notSent: '' })
    check('the pane can send: the orchestrator runs', report.paneAtOpen.live, JSON.stringify(seat ?? null))
    report.threadLines = view(state()).lines.map(line => {
      const row = state().server.row.byId.get(line)
      return row ? { kind: row.kind, text: row.text.slice(0, 120) } : { line }
    })
    check('the thread draws what the runner holds for it', report.threadAtOpen === report.threadLines.length, JSON.stringify(report.threadLines))
    // A message from the pane, as NativeOrchestrator sends it. The workday core's orchestrator is its stub agent
    // (a shell's sleep, not claude), so the runner's compose gate, which types only into a pane whose foreground
    // process is the agent, refuses it: the refusal must come back with its word, for the pane to say in the core's.
    const said = 'What landed overnight?'
    read.length = 0
    events.length = 0
    const sentAt = performance.now()
    const why = await glacier.actions.say(terminal, said, [])
    report.sayMs = Math.round(performance.now() - sentAt)
    report.sayAnswer = why
    const words = JSON.parse(await bridge.words()).thread
    const draft = { ...NO_DRAFT, text: said, notSent: why !== null, why: why ?? undefined }
    report.paneSaid = paneSays(view(state()), draft, state().server.seat.byId.get(ws), terminal, false, words).notSent
    if (why === null) {
      const row = await until('the turn', () => [...state().server.row.byId.values()].find(r => r.thread === terminal && r.text.includes(said)), 15_000).catch(() => null)
      check('a message from the pane was taken, and came back as the thread\'s own row', !!row && view(state()).lines.includes(row.id), `${report.sayMs} ms`)
    } else {
      check('a message from the pane reached the runner\'s gate, which answered with its word', why === 'not_an_agent', `${why}, ${report.sayMs} ms after the send`)
      check('the pane says it in the core\'s own sentence, not the plain one', !!report.paneSaid && report.paneSaid !== words.notSent, report.paneSaid ?? '')
    }
    report.readsForTheMessage = [...read]
    report.eventsForTheMessage = [...new Set(events)]
  }

  check('no page errors', view.errors.length === 0, view.errors.slice(0, 3).join('; '))
  report.events = [...new Set(events)]
  report.wireBytes = host.wires.bytes
  report.calls = summarize(bridge.costs).map(({ call, n, roundMs, inBytes, outBytes }) => ({ call, n, roundMs, inBytes, outBytes }))
  report.notes = notes
  console.log(JSON.stringify(report, null, 2))
  if (out) writeFileSync(out, JSON.stringify({ ...report, failures }, null, 2) + '\n')
} catch (e) {
  failures.push(String(e?.stack ?? e))
  console.error(e)
} finally {
  for (const stop of stopping.reverse()) await stop().catch(() => {})
  rmSync(scratch, { recursive: true, force: true })
}
if (failures.length) {
  console.error(`${failures.length} failed`)
  process.exit(1)
}
console.log('walked')
