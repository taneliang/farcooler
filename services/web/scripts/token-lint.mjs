#!/usr/bin/env node
// Fails on a color or size written outside the tokens (ov-1741). tokens.css is
// the one place a value lives; every other stylesheet, page and script reads it
// through var(). `npm test` runs this, with --self-test first.
//
//   node scripts/token-lint.mjs [--self-test | --no-packages]        (in services/web)
//
// --no-packages runs without `npm ci`, as the landing check does (ov-2303): all
// but the icon sprite's freshness, which reads lucide-static. Neither it nor
// --self-test loads sprite.mjs, whose TypeScript import some Node builds refuse.
//
// What fails, in src/client's stylesheets and the Worker's page style:
// - a color: hex, rgb()/hsl()/oklch() and the like, or a named color;
// - a length or time with a unit (px, rem, em, ch, vh, ms, s, ...), other
//   than zero and a whole viewport (100vw, 100dvh);
// - a numeric or bold font weight, a unitless line height, a typeface name, an
//   easing curve;
// - a var() no stylesheet defines, which would silently draw nothing.
// Percentages, unitless factors and media query conditions pass.
// In scripts and markup: a color literal, an inline style with a value, and a
// theme color that isn't tokens.css's. tokens.css itself must give dark every
// color light has, and its two dark blocks must be the same.
//
// A value that truly can't be a token takes `token-lint: allow <why>` in a
// comment on its line.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { OUT as PAGE_TOKENS_FILE, pageTokens } from './page-tokens.mjs'
import { OUT as NATIVE_TOKENS_FILE, themeSource } from './native-theme.mjs'

const TOKENS = 'src/client/tokens.css'
/// Set by a library at run time, so no stylesheet defines them.
const RUNTIME_VARS = new Set(['--anchor-width', '--available-height'])

const NAMED = ('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
  'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen ' +
  'darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue ' +
  'darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite ' +
  'forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory ' +
  'khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen ' +
  'lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime ' +
  'limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue ' +
  'mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive ' +
  'olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum ' +
  'powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ' +
  'slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke ' +
  'yellow yellowgreen').split(' ')
const NAMED_COLOR = new RegExp(`(?<![-\\w])(${NAMED.join('|')})(?![-\\w(])`, 'i')
const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/i
const COLOR_FN = /(?<![-\w])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i
const UNIT = /(?<![\w.-])-?(\d*\.?\d+)(px|rem|em|ex|ch|lh|rlh|vw|vh|vi|vb|vmin|vmax|dvw|dvh|svw|svh|lvw|lvh|cqw|cqh|cm|mm|in|pt|pc|ms|s)(?![\w-])/gi

/// What one declaration writes that it should read, as words, or null.
export function declarationFault(property, value) {
  const prop = property.toLowerCase()
  // What var() and url() name isn't written here; a quoted string is words.
  const bare = value.replace(/var\(\s*--[\w-]+/g, 'var(').replace(/url\([^)]*\)/g, '').replace(/"[^"]*"|'[^']*'/g, '""')
  if (prop === 'font' || prop === 'font-family') {
    const face = bare.match(/(?<![-\w])(monospace|sans-serif|serif|system-ui|ui-monospace|-apple-system)(?![-\w])|""/i)
    if (face) return 'a typeface; use --font-ui or --font-mono'
  }
  if (prop === 'content' || prop.startsWith('grid-template-areas')) return null
  const hex = bare.match(HEX)
  if (hex) return `the color ${hex[0]}`
  if (COLOR_FN.test(bare)) return 'a color function'
  const named = bare.match(NAMED_COLOR)
  if (named) return `the color ${named[1]}`
  for (const [whole, number, unit] of bare.matchAll(UNIT)) {
    if (Number(number) === 0) continue
    if (Number(number) === 100 && /^[dsl]?v[wh]$/i.test(unit)) continue
    return `the size ${whole}`
  }
  if (/cubic-bezier\(|steps\(/i.test(bare)) return 'an easing curve; use a motion token'
  if (prop === 'font-weight' && /(?<![-\w.])([1-9]00|bold|bolder|lighter)(?![-\w])/i.test(bare)) return 'a font weight'
  if (prop === 'font' && /(?<![-\w./])([1-9]00|bold|bolder|lighter)(?![-\w.%])/i.test(bare)) return 'a font weight'
  const leading = prop === 'line-height' ? bare.trim() : prop === 'font' ? bare.match(/\/\s*([\d.]+)(?![\w%])/)?.[1] : null
  if (leading && /^[\d.]+$/.test(leading) && !['0', '1'].includes(leading)) return `the line height ${leading}`
  return null
}

/// Comments blanked, keeping every line where it was; returns the lines a
/// comment excuses.
function blankComments(text) {
  const allowed = new Set()
  let line = 1
  let last = 0
  const out = text.replace(/\/\*[\s\S]*?\*\//g, (comment, at) => {
    line += text.slice(last, at).split('\n').length - 1
    last = at
    if (/token-lint: allow \S/.test(comment)) allowed.add(line)
    return comment.replace(/[^\n]/g, ' ')
  })
  return { out, allowed }
}

/// Every declaration in a stylesheet, with its line. Selectors and at-rule
/// conditions are not declarations.
export function declarations(css) {
  const { out, allowed } = blankComments(css)
  const found = []
  let chunk = ''
  let line = 1
  let start = 1
  let depth = 0
  let quote = ''
  const take = () => {
    const colon = chunk.indexOf(':')
    if (colon > 0 && depth > 0) {
      const property = chunk.slice(0, colon).trim()
      const value = chunk.slice(colon + 1).trim()
      if (/^-{0,2}[a-zA-Z][\w-]*$/.test(property) && value && !allowed.has(start)) found.push({ property, value, line: start })
    }
    chunk = ''
  }
  for (const c of out) {
    if (quote) {
      chunk += c
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") {
      chunk += c
      quote = c
    } else if (c === '{') {
      chunk = ''
      depth++
    } else if (c === '}') {
      take()
      depth--
    } else if (c === ';') {
      take()
    } else {
      if (!chunk.trim() && c.trim()) start = line
      chunk += c
    }
    if (c === '\n') line++
  }
  return found
}

export function lintStylesheet(file, css, defined) {
  const faults = []
  const all = declarations(css)
  const local = new Set(all.filter(d => d.property.startsWith('--')).map(d => d.property))
  for (const { property, value, line } of all) {
    const fault = declarationFault(property, value)
    if (fault) faults.push(`${file}:${line}: ${property}: ${value} writes ${fault}`)
    for (const [, name] of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
      if (!defined.has(name) && !local.has(name) && !RUNTIME_VARS.has(name)) faults.push(`${file}:${line}: ${name} is defined nowhere`)
    }
  }
  return faults
}

/// A script or a page's markup: colors and inline style values.
export function lintSource(file, text) {
  const faults = []
  text.split('\n').forEach((raw, i) => {
    // The page's theme colors can't use var(); lintThemeColor holds them.
    if (/token-lint: allow \S/.test(raw) || /<meta name="theme-color"/.test(raw)) return
    const line = raw.replace(/^\s*\/\/.*$/, '')
    const at = `${file}:${i + 1}`
    const color = line.match(/(['"`])(#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4}))\1/i) ?? line.match(/(['"`])((?:rgba?|hsla?|oklch|oklab)\([^'"`]*)\1/i)
    if (color) faults.push(`${at}: writes the color ${color[2]}`)
    if (/\.style\.[\w]+\s*=\s*(['"`])[^'"`$]*(?:\d(?:px|rem|em|ch|vh|vw|ms|s)\b|#[0-9a-f]{3})[^'"`]*\1/i.test(line) ||
        /setProperty\(\s*(['"`])[^'"`]+\1\s*,\s*(['"`])[^'"`$]*\d(?:px|rem|em|ms)/.test(line)) faults.push(`${at}: sets a style to a written value; use a class and a token`)
    if (/\sstyle=\{\{[^}]*(?:\b[1-9]\d*(?:\.\d+)?\b|#[0-9a-f]{3})/i.test(line)) faults.push(`${at}: an inline style with a written value`)
    if (/<[a-z][^>]*\sstyle\s*=\s*["']/i.test(line)) faults.push(`${at}: a style attribute`)
    if (/<[a-z][^>]*\s(?:fill|stroke|color|bgcolor)\s*=\s*["'](?!none|currentColor|url)[^"'{]/i.test(line)) faults.push(`${at}: a color attribute`)
  })
  return faults
}

/// The blocks of tokens.css that declare `--bg-app`: light, the system's dark
/// and the chosen dark.
export function themes(tokens) {
  const { out } = blankComments(tokens)
  const blocks = [...out.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => ({
      selector: selector.trim(),
      vars: new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()])),
    }))
    .filter(block => block.vars.has('--bg-app'))
  return {
    light: blocks.find(b => b.selector === ':root'),
    system: blocks.find(b => b.selector.includes(':not([data-theme="light"])')),
    dark: blocks.find(b => b.selector === ':root[data-theme="dark"]'),
  }
}

export function lintTokens(tokens) {
  const { light, system, dark } = themes(tokens)
  if (!light || !system || !dark) return [`${TOKENS}: needs a light :root, the system's dark block and [data-theme="dark"], each with --bg-app`]
  const faults = []
  const same = (a, b) => a.size === b.size && [...a].every(([name, value]) => b.get(name) === value)
  if (!same(system.vars, dark.vars)) faults.push(`${TOKENS}: the two dark blocks differ`)
  const colored = value => HEX.test(value) || COLOR_FN.test(value)
  // The terminal, the QR code and video are the same in both themes.
  const fixed = /^--(terminal|qr-|media-)/
  for (const [name, value] of light.vars) {
    if (colored(value) && !fixed.test(name) && !dark.vars.has(name)) faults.push(`${TOKENS}: ${name} has no dark value`)
  }
  for (const name of dark.vars.keys()) if (!light.vars.has(name)) faults.push(`${TOKENS}: ${name} has no light value`)
  return faults
}

/// The page's theme colors are the window surface's, in each theme.
export function lintThemeColor(file, html, tokens) {
  const { light, dark } = themes(tokens)
  const faults = []
  for (const [, content, scheme] of html.matchAll(/<meta name="theme-color" content="([^"]*)" media="\(prefers-color-scheme: (light|dark)\)">/g)) {
    const want = (scheme === 'light' ? light : dark)?.vars.get('--bg-app')
    if (content.toLowerCase() !== want?.toLowerCase()) faults.push(`${file}: theme-color ${content} is not ${scheme} --bg-app (${want})`)
  }
  return faults
}

/// A native source: a color literal. Sizes are the screens' own for now.
export function lintNativeColors(file, text) {
  const faults = []
  text.split('\n').forEach((raw, i) => {
    if (/token-lint: allow \S/.test(raw) || /^\s*\/\//.test(raw)) return
    const color = raw.match(/(['"`])(#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4}))\1/i) ?? raw.match(/(['"`])((?:rgba?|hsla?|oklch|oklab)\([^'"`]*)\1/i)
    if (color) faults.push(`${file}:${i + 1}: writes the color ${color[2]}; read it from the theme`)
  })
  return faults
}

const walk = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? walk(path) : [path]
})

export async function lintTree({ packages = true } = {}) {
  const read = path => readFileSync(path, 'utf8')
  const tokens = read(TOKENS)
  const client = walk('src/client')
  const sheets = client.filter(f => f.endsWith('.css') && f !== TOKENS)
  const defined = new Set([tokens, ...sheets.map(read)].flatMap(css => declarations(css).filter(d => d.property.startsWith('--')).map(d => d.property)))
  const faults = lintTokens(tokens)
  for (const [name, sheet] of [[TOKENS, tokens]]) {
    for (const { value, line } of declarations(sheet)) {
      for (const [, used] of value.matchAll(/var\(\s*(--[\w-]+)/g)) if (!defined.has(used)) faults.push(`${name}:${line}: ${used} is defined nowhere`)
    }
  }
  for (const sheet of sheets) faults.push(...lintStylesheet(sheet, read(sheet), defined))
  const sources = client.filter(f => /\.(ts|tsx|html)$/.test(f) && !f.includes('/generated/'))
  for (const source of sources) faults.push(...lintSource(source, read(source)))
  // The Worker's pages: their <style> is a template in pages.ts.
  const pages = read('src/pages.ts')
  const style = pages.match(/const STYLE = `\n?([\s\S]*?)`/)?.[1]
  if (style === undefined) faults.push('src/pages.ts: no STYLE template to check')
  else faults.push(...lintStylesheet('src/pages.ts (STYLE)', style.replace(/\$\{PAGE_TOKENS\}/g, ''), defined))
  faults.push(...lintSource('src/pages.ts', pages.replace(/const STYLE = `[\s\S]*?`/, '')))
  if (read(PAGE_TOKENS_FILE) !== pageTokens(tokens)) faults.push(`${PAGE_TOKENS_FILE} is out of date: run node scripts/page-tokens.mjs`)
  if (packages) {
    const { sprite, SPRITE } = await import('./sprite.mjs')
    if (read(SPRITE) !== sprite()) faults.push(`${SPRITE} is out of date: run node scripts/sprite.mjs`)
  }
  faults.push(...lintThemeColor('src/client/index.html', read('src/client/index.html'), tokens))
  // The native app's tokens (ov-1962) are written from tokens.css; no native
  // source but that file writes a color. The system's own are asked of it by name (ov-2089).
  if (read(NATIVE_TOKENS_FILE) !== themeSource(tokens)) faults.push(`${NATIVE_TOKENS_FILE} is out of date: run node scripts/native-theme.mjs`)
  const nativeSrc = '../native/src'
  for (const source of walk(nativeSrc).filter(f => /\.(ts|tsx)$/.test(f) && f !== NATIVE_TOKENS_FILE)) faults.push(...lintNativeColors(source, read(source)))
  return faults
}

function selfTest() {
  const defined = new Set(['--a'])
  const fails = [
    '.x { color: #fff; }', '.x { color: white; }', '.x { background: rgb(0 0 0 / .4); }', '.x { padding: 8px var(--a); }',
    '.x { margin: -1px; }', '.x { width: min(560px, 100vw); }', '.x { max-width: 60ch; }', '.x { transition: color .12s; }',
    '.x { font-weight: 600; }', '.x { font: var(--a) monospace; }', '.x { line-height: 1.4; }', '.x { box-shadow: 0 0 0 1px var(--a); }',
    '.x { --w: 760px; }', '.x { transition-timing-function: cubic-bezier(0, 0, 1, 1); }', '.x { color: var(--nowhere); }',
    '@media (max-width: 640px) { .x { top: 2px } }', '.x { border-left: 3px solid var(--a) }',
  ]
  const passes = [
    '.x { padding: var(--a) 0; }', '.x { width: 100vw; height: 100dvh; }', '.x { width: 50%; flex: 1 1 0; opacity: .5; }',
    '@media (max-width: 640px) { .x { margin: 0 auto; } }', '.x { line-height: 1; color: currentColor; background: transparent; }',
    '.x { --w: var(--a); width: var(--w); max-height: var(--available-height); }', '.x::after { content: "12px white #fff"; }',
    '.x:hover > #add { color: inherit; }', '/* color: #fff */ .x { z-index: 30; }', '.x { width: 3px; /* token-lint: allow a probe */ }',
    '.x { background: color-mix(in srgb, var(--a) 12%, transparent); }', '.x { white-space: pre; }',
  ]
  const wrong = []
  for (const css of fails) if (!lintStylesheet('t', css, defined).length) wrong.push(`passed but should fail: ${css}`)
  for (const css of passes) {
    const found = lintStylesheet('t', css, defined)
    if (found.length) wrong.push(`failed but should pass: ${css} (${found})`)
  }
  for (const bad of ["g.fillStyle = '#fff'", "el.style.width = '12px'", '<div style="top: 2px">', '<path fill="#000">', "const c = 'rgb(0 0 0)'", '<i style={{ width: 12 }} />']) {
    if (!lintSource('t', bad).length) wrong.push(`passed but should fail: ${bad}`)
  }
  for (const good of ["node.querySelector('#work-new')", 'el.style.width = `${fraction}%`', 'el.style.left = `${left}px`', "this.box.style.height = 'auto'", '<path fill="none">']) {
    if (lintSource('t', good).length) wrong.push(`failed but should pass: ${good}`)
  }
  if (!lintNativeColors('t', "const c = '#fff'").length || !lintNativeColors('t', 'x: `rgba(0, 0, 0, .5)`').length) wrong.push('a native color passed')
  if (lintNativeColors('t', 'color: t.text, // #fff').length) wrong.push('a native theme read failed')
  const theme = (a, b, c) => `:root { ${a} } @media (x) { :root:not([data-theme="light"]) { ${b} } } :root[data-theme="dark"] { ${c} }`
  const ok = theme('--bg-app: #fff;', '--bg-app: #000;', '--bg-app: #000;')
  if (lintTokens(ok).length) wrong.push('matching themes failed')
  if (!lintTokens(theme('--bg-app: #fff;', '--bg-app: #000;', '--bg-app: #111;')).length) wrong.push('differing dark blocks passed')
  if (!lintTokens(theme('--bg-app: #fff; --x: #fff;', '--bg-app: #000;', '--bg-app: #000;')).length) wrong.push('a color with no dark value passed')
  if (!lintThemeColor('t', '<meta name="theme-color" content="#123456" media="(prefers-color-scheme: light)">', ok).length) wrong.push('a stray theme color passed')
  if (wrong.length) {
    console.error(wrong.join('\n'))
    process.exit(1)
  }
  console.log(`token-lint self-test: ${fails.length + passes.length} stylesheets and the rest passed`)
}

if (import.meta.url !== pathToFileURL(process.argv[1] ?? '').href) { /* imported */ }
else if (process.argv.includes('--self-test')) selfTest()
else {
  const faults = await lintTree({ packages: !process.argv.includes('--no-packages') })
  if (faults.length) {
    console.error(faults.join('\n'))
    console.error(`\ntoken-lint: ${faults.length} value(s) written outside ${TOKENS}. Use a token, or add one there.`)
    process.exit(1)
  }
  console.log('token-lint: every color and size comes from tokens.css')
}
