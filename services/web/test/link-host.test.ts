// ov-1952 (reports/ov-1927 W-4): an agent's `[app.farcooler.com/approve](https://elsewhere…)`
// shows one host and opens another. Every link shows the host it opens, unless
// its words are already an address on that host.
import { describe, expect, it } from 'vitest'

import { hostNote, parseMarkdown, safeLink } from '../src/client/glacier/components/prose/markdown'

/// The note for the first link in `markdown`, from its destination and words.
function noteFor(markdown: string): string | null {
  const inline = parseMarkdown(markdown).find(t => t.type === 'inline')!
  const children = inline.children!
  const open = children.findIndex(t => t.type === 'link_open')
  const url = safeLink(String(children[open].attrGet('href')))!
  const words = children.slice(open + 1, children.findIndex(t => t.type === 'link_close'))
  return hostNote(url, words.every(t => t.type === 'text') ? words.map(t => t.content).join('') : null)
}

describe('the host a link opens', () => {
  it('is shown when the words claim another host', () => {
    expect(noteFor('[app.farcooler.com/approve](https://evil.example/approve)')).toBe('evil.example')
    expect(noteFor('[https://app.farcooler.com/approve](https://evil.example/x)')).toBe('evil.example')
    expect(noteFor('[approve](https://evil.example/x)')).toBe('evil.example')
    expect(noteFor('[**app.farcooler.com**](https://evil.example/x)')).toBe('evil.example')
  })

  it('is shown in its punycode form, so a lookalike letter is plain', () => {
    expect(noteFor('[apple.com](https://аpple.com/)')).toBe('xn--pple-43d.com')
    expect(noteFor('[аpple.com](https://аpple.com/)')).toBe('xn--pple-43d.com')
  })

  it('is shown for a host that only starts like the words', () => {
    expect(noteFor('[app.farcooler.com](https://app.farcooler.com.evil.example/)')).toBe('app.farcooler.com.evil.example')
    expect(noteFor('[app.farcooler.com is here](https://evil.example/)')).toBe('evil.example')
  })

  it('is shown when the words carry userinfo that hides the real host', () => {
    expect(noteFor('[app.farcooler.com@evil.example/approve](https://app.farcooler.com@evil.example/approve)')).toBe('evil.example')
    expect(noteFor('[https://app.farcooler.com:x@evil.example/](https://app.farcooler.com:x@evil.example/)')).toBe('evil.example')
  })

  it('is left out when the words are an address on that host, and for mail', () => {
    expect(noteFor('[app.farcooler.com/approve](https://app.farcooler.com/approve)')).toBeNull()
    expect(noteFor('[https://example.com/a](https://example.com/a)')).toBeNull()
    expect(noteFor('[write to me](mailto:a@example.com)')).toBeNull()
  })
})
