/// An agent's Markdown as React elements (ov-1895): the tokens of
/// `parseMarkdown`, each drawn as a fixed element, its words as text. HTML it
/// wrote shows as written, a link opens in a tab of its own, and an image is
/// only ever what `image` gives for it; with nothing given, its alt text.

import { createElement, Fragment, memo, useMemo, type ReactNode } from 'react'

import { attribute, ELEMENTS, hostNote, isPlain, parseMarkdown, safeLink, type Token } from './markdown'

export interface ProseProps {
  text: string
  /// The tab stop of what the keyboard can reach in it: a link, and a table or
  /// a code block that scrolls.
  stop: 0 | -1
  /// The picture whose destination is `src`, or null to leave its alt text.
  image?(src: string, alt: string): ReactNode
}

export const Prose = memo(function Prose(props: ProseProps): ReactNode {
  // Its tab stops change as the person moves through the thread; its words don't.
  const tokens = useMemo(() => isPlain(props.text) ? null : parseMarkdown(props.text), [props.text])
  return <div className="g-prose">{tokens ? draw(tokens, props) : <p>{props.text}</p>}</div>
})

/// `tokens` as one fragment. Its children are fixed by the text, so they are
/// passed as arguments and need no keys.
function draw(tokens: readonly Token[], props: ProseProps): ReactNode {
  const open: { token: Token | null; children: ReactNode[] }[] = [{ token: null, children: [] }]
  for (const token of tokens) {
    // A tight list leaves out the paragraph around each item.
    if (token.hidden) continue
    if (token.nesting === 1) open.push({ token, children: [] })
    else if (token.nesting === -1 && open.length > 1) {
      const { token: opened, children } = open.pop()!
      open[open.length - 1].children.push(element(opened!, children, props))
    } else open[open.length - 1].children.push(leaf(token, props))
  }
  return createElement(Fragment, null, ...open[0].children)
}

function element(token: Token, children: ReactNode[], { stop }: ProseProps): ReactNode {
  if (token.type === 'link_open') {
    const url = safeLink(attribute(token, 'href'))
    if (!url) return createElement('span', null, ...children)
    const host = hostNote(url, children.every(c => typeof c === 'string') ? children.join('') : null)
    // The host it opens, after the words (ov-1952).
    return createElement('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer', title: attribute(token, 'title') ?? undefined, tabIndex: stop }, ...children, host === null ? null : createElement('span', { className: 'g-prose-host' }, ` (${host})`))
  }
  if (token.type === 'heading_open' && /^h[1-6]$/.test(token.tag)) return createElement(token.tag, null, ...children)
  const tag = Object.hasOwn(ELEMENTS, token.type) ? ELEMENTS[token.type as keyof typeof ELEMENTS] : 'div'
  if (tag === 'table') return <div className="g-prose-table" tabIndex={stop}>{createElement('table', null, ...children)}</div>
  if (tag === 'ol') return createElement('ol', { start: Number(attribute(token, 'start') ?? 1) }, ...children)
  if (tag === 'th' || tag === 'td') {
    // The page's policy takes no inline style, so a column's side is an attribute.
    const side = /^text-align:(center|right)$/.exec(attribute(token, 'style') ?? '')?.[1]
    return createElement(tag, { 'data-side': side, scope: tag === 'th' ? 'col' : undefined }, ...children)
  }
  return createElement(tag, null, ...children)
}

function leaf(token: Token, props: ProseProps): ReactNode {
  switch (token.type) {
    case 'inline': return draw(token.children ?? [], props)
    case 'fence':
    case 'code_block': return <pre tabIndex={props.stop}><code>{token.content}</code></pre>
    case 'code_inline': return <code>{token.content}</code>
    case 'html_block': return <div className="g-prose-literal">{token.content}</div>
    case 'html_inline':
    case 'text': return token.content
    case 'image': return props.image?.(attribute(token, 'src') ?? '', token.content) ?? token.content
    // Agents put separate thoughts on lines of their own.
    case 'softbreak':
    case 'hardbreak': return <br />
    case 'hr': return <hr />
    default: return null
  }
}
