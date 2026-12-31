/// The orchestrator pane's rules as pure functions (ov-1981), so the Node
/// tests check them without React Native: what it says from the store's
/// thread, draft and seat. Where the pane goes at each width is glacier-core's
/// select/layout.ts; the drawing is screens/NativeOrchestrator.tsx.
///
/// The Node tests load this file as it is.

import type { Draft, State } from '@farcooler/glacier-core/store/store'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { ThreadView } from '@farcooler/glacier-core/select/thread'
import { refusedOf, rowLines, type ThreadWords } from '@farcooler/glacier-core/select/thread'

/// The room above and under the message box's words, so one line is as tall as a finger's touch.
export const boxPad = (touch: number, line: number): number => (touch - line) / 2

/// How tall the message box's words grow before they scroll: eight whole lines, or as many as keep the box to four tenths of
/// `room`, the window over the keyboard, and to half of `page`, what the box and its conversation have of that (a ticket's
/// title and tabs are over them). But two at least. `line` is a line at the person's text size, and `pad` the box's room
/// above and under the words.
export function tallestBox(room: number, page: number, line: number, pad: number): number {
  const fit = Math.floor((Math.min(room * 0.4, page / 2) - 2 * pad) / line)
  return Math.round(Math.max(2, Math.min(8, fit)) * line)
}

/// Where a line is in the card it shares with the lines like it next to it: agents at work, landings, or the questions
/// open beside the thread (`shrunk`). Null for a line with no card, or one of its own. `lines` are the newest first.
export function inCard(lines: readonly string[], at: number, shrunk: ReadonlySet<string>): { first: boolean; last: boolean } | null {
  const kind = (line: string | undefined): string | null =>
    line === undefined ? null : line.startsWith('agent:') ? 'agent' : line.startsWith('landing:') ? 'landing' : shrunk.has(line) ? 'need' : null
  const own = kind(lines[at])
  return own === null ? null : { first: kind(lines[at + 1]) !== own, last: kind(lines[at - 1]) !== own }
}

/// What the pane says above its thread while the app is on a launch address (ov-2045).
export function localLine(address: string): string {
  return `Local runner at ${address}`
}

/// What the pane draws, beside its thread.
export interface PaneSays {
  /// No row, agent line or question, and the Agents list read: what it does, and three asks.
  firstRun: boolean
  /// Send is Stop: the orchestrator works and the box is empty.
  stopping: boolean
  /// The faint last line: what it is doing.
  doing: string | null
  /// Why the last file wasn't attached, in the core's words; null when it was. A message says its own (screens/outgoing.tsx).
  notAttached: string | null
  /// There is an orchestrator to send to.
  live: boolean
}

/// `opening` is whether the Agents list (or, with an orchestrator, its thread) is still being read.
export function paneSays(view: ThreadView, draft: Draft, seat: Entity<'seat'> | undefined, terminal: string | null, opening: boolean, words: ThreadWords): PaneSays {
  const empty = !draft.text.trim() && !(draft.files ?? []).length
  return {
    firstRun: view.empty && !draft.out?.length && !opening && seat?.state !== 'ended',
    stopping: !seat && view.working && empty,
    doing: !seat ? view.doing : null,
    notAttached: refusedOf({ ...draft, notSent: false }, words.refused, words.refused.unreadable ?? words.notSent),
    live: !seat && terminal !== null,
  }
}

/// One line of words written as Markdown, as they read: the first of them with any words, with no marks round them.
export function plainLine(text: string): string {
  let code = false
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { code = !code; continue }
    if (code || /^\s*([-*_]\s*){3,}$/.test(line)) continue
    const plain = line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)+/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, '$1$2').trim()
    if (plain) return plain
  }
  return ''
}

/// What the strip says of the orchestrator at `terminal` (ov-2243): what it is doing, else what it last said. Null before it
/// has said anything. It is cut at `LINE`, as a reply can be one long paragraph, all of which the system would lay out again at
/// each word that comes, to show its start (ov-2301). It keeps what it worked out while no row moves.
export function stripLine(): (state: State, terminal: string | null) => string | null {
  let last: { rows: State['server']['row']; terminal: string | null; line: string | null } | null = null
  return ({ server: { row: rows } }, terminal) => {
    if (last?.rows === rows && last.terminal === terminal) return last.line
    const { working, doing } = rowLines(rows, NO_LANDINGS, terminal)
    let said: Entity<'row'> | null = null
    if (!doing) for (const row of rows.byId.values()) if (row.thread === terminal && row.kind === 'prose' && (!said || row.ord > said.ord) && plainLine(row.text)) said = row
    last = { rows, terminal, line: working && doing ? `${cut(doing)}…` : said && startOf(plainLine(said.text)) }
    return last.line
  }
}
/// More letters than one line of any window has.
const LINE = 300
/// Without half of a letter that is written as two.
const cut = (line: string): string => line.length > LINE ? line.slice(0, LINE).replace(/[\uD800-\uDBFF]$/, '').trimEnd() : line
const startOf = (line: string): string => line.length > LINE ? `${cut(line)}…` : line
const NO_LANDINGS: State['server']['landing'] = { byId: new Map() }
