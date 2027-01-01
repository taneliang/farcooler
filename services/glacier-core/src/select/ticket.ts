/// The ticket page's selectors (ov-1757; ov-1751's ticket.html): plain
/// functions of `State`, with no React.
///
/// The Activity is one list of lines, oldest first: the agent's rows
/// (`thread:<terminal>`) and the ticket's notes (`ticket:<id>`) in the order
/// they happened, then each question open on it. Both are read from the
/// newest and paged back, and one reaches further back than the other, so
/// what is older than the nearer one's start is held back until that one has
/// been paged past it: history only ever arrives above what is drawn.

import type { Entity } from '../protocol/messages'
import type { Collection, State } from '../store/store'
import { sameItems } from './hooks'
import { foldQuiet, foldRuns, rowLines, sameRuns, type QuietRuns } from './thread'

export interface ActivityView {
  /// Every line's key, oldest first: a row's id, `note:<id>` or `need:<id>`.
  lines: readonly string[]
  /// The turns nobody typed among them, folded as the thread's are.
  quiet: QuietRuns
  /// The runner's moves among them, those in a row under one key (ov-2270). A run of one is drawn as its note.
  moves: QuietRuns
  /// The agent is on its newest turn, and which.
  working: boolean
  turn: string | null
  /// What it is doing right now, for the faint last line.
  doing: string | null
  /// Which of the two to page for older lines: the one that starts latest.
  older: 'rows' | 'notes' | null
}

export const sameActivity = (a: ActivityView, b: ActivityView): boolean =>
  a === b || (a.working === b.working && a.turn === b.turn && a.doing === b.doing && a.older === b.older && sameItems(a.lines, b.lines) && sameRuns(a.quiet, b.quiet) && sameRuns(a.moves, b.moves))

const NO_LANDINGS: Collection<Entity<'landing'>> = Object.freeze({ byId: new Map() })

/// `ticket`'s open questions, oldest first: those asked on the runner it is on.
export const ticketNeeds = (state: State, ticket: string, runner = ''): string[] =>
  [...state.server.need.byId.values()].filter(need => need.task === ticket && need.runner === runner)
    .sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1)).map(need => need.id)

/// The Activity of `ticket`, whose agent is at `terminal` (null for none).
/// `topics` are the two topics' keys, which say whether more lies behind. A
/// selector with its own memory: a write to nothing it draws works nothing out.
export function activityView(ticket: string, terminal: string | null, topics: { ticket: string; thread: string | null }, runner = ''): (state: State) => ActivityView {
  let was: { row: unknown; note: unknown; need: unknown; moreRows: boolean; moreNotes: boolean; view: ActivityView } | null = null
  return state => {
    const { row, note, need } = state.server
    const moreRows = !!(topics.thread && state.topics[topics.thread]?.more)
    const moreNotes = !!state.topics[topics.ticket]?.more
    if (was && was.row === row && was.note === note && was.need === need && was.moreRows === moreRows && was.moreNotes === moreNotes) return was.view
    const part = rowLines(row, NO_LANDINGS, terminal)
    // A row that doesn't say when it happened happened with the one before it.
    const rows: { id: string; at: number }[] = []
    let at = -Infinity
    for (const id of part.lines) {
      const entity = row.byId.get(id)!
      at = entity.at ?? at
      // The call it is on is the last line, not a row: it becomes one when it ends.
      if (part.doing !== null && entity.state === 'run' && (entity.doing ?? entity.text) === part.doing) continue
      rows.push({ id, at })
    }
    const notes = [...note.byId.values()].filter(each => each.ticket === ticket).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
    const rowsFrom = moreRows ? rows.find(each => each.at > -Infinity)?.at ?? -Infinity : -Infinity
    const notesFrom = moreNotes ? notes[0]?.at ?? -Infinity : -Infinity
    const from = Math.max(rowsFrom, notesFrom)
    const lines: string[] = []
    let next = 0
    const before = (until: number): void => {
      for (; next < notes.length && notes[next].at <= until; next++) if (notes[next].at >= from) lines.push(`note:${notes[next].id}`)
    }
    for (const each of rows) {
      if (each.at > -Infinity) before(each.at)
      if (each.at >= from || (each.at === -Infinity && !moreNotes)) lines.push(each.id)
    }
    before(Infinity)
    for (const id of ticketNeeds(state, ticket, runner)) lines.push(`need:${id}`)
    const older = moreRows && rowsFrom >= from ? 'rows' : moreNotes ? 'notes' : moreRows ? 'rows' : null
    const quietly = foldQuiet(row, lines, was?.view.quiet)
    const moved = foldRuns(quietly.lines, line => line.startsWith('note:') && !!note.byId.get(line.slice('note:'.length))?.moved, was?.view.moves)
    const view = { lines: moved.lines, quiet: quietly.quiet, moves: moved.runs, working: part.working, turn: part.turn, doing: part.doing, older } satisfies ActivityView
    was = { row, note, need, moreRows, moreNotes, view }
    return view
  }
}

export const pageOf = (ticket: string) => (state: State): Entity<'page'> | undefined => state.server.page.byId.get(ticket)
export const noteOf = (id: string) => (state: State): Entity<'note'> | undefined => state.server.note.byId.get(id)
export const changedFiles = (ticket: string) => (state: State): number | undefined => state.server.changed.byId.get(ticket)?.files

/// The ticket page's words, in the core's voice (R-112): crates/client
/// glacier_ticket.rs `words()`. `{key}` and the like mark where values go.

export interface TicketWords {
  /// Over what is said where the ticket can't be shown.
  goneTitle: string
  /// The tabs' and the Activity list's accessible names.
  tabs: string
  activity: string
  stop: string
  stopTip: string
  more: string
  loading: string
  emptyTitle: string
  empty: string
  /// The composer's placeholder: with an agent running, and without one.
  message: string
  note: string
  send: string
  notSent: string
  retry: string
  notAdded: string
  /// Why a file wasn't attached, or a message with files didn't go, by the word for it (ov-2112).
  refused: Readonly<Record<string, string>>
  /// What a call answered, when its line is open.
  output: string
  /// `none` once the agents are read, `unread` until then; `unsent` for a start or restart made with no connection.
  terminal: { noneTitle: string; none: string; unreadTitle: string; unread: string; unsent: string; bar: string; typing: string }
  /// A terminal's own page (an agent with no ticket): its tabs, its Activity before the first read and with no rows, and its composer.
  terminalPage: { activity: string; terminal: string; loading: string; emptyTitle: string; empty: string; message: string; tabs: string; log: string; typingShell: string; bar: string }
  copied: string
  menu: { worktree: string; files: string; rename: string; close: string; copy: string }
  /// The ways out of Rename and Close: the button beside the primary, and the ✕.
  dialog: { cancel: string; dismiss: string }
  rename: { title: string; field: string; save: string }
  close: { title: string; save: string; body: string }
  done: string
  open: string
  /// Several moves in a row as one line: `{said}` is the newest one's, `{n}` how many.
  moves: string
}

export const fill = (words: string, values: Readonly<Record<string, string | number>>): string =>
  words.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : whole))
