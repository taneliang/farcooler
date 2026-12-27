// Changes' text grows with the phone's (ov-2194): its sizes are the web
// client's tokens times the phone's scale, and only the app has the rules.
// How it draws is scripts/every-screen.mjs's.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const css = read('../src/dom/changes-text.css')
const tokens = read('../../web/src/client/tokens.css')
const token = name => new RegExp(`${name}: (\\d+)px`).exec(tokens)[1]

test('at the usual size, each token Changes grows is what tokens.css has', () => {
  const grown = [...css.matchAll(/(--(?:fs|lh)-[a-z]+): calc\((\d+)px \* var\(--grow\)\)/g)]
  assert.equal(grown.length, 5)
  for (const [, name, size] of grown) assert.equal(size, token(name), name)
})

test('the page has the phone\'s scale, and Android\'s web view doesn\'t add its own', () => {
  assert.match(read('../src/screens/TicketScreen.tsx'), /scale=\{useWindowDimensions\(\)\.fontScale\}/)
  assert.match(read('../src/dom/pages.tsx'), /lockedPage\(GlacierChanges, \{ textZoom: 100 \}\)/)
})
