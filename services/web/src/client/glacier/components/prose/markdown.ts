/// The one Markdown parser (ov-1895): the thread's prose and the old chat
/// (chat-text.ts) read the same tokens by the same rules. markdown-it only
/// parses; its HTML renderer is never used, so nothing an agent wrote is ever
/// markup of ours.

import MarkdownIt, { type Token } from 'markdown-it'

export type { Token }

// HTML tokens let raw blocks, script bodies included, be shown as written.
function parser(): ReturnType<typeof MarkdownIt> {
  const markdown = MarkdownIt({ html: true })
  // markdown-it drops a `file:` destination before it is a token. Let it be one,
  // so an image the agent names that way can be matched with what it sent. No
  // `file:` URL is ever put on the page: a link passes `safeLink`, and an image
  // is only ever drawn from the runner's bytes.
  const allowed = markdown.validateLink.bind(markdown)
  markdown.validateLink = url => /^file:/i.test(url) || allowed(url)
  return markdown
}

const markdown = Object.freeze(parser())

export const parseMarkdown = (text: string): Token[] => markdown.parse(text, {})

/// Whether `text` is one line with nothing in it Markdown reads, so it is its
/// own paragraph and needs no parser. The parser's first calls are its slowest
/// (2 to 6 ms, as the thread scrolls), and many replies are a plain line.
export const isPlain = (text: string): boolean => /^\p{L}(?:[^\n\r\0\\`*_[\]<>&!#|~]*[^\s\0\\`*_[\]<>&!#|~])?$/u.test(text)

const unescaped = (text: string): string => {
  try {
    return decodeURI(text)
  } catch {
    return text
  }
}

/// Whether two destinations are one: markdown-it percent-encodes what it reads.
export const sameDestination = (a: string, b: string): boolean => unescaped(a) === unescaped(b)

/// A link's address, when it is one a page may open. The browser's URL parser
/// reads it before its scheme is checked, and a relative one has no base in a
/// transcript from a runner.
export function safeLink(href: string | null): URL | null {
  if (href === null) return null
  try {
    const url = new URL(href)
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url : null
  } catch {
    return null
  }
}

/// The host a link opens, when its words don't already say it (ov-1952,
/// reports/ov-1927 W-4): an agent's `[app.farcooler.com/approve](https://elsewhere…)`
/// shows one host and opens another. `text` is the link's words as plain text,
/// or null when they hold more than text. The host is the URL parser's, so an
/// internationalised name shows as its `xn--` form. Null when nothing needs
/// saying: the words are an address on that very host, or a mail link. Words with a non-ASCII letter always get the note: the parser
/// folds them to the same `xn--` host as the href, which would hide a lookalike.
export function hostNote(url: URL, text: string | null): string | null {
  if (url.protocol === 'mailto:') return null
  if (text !== null) {
    const words = text.trim()
    try {
      const claimed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(words) ? words : `https://${words}`)
      // Userinfo (`app.farcooler.com@evil.example`) puts a host first in the words that the link does not open.
      if (claimed.host === url.host && !claimed.username && !claimed.password && !words.includes('@') && !/\s/.test(words) && /^[\x00-\x7f]*$/.test(words)) return null
    } catch {
      // Not an address: the host is worth showing.
    }
  }
  return url.host
}

/// A token's attribute as text: markdown-it types one as a number or text.
export const attribute = (token: Token, name: string): string | null => {
  const held = token.attrGet(name)
  return held === null ? null : String(held)
}

/// The element each block and mark is. A link, a heading, a table and a cell
/// carry more, and are the renderer's.
export const ELEMENTS = Object.freeze({
  paragraph_open: 'p', blockquote_open: 'blockquote', bullet_list_open: 'ul', ordered_list_open: 'ol', list_item_open: 'li',
  strong_open: 'strong', em_open: 'em', s_open: 's', table_open: 'table', thead_open: 'thead', tbody_open: 'tbody',
  tr_open: 'tr', th_open: 'th', td_open: 'td',
} as const)
