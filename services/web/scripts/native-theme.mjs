// Writes services/native/src/shared/tokens.ts: the part of tokens.css the app
// takes (ov-1962, ov-2089). That is our accent, our amber and green, a diff's
// two colors, light and dark, and the spacing. Every other color, the type and
// the corners are each system's own (services/native/src/shared/theme.*.ts), so
// nothing else is written. token-lint.mjs and the native workflow fail while
// the file is out of date.
//
//   node scripts/native-theme.mjs [--check]        (in services/web)
//
// A color is a hex or `rgb(r g b / a)`.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const TOKENS = 'src/client/tokens.css'
export const OUT = '../native/src/shared/tokens.ts'
/// The colors the app takes, by the name it has for each.
export const TAKEN = {
  accent: '--accent', accentPressed: '--accent-pressed', accentText: '--accent-text', accentSoft: '--accent-soft', onAccent: '--on-accent',
  amber: '--warn', onWarn: '--on-warn', green: '--ok', greenText: '--ok-text',
  diffAdd: '--ok-text', diffDel: '--danger-text',
}
// Run from any folder: both paths are services/web's and its neighbor's.
const here = path => fileURLToPath(new URL(`../${path}`, import.meta.url))

const blocks = css => {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
    selector: selector.trim(),
    vars: new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()])),
  }))
}

/// A color token's value as React Native writes it, or null if it isn't a plain color.
export function color(value) {
  if (/^#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})$/i.test(value)) return value
  const rgb = value.match(/^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*(?:\/\s*([\d.]+))?\s*\)$/)
  if (!rgb) return null
  const [, r, g, b, a] = rgb
  return a === undefined ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Number(a)})`
}

export function themeSource(css) {
  const all = blocks(css)
  const light = all.find(b => b.selector === ':root' && b.vars.has('--bg-app'))
  const dark = all.find(b => b.selector === ':root[data-theme="dark"]')
  const plain = all.find(b => b.selector === ':root' && b.vars.has('--sp-1'))
  if (!light || !dark || !plain) throw new Error(`${TOKENS}: needs its :root blocks and [data-theme="dark"]`)
  const colors = vars => Object.entries(TAKEN).map(([name, token]) => {
    const value = color(vars.get(token) ?? light.vars.get(token) ?? '')
    if (!value) throw new Error(`${TOKENS}: ${token} is not a plain color, and the app takes it`)
    return `  ${name}: '${value}',`
  }).join('\n')
  const space = [...plain.vars]
    .filter(([n, v]) => n.startsWith('--sp-') && /^\d+(\.\d+)?px$/.test(v))
    .map(([n, v]) => `  '${n.slice('--sp-'.length)}': ${parseFloat(v)},`).join('\n')
  return `// Written by scripts/native-theme.mjs (services/web) from
// services/web/src/client/tokens.css. Don't edit: change tokens.css and run
// node scripts/native-theme.mjs in services/web. token-lint and the native workflow fail on a stale one.

/// What the app takes of the web's colors. The rest are the system's (theme.ios.ts, theme.android.ts).
export const light = {
${colors(light.vars)}
}
export const dark: typeof light = {
${colors(dark.vars)}
}

/// Spacing, on a 4 px grid, in density-independent pixels.
export const space = {
${space}
} as const
`
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const want = themeSource(readFileSync(here(TOKENS), 'utf8'))
  if (process.argv.includes('--check')) {
    if (readFileSync(here(OUT), 'utf8') !== want) {
      console.error(`${OUT} is out of date: run node scripts/native-theme.mjs `)
      process.exit(1)
    }
  } else writeFileSync(here(OUT), want)
}
