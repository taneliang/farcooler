// ov-2154 (reports/ov-1953 A-1): an agent's link in the app says the host it
// opens, by the web's own rule (hostNote), in the orchestrator's thread and a
// ticket's, which draw a reply with the one Prose.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { URL as PhoneURL } from 'whatwg-url-minimum'

import { blocks, linkOf, spans } from '../src/prose.ts'

/// What the app draws and opens for the one link in `markdown`, read by the URL parser a phone has (Expo's).
function link(markdown) {
  const node = globalThis.URL
  globalThis.URL = PhoneURL
  try {
    return linkOf(spans(markdown).find(span => span.href))
  } finally {
    globalThis.URL = node
  }
}

test('words that claim another host are followed by the one that opens', () => {
  assert.deepEqual(link('[app.farcooler.com/approve](https://evil.example/approve)'), { url: 'https://evil.example/approve', host: 'evil.example' })
  assert.equal(link('[approve](https://evil.example/x)').host, 'evil.example')
  assert.equal(link('[app.farcooler.com](https://app.farcooler.com.evil.example/)').host, 'app.farcooler.com.evil.example')
})

test('words that are an address on the host it opens need no note', () => {
  assert.deepEqual(link('[app.farcooler.com/approve](https://app.farcooler.com/approve)'), { url: 'https://app.farcooler.com/approve', host: null })
})

test('a host written as userinfo is not the one that opens', () => {
  assert.equal(link('[app.farcooler.com@evil.example](https://app.farcooler.com@evil.example)').host, 'evil.example')
  assert.equal(link('[app.farcooler.com](https://app.farcooler.com@evil.example/)').host, 'evil.example')
})

test('a lookalike letter shows as its xn-- form, and that is what opens', () => {
  // The first letter is Cyrillic, in the words, in the address, and in both.
  for (const words of ['apple.com', 'аpple.com']) {
    assert.deepEqual(link(`[${words}](https://аpple.com/)`), { url: 'https://xn--pple-43d.com/', host: 'xn--pple-43d.com' })
  }
  assert.equal(link('[аpple.com](https://apple.com/)').host, 'apple.com')
})

test('what opens is the address as parsed, so the phone cannot read another host in it', () => {
  // `\@` is Markdown's escape for `@`, as on the web (ov-2268): what opens is on the host the words name, after userinfo.
  assert.deepEqual(link('[app.farcooler.com](https://evil.example\\@app.farcooler.com)'), { url: 'https://evil.example@app.farcooler.com/', host: null })
})

test('no override is left to draw the host backwards', () => {
  const drawn = spans('\u202e see [\u202eapp](https://evil.example/) \u202d')
  assert.doesNotMatch(drawn.map(span => span.text).join(''), /[\u202d\u202e]/)
  assert.equal(link('[\u202eapp](https://evil.example/)').host, 'evil.example')
})

test('nor one written as an entity, which the parser decodes into one', () => {
  for (const entity of ['&#x202E;', '&#8238;', '&#x202D;', '&#8237;']) {
    const reply = [
      `[see ${entity}txt](https://evil.example/a) ${entity}`,
      `# ${entity}head`,
      `- [ ] ${entity}item`,
      `> ${entity}quote`,
      `| ${entity}a | b |\n|---|---|\n| [${entity}c](https://evil.example/) | ![${entity}alt](x.png) |`,
    ].join('\n\n')
    assert.doesNotMatch(JSON.stringify(blocks(reply)), /[\u202d\u202e]/, entity)
    assert.deepEqual(link(`[see ${entity}txt](https://evil.example/a)`), { url: 'https://evil.example/a', host: 'evil.example' })
    assert.equal(spans(`[see ${entity}txt](https://evil.example/a)`)[0].text, 'see txt')
  }
  // Raw in HTML and in code, where no entity is decoded.
  assert.doesNotMatch(JSON.stringify(blocks('<div>\u202ex</div>\n\n```\n\u202ey\n```\n\n`\u202ez`')), /[\u202d\u202e]/)
})

test('only a web address is opened', () => {
  for (const href of ['mailto:a@example.com', 'javascript:alert', 'farcooler://x', 'file:///etc/passwd', 'https://']) assert.equal(link(`[x](${href})`), null, href)
  // A link's words of two looks say the host once, at their end, as the web's do.
  assert.deepEqual(spans('[app.farcooler.com **now**](https://app.farcooler.com/)').map(span => linkOf(span)?.host), [null, 'app.farcooler.com'])
})

test('both threads draw a reply with the Prose that says the host', () => {
  const read = file => readFileSync(new URL(`../src/screens/${file}`, import.meta.url), 'utf8')
  const parts = read('thread-parts.tsx'), drawn = read('reply.tsx')
  assert.match(drawn, /const link = linkOf\(span\)/)
  assert.match(drawn, /\{` \(\$\{link\.host\}\)`\}/)
  assert.match(drawn, /Linking\.openURL\(link\.url\)/)
  assert.match(parts, /<Prose text=\{row\.text\}/)
  assert.match(parts, /<Blocks parts=\{parts\}/)
  for (const screen of ['NativeOrchestrator.tsx', 'ticket-kit.tsx']) assert.match(read(screen), /<RowBody row=\{row\}/, screen)
})
