#!/usr/bin/env node
// Writes what the app draws Android's icons from (ov-2090), out of the list in
// src/shared/icons.ts:
//
// - src/icons/material-<weight>.ttf: Material Symbols with only the list's
//   icons, outlined at each weight text has and filled at one. The whole font
//   is 1 MB a weight; these are a few KB;
// - src/icons/glyphs.ts: each icon's character in them;
// - src/icons/tabs/: the five tab icons as pictures, outlined and filled (the
//   chosen tab's), at each of Android's densities. The bar tints them;
// - src/icons/launcher.png: the front of the launcher's icon (ov-2317), from the
//   app icon's master in services/web. app.json names it and the colour behind.
//
// test/icons.test.mjs fails while one is out of date.
//
//   npm run icons        (in services/native)

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { initWasm, Resvg } from '@resvg/resvg-wasm'
import subsetFont from 'subset-font'

import { ICONS, TAB_ICONS } from '../src/shared/icons.ts'

export const OUT = resolve(import.meta.dirname, '../src/icons')
const require = createRequire(import.meta.url)
const FACES = { 400: '400Regular', 500: '500Medium', 600: '600SemiBold', 700: '700Bold', fill: '400Regular_Filled' }
/// A tab icon's side, in density-independent pixels, and Android's densities.
export const TAB_SIZE = 24
export const DENSITIES = [1, 1.5, 2, 3, 4]

/// The launcher's icon is 108 density-independent pixels, and the launcher cuts
/// its own shape out of the middle 72. So the master is drawn at 72, as an iPhone
/// shows it, and its edge fades into app.json's backgroundColor, which is the
/// colour there. The bear stays inside the middle 66, which no shape cuts.
export const LAUNCHER = { whole: 108, seen: 72, density: 4 }
const MASTER = resolve(import.meta.dirname, '../../web/src/client/icons/app-icon-1024.png')

function launcher() {
  const { whole, seen, density } = LAUNCHER
  const at = (whole - seen) / 2, middle = whole / 2
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${whole} ${whole}">
<radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${middle}" cy="${middle}" r="${seen / 2}"><stop offset=".93" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="${whole}" height="${whole}"><rect width="${whole}" height="${whole}" fill="url(#g)"/></mask>
<image mask="url(#m)" x="${at}" y="${at}" width="${seen}" height="${seen}" href="data:image/png;base64,${readFileSync(MASTER).toString('base64')}"/></svg>`
  return new Resvg(svg, { fitTo: { mode: 'width', value: whole * density } }).render().asPng()
}

/// Material's own table of names. The font package's is only pictures.
const CHARACTERS = JSON.parse(readFileSync(require.resolve('expo-symbols/package.json').replace('package.json', 'build/android/symbols.json'), 'utf8'))

/// An icon's Material character, or an error that names it.
export function character(name) {
  const material = ICONS[name].android.replace(/-fill$/, '')
  const code = CHARACTERS[material]
  if (!code) throw new Error(`${name}: Material Symbols has no ${material}`)
  return String.fromCodePoint(code)
}

const names = Object.keys(ICONS)
const filled = name => ICONS[name].android.endsWith('-fill')

/// Every file, by its path in src/icons.
export async function files() {
  const out = new Map()
  const tabs = Object.values(TAB_ICONS)
  const fonts = {}
  for (const [face, folder] of Object.entries(FACES)) {
    const whole = readFileSync(join(dirname(require.resolve('@expo-google-fonts/material-symbols/package.json')), folder, `MaterialSymbols_${folder}.ttf`))
    const held = names.filter(name => face === 'fill' ? filled(name) || tabs.includes(name) : !filled(name))
    fonts[face] = await subsetFont(whole, held.map(character).join(''), { targetFormat: 'truetype' })
    out.set(`material-${face}.ttf`, fonts[face])
  }
  out.set('glyphs.ts', `// Written by scripts/icons.mjs: each icon's character in the Material Symbols fonts here. Don't edit.

import type { IconName } from '../shared/icons'

export const GLYPHS: Readonly<Record<IconName, string>> = {
${names.map(name => `  '${name}': '\\u{${character(name).codePointAt(0).toString(16)}}',`).join('\n')}
}
`)
  for (const [tab, name] of Object.entries(TAB_ICONS)) {
    for (const [suffix, face] of [['', '400'], ['-on', 'fill']]) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><text x="0" y="24" font-size="24">${character(name)}</text></svg>`
      for (const density of DENSITIES) {
        const png = new Resvg(svg, { fitTo: { mode: 'width', value: TAB_SIZE * density }, font: { fontBuffers: [fonts[face]] } }).render().asPng()
        out.set(`tabs/${tab}${suffix}${density === 1 ? '' : `@${density}x`}.png`, png)
      }
    }
  }
  out.set('launcher.png', launcher())
  return out
}

await initWasm(readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')))

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const made = await files()
  rmSync(join(OUT, 'tabs'), { recursive: true, force: true })
  mkdirSync(join(OUT, 'tabs'), { recursive: true })
  for (const [file, bytes] of made) writeFileSync(join(OUT, file), bytes)
}
