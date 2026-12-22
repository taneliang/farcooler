#!/usr/bin/env node
// The WebView's half of a call to the core (ov-1963), in headless Chrome: the
// hidden DOM component's real page (`expo export`'s www.bundle), driven the
// way react-native-webview drives it. Each call is the script the native side
// injects (`window._domRefProxy.ask(...)`), and each answer is the page's
// `ReactNativeWebView.postMessage`, which reaches Node through a DevTools
// binding. Each answer gets its NATIVE_ACTION_RESULT back, as Expo's native
// side sends it. What this leaves out is Android's own crossing
// (evaluateJavascript, then onMessage into Hermes), which only a device
// measures: scripts/core-walk.sh.
//
//   node scripts/webview-cost.mjs <export dir> [--rounds 50] [--chrome PATH]
//
// <export dir> is `npx expo export --platform android --output-dir <dir>`'s.
// No network: the page is served from localhost, and the wasm is in it.
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'

import { boardRead, needsList } from '../src/fixture.ts'
import { summarize } from '../src/core/bridge.ts'
import { pack } from '../src/dom/lock.ts'

const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const dir = process.argv[2]
if (!dir) { console.error('usage: webview-cost.mjs <export dir> [--rounds N] [--chrome PATH]'); process.exit(2) }
const rounds = Number(flag('--rounds', '50'))
const chrome = flag('--chrome', process.env.CHROME ?? 'google-chrome')
const www = join(dir, 'www.bundle')
// The core's page is the one whose script holds the wasm's glue.
const page = readdirSync(www).filter(f => f.endsWith('.html')).find(html => {
  const scripts = [...readFileSync(join(www, html), 'utf8').matchAll(/src="[^"]*?([0-9a-f]{32}\.js)"/g)].map(m => m[1])
  return scripts.some(js => readFileSync(join(www, js), 'utf8').includes('glacierBoardWords'))
})
if (!page) throw new Error(`no DOM page in ${www} loads fc-web`)

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = createServer((req, res) => {
  const path = join(www, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '').replace(/^www\.bundle\//, ''))
  if (!path.startsWith(www)) return res.writeHead(403).end()
  let body
  try { body = readFileSync(path) } catch { return res.writeHead(404).end() }
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body)
}).listen(0, '127.0.0.1')
await new Promise(r => server.once('listening', r))
const url = `http://127.0.0.1:${server.address().port}/${page}`

const profile = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'webview-cost-'))
const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
const wsUrl = await new Promise((resolve, reject) => {
  let err = ''
  browser.stderr.on('data', d => { err += d; const m = /DevTools listening on (ws:\S+)/.exec(err); if (m) resolve(m[1]) })
  browser.once('exit', code => reject(new Error(`chrome exited ${code}: ${err}`)))
})
const step = what => { if (process.env.DEBUG) console.error('step', what) }
const done = () => { browser.kill(); server.close(); rmSync(profile, { recursive: true, force: true }) }

try {
  const { port } = new URL(wsUrl)
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  step(`target ${target.webSocketDebuggerUrl}`)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise(r => ws.addEventListener('open', r, { once: true }))
  let seq = 0
  const pending = new Map()
  const listeners = []
  ws.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    else listeners.forEach(l => l(msg))
  })
  const send = (method, params = {}) => new Promise(resolve => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
  // What react-native-webview and Expo set up before the page's scripts: the
  // page reads the host's OS and its first props from the injected object. The
  // props are packed, or the locked page draws nothing (src/dom/locked-page.tsx).
  const injected = { EXPO_DOM_HOST_OS: 'android', initialProps: { names: ['answer', 'ready', 'failed'], props: { packed: pack({}) } } }
  await send('Runtime.addBinding', { name: '__native' })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.ReactNativeWebView = { postMessage: m => window.__native(m), injectedObjectJson: () => ${JSON.stringify(JSON.stringify(injected))} }
  ` })
  await send('Runtime.enable')
  await send('Page.enable')

  // The page's errors, so a core that fails to load says why.
  listeners.push(msg => {
    if (msg.method === 'Runtime.exceptionThrown') console.error('page:', msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') console.error('page:', msg.params.args.map(a => a.value ?? a.description).join(' '))
    if (process.env.DEBUG && msg.method === 'Runtime.bindingCalled') console.error('heard', msg.params.payload.slice(0, 160))
  })
  // Each message from the page, as Node hears it, with the time it arrived.
  const heard = []
  const waiters = []
  listeners.push(msg => {
    if (msg.method !== 'Runtime.bindingCalled') return
    const at = performance.now()
    const message = JSON.parse(msg.params.payload)
    heard.push({ at, message })
    waiters.splice(0).forEach(w => w())
  })
  const next = async match => {
    for (;;) {
      const found = heard.findIndex(h => match(h.message))
      if (found >= 0) return heard.splice(found, 1)[0]
      await new Promise(r => waiters.push(r))
    }
  }
  const inject = source => send('Runtime.evaluate', { expression: source })
  const actionResult = data => inject(`window.dispatchEvent(new CustomEvent("$$dom_event",${JSON.stringify({ detail: { type: '$$native_action_result', data } })}))`)

  const start = performance.now()
  step(`navigate ${url}`)
  await send('Page.navigate', { url })
  step('navigated')
  const ready = await next(m => m.type === '$$native_action' && m.data.actionId === 'ready')
  const failed = heard.find(h => h.message.data?.actionId === 'failed')
  if (failed) throw new Error(`the core failed: ${JSON.stringify(failed.message.data.args)}`)
  const loadMs = ready.message.data.args[0]
  void actionResult({ uid: ready.message.data.uid, actionId: 'ready', result: null })

  const now = Date.now()
  const calls = { glacierWords: '', glacierNeeds: JSON.stringify(needsList(now)), glacierBoard: JSON.stringify(boardRead(now)), glacierBoardWords: '' }
  const costs = []
  let id = 0
  for (const [call, arg] of Object.entries(calls)) {
    for (let i = 0; i < rounds; i++) {
      const me = ++id
      const sent = performance.now()
      // react-native-webview's injectJavaScript, as Expo's ref proxy writes it.
      void inject(`window._domRefProxy.ask(${[me, call, arg].map(a => JSON.stringify(a)).join(',')})`)
      const { at, message } = await next(m => m.type === '$$native_action' && m.data.actionId === 'answer' && m.data.args[0].id === me)
      const answer = message.data.args[0]
      if (answer.error) throw new Error(`${call}: ${answer.error}`)
      const roundMs = at - sent
      costs.push({ call, roundMs, computeMs: Math.min(answer.computeMs, roundMs), bridgeMs: roundMs - Math.min(answer.computeMs, roundMs), inBytes: arg.length, outBytes: answer.out.length })
      await actionResult({ uid: message.data.uid, actionId: 'answer', result: null })
    }
  }
  console.log(JSON.stringify({ where: 'headless Chrome, CDP in place of Android\'s bridge', chrome: (await send('Browser.getVersion')).result?.product, pageMs: Math.round(ready.at - start), loadMs, rounds, summary: summarize(costs) }, null, 2))
  ws.close()
} finally {
  done()
}
