// Writes services/native/src/shared/theme.ts: tokens.css's colors (light and dark) and
// its spacing, radius and type sizes, for the native screens (ov-1962), so a
// native screen and the web screen can't drift. token-lint.mjs and the native
// workflow fail while the file is out of date.
//
//   node scripts/native-theme.mjs [--check]        (in services/web)
//
// A color is a hex or `rgb(r g b / a)`; shadows, fonts, motion and widths stay
// web's. Dark is light with the dark block laid over it, as the web does.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const TOKENS = 'src/client/tokens.css'
export const OUT = '../native/src/shared/theme.ts'
// Run from any folder: both paths are services/web's and its neighbor's.
const here = path => fileURLToPath(new URL(`../${path}`, import.meta.url))

const camel = name => name.replace(/^--/, '').replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())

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
  const colors = vars => new Map([...vars].map(([n, v]) => [n, color(v)]).filter(([, v]) => v))
  const lightColors = colors(light.vars)
  const darkColors = new Map([...lightColors, ...colors(dark.vars)])
  const entries = map => [...map].map(([n, v]) => `  ${camel(n)}: '${v}',`).join('\n')
  const numbers = prefix => [...plain.vars]
    .filter(([n, v]) => n.startsWith(prefix) && /^\d+(\.\d+)?px$/.test(v))
    .map(([n, v]) => `  ${camel(n.slice(prefix.length))}: ${parseFloat(v)},`).join('\n')
  const key = text => text.replace(/^ {2}(\d\w*):/gm, "  '$1':")
  return `// Written by scripts/native-theme.mjs (services/web) from
// services/web/src/client/tokens.css. Don't edit: change tokens.css and run
// node scripts/native-theme.mjs in services/web. token-lint and the native workflow fail on a stale one.

import { useColorScheme } from 'react-native'

const light = {
${entries(lightColors)}
}
const dark: typeof light = {
${entries(darkColors)}
}

export type Theme = typeof light
export const useTheme = (): Theme => (useColorScheme() === 'dark' ? dark : light)

/// Spacing, radius and type sizes, in density-independent pixels.
export const space = {
${key(numbers('--sp-'))}
} as const
export const radius = {
${key(numbers('--r-'))}
} as const
export const fontSize = {
${key(numbers('--fs-'))}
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
