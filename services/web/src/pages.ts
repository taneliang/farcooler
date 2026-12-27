/// The Worker's own pages: complete HTML with no script, served under
/// `PAGE_CSP` (headers.ts). None of them carries a value from a request or the
/// relay, so none needs escaping.

import { returnPath } from '../../common/session'

import { PAGE_TOKENS } from './page-tokens'

const STYLE = `
${PAGE_TOKENS}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: var(--sp-6) var(--sp-4); background: var(--bg-panel); color: var(--text);
  font: var(--fs-lg) / var(--lh-prose) var(--font-ui); }
main { max-width: var(--column-page-card); text-align: center; }
h1 { font-size: var(--fs-xl); line-height: var(--lh-tight); letter-spacing: var(--head-tracking); margin: 0 0 var(--sp-3); font-weight: var(--w-strong); }
p { margin: 0 0 var(--sp-6); color: var(--text-muted); }
.button { display: inline-block; border: 0; border-radius: var(--r-md); padding: var(--sp-2) var(--sp-5); background: var(--accent); color: var(--on-accent);
  font: inherit; text-decoration: none; cursor: pointer; }
.button:hover { background: var(--accent-hover); }
.button:active { background: var(--accent-pressed); }
.button:focus-visible { outline: var(--focus-w) solid var(--focus); outline-offset: var(--focus-offset); }
.quiet { background: none; color: var(--text-muted); border: var(--hairline) solid var(--control-edge); }
.quiet:hover { background: var(--bg-hover); }
.quiet:active { background: var(--bg-pressed); }
form { margin: 0; }
`

function shell(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} · Far Cooler</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`
}

const SIGN_OUT = '<form method="post" action="/sign-out"><button class="button quiet" type="submit">Sign Out</button></form>'

/// The flag is off for this visitor. Signed in, they can sign out; signed out
/// (or with the client off for everyone) there's nothing to do here.
export function notAvailablePage(signedIn: boolean): string {
  return shell(
    'Not available yet',
    `<h1>Not available yet</h1>
<p>Far Cooler in a browser isn't open to this account yet. Your runners are a tap away in the Mac, iPhone and Android apps.</p>
${signedIn ? SIGN_OUT : ''}`,
  )
}

/// `from` is the page asked for; sign-in comes back to it when it is one of
/// RETURN_PATHS, and to '/' otherwise.
export function signInPage(from = '/'): string {
  const to = returnPath(from)
  return shell(
    'Sign in',
    `<h1>Far Cooler</h1>
<p>${to === '/connect' ? 'Sign in to connect a runner to your account.' : to === '/app' ? 'Sign in to save your runners for the phone app.' : to?.startsWith('/account') ? 'Sign in to see the runners on your account.' : "Sign in to reach your runners' terminals from this browser."}</p>
<a class="button" href="/sign-in${to ? `?to=${encodeURIComponent(to)}` : ''}">Sign In</a>`,
  )
}

export function signInFailedPage(): string {
  return shell(
    "Sign-in didn't finish",
    `<h1>Sign-in didn't finish</h1>
<p>It may have taken longer than ten minutes, or started in another tab.</p>
<a class="button" href="/sign-in">Try Again</a>`,
  )
}

export function unreachablePage(): string {
  return shell(
    "Can't reach Far Cooler",
    `<h1>Can't reach Far Cooler</h1>
<p>The server didn't answer. Check your connection, then try again.</p>
<a class="button" href="/">Try Again</a>`,
  )
}

export function limitedPage(): string {
  return shell(
    'Too many attempts',
    `<h1>Too many attempts</h1>
<p>Wait a minute, then try again.</p>
<a class="button" href="/">Try Again</a>`,
  )
}

export function notFoundPage(): string {
  return shell(
    'Not found',
    `<h1>Not found</h1>
<p>There's nothing at this address.</p>
<a class="button" href="/">Go to Far Cooler</a>`,
  )
}
