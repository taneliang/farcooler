// The client's stylesheets, in cascade order: xterm's own first, so the
// page's rules come after it; the tokens (ov-1510) before every rule that
// reads them, then the design system's components (ov-1741); the old shell's, then Glacier's list, screens, frame and pane (ov-1754, ov-1742, ov-1743). build.mjs concatenates them into app.css, and
// the browser checks serve the same concatenation.

import { readFileSync } from 'node:fs'

import { SPRITE } from './sprite.mjs'

export const STYLESHEETS = [
  'node_modules/@xterm/xterm/css/xterm.css',
  'src/client/tokens.css',
  'src/client/components.css',
  'src/client/app.css',
  'src/client/chat.css',
  'src/client/shell.css',
  'src/client/glacier/glacier.css',
  'src/client/glacier/shell.css',
  'src/client/glacier/pane.css',
]

export const styles = () => Buffer.concat(STYLESHEETS.map(file => readFileSync(file)))

/// index.html with the icon sprite in its place.
export const shellHtml = () => readFileSync('src/client/index.html', 'utf8')
  .replace('{{sprite}}', () => readFileSync(SPRITE, 'utf8').trimEnd())

/// index.html for a browser check's harness page: the shell's markup without
/// the icon and manifest links, which only a build can name.
export const harnessHtml = () => shellHtml()
  .replace(/^<link rel="(icon|apple-touch-icon|manifest)"[^\n]*\n/gm, '')
