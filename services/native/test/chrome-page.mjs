// One of the app's exported DOM pages in headless Chrome, as a file:// page,
// the way the app shows it (ov-2046): what the page posts to the native side
// reaches `heard`, and `props` are what it is handed first.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const CHROME = process.env.CHROME ?? 'google-chrome'

/// Opens `file` and answers what `until(messages)` first returns that isn't
/// undefined. `answer(action, args)` is a native action's result.
export async function openPage(file, { names, props, answer = () => null, until, seconds = 60 }) {
  const profile = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'chrome-page-'))
  // Files may read files, as Expo's own web view allows, and call this computer,
  // which newer Chromes ask about first: what stops a load here is the page's policy alone.
  const browser = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--allow-file-access-from-files', '--disable-features=LocalNetworkAccessChecks', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let err = ''
      browser.stderr.on('data', d => { err += d; const m = /DevTools listening on (ws:\S+)/.exec(err); if (m) resolve(m[1]) })
      browser.once('error', reject)
      browser.once('exit', code => reject(new Error(`chrome exited ${code}: ${err}`)))
    })
    const target = await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json/new?about:blank`, { method: 'PUT' })).json()
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise(r => ws.addEventListener('open', r, { once: true }))
    let seq = 0
    const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++seq, method, params }))
    const dispatch = detail => send('Runtime.evaluate', { expression: `window.dispatchEvent(new CustomEvent("$$dom_event",${JSON.stringify({ detail })}))` })
    const heard = []
    const errors = []
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the page said ${JSON.stringify(heard)} and failed with ${errors.join('; ') || 'nothing'}`)), seconds * 1000)
      ws.addEventListener('message', ({ data }) => {
        const { method, params } = JSON.parse(data)
        if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
        if (method !== 'Runtime.bindingCalled') return
        const { type, data: said } = JSON.parse(params.payload)
        heard.push({ type, ...said })
        if (type === '$$dom_ready') dispatch({ type: '$$props', data: { names, props } })
        if (type === '$$native_action') dispatch({ type: '$$native_action_result', data: { uid: said.uid, actionId: said.actionId, result: answer(said.actionId, said.args) } })
        const out = until(heard, errors)
        if (out !== undefined) { clearTimeout(timer); resolve(out) }
      })
      send('Runtime.enable')
      send('Page.enable')
      send('Runtime.addBinding', { name: '__native' })
      // No injected object: Android's web view may not have it in time (src/dom/page-policy.ts).
      send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.ReactNativeWebView = { postMessage: m => window.__native(m) }' })
      send('Page.navigate', { url: pathToFileURL(file).href })
    })
  } finally {
    const gone = new Promise(r => browser.once('exit', r))
    if (browser.exitCode === null && browser.kill()) await gone
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
