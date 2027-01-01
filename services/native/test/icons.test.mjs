// The one list of icons (ov-2090, src/shared/icons.ts) against each platform's
// own set: every name is in SF Symbols for the oldest iOS the app runs on, in
// the Material Symbols fonts the Android app carries, and in the web's sprite.
// And every icon drawn is from the list, by the one part that draws it.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'

import { character, DENSITIES, files, OUT, TAB_SIZE } from '../scripts/icons.mjs'
import { GLYPHS } from '../src/icons/glyphs.ts'
import { grown, lookOf } from '../src/icons/look.ts'
import { ICONS, TAB_ICONS } from '../src/shared/icons.ts'

const app = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(app, file), 'utf8')
const names = Object.keys(ICONS)

/// The oldest iOS the app runs on: Expo's own.
const OLDEST = Number(/:ios => '([\d.]+)'/.exec(read('node_modules/expo/Expo.podspec'))[1])
/// Every SF Symbol and the iOS it came with. Its types are the only list Apple's names have outside a Mac.
const SYMBOLS = new Map(read('node_modules/sf-symbols-typescript/dist/index.d.ts').split('* @name SF Symbols').slice(1).flatMap(part => {
  const since = Number(/iOS v([\d.]+)\+/.exec(part)[1])
  const list = part.slice(part.indexOf('export type')).split('\n\n')[0]
  return [...list.matchAll(/'([^']+)'/g)].map(([, name]) => [name, since])
}))

/// The characters a TrueType font has a glyph for, from its cmap.
function characters(font) {
  const table = tag => {
    for (let i = 0; i < font.readUInt16BE(4); i++) if (font.toString('latin1', 12 + 16 * i, 16 + 16 * i) === tag) return font.readUInt32BE(20 + 16 * i)
    throw new Error(`no ${tag} table`)
  }
  const cmap = table('cmap')
  const held = new Set()
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const at = cmap + font.readUInt32BE(cmap + 8 + 8 * i)
    if (font.readUInt16BE(at) !== 4) continue
    const count = font.readUInt16BE(at + 6) / 2
    for (let s = 0; s < count; s++) {
      const end = font.readUInt16BE(at + 14 + 2 * s), start = font.readUInt16BE(at + 16 + 2 * (count + s))
      for (let code = start; code <= end && code !== 0xffff; code++) held.add(String.fromCodePoint(code))
    }
  }
  return held
}

const SPRITE = readFileSync(join(app, '../web/src/client/icons/sprite.svg'), 'utf8')
const FONTS = Object.fromEntries(['400', '500', '600', '700', 'fill'].map(face => [face, characters(readFileSync(join(OUT, `material-${face}.ttf`)))]))

/// Which platforms' sets lack an icon, by the names the list gives it.
function lacking(name, icon, glyph) {
  const faces = icon.android.endsWith('-fill') ? ['fill'] : ['400', '500', '600', '700']
  return [
    !(SYMBOLS.get(icon.ios) <= OLDEST) && `ios: ${icon.ios} (${SYMBOLS.has(icon.ios) ? `iOS ${SYMBOLS.get(icon.ios)}` : 'no such symbol'})`,
    ...faces.map(face => !(glyph && FONTS[face].has(glyph)) && `android ${face}: ${icon.android}`),
    !new RegExp(`<symbol id="i-${name}" [^>]*><\\w`).test(SPRITE) && `web: ${icon.web}`,
  ].filter(Boolean)
}

test('every icon is in all three sets', () => {
  assert.ok(SYMBOLS.size > 5000 && OLDEST >= 16, `${SYMBOLS.size} symbols, iOS ${OLDEST}`)
  assert.deepEqual(names.flatMap(name => lacking(name, ICONS[name], GLYPHS[name]).map(which => `${name}: ${which}`)), [])
})

test('a name one set lacks is caught', () => {
  assert.deepEqual(lacking('bell', { ...ICONS.bell, ios: 'bell.nowhere' }, GLYPHS.bell), ['ios: bell.nowhere (no such symbol)'])
  assert.deepEqual(lacking('bell', { ...ICONS.bell, ios: 'apple.terminal' }, GLYPHS.bell), ['ios: apple.terminal (iOS 17)'], 'newer than the oldest iOS')
  assert.equal(lacking('bell', ICONS.bell, undefined).length, 4)
  assert.deepEqual(lacking('belle', ICONS.bell, GLYPHS.bell), ['web: bell'])
  assert.throws(() => character('belle'))
})

test('the fonts, their characters and the tab pictures are what the list says: npm run icons', async () => {
  const made = await files()
  for (const [file, bytes] of made) assert.ok(readFileSync(join(OUT, file)).equals(Buffer.from(bytes)), `src/icons/${file} is out of date: npm run icons`)
  assert.deepEqual(readdirSync(join(OUT, 'tabs')).map(file => `tabs/${file}`).sort(), [...made.keys()].filter(file => file.startsWith('tabs/')).sort())
})

test('the five tabs are pictures too, for Android\'s own bar, at each density', () => {
  const tabs = Object.keys(TAB_ICONS)
  assert.equal(tabs.length, 5)
  const source = read('src/icons/tabs.ts')
  for (const tab of tabs) {
    for (const picture of [tab, `${tab}-on`]) {
      assert.ok(source.includes(`require('./tabs/${picture}.png')`), `${picture} is handed to the bar`)
      for (const density of DENSITIES) {
        const png = readFileSync(join(OUT, 'tabs', `${picture}${density === 1 ? '' : `@${density}x`}.png`))
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [TAB_SIZE * density, TAB_SIZE * density])
        // An empty picture this size is under 100 bytes.
        assert.ok(png.length > 150, `${picture} at ${density} is empty`)
      }
    }
  }
})

test('an icon follows the text beside it', () => {
  assert.deepEqual([13, 15, 17, 20].map(fontSize => lookOf({ fontSize }).size), [16, 18, 20, 24])
  assert.deepEqual(['normal', '400', '500', '600', 'bold', 800, 300].map(fontWeight => lookOf({ fontWeight }).weight), [400, 400, 500, 600, 700, 700, 400])
  assert.equal(lookOf({ fontSize: 14, lineHeight: 21 }).line, 21, 'level with a line of it')
  assert.equal(lookOf({ fontSize: 20, lineHeight: 20 }).line, 24, 'and never cut')
  assert.deepEqual([grown(2, undefined), grown(2, 1.3), grown(1, 1.3)], [2, 1.3, 1], 'larger text stops where the words do')
})

/// Ways to draw an icon past the list, and the files that may. The split view's trial (ov-2274) needs a Back of its own, which
/// no page of the app has, and it is in no build but its own.
const DRAWN = [
  // Dots that end a word ("Loading…") and a list's bullet are punctuation; ⌘ is the key's name.
  ['a character for an icon', /[\u2190-\u21ff\u2300-\u23ff\u25a0-\u27bf\u2b00-\u2bff\u22ee-\u22f1\u2039\u203a×]/u, ['web/src/client/glacier/shell/keys.ts']],
  ['an svg', /<svg\b|<use\b|['"]svg['"]/, ['web/src/client/ui/states.tsx']],
  ['a symbol by its own name', /expo-symbols|sfSymbol|systemName/, ['native/src/icons/Icon.ios.tsx', 'native/src/icons/tabs.ts', 'native/src/screens/header.tsx', 'native/src/screens/head-button.ios.tsx', 'native/src/screens/Workspaces.ios.tsx', 'native/src/test-setup/Split.tsx']],
  // One that isn't headerButton could have words and no symbol, or a symbol and no title.
  ['a header button of its own', /header(?:Right|Left)(?:Items)?\b/, ['native/src/screens/header.tsx', 'native/src/test-setup/Split.tsx']],
]
const fault = (file, source) => {
  // Not what a comment says.
  const code = source.replace(/\/\*[^]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')
  return DRAWN.filter(([, how, may]) => how.test(code) && !may.includes(file)).map(([what]) => `${file}: ${what}`)
}

test('nothing draws an icon another way, and every header button has a symbol and a title', () => {
  const services = resolve(app, '..')
  const within = dir => readdirSync(join(services, dir), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.tsx?$/.test(entry.name)).map(entry => relative(services, join(entry.parentPath, entry.name)))
  // Its words are an agent's own, and a terminal's.
  const drawn = [...within('native/src'), ...within('web/src/client/glacier'), ...within('web/src/client/ui')].filter(file => !file.startsWith('native/src/fixture'))
  assert.ok(drawn.length > 100, `${drawn.length} files`)
  assert.deepEqual(drawn.flatMap(file => fault(file, readFileSync(join(services, file), 'utf8'))), [])
  assert.equal(fault('a.tsx', '<Text>⋯</Text>').length, 1)
  assert.equal(fault('a.tsx', '<Text>✕</Text>').length, 1)
  assert.equal(fault('a.tsx', 'options={{ headerRight: () => <Text>Edit</Text> }}').length, 1)
  assert.equal(fault('a.tsx', '/// ⋯ opens it\n<Text>Loading…</Text>').length, 0)
})
