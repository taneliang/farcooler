// One of the app's exported DOM pages in headless Chrome, as a file:// page,
// the way the app shows it (ov-2046): what the page posts to the native side
// reaches `heard`, and `props` are what it is handed first.
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const CHROME = process.env.CHROME ?? 'google-chrome'

/// Whether Chrome's own sandbox can't start here: in the engine's view of a step, root isn't in the
/// user namespace, so Chrome's setuid helper is nobody's, and a namespace inside it may be refused.
/// The view confines Chrome there, and the pages are this repo's own. Anywhere else Chrome keeps its sandbox.
export function confinedAlready(uidMap = readUidMap(), nests = () => spawnSync('unshare', ['-Ur', 'true']).status === 0) {
  const ranges = uidMap.trim().split('\n').filter(Boolean)
  return ranges.length > 0 && !ranges.some(r => Number(r.trim().split(/\s+/)[0]) === 0) && !nests()
}
function readUidMap() {
  try { return readFileSync('/proc/self/uid_map', 'utf8') } catch { return '' } // Not Linux.
}

/// Opens `file` and answers what `until(messages)` first returns that isn't
/// undefined. `answer(action, args)` is a native action's result;
/// undefined leaves the page waiting for one. `slow` is how many times slower the page runs, as on a slow phone.
export async function openPage(file, { names, props, answer = () => null, until, seconds = 60, slow = 1 }) {
  const profile = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'chrome-page-'))
  // Files may read files, as Expo's own web view allows, and call this computer,
  // which newer Chromes ask about first: what stops a load here is the page's policy alone.
  const browser = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--allow-file-access-from-files', '--disable-features=LocalNetworkAccessChecks', ...confinedAlready() ? ['--no-sandbox'] : [], 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  let wsUrl
  try {
    wsUrl = await new Promise((resolve, reject) => {
      let err = ''
      browser.stderr.on('data', d => { err += d; const m = /DevTools listening on (ws:\S+)/.exec(err); if (m) resolve(m[1]) })
      browser.once('error', reject)
      browser.once('exit', code => reject(new Error(`chrome exited ${code}: ${err}`)))
    })
    const target = await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json/new?about:blank`, { method: 'PUT' })).json()
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise(r => ws.addEventListener('open', r, { once: true }))
    let seq = 0
    const waiting = new Map()
    /// Resolves once Chrome has done it.
    const send = (method, params = {}) => new Promise((done, fail) => {
      waiting.set(++seq, ({ error }) => (error ? fail(new Error(`${method}: ${error.message}`)) : done()))
      ws.send(JSON.stringify({ id: seq, method, params }))
    })
    const dispatch = detail => void send('Runtime.evaluate', { expression: `window.dispatchEvent(new CustomEvent("$$dom_event",${JSON.stringify({ detail })}))` }).catch(e => errors.push(e.message))
    const heard = []
    const errors = []
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the page said ${JSON.stringify(heard)} and failed with ${errors.join('; ') || 'nothing'}`)), seconds * 1000)
      ws.addEventListener('message', ({ data }) => {
        const message = JSON.parse(data)
        if (message.id) { waiting.get(message.id)?.(message); waiting.delete(message.id); return }
        const { method, params } = message
        if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
        if (method !== 'Runtime.bindingCalled') return
        const { type, data: said } = JSON.parse(params.payload)
        heard.push({ type, ...said })
        if (type === '$$dom_ready') dispatch({ type: '$$props', data: { names, props } })
        if (type === '$$native_action') {
          const result = answer(said.actionId, said.args)
          if (result !== undefined) dispatch({ type: '$$native_action_result', data: { uid: said.uid, actionId: said.actionId, result } })
        }
        const out = until(heard, errors)
        if (out !== undefined) { clearTimeout(timer); resolve(out) }
      })
      // All in place before the page is: a navigation doesn't wait for them, and a page
      // that starts without the bridge never says a word.
      Promise.all([
        send('Runtime.enable'),
        send('Page.enable'),
        ...slow > 1 ? [send('Emulation.setCPUThrottlingRate', { rate: slow })] : [],
        send('Runtime.addBinding', { name: '__native' }),
        // No injected object: Android's web view may not have it in time (src/dom/page-policy.ts).
        send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.ReactNativeWebView = { postMessage: m => window.__native(m) }' }),
      ]).then(() => send('Page.navigate', { url: pathToFileURL(file).href })).catch(reject)
    })
  } finally {
    await close(browser, wsUrl)
    // A child of Chrome's can outlive it by a moment and still write here. A
    // folder left in the scratch says nothing about the page, so it fails no test.
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(e => console.warn(`left ${profile}: ${e.code}`))
  }
}

/// Asks Chrome to close, which ends its children first, and kills it if it hasn't in 5 seconds.
async function close(browser, wsUrl) {
  if (!browser.pid || browser.exitCode !== null || browser.signalCode !== null) return
  const gone = new Promise(r => browser.once('exit', r))
  const timer = setTimeout(() => browser.kill('SIGKILL'), 5000)
  if (wsUrl) {
    const ws = new WebSocket(wsUrl)
    ws.addEventListener('open', () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })), { once: true })
    ws.addEventListener('error', () => browser.kill(), { once: true })
  } else browser.kill()
  await gone
  clearTimeout(timer)
}
