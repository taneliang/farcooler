/// The one Markdown parser (ov-1895): the thread's prose and the old chat
/// (chat-text.ts) read the same tokens by the same rules. markdown-it only
/// parses; its HTML renderer is never used, so nothing an agent wrote is ever
/// markup of ours.

import MarkdownIt, { type Token } from 'markdown-it'

export { hostNote, safeLink, sameDestination } from './link'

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
  // A task list's `[ ]` and `[x]` are a box, empty or ticked (ov-2268): CommonMark has no such thing, and agents write it.
  markdown.core.ruler.after('inline', 'task', ({ tokens }) => {
    tokens.forEach((token, i) => {
      const first = token.children?.find(child => child.type !== 'text' || child.content)
      if (first?.type !== 'text' || tokens[i - 2]?.type !== 'list_item_open') return
      first.content = first.content.replace(/^\[([ xX])\](?=\s|$)/, (_, done) => done === ' ' ? '\u2610' : '\u2611')
    })
  })
  return markdown
}

const markdown = Object.freeze(parser())

export const parseMarkdown = (text: string): Token[] => markdown.parse(text, {})

/// Whether `text` is one line with nothing in it Markdown reads, so it is its
/// own paragraph and needs no parser. The parser's first calls are its slowest
/// (2 to 6 ms, as the thread scrolls), and many replies are a plain line.
export const isPlain = (text: string): boolean => /^\p{L}(?:[^\n\r\0\\`*_[\]<>&!#|~]*[^\s\0\\`*_[\]<>&!#|~])?$/u.test(text)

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
