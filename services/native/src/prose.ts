/// An agent's reply, in blocks native views can draw (ov-1981): the web's parser
/// (ov-2268) reads it, so a phone draws what the web does. An image is only ever
/// a file the agent sent (`placed`, ov-2205), else its alt text. HTML it wrote
/// shows as written.

import type { RowFile } from '@farcooler/glacier-core/protocol/messages'
import { attribute, hostNote, parseMarkdown, safeLink, sameDestination, type Token } from '@farcooler/web-client/glacier/components/prose/markdown'

export type Span = { text: string; code?: boolean; strong?: boolean; em?: boolean; strike?: boolean; href?: string; image?: string; mixed?: boolean; goesOn?: boolean }
/// `quote` is how many quotes a block is in, and `depth` how many lists it is in past the first.
type Inside = { quote?: number; depth?: number }
export type Cell = { spans: Span[]; side?: 'center' | 'right' }
export type Table = { kind: 'table'; head: Cell[]; rows: Cell[][] } & Inside
export type Block = Inside & (
  | { kind: 'para' | 'quote'; spans: Span[] }
  | { kind: 'head'; level: number; spans: Span[] }
  | { kind: 'item'; mark: string; spans: Span[] }
  | { kind: 'code'; text: string }
  | { kind: 'rule' }
) | Table

/// What a line of a table starts with: its pipe, after any indent or quote marks.
const PIPED = /^([ \t]*(?:>[ \t]*)*)\|/

/// A table whose second line hasn't arrived yet, finished, so it is a table from its first pipe and never shows as pipes
/// and then turns into one. Only the last lines are finished, and only where they would be read as words.
export function arriving(text: string): string {
  const lines = text.split('\n')
  // A new line with nothing on it yet, but the quote's marks.
  const end = lines.length - (/^[ \t]*(?:>[ \t]*)*$/.test(lines[lines.length - 1]) ? 1 : 0)
  let start = end
  while (start > 0 && PIPED.test(lines[start - 1])) start--
  if (end - start !== 1 && end - start !== 2) return text
  const prefix = PIPED.exec(lines[start])![1]
  const line = lines[start].slice(prefix.length).trimEnd()
  // `|| true` is a command, and a lone `|---|---|` has no header: finished messages end in both, and keep their pipes.
  if (line.startsWith('||') || /^\|[-:| \t]*-[-:| \t]*\|$/.test(line)) return text
  // `|x| is the size` is a sum, not a table.
  if (/^\|(?![ \t|])[^|]*\|[ \t]/.test(line)) return text
  if (end - start === 2 && !/^\|[-:| \t]*$/.test(lines[start + 1].replace(PIPED, '|'))) return text
  if (!parseMarkdown(text).some(({ type, map }) => type === 'paragraph_open' && map![0] <= start && start < map![1])) return text
  // A backslash at the end would take the pipe put after it for a word.
  const cells = line.slice(1).replace(/(?<!\\)\|$/, '').replace(/(?<!\\)\\$/, '')
  const count = cells.split(/(?<!\\)\|/).length
  return [...lines.slice(0, start), `${prefix}|${cells || ' '}|`, `${prefix}${'|---'.repeat(count)}|`].join('\n')
}

// A direction override (U+202D, U+202E) would draw the words after it backwards, a link's host among them (ov-2154).
const plainly = (text: string): string => text.replace(/[\u202d\u202e]/g, '')

/// The parser's tokens with no override in their words. It decodes `&#x202E;` into one after the reply was read for them.
function parsed(text: string): Token[] {
  const tokens = parseMarkdown(text)
  for (const token of tokens) for (const each of [token, ...(token.children ?? [])]) each.content = plainly(each.content)
  return tokens
}

/// A reply's blocks, from the web's own parser (`parseMarkdown`, ov-2268), so both read one Markdown.
export function blocks(reply: string): Block[] {
  const text = arriving(plainly(reply.replace(/\r\n?/g, '\n')))
  const out: Block[] = []
  // The lists open round a token: the next number of an ordered one, and the mark an item still has to give a block.
  const lists: { next: number | null; mark: string | null }[] = []
  let quote = 0
  let level = 0
  let table: Table | null = null
  let side: Cell['side']
  let cell = false
  const inside = (): Inside => ({ ...(quote && { quote }), ...(lists.length > 1 && { depth: lists.length - 1 }) })
  /// Adds a block, or the item it is the first of.
  const add = (block: Block): void => {
    const list = lists[lists.length - 1]
    if (!list) return void out.push(block)
    // What follows an item's first block is under its words, not beside a mark of its own.
    const mark = list.mark ?? ''
    list.mark = null
    if (block.kind === 'para' || block.kind === 'quote') {
      const task = /^([\u2610\u2611]) /.exec(block.spans[0]?.text ?? '')
      const spans = task ? [{ ...block.spans[0], text: block.spans[0].text.slice(2) }, ...block.spans.slice(1)] : block.spans
      return void out.push({ ...inside(), kind: 'item', mark: task && mark ? task[1] : mark, spans })
    }
    if (mark) out.push({ ...inside(), kind: 'item', mark, spans: [] })
    out.push({ ...block, depth: lists.length })
  }
  for (const token of parsed(text)) {
    switch (token.type) {
      case 'bullet_list_open': lists.push({ next: null, mark: null }); break
      case 'ordered_list_open': lists.push({ next: Number(attribute(token, 'start') ?? 1), mark: null }); break
      case 'bullet_list_close': case 'ordered_list_close': lists.pop(); break
      case 'list_item_open': {
        const list = lists[lists.length - 1]
        list.mark = list.next === null ? '•' : `${list.next++}${token.markup}`
        break
      }
      case 'list_item_close': {
        const list = lists[lists.length - 1]
        if (list.mark) out.push({ ...inside(), kind: 'item', mark: list.mark, spans: [] })
        list.mark = null
        break
      }
      case 'blockquote_open': quote++; break
      case 'blockquote_close': quote--; break
      case 'heading_open': level = Number(token.tag.slice(1)); break
      case 'heading_close': level = 0; break
      case 'table_open': table = { ...inside(), kind: 'table', head: [], rows: [] }; break
      case 'table_close': if (table) add(table); table = null; break
      case 'tr_open': if (table && table.head.length) table.rows.push([]); break
      case 'th_open': case 'td_open':
        cell = true
        side = /^text-align:(center|right)$/.exec(attribute(token, 'style') ?? '')?.[1] as Cell['side']
        break
      case 'th_close': case 'td_close': cell = false; break
      case 'inline': {
        const spans = inline(token.children ?? [])
        if (cell && table) (table.rows.length ? table.rows[table.rows.length - 1] : table.head).push({ spans, ...(side && { side }) })
        else if (level) add({ ...inside(), kind: 'head', level, spans })
        else add({ ...inside(), kind: quote ? 'quote' : 'para', spans })
        break
      }
      case 'fence': case 'code_block': add({ ...inside(), kind: 'code', text: token.content.replace(/\n$/, '') }); break
      case 'html_block': add({ ...inside(), kind: quote ? 'quote' : 'para', spans: [{ text: token.content.replace(/\n$/, '') }] }); break
      case 'hr': add({ ...inside(), kind: 'rule' }); break
    }
  }
  return out
}

const same = (a: Span, b: Span): boolean => !a.image && !b.image && !a.mixed && !b.mixed && a.code === b.code && a.strong === b.strong && a.em === b.em && a.strike === b.strike && a.href === b.href

/// One block's inline tokens as runs of one look.
function inline(tokens: readonly Token[]): Span[] {
  const out: Span[] = []
  const marks = { strong: 0, em: 0, strike: 0 }
  let href: string | undefined
  let start = 0
  const add = (text: string, more?: Partial<Span>): void => {
    if (!text && !more?.image) return
    const span: Span = { text, ...(marks.strong && { strong: true }), ...(marks.em && { em: true }), ...(marks.strike && { strike: true }), ...(href !== undefined && { href }), ...more }
    const last = out[out.length - 1]
    if (last && same(last, span)) last.text += span.text
    else out.push(span)
  }
  for (const token of tokens) {
    switch (token.type) {
      case 'text': case 'html_inline': add(token.content); break
      // Agents put separate thoughts on lines of their own, as the web draws them.
      case 'softbreak': case 'hardbreak': add('\n'); break
      case 'code_inline': add(token.content, { code: true }); break
      case 'image': add(token.content, { image: attribute(token, 'src') ?? '' }); break
      case 'strong_open': marks.strong++; break
      case 'strong_close': marks.strong--; break
      case 'em_open': marks.em++; break
      case 'em_close': marks.em--; break
      case 's_open': marks.strike++; break
      case 's_close': marks.strike--; break
      case 'link_open': href = attribute(token, 'href') ?? undefined; start = out.length; break
      case 'link_close': {
        // Words of more than one look say the host whatever they read, as the web's do.
        const words = out.slice(start).filter(span => span.href !== undefined)
        if (words.length > 1 || words.some(span => span.strong || span.em || span.strike || span.code)) words.forEach((span, i) => { span.mixed = true; if (i < words.length - 1) span.goesOn = true })
        href = undefined
        break
      }
    }
  }
  return out
}

/// A block's inline marks.
export const spans = (reply: string): Span[] => {
  const [first] = blocks(reply)
  return first && 'spans' in first ? first.spans : []
}

/// A reply's blocks with the pictures it sent in their places, each on a line of its own, and those it names nowhere, for
/// after them. An image is matched to a file by the destination the runner says the reply names it by, and by nothing
/// else: one that is no file of the row's is its alt text, and no address in a reply is ever loaded.
export type Placed = Block | { kind: 'picture'; file: RowFile; alt: string; quote?: number }
/// Where the quote at `at`, one deeper than `level`, ends: at the first part outside it, a picture as any other.
export function quoteEnd(parts: readonly Placed[], at: number, level: number): number {
  let end = at + 1
  while (end < parts.length && (parts[end].quote ?? 0) > level) end++
  return end
}
export function placed(drawn: readonly Block[], files: readonly RowFile[] = []): { parts: Placed[]; left: RowFile[] } {
  const parts: Placed[] = []
  const used = new Set<RowFile>()
  for (const block of drawn) {
    const found = !('spans' in block) ? [] : block.spans.map(({ image }) => image === undefined ? undefined : files.find(file => file.image && file.src !== undefined && sameDestination(file.src, image)))
    if (!('spans' in block) || !found.some(Boolean)) { parts.push(block); continue }
    let words: Span[] = [], first = true
    const flush = (): void => {
      // What is after a picture in a list's item is no item of its own.
      if (words.some(span => span.text.trim())) parts.push(first ? { ...block, spans: words } : { quote: block.quote, depth: block.depth, kind: block.kind === 'quote' ? 'quote' : 'para', spans: words })
      first = false
      words = []
    }
    block.spans.forEach((span, i) => {
      const file = found[i]
      if (!file) return void words.push(span)
      flush()
      used.add(file)
      parts.push({ kind: 'picture', file, alt: span.text, ...(block.quote && { quote: block.quote }) })
    })
    flush()
  }
  return { parts, left: files.filter(file => !used.has(file)) }
}

/// Where a span's link goes, or null for one drawn as text: only a web address is opened. `url` is the address as
/// the URL parser read it, so what opens is what `host` was read from, and Android and iOS can't read it another way.
/// `host` is said after the words when they don't say it (ov-2154, the web's rule).
export function linkOf(span: Span | undefined): { url: string; host: string | null } | null {
  const url = span?.href && /^https?:\/\//.test(span.href) ? safeLink(span.href) : null
  return url && { url: url.href, host: span!.goesOn ? null : hostNote(url, span!.mixed ? null : span!.text) }
}
