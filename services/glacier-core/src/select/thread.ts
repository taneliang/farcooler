/// The orchestrator pane's selectors (ov-1743; ov-1751's orchestrator page):
/// plain functions of `State`, with no React.
///
/// The thread is one list of lines, oldest first:
/// - the orchestrator's rows (its `thread:<terminal>` topic), in `ord` order,
///   with each landing (`landing:<id>`) placed by its time among them;
/// - then one live line per started agent (`agent:<id>`), redrawn in place
///   as the agent changes;
/// - then each of the workspace's open questions (`need:<id>`), the only
///   filled card. Needs you lists every workspace's; a thread only its own,
///   and one the runner places in no workspace is in no thread.
///
/// Turns nobody typed (a check-in, a background task's end) are one line however
/// many are in a row (ov-2229), with all of them in `quiet`. Its key is the first one's when it is first drawn, and stays
/// that as the run grows at either end, so history paged in above it moves nothing and leaves it open or active.
///
/// A list selector returns keys, never entities; each line selects its own.
/// The rows' part is O(rows) and is worked out again only when the rows or
/// the landings change, so a question or an agent changing doesn't sort a
/// 10,000-row thread again.
///
/// Every selector here takes the workspace on show: the one just left keeps
/// its topics, and so its agents and landings, open for a while (sync's
/// `linger`), and none of them may be drawn here or written to.

import type { Entity, NeedAnswer, Sends } from '../protocol/messages'
import { NO_DRAFT, type Collection, type Draft, type Refusal, type ServerState, type State } from '../store/store'
import { agentIn } from './agents'
import { sameItems } from './hooks'

export type ThreadLine = string

/// The folded lines: by its key, each one's rows, oldest first.
export type QuietRuns = Readonly<Record<ThreadLine, readonly string[]>>

export interface ThreadView {
  /// Every line's key, oldest first.
  lines: readonly ThreadLine[]
  quiet: QuietRuns
  /// The orchestrator is on its newest turn: Send becomes Stop.
  working: boolean
  /// The turn it is on, so what was said about stopping one isn't said of the next.
  turn: string | null
  /// What it is doing right now (its newest running call), for the faint last line.
  doing: string | null
  /// No row, agent line or question: first run, whatever has landed.
  empty: boolean
}

export const sameThread = (a: ThreadView, b: ThreadView): boolean =>
  a === b || (a.working === b.working && a.turn === b.turn && a.doing === b.doing && a.empty === b.empty && sameItems(a.lines, b.lines) && sameRuns(a.quiet, b.quiet))

export const sameRuns = (a: QuietRuns, b: QuietRuns): boolean => {
  if (a === b) return true
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameItems(a[key], b[key]))
}

/// `lines` with each run of those that `folds` as one line, and the runs. `was`, the runs before, gives a run the key it had
/// (a new one takes its first line's), and the ones that still stand, so a line draws again only when its own run grows.
export function foldRuns(lines: readonly ThreadLine[], folds: (line: ThreadLine) => boolean, was: QuietRuns = {}): { lines: ThreadLine[]; runs: QuietRuns } {
  const out: ThreadLine[] = []
  const runs: Record<ThreadLine, readonly string[]> = {}
  let run: string[] = []
  const end = (): void => {
    if (!run.length) return
    const key = run.find(id => Object.hasOwn(was, id)) ?? run[0]
    runs[key] = Object.hasOwn(was, key) && sameItems(was[key], run) ? was[key] : run
    out.push(key)
    run = []
  }
  for (const line of lines) {
    if (folds(line)) run.push(line)
    else {
      end()
      out.push(line)
    }
  }
  end()
  return { lines: out, runs: sameRuns(was, runs) ? was : runs }
}

/// `lines` with each run of quiet rows as one line.
export function foldQuiet(rows: Collection<Entity<'row'>>, lines: readonly ThreadLine[], was: QuietRuns = {}): { lines: ThreadLine[]; quiet: QuietRuns } {
  const { lines: out, runs } = foldRuns(lines, line => !!rows.byId.get(line)?.quiet, was)
  return { lines: out, quiet: runs }
}

/// What a folded line says: "Check-in, 1:45 PM", or "3 check-ins, 1:45 PM" by the newest one's time.
export function quietLine(rows: readonly Entity<'row'>[], words?: ThreadWords['quiet']): string {
  const last = rows.at(-1)
  if (!last?.quiet) return ''
  const same = rows.every(row => row.quiet?.many === last.quiet!.many)
  if (!words) return rows.length > 1 ? last.quiet.many : last.quiet.one
  const at = rows.reduce<number | undefined>((newest, row) => row.at ?? newest, undefined)
  const said = (rows.length > 1 ? words.many : words.one).replace('{n}', String(rows.length))
    .replace('{what}', rows.length === 1 ? last.quiet.one : same ? last.quiet.many : words.mixed)
  return at === undefined ? said.replace(/\W*\{time\}/, '') : said.replace('{time}', new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }))
}

/// The rows of a folded line, for `useSelector` with `sameItems`.
export const rowsOf = (ids: readonly string[]) => (state: State): Entity<'row'>[] =>
  ids.map(id => state.server.row.byId.get(id)).filter(row => row !== undefined)

interface RowsPart {
  lines: ThreadLine[]
  working: boolean
  turn: string | null
  doing: string | null
}

/// How many landings from before the thread's first row it starts with. They are the board's, and the board has days
/// of them: the last few say where the conversation began (ov-1759).
const BEFORE_FIRST = 3

/// The rows' and landings' part, for `thread` in `workspace`. `older` is whether the thread has history not read yet.
export function rowLines(rows: Collection<Entity<'row'>>, landings: Collection<Entity<'landing'>>, thread: string | null, workspace?: string, older = false): RowsPart {
  const mine: Entity<'row'>[] = []
  if (thread) for (const row of rows.byId.values()) if (row.thread === thread) mine.push(row)
  mine.sort((a, b) => a.ord - b.ord)
  const landed = [...landings.byId.values()].filter(l => !workspace || l.workspace === workspace).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  const lines: ThreadLine[] = []
  // Landings from before the oldest row held belong among the rows not read yet, and show once those are paged in.
  const oldest = mine.find(row => row.at !== undefined)?.at ?? Infinity
  let next = 0
  while (next < landed.length && landed[next].at < oldest) next++
  if (!older) next = Math.max(0, next - BEFORE_FIRST)
  for (const row of mine) {
    // A landing goes before the first row that happened after it.
    if (row.at !== undefined) while (next < landed.length && landed[next].at <= row.at) lines.push(`landing:${landed[next++].id}`)
    // A turn nobody typed with no words says only that work began: it draws no line.
    if (!row.turn || row.text.trim()) lines.push(row.id)
  }
  while (next < landed.length) lines.push(`landing:${landed[next++].id}`)
  let working = false
  let turn: string | null = null
  let doing: string | null = null
  for (let i = mine.length - 1; i >= 0; i--) {
    const row = mine[i]
    if (row.kind === 'tool' && row.state === 'run' && doing === null) doing = row.doing ?? row.text
    // The newest turn says, whoever started it; a message waiting to be sent is not one.
    if (row.turn || (row.kind === 'turn' && row.note === undefined)) {
      working = !!row.working
      turn = working ? row.id : null
      break
    }
  }
  return { lines, working, turn, doing: working ? doing : null }
}

/// The started agents' live lines, by the core's order.
export function agentLines(state: State, workspace?: string): ThreadLine[] {
  return [...state.server.agent.byId.values()].filter(agent => agent.line && agentIn(agent, workspace)).sort((a, b) => a.rank - b.rank).map(agent => `agent:${agent.id}`)
}

/// Whether a question is `workspace`'s. With no workspace on show (a runner without them), every one is.
const needIn = (need: Entity<'need'>, workspace?: string): boolean => !workspace || need.workspace === workspace

/// An item's answers that send something from here: what the pane's card has buttons for. An Open answer is
/// Needs you's alone, as a review's changes are.
export function sent(need: Entity<'need'>): (NeedAnswer & { press: Sends })[] {
  // Told by their fields: an ask carries `ask`, a ticket's answer `body`; an Open and a review's changes neither.
  return need.answers.filter(a => 'ask' in a.press || 'body' in a.press) as ReturnType<typeof sent>
}

/// `workspace`'s open questions this browser can answer, oldest first.
export function questionLines(state: State, workspace?: string): ThreadLine[] {
  return [...state.server.need.byId.values()].filter(need => sent(need).length && needIn(need, workspace)).sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1))
    .map(need => `need:${need.id}`)
}

/// The question whose primary answer is the window's one primary (ov-1510): the
/// newest of `workspace`'s drawn as a card (ov-1751), not shrunk to its line because `shrunk` (open on
/// Needs you) says so, that has an answer the core marks primary. The other cards'
/// answers are all secondary, and so are those of an item the core marks none on.
export const primaryQuestion = (shrunk: (need: Entity<'need'>) => boolean, workspace?: string) => (state: State): string | null => {
  let newest: Entity<'need'> | null = null
  for (const need of state.server.need.byId.values()) {
    if (!needIn(need, workspace) || !sent(need).some(answer => answer.marked) || shrunk(need)) continue
    if (!newest || need.since > newest.since || (need.since === newest.since && need.id > newest.id)) newest = need
  }
  return newest?.id ?? null
}

/// The thread's view for the orchestrator at `thread` (null before there is
/// one): a selector with its own memory, so each pane makes one and the pane
/// and its thread read the same one. A write to nothing a thread draws (the
/// board, the composer's words) returns the view it already had.
export function threadView(thread: string | null, workspace?: string): (state: State) => ThreadView {
  let held: { rows: Collection<Entity<'row'>>; landings: Collection<Entity<'landing'>>; older: boolean; part: RowsPart; folded: ReturnType<typeof foldQuiet> } | null = null
  let last: { server: ServerState; older: boolean; view: ThreadView } | null = null
  return state => {
    const { row, landing, agent, need } = state.server
    const topic = state.topics[`thread:${thread}`]
    const older = !!topic && (topic.status === 'opening' || topic.more !== null)
    if (last && last.older === older && last.server.row === row && last.server.landing === landing && last.server.agent === agent && last.server.need === need) return last.view
    if (!held || held.rows !== row || held.landings !== landing || held.older !== older) {
      const part = rowLines(row, landing, thread, workspace, older)
      held = { rows: row, landings: landing, older, part, folded: foldQuiet(row, part.lines, held?.folded.quiet) }
    }
    const { part, folded } = held
    const lines = [...folded.lines, ...agentLines(state, workspace), ...questionLines(state, workspace)]
    // A workspace that has landed work and has no conversation yet is still at its first run.
    const empty = lines.every(line => line.startsWith('landing:'))
    last = { server: state.server, older, view: { lines, quiet: folded.quiet, working: part.working, turn: part.turn, doing: part.doing, empty } }
    return last.view
  }
}

/// The rows of the agent at `terminal` alone, for its own page's Activity: no landings, live lines or questions,
/// which are the orchestrator's thread's.
export function rowsView(terminal: string): (state: State) => ThreadView {
  const all = threadView(terminal)
  let last: { of: ThreadView; view: ThreadView } | null = null
  return state => {
    const of = all(state)
    if (last?.of === of) return last.view
    const lines = of.lines.filter(line => !/^(landing|agent|need):/.test(line))
    last = { of, view: { ...of, lines, empty: !lines.length } }
    return last.view
  }
}

/// The terminal of `workspace`'s orchestrator, from the Agents list: where the
/// pane's thread reads and its messages go. Null while there is none (first
/// run), or while the list has not been read.
export function orchestratorTerminal(state: State, workspace: string): string | null {
  for (const agent of state.server.agent.byId.values()) if (agent.orchestrator && agentIn(agent, workspace)) return agent.terminal
  return null
}

/// What keeps messages from `workspace`'s orchestrator, while something does (ov-2235).
export const orchestratorHeld = (workspace: string) => (state: State): string | null => {
  for (const agent of state.server.agent.byId.values()) if (agent.orchestrator && agentIn(agent, workspace)) return agent.note ? agent.detail ?? agent.note : null
  return null
}

/// What the one question before a message goes over a draft says, and its yes.
export function overAsks(over: NonNullable<Draft['over']>, words: ThreadWords['over']): { ask: string; yes: string } {
  if (over.how === 'first') return { ask: words.askFirst, yes: words.yesFirst }
  return { ask: over.words === null ? words.askHidden : words.askAside, yes: words.yesAside }
}

/// What `workspace`'s composer holds.
export const draftOf = (workspace: string) => (state: State): Draft => state.ui.drafts[workspace] ?? NO_DRAFT

export const landingOf = (id: string) => (state: State): Entity<'landing'> | undefined => state.server.landing.byId.get(id)
export const needOf = (id: string) => (state: State): Entity<'need'> | undefined => state.server.need.byId.get(id)

/// Why the last answer to question `need` wasn't taken, if it wasn't.
export const refusalOf = (need: string) => (state: State): Refusal | undefined => state.ui.refused.find(r => r.need === need)

/// Why the message `draft` holds didn't go, or else its last file wasn't
/// attached, in `refused`'s sentences; `plain` for a word they don't have. The
/// core words a slash command's refusal apart, under the same word.
export function refusedOf(draft: Draft, refused: ThreadWords['refused'], plain: string): string | null {
  const { notSent, why = '', notAttached } = draft
  if (notSent) return (draft.text.trimStart().startsWith('/') && refused[`${why}:command`] || refused[why]) ?? plain
  return notAttached ? refused[notAttached] ?? plain : null
}

/// The orchestrator pane's words, in the core's voice (R-112): crates/client
/// glacier_thread.rs `words()`, carried in the frame's words as `thread`.
/// Here so the web's screens, the app's and the shared ones can all name the type.
export interface ThreadWords {
  /// The thread's accessible name.
  thread: string
  /// The composer's placeholder and name.
  composer: string
  send: string
  stop: string
  /// Shown while older rows page in.
  older: string
  /// The line turns nobody typed fold to (ov-2229): `one`, or `many` in a row, where `mixed` names different kinds.
  quiet: { one: string; many: string; mixed: string }
  /// A question card's link to the composer.
  reply: string
  /// A question's one line while Needs you has it open, and a landing's link.
  openOnNeeds: string
  /// The same while the page beside the pane is the ticket it is about, and draws it.
  openOnTicket?: string
  openLanding: string
  /// The composer couldn't send: the words stay in the box.
  notSent: string
  /// A refused send's button: the same words, sent again (ov-1908).
  retry: string
  /// Unsent words in the agent's own box (ov-2235): what to do with them, and the one question before it.
  over: { first: string; aside: string; askFirst: string; askAside: string; askHidden: string; yesFirst: string; yesAside: string; cancel: string; held: string }
  /// Attaching files (ov-1895): the button, the list of what waits, a waiting
  /// file's own button ("Remove {name}"), and the pane while files are held over it.
  attach: string
  /// Where the app's attach button takes them from (ov-2112): the photo library, the camera, or files.
  attachFrom: { photos: string; camera: string; files: string }
  attached: string
  remove: string
  drop: string
  /// Why a message or a file wasn't taken, by the runner's word for it; a word not here is `notSent`.
  refused: Readonly<Record<string, string>>
  /// What a file in the thread says and offers.
  files: {
    download: string
    tooLarge: string
    failed: string
    retry: string
    /// "Load image ({size})".
    load: string
    loading: string
    /// "Open {name}".
    open: string
    actual: string
    fit: string
    close: string
  }
  /// No orchestrator yet to send to.
  noOrchestrator: string
  /// First run: what the orchestrator does, and three asks.
  firstRun: { intro: string; prompt: string; asks: readonly string[] }
}
