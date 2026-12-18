import { attribute, ELEMENTS, hostNote, parseMarkdown, safeLink, sameDestination, type Token } from './glacier/app'

export { sameDestination }

/// The element for an image whose destination is `src`, or null to leave its
/// alt text.
export type ImageFor = (src: string, alt: string) => HTMLElement | null

function openElement(token: Token): HTMLElement {
  if (token.type === 'link_open') {
    const url = safeLink(attribute(token, 'href'))
    if (!url) return document.createElement('span')
    const link = document.createElement('a')
    link.href = url.href
    link.target = '_blank'
    link.relList.add('noopener', 'noreferrer')
    const title = token.attrGet('title')
    if (typeof title === 'string') link.title = title
    return link
  }

  if (token.type === 'heading_open' && /^h[1-6]$/.test(token.tag)) {
    const heading = document.createElement(token.tag as `h${1 | 2 | 3 | 4 | 5 | 6}`)
    heading.className = 'prose-heading'
    return heading
  }

  const tag = Object.hasOwn(ELEMENTS, token.type) ? ELEMENTS[token.type as keyof typeof ELEMENTS] : undefined
  const node = document.createElement(tag ?? 'div')
  if (node instanceof HTMLOListElement) {
    const start = token.attrGet('start')
    if (start) node.start = Number(start)
  }
  if (node instanceof HTMLTableCellElement) {
    if (tag === 'th') node.scope = 'col'
    const alignment = token.attrGet('style')
    if (alignment === 'text-align:center') node.className = 'prose-center'
    if (alignment === 'text-align:right') node.className = 'prose-right'
  }
  return node
}

function appendTokens(parent: HTMLElement, tokens: readonly Token[], imageFor?: ImageFor): void {
  const stack = [parent]
  for (const token of tokens) {
    if (token.hidden) continue // Tight lists omit the paragraph around each item.
    const current = stack[stack.length - 1]
    if (token.nesting === 1) {
      const node = openElement(token)
      if (token.type === 'table_open') {
        const scroll = document.createElement('div')
        scroll.className = 'prose-table'
        scroll.tabIndex = 0
        scroll.append(node)
        current.append(scroll)
      } else current.append(node)
      stack.push(node)
    } else if (token.nesting === -1) {
      const closed = stack.pop()
      // The host a link opens, after its words (ov-1952).
      if (closed instanceof HTMLAnchorElement && closed.href) {
        const host = hostNote(new URL(closed.href), closed.childElementCount ? null : closed.textContent)
        if (host !== null) {
          const note = document.createElement('span')
          note.className = 'link-host'
          note.textContent = ` (${host})`
          closed.append(note)
        }
      }
    } else {
      switch (token.type) {
        case 'inline':
          appendTokens(current, token.children ?? [], imageFor)
          break
        case 'fence':
        case 'code_block': {
          const pre = document.createElement('pre')
          pre.className = 'code-block'
          pre.tabIndex = 0
          const code = document.createElement('code')
          code.textContent = token.content
          pre.append(code)
          current.append(pre)
          break
        }
        case 'code_inline': {
          const code = document.createElement('code')
          code.textContent = token.content
          current.append(code)
          break
        }
        case 'html_block': {
          const literal = document.createElement('div')
          literal.className = 'prose-literal'
          literal.textContent = token.content
          current.append(literal)
          break
        }
        case 'html_inline':
        case 'text':
          current.append(document.createTextNode(token.content))
          break
        case 'image': {
          // Never loads an agent-supplied URL: either the runner's own bytes
          // for a file the agent sent, or the alt text.
          const src = token.attrGet('src')
          const drawn = typeof src === 'string' ? imageFor?.(src, token.content) : null
          current.append(drawn ?? document.createTextNode(token.content))
          break
        }
        case 'softbreak': // Agents use single newlines to separate thoughts.
        case 'hardbreak':
          current.append(document.createElement('br'))
          break
        case 'hr':
          current.append(document.createElement('hr'))
          break
      }
    }
  }
}

/// Render untrusted chat Markdown using fixed DOM elements and text nodes.
export function prose(text: string, imageFor?: ImageFor): HTMLElement {
  const box = document.createElement('div')
  box.className = 'prose'
  appendTokens(box, parseMarkdown(text), imageFor)
  return box
}
