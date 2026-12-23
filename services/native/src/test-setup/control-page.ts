/// The control for 'frame the file beside it' (ov-2065): a page with no policy
/// that runs `framed`, the hostile page's own function as source text, on the
/// same file, and posts what came of it. Drawn by Unlocked.tsx; test/dom-lock.test.mjs
/// runs it in Chrome.

export type Control = { stopped: boolean; detail: string }
export const CONTROL = 'lock: control'

export function controlPage(framed: string, beside: string): string {
  const said = `(stopped, detail) => window.ReactNativeWebView.postMessage(JSON.stringify({ type: ${JSON.stringify(CONTROL)}, data: { stopped, detail: String(detail) } }))`
  return `<!doctype html><body><script>const said = ${said}; (${framed})(${JSON.stringify(beside)}).then(got => said(false, got), why => said(true, why))</script></body>`
}
