/// An agent's reply, in blocks a native Text can draw (ov-1981): the part of
/// Markdown a reply uses most (paragraphs, headings, lists, fenced code,
/// quotes) and, inside a block, `code`, **strong**, *emphasis* and [links].
/// An image is only ever a file the agent sent (`placed`, ov-2205), else its
/// alt text. Anything else is drawn as written, so nothing the agent said is lost.
/// The web thread's Prose renders the whole of CommonMark; this is enough to
/// read a reply on a phone until the thread's renderer is shared (plan item
/// 20, react-native-web).

import type { RowFile } from '@farcooler/glacier-core/protocol/messages'
import { hostNote, safeLink, sameDestination } from '@farcooler/web-client/glacier/components/prose/link'

export type Span = { text: string; code?: boolean; strong?: boolean; em?: boolean; href?: string; image?: string }
export type Block =
  | { kind: 'para' | 'quote'; spans: Span[] }
  | { kind: 'head'; level: number; spans: Span[] }
  | { kind: 'item'; mark: string; spans: Span[] }
  | { kind: 'code'; text: string }

export function blocks(text: string): Block[] {
  const out: Block[] = []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let para: string[] = []
  const flush = (): void => {
    if (para.length) out.push({ kind: 'para', spans: spans(para.join(' ')) })
    para = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const fence = /^\s*(```|~~~)/.exec(line)
    if (fence) {
      flush()
      const body: string[] = []
      while (++i < lines.length && !lines[i].trimStart().startsWith(fence[1])) body.push(lines[i])
      out.push({ kind: 'code', text: body.join('\n') })
      continue
    }
    if (!line.trim()) { flush(); continue }
    const head = /^(#{1,6})\s+(.*)$/.exec(line)
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (head) { flush(); out.push({ kind: 'head', level: head[1].length, spans: spans(head[2]) }) }
    else if (item) { flush(); out.push({ kind: 'item', mark: /\d/.test(item[1]) ? item[1] : '•', spans: spans(item[2]) }) }
    else if (quote) { flush(); out.push({ kind: 'quote', spans: spans(quote[1]) }) }
    else para.push(line.trim())
  }
  flush()
  return out
}

/// A block's inline marks. Code is taken first, so nothing inside it is read as a mark.
export function spans(reply: string): Span[] {
  // A direction override (U+202D, U+202E) would draw the words after it backwards, a link's host among them (ov-2154).
  const text = reply.replace(/[\u202d\u202e]/g, '')
  const out: Span[] = []
  const mark = /!\[([^\]]*)\]\(\s*(?:<([^<>]*)>|((?:[^()\s<]|\([^()\s]*\))(?:[^()\s]|\([^()\s]*\))*))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)/g
  let at = 0
  for (let m = mark.exec(text); m; m = mark.exec(text)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) })
    if (m[1] !== undefined) out.push({ text: m[1], image: m[2] ?? m[3] })
    else if (m[4] !== undefined) out.push({ text: m[4], code: true })
    else if (m[5] !== undefined || m[6] !== undefined) out.push({ text: m[5] ?? m[6], strong: true })
    else if (m[7] !== undefined) out.push({ text: m[7], em: true })
    else out.push({ text: m[8], href: m[9] })
    at = m.index + m[0].length
  }
  if (at < text.length) out.push({ text: text.slice(at) })
  return out
}

/// A reply's blocks with the pictures it sent in their places, each on a line of its own, and those it names nowhere, for
/// after them. An image is matched to a file by the destination the runner says the reply names it by, and by nothing
/// else: one that is no file of the row's is its alt text, and no address in a reply is ever loaded.
export type Placed = Block | { kind: 'picture'; file: RowFile; alt: string }
export function placed(drawn: readonly Block[], files: readonly RowFile[] = []): { parts: Placed[]; left: RowFile[] } {
  const parts: Placed[] = []
  const used = new Set<RowFile>()
  for (const block of drawn) {
    const found = block.kind === 'code' ? [] : block.spans.map(({ image }) => image === undefined ? undefined : files.find(file => file.image && file.src !== undefined && sameDestination(file.src, image)))
    if (block.kind === 'code' || !found.some(Boolean)) { parts.push(block); continue }
    let words: Span[] = [], first = true
    const flush = (): void => {
      // What is after a picture in a list's item is no item of its own.
      if (words.some(span => span.text.trim())) parts.push(first ? { ...block, spans: words } : { kind: block.kind === 'quote' ? 'quote' : 'para', spans: words })
      first = false
      words = []
    }
    block.spans.forEach((span, i) => {
      const file = found[i]
      if (!file) return void words.push(span)
      flush()
      used.add(file)
      parts.push({ kind: 'picture', file, alt: span.text })
    })
    flush()
  }
  return { parts, left: files.filter(file => !used.has(file)) }
}

/// Where a span's link goes, or null for one drawn as text: only a web address is opened. `url` is the address as
/// the URL parser read it, so what opens is what `host` was read from, and Android and iOS can't read it another way.
/// `host` is said after the words when they don't say it (ov-2154, the web's rule).
export function linkOf({ text, href }: Span): { url: string; host: string | null } | null {
  const url = href && /^https?:\/\//.test(href) ? safeLink(href) : null
  return url && { url: url.href, host: hostNote(url, text) }
}
