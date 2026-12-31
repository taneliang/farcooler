/// What holds a DOM component's page in (ov-2046, finding N-4): script in one
/// can't leave the page, call out, or read the app's files. This file is the
/// rules, with no React in it, so Node can test them. Who applies each:
///
/// - locked-page.tsx, the one wrapper every DOM component is drawn through,
///   picks the web view and packs the props.
/// - web-view.tsx, the only web view a bundle can hold (metro.config.js), sets
///   its options, refuses navigation, and drops another page's messages.
/// - page.tsx, first in every page's own script, sets the policy (CSP).

/// The page's policy. Its own script and stylesheets have loaded by the time
/// page.tsx sets it, and nothing loads after them, so no source is named:
///
/// - Script: no other file, no inline script, no eval. `wasm-unsafe-eval`
///   compiles the core's wasm, whose bytes are in the bundle.
/// - No `connect-src`, so no fetch, XHR, WebSocket or beacon to anywhere,
///   files included: a page asks the native side for what it needs. WebRTC
///   isn't covered by `connect-src`, which ov-2022's dial relies on.
/// - Styles may be inline (Base UI adds some); images only from the page's own
///   bytes. No frames, forms, fonts, workers, objects or `<base>`.
export const CSP = [
  "default-src 'none'",
  "script-src 'wasm-unsafe-eval'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

const ANDROID_ASSETS = 'file:///android_asset/'

/// One spelling for one file: no fragment, no percent-encoding, and iOS's
/// /private/var under the name the app uses for it.
function plain(url: string): string {
  const page = url.split('#', 1)[0]!
  try {
    return decodeURI(page).replace(/^file:\/\/\/private\/var\//, 'file:///var/')
  } catch {
    return page
  }
}

/// Whether `url` is the component's own page. `own` is the source Expo gives
/// the web view. In an iOS build's own bundle that is a path in the app
/// (`www.bundle/<page>.html`), which WebKit reports as a full file URL. The Mac's app (ov-2260) keeps it under
/// `Contents/Resources`, as every Mac app does its files.
export function samePage(own: string, url: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:/i.test(own)) return plain(url) === plain(own)
  return url.startsWith('file:///') && ['.app/', '.app/Contents/Resources/'].some(at => plain(url).endsWith(at + plain(own)))
}

/// Whether a message that says it is from `from` is the component's own.
/// iOS, and Android before WebView 86, name the page. A newer Android WebView
/// names only the sender's origin, so there the page the web view is showing
/// (`showing`) must be the component's too. For any file that origin is the
/// text `null`, whatever the file-access settings (AndroidX's
/// WebMessageListener); in development the page is Metro's, and has a real one.
export function ownMessage(own: string, showing: string, from: string, android: boolean): boolean {
  if (samePage(own, from)) return true
  const origin = own.startsWith('file:') ? 'null' : /^https?:\/\/[^/]*/i.exec(own)?.[0]
  return android && from === origin && samePage(own, showing)
}

/// What one web view is showing, from what it reports. Each web view gets its
/// own, so one that lost its page is never listened to again, not even for a
/// message still on its way when the next web view is up.
export function watchPage(own: string, android: boolean) {
  let showing = own
  let up = false
  let lost = false
  return {
    /// It has started on `url`. False once it has left the component's page.
    started(url: string): boolean {
      showing = url
      if (samePage(own, url)) up = true
      else if (up) lost = true
      return !lost
    },
    hears: (from: string): boolean => !lost && ownMessage(own, showing, from, android),
  }
}

/// The web view's options for the page `own`. They are set over whatever
/// Expo's wrapper or a caller asked for.
///
/// `allowFileAccess` can't always be off. Android serves an installed build's
/// pages from its assets, which need no file access. After an over-the-air
/// update the pages are files in the app's data folder, and Android has no
/// way to open only that folder: there the policy and the navigation lock are
/// what stop a read. iOS can name one folder, so it gets the page's own.
export function webViewOptions(own: string) {
  return {
    allowFileAccess: own.startsWith('file:') && !own.startsWith(ANDROID_ASSETS),
    allowFileAccessFromFileURLs: false,
    allowUniversalAccessFromFileURLs: false,
    allowingReadAccessToURL: own.slice(0, own.lastIndexOf('/')),
    // Every address reaches our refusal. One off this list would be opened
    // outside the app instead (react-native-webview's Linking.openURL).
    originWhitelist: ['*'],
    // window.open is a navigation here, so it is refused as one.
    setSupportMultipleWindows: false,
    javaScriptCanOpenWindowsAutomatically: false,
    allowsLinkPreview: false,
    geolocationEnabled: false,
    thirdPartyCookiesEnabled: false,
    mixedContentMode: 'never' as const,
  }
}

/// A page's data, as text that can't be read as code. react-native-webview
/// writes a page's first props into its script between backquotes, unescaped:
/// a quote in them would break the page, and `${...}` in a ticket's title
/// would run. So all but plain characters go as `~` and four hex digits.
export function pack(data: object): string {
  return JSON.stringify(data).replace(/[^A-Za-z0-9 _.,:-]/g, c => `~${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}
export function unpack(text: string): Record<string, unknown> {
  return JSON.parse(text.replace(/~([0-9a-f]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))) as Record<string, unknown>
}
