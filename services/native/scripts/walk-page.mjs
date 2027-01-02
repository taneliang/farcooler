// The hidden DOM component's real page, driven as react-native-webview drives
// it (scripts/webview-cost.mjs says how), for the walks on a real runner:
// runner-walk.mjs (ov-1964) and remote-walk.mjs (ov-2022).
import { confinedAlready } from '../test/chrome-page.mjs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'

import { pack } from '../src/dom/lock.ts'
import { stopper } from './workday.mjs'

/// The core's exported page (`expo export`'s `dir`), from localhost, in headless Chrome with a DevTools binding as
/// react-native-webview's bridge. `names` are its native actions; what stops it is pushed onto `stopping`.
export async function corePage(dir, { names, chrome, scratch, stopping }) {
  const www = join(dir, 'www.bundle')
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
  await once(server, 'listening')
  stopping.push(async () => server.close())
  const profile = mkdtempSync(join(scratch, 'chrome-'))
  const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', ...confinedAlready() ? ['--no-sandbox'] : [], 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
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
  const injected = { EXPO_DOM_HOST_OS: 'android', initialProps: { names, props: { packed: pack({}) } } } // packed, as src/dom/locked-page.tsx sends them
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
