// The lock on DOM pages (src/dom/lock.ts, ov-2046): the rules, that no DOM
// component is drawn without them, and the exported pages in Chrome, where the
// policy is all that stops a load (the web view's own locks need a device:
// scripts/lock-walk.sh).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { expoExport, updateArgs } from '../scripts/one-export.mjs'
import { CSP, ownMessage, pack, samePage, unpack, watchPage, webViewOptions } from '../src/dom/lock.ts'
import { CONTROL, controlPage } from '../src/test-setup/control-page.ts'
import { CHROME, openPage } from './chrome-page.mjs'

const app = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-dom-lock-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const EMBEDDED = 'file:///android_asset/www.bundle/aa.html'
const UPDATED = 'file:///data/user/0/dev.farcooler.spike/files/.expo-internal/aa.html'
const IOS = 'www.bundle/aa.html'
const IOS_FULL = 'file:///private/var/containers/Bundle/Application/1-2/FarCooler.app/www.bundle/aa.html'

test('only the component\'s own page is its own', () => {
  for (const own of [EMBEDDED, UPDATED]) {
    assert.ok(samePage(own, own))
    assert.ok(samePage(own, `${own}#part`))
    for (const other of ['https://example.com/', 'about:blank', 'about:srcdoc', 'javascript:1', 'data:text/html,x', 'intent://x', own.replace('aa', 'bb'), `${own}?q`, `https://example.com/#${own}`, `https://example.com/${own}`, '']) {
      assert.equal(samePage(own, other), false, `${own} is not ${other}`)
    }
  }
  assert.ok(samePage(IOS, IOS_FULL))
  // The Mac's app (ov-2260): with this refused, every answer of the core's is dropped and nothing draws.
  const mac = `file:///Applications/Far%20Cooler.app/Contents/Resources/${IOS}`
  assert.ok(samePage(IOS, mac))
  for (const other of [mac.replace('aa', 'bb'), mac.replace('Resources', 'PlugIns'), mac.replace('Resources/', 'Resources/other/'), mac.replace('.app', '')]) assert.equal(samePage(IOS, other), false, other)
  for (const other of [IOS_FULL.replace('aa', 'bb'), IOS, 'https://example.com/x.app/www.bundle/aa.html', 'file:///tmp/www.bundle/aa.html']) assert.equal(samePage(IOS, other), false, other)
  // An iOS update's page, whose folder has a space in it.
  assert.ok(samePage('file:///var/mobile/Library/Application%20Support/.expo-internal/aa.html', 'file:///private/var/mobile/Library/Application Support/.expo-internal/aa.html'))
})

// What react-native-webview hands us as a message's `url`. With Android's
// WEB_MESSAGE_LISTENER it is `sourceOrigin.toString()`, and AndroidX's
// WebViewCompat.WebMessageListener says: "when the frame is file: or content:
// origin, the value of sourceOrigin is a string "null"". Chromium does it for
// every local scheme, even with setAllowFileAccessFromFileURLs on
// (GetOriginString, components/js_injection/browser/js_to_browser_messaging.cc).
const FILE_ORIGIN = 'null'

test('a message counts only from the component\'s own page', () => {
  for (const own of [EMBEDDED, UPDATED]) {
    const other = own.replace('aa', 'bb')
    assert.ok(ownMessage(own, own, own, true), 'a WebView before 86 names the page')
    assert.ok(ownMessage(own, own, FILE_ORIGIN, true), 'a newer one says null for any file')
    for (const showing of [other, 'https://example.com/', 'about:blank', 'data:text/html,x', 'content://x/aa.html', '']) {
      assert.equal(ownMessage(own, showing, FILE_ORIGIN, true), false, `null while ${showing} is showing`)
    }
    for (const from of ['https://example.com', 'https://example.com/', 'file://', '', other]) assert.equal(ownMessage(own, own, from, true), false, from)
    assert.equal(ownMessage(own, own, FILE_ORIGIN, false), false, 'iOS names the page')
  }
  assert.ok(ownMessage(IOS, IOS, IOS_FULL, false))
  for (const from of [FILE_ORIGIN, 'file://']) assert.equal(ownMessage(IOS, IOS, from, false), false, from)
  // In development the page is Metro's.
  const metro = 'http://10.0.2.2:8081/_expo/@dom/aa.html?file=x'
  assert.ok(ownMessage(metro, metro, 'http://10.0.2.2:8081', true))
  for (const from of [FILE_ORIGIN, 'http://10.0.2.2:80', 'https://example.com']) assert.equal(ownMessage(metro, metro, from, true), false, from)
})

test('a web view is heard until it loses its page, and never after', () => {
  for (const own of [EMBEDDED, UPDATED]) {
    const page = watchPage(own, true)
    assert.ok(page.hears(FILE_ORIGIN), 'its first message may come before it reports the page')
    assert.ok(page.started(own))
    assert.ok(page.hears(FILE_ORIGIN))
    assert.equal(page.started(own.replace('aa', 'bb')), false, 'it left')
    assert.equal(page.hears(FILE_ORIGIN), false)
    page.started(own)
    assert.equal(page.hears(FILE_ORIGIN), false, 'back again is too late: it is being replaced')
    assert.ok(watchPage(own, true).hears(FILE_ORIGIN), 'the one that replaces it is heard')
  }
})

test('files are off where the page loads without them, and the page\'s own folder on iOS', () => {
  assert.equal(webViewOptions(EMBEDDED).allowFileAccess, false)
  assert.equal(webViewOptions(IOS).allowFileAccess, false)
  assert.equal(webViewOptions(UPDATED).allowFileAccess, true, 'an update\'s page is a file')
  assert.equal(webViewOptions(IOS).allowingReadAccessToURL, 'www.bundle')
  assert.equal(webViewOptions(UPDATED).allowingReadAccessToURL, dirname(UPDATED))
  for (const own of [EMBEDDED, UPDATED, IOS]) {
    assert.equal(webViewOptions(own).allowFileAccessFromFileURLs, false)
    assert.equal(webViewOptions(own).allowUniversalAccessFromFileURLs, false)
  }
})

test('a page\'s data arrives as it was, and never as code', () => {
  const data = { title: 'A "quoted" `title` \\ ${globalThis.ran = 1} ~0041 é 漢 \u2028 🧊 \ud800', n: 1, none: null, list: [{ a: true }] }
  const text = pack(data)
  assert.match(text, /^[A-Za-z0-9 _.,:~-]*$/)
  // As react-native-webview writes it into the page's script: JSON between backquotes, unescaped.
  const script = `JSON.parse(\`${JSON.stringify({ initialProps: { names: ['go'], props: { packed: text } } })}\`)`
  assert.deepEqual(unpack((0, eval)(script).initialProps.props.packed), data)
  assert.equal(globalThis.ran, undefined)
})

// ---- No way round it ------------------------------------------------------

const sources = ['src', 'modules'].flatMap(dir => readdirSync(join(app, dir), { recursive: true, withFileTypes: true })
  .filter(f => f.isFile() && /\.[jt]sx?$/.test(f.name)).map(f => relative(app, join(f.parentPath, f.name)))
  .filter(f => !/(^|\/)(node_modules|build)\//.test(f))).concat('index.ts')

/// The page lock's control (ov-2065), which metro.config.js gives the real web view in a test build only.
const UNLOCKED = 'src/test-setup/Unlocked.tsx'

/// What is wrong with how `files` (path to text) use DOM components.
function openings(files) {
  const found = []
  const isDom = text => /^\s*(?:(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*(['"])use dom\1/.test(text)
  const components = Object.keys(files).filter(f => isDom(files[f])).map(f => f.replace(/\.[jt]sx?$/, ''))
  for (const [file, text] of Object.entries(files)) {
    const code = text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
    if (/useExpoModulesBridge/.test(code)) found.push(`${file}: the bridge to every native module`)
    if (/@expo\/dom-webview|useExpoDOMWebView *:(?! *false\b)/.test(code)) found.push(`${file}: Expo's own web view`)
    if (/['"]react-native-webview/.test(code) && file !== 'src/dom/web-view.tsx' && file !== UNLOCKED) found.push(`${file}: a web view of its own`)
    if (/['"]expo\/dom\/internal['"]/.test(code) && file !== 'src/dom/page.tsx') found.push(`${file}: Expo's wrapper itself`)
    // A component's name may be used once it is imported only to be locked.
    for (const [whole, what, from] of code.matchAll(/(?:import|export)\s+([^'"]*?)\s+from\s+['"](\.[^'"]*)['"]/g)) {
      if (!components.includes(join(dirname(file), from).replace(/\.[jt]sx?$/, '')) || /^type\b/.test(what)) continue
      const name = /^\w+/.exec(what)?.[0]
      const uses = name && code.replace(whole, '').match(new RegExp(`\\b${name}\\b`, 'g'))?.length
      if (!name || uses !== 1 || !new RegExp(`\\blockedPage\\(${name}(, \\{ textZoom: 100 \\})?\\)`).test(code)) found.push(`${file}: draws ${from} without lockedPage`)
    }
    for (const [, from] of code.matchAll(/(?:require|import)\(\s*['"](\.[^'"]*)['"]\s*\)/g)) {
      if (components.includes(join(dirname(file), from).replace(/\.[jt]sx?$/, ''))) found.push(`${file}: loads ${from} without lockedPage`)
    }
  }
  return { components, found }
}

test('every DOM component is drawn through the one wrapper, and none gets the module bridge', () => {
  const { components, found } = openings(Object.fromEntries(sources.map(f => [f, readFileSync(join(app, f), 'utf8')])))
  assert.deepEqual(components.sort(), ['src/dom/GlacierChanges', 'src/dom/GlacierCore', 'src/dom/GlacierTerminal', 'src/test-setup/Framed', 'src/test-setup/HostilePage'])
  assert.deepEqual(found, [])
})

test('that check sees each way round the wrapper', () => {
  const dom = { 'src/dom/Page.tsx': "/// A page.\n'use dom'\nexport default function Page() {}" }
  const say = (text, file = 'src/Other.tsx') => openings({ ...dom, [file]: text }).found.length
  assert.equal(say("import Page from './dom/Page'\nexport const P = lockedPage(Page)"), 0)
  assert.equal(say("import type { Handle } from './dom/Page'"), 0)
  assert.equal(say("import Page from './dom/Page'\nconst a = <Page />"), 1)
  assert.equal(say("import Page, { type H } from './dom/Page'\nconst P = lockedPage(Page); const a = <Page />"), 1)
  assert.equal(say("export { default as Page } from './dom/Page'"), 1)
  assert.equal(say("const Page = lazy(() => import('./dom/Page'))"), 1)
  assert.equal(say('const dom = { unstable_useExpoModulesBridge: true }'), 1)
  assert.equal(say('const dom = { useExpoDOMWebView: true }'), 1)
  assert.equal(say("import { WebView } from 'react-native-webview'"), 1)
  assert.equal(say("import { WebView } from 'expo/dom/internal'"), 1)
})

test('the web view asks those rules about every message', () => {
  const code = readFileSync(join(app, 'src/dom/web-view.tsx'), 'utf8')
  assert.match(code, /if \(page\.hears\(event\.nativeEvent\.url\)\) onMessage\?\.\(event\)/)
  assert.match(code, /\{\.\.\.props\} \{\.\.\.webViewOptions\(own\)\}\s+onLoadStart=\{start\} onMessage=\{message\}/)
  // The value those tests are given is the one the installed package passes on.
  const java = readFileSync(join(app, 'node_modules/react-native-webview/android/src/main/java/com/reactnativecommunity/webview/RNCWebView.java'), 'utf8')
  assert.match(java, /onMessage\(message\.getData\(\), sourceOrigin\.toString\(\)\)/)
})

test('every bundle\'s web view is the locked one, and every page starts with the policy', () => {
  const config = createRequire(import.meta.url)('../metro.config.js')
  const to = (name, platform, originModulePath) => config.resolver.resolveRequest({ originModulePath, resolveRequest: () => ({ type: 'sourceFile', filePath: 'the real one' }) }, name, platform)
  const expo = join(app, 'node_modules/expo/src/dom/webview/RNWebView.ts')
  const view = join(app, 'src/dom/web-view.tsx')
  const page = join(app, 'src/dom/page.tsx')
  for (const platform of ['android', 'ios']) {
    assert.equal(to('react-native-webview', platform, expo).filePath, view)
    assert.equal(to('react-native-webview', platform, view).filePath, 'the real one')
    assert.deepEqual(to('@expo/dom-webview', platform, expo), { type: 'empty' })
    const flag = process.env.FC_TEST_BUILD
    try {
      for (const [on, given] of [[undefined, view], ['0', view], ['1', 'the real one']]) {
        if (on === undefined) delete process.env.FC_TEST_BUILD
        else process.env.FC_TEST_BUILD = on
        assert.equal(to('react-native-webview', platform, join(app, UNLOCKED)).filePath, given, `the control's, with FC_TEST_BUILD=${on}`)
        assert.equal(to('react-native-webview', platform, expo).filePath, view, 'a test build locks every other')
      }
    } finally {
      if (flag === undefined) delete process.env.FC_TEST_BUILD
      else process.env.FC_TEST_BUILD = flag
    }
  }
  assert.equal(to('expo/dom/internal', 'web', join(app, 'node_modules/expo/dom/entry.js')).filePath, page)
  assert.equal(to('expo/dom/internal', 'web', page).filePath, 'the real one')
  assert.match(readFileSync(page, 'utf8').replace(/^\/\/\/.*$/gm, '').trim(), /^import '\.\/page-policy'/)
})

// ---- The exported pages ---------------------------------------------------

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
describe('the exported pages in Chrome', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, () => {
  let www
  const core = existsSync(join(app, '.fc-web/farcooler_web.js'))
  const pageOf = (dir, text) => {
    const html = readdirSync(dir).filter(f => f.endsWith('.html')).find(f => readFileSync(join(dir, /src="\.\/([0-9a-f]+\.js)"/.exec(readFileSync(join(dir, f), 'utf8'))[1]), 'utf8').includes(text))
    assert.ok(html, `an exported page holds "${text}"`)
    return join(dir, html)
  }
  before(async () => {
    await expoExport(updateArgs('android'), join(scratch, 'export'), { share: true, env: { ...process.env, FC_TEST_BUILD: '1' } })
    www = join(scratch, 'export/www.bundle')
  })

  /// The hostile page's address, at the phone's port or at an earlier run's.
  const LOCAL = /127\.0\.0\.1:\d+\/lock/
  /// What the hostile page in `dir` got from its loads, and which of them had arrived when it said so.
  async function hostile(dir) {
    const arrived = []
    const server = createServer((req, res) => { arrived.push(req.url); res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html' }).end('<p>out</p>') }).listen(0, '127.0.0.1')
    await new Promise(r => server.once('listening', r))
    // The page's one address is the phone's local test setup; here it is this server.
    for (const f of readdirSync(dir).filter(f => f.endsWith('.js'))) {
      const js = readFileSync(join(dir, f), 'utf8')
      if (LOCAL.test(js)) writeFileSync(join(dir, f), js.replace(LOCAL, `127.0.0.1:${server.address().port}/lock`))
    }
    try {
      const props = { packed: pack({ greeting: 'a `greeting` "with" ${marks}', beside: pathToFileURL(pageOf(dir, 'A page to be framed')).href }) }
      return await openPage(pageOf(dir, 'fetch the file beside it'), {
        names: ['hello', 'tried', 'stall'], props,
        // `tried` gets no answer, so the page stops there: next it navigates, which the
        // policy doesn't cover and only the app's web view refuses (scripts/lock-walk.sh).
        answer: action => (action === 'hello' ? true : undefined),
        until: heard => {
          const said = heard.find(h => h.actionId === 'tried')
          const hello = heard.find(h => h.actionId === 'hello')
          return said && { tries: said.args[0], greeting: hello.args[0], framed: hello.args[2], arrived: [...arrived] }
        },
      })
    } finally {
      server.close()
    }
  }

  test('a hostile page loads nothing, near or far', async () => {
    const { tries, greeting, framed, arrived } = await hostile(www)
    assert.equal(greeting, 'a `greeting` "with" ${marks}')
    assert.equal(tries.length, 10)
    assert.deepEqual(tries.filter(t => !t.stopped), [])
    assert.deepEqual(arrived, [])
    assert.match(tries.find(t => t.what === 'frame the file beside it').detail, /it never said it loaded: the policy refused it$/)

    // The control on a device: that page's own function, in a page with no policy.
    const beside = pathToFileURL(pageOf(www, 'A page to be framed')).href
    const control = async (name, url) => {
      const file = join(mkdtempSync(join(scratch, 'control-')), name)
      writeFileSync(file, controlPage(framed, url))
      return await openPage(file, { names: [], props: {}, until: heard => heard.find(h => h.type === CONTROL) })
    }
    const [loaded, missing] = await Promise.all([control('control.html', beside), control('missing.html', beside.replace(/[^/]+$/, 'none.html'))])
    assert.equal(loaded.stopped, false, loaded.detail)
    assert.match(loaded.detail, /^it loaded, and said so in \d+ ms$/)
    assert.equal(missing.stopped, true, 'a frame that loads nothing is not taken for one that did')
  })

  test('without the policy the same page gets out, so the tries are real', async () => {
    const open = join(scratch, 'open')
    cpSync(www, open, { recursive: true })
    for (const f of readdirSync(open).filter(f => f.endsWith('.js'))) writeFileSync(join(open, f), readFileSync(join(open, f), 'utf8').replace(/httpEquiv=(["'`])Content-Security-Policy\1/, "httpEquiv='none'"))
    const { tries, arrived } = await hostile(open)
    const out = tries.filter(t => !t.stopped).map(t => t.what)
    for (const what of ['fetch the computer', 'XHR to the computer', 'fetch the file beside it', 'XHR the file beside it', 'frame the file beside it']) {
      assert.ok(out.includes(what), `${what} got out: ${JSON.stringify(tries)}`)
    }
    for (const path of ['fetch', 'xhr', 'image', 'frame', 'script']) assert.ok(arrived.includes(`/lock/${path}`), `${path} arrived`)
  })

  test('the core loads under the policy, wasm and all', { skip: !core && 'no .fc-web (npm run core)' }, async () => {
    const said = await openPage(pageOf(www, 'glacierBoardWords'), {
      names: ['answer', 'ready', 'failed', 'wireOpen', 'wireSend', 'wireClose', 'event'], props: { packed: pack({}) },
      until: heard => heard.find(h => h.actionId === 'ready' || h.actionId === 'failed'),
    })
    assert.equal(said.actionId, 'ready', JSON.stringify(said.args))
  })

  test('a page that fails to draw tells the app its error\'s class and where, and nothing else', async () => {
    // The changes page with none of its props: `kept` isn't there to read.
    const said = await openPage(pageOf(www, 'toTab'), {
      names: ['pageFailed', 'keep', 'ask', 'primary', 'toTab'], props: { packed: pack({ workspace: 'SENTINEL' }) },
      until: heard => heard.find(h => h.actionId === 'pageFailed'),
    })
    const [name, offsets] = said.args
    assert.equal(name, 'TypeError')
    assert.ok(offsets.length > 0 && offsets.every(Number.isSafeInteger), JSON.stringify(offsets))
    assert.equal(said.args.length, 2)
  })

  test('the policy names no address', () => {
    assert.doesNotMatch(CSP, /https?:|file:|'self'|\*|connect-src|'unsafe-eval'/)
    assert.match(CSP, /^default-src 'none'; script-src 'wasm-unsafe-eval';/)
  })
})
