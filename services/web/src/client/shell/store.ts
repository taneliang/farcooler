/// What the React shell (shell.tsx) shows, and what its controls ask for
/// (ov-1510). The rest of the client writes here instead of into the shell's
/// DOM, and installs the handlers the shell's controls call: the shell renders
/// a view model, and holds no feature logic of its own.
///
/// A plain external store, read with `useSyncExternalStore`: every `set` makes
/// a new immutable snapshot and tells each subscriber once.

import { countLabel } from '../needs'
import type { Refusal } from '../passkey-errors'
import { RUNS_TITLE } from '../workflow-view'

export type ShellScreen = 'status' | 'runners' | 'door' | 'connect' | 'enroll' | 'compare' | 'join' | 'work'
export type ShellTab = 'terminals' | 'needs' | 'board' | 'plan'
export type ShellPage = ShellTab | 'landings' | 'engine' | 'workflow' | 'ticket'
export type ShellTool = 'orchestrator' | 'engine' | 'workflow' | 'commands'

export interface Command {
  label: string
  disabled: boolean
  /// `aria-keyshortcuts`, when the command has one.
  keys?: string
}

export interface Choice {
  id: string
  label: string
  disabled?: boolean
}

/// A ticket, by the runner it is on ('' for the one in front) and the
/// workspace whose board holds it, when the runner says which.
export interface TicketAt {
  runner: string
  workspace: string | null
  task: string
  key: string
  title: string
  /// The tab to open it at: its changes (ov-1894), its agent's terminal (ov-1757). Its first otherwise.
  tab?: 'changes' | 'terminal'
}

/// A ticket open with no board of this page's behind it (`TicketAt`): on a
/// runner behind the one in front, or in no workspace. `from` is the view it
/// was opened over.
export interface ShellCard { runner: string; id: string; from: ShellTab }

/// What a ticket's Terminal tab gives the terminal it has app.ts mount.
export interface TerminalAt {
  terminal: string
  size(columns: number, rows: number): void
  typing(on: boolean): void
  note(words: string): void
}

/// What its Changes tab gives the review: where it is, and the tab it moves to.
export interface ChangesAt {
  workspace: string
  ticket: string
  files: boolean
  links: { files?: string | null; changes?: string | null; loading: string }
  toTab(tab: 'files' | 'changes'): void
}

export interface ShellState {
  screen: ShellScreen
  /// The runner this page is connected to, and how that connection is.
  runner: { id: string; label: string; health: string; runtime: string }
  /// Every runner this browser holds, for switching. One runner: no switcher.
  runners: Choice[]
  /// This computer's own core (`farcooler web`): no runners to add or devices
  /// to list.
  local: boolean
  /// The workspaces on the runner, each labeled with what waits in it.
  spaces: Choice[]
  space: string | null
  /// The workspace's repository, for the page header's breadcrumb.
  repository: string
  /// The workspace has an orchestrator; without one the frame is on its first run.
  orchestrator: boolean
  /// The workspace has terminals: with them it is past its first run, orchestrator or not.
  hasTerminals: boolean
  /// The layout has a second leaf (Split Pane): it sits in the pane's slot, which must show.
  split: boolean
  /// A change is being sent to the runner: the picker waits.
  busy: boolean
  page: ShellPage
  card: ShellCard | null
  nav: Record<ShellTab, Command>
  tools: Record<ShellTool, Command>
  /// The view's one filled action: New Terminal. Null where it isn't offered.
  startWork: string | null
  /// A recovery action is on screen, so it, not Start Work, is the filled
  /// one: Recover beside the terminal it brings back (Terminals only), or
  /// Reconnect beside a lost connection (every view).
  terminalLost: boolean
  linkLost: boolean
  /// The connection is coming back by itself: what the small spinner says (ov-1909). Empty while it isn't.
  linking: string
  /// The pane draws a question whose first answer is the window's primary, so Start Work isn't filled (ov-1751).
  paneAsks: boolean
  /// The ticket whose questions the page is drawing, so the pane says each on one line; and whether one of them is the
  /// window's primary (ov-1757).
  pageAsks: string | null
  pagePrimary: boolean
  /// How many of the workspace's terminals were lost: the frame offers them on one line (ov-1778).
  lost: number
  /// Every terminal the runner in front lists, with the workspace it is in: where an Open can go.
  places: Record<string, string | null>
  /// Where each view lives, for links that open in a new tab.
  hrefs: Partial<Record<ShellTab, string>>
  /// The passkey prompts the browser refused since one was answered (passkey-errors.ts), and which of passkey-ask.ts's
  /// ASKS the next sign-in starts from, null until one was tried (ov-1903). The browser's, so `reset` keeps both.
  passkeyRefusals: readonly Refusal[]
  passkeyStep: number | null
}

export interface ShellHandlers {
  showTab(tab: ShellTab): void
  /// The frame went to `screen` (and opened `ticket` on the Board): show the
  /// old page that stands for it, without a history entry of its own, since
  /// the frame's navigator wrote one. `tab` is the Board's, or the ticket's.
  follow(screen: string, ticket: string | null, tab: string | null, agent: string | null): void
  pickSpace(id: string): void
  /// A ticket opened from Needs you: on its workspace's Board, or its card when it isn't on a board this page shows.
  openTicket(at: TicketAt): void
  /// A plain shell opened from the frame's Agents list: the Terminals page, at it.
  openTerminal(id: string): void
  /// The Plan's Reorder: the drag dialog, on the workspace in front (ov-1758).
  reorder(): void
  /// Start a terminal in a worktree: the Terminals page, at it.
  openWorktree(id: string): void
  /// Close the page that was opened over another (a card).
  leave(): void
  /// Show a terminal, or the review, in `host` until the returned function is called.
  mountTerminal(host: HTMLElement, at: TerminalAt): () => void
  mountChanges(host: HTMLElement, at: ChangesAt): () => void
  pickRunner(id: string): void
  addRunner(): void
  devices(): void
  tool(tool: ShellTool): void
  startWork(): void
}

const idle = (label: string): Command => ({ label, disabled: false })

export const INITIAL: ShellState = {
  screen: 'status',
  runner: { id: '', label: '', health: '', runtime: '' },
  runners: [],
  local: false,
  spaces: [],
  space: null,
  repository: '',
  orchestrator: true,
  hasTerminals: true,
  split: false,
  busy: false,
  page: 'terminals',
  card: null,
  nav: { terminals: idle('Terminals'), needs: idle(countLabel(0)), board: { label: 'Board', disabled: true }, plan: idle('Plan') },
  tools: { orchestrator: idle('Orchestrator'), engine: idle('Engine'), workflow: idle(RUNS_TITLE), commands: idle('Commands') },
  startWork: null,
  terminalLost: false,
  linkLost: false,
  linking: '',
  paneAsks: false,
  pageAsks: null,
  pagePrimary: false,
  lost: 0,
  places: {},
  hrefs: {},
  passkeyRefusals: [],
  passkeyStep: null,
}

const NOTHING: ShellHandlers = {
  showTab() {},
  follow() {},
  pickSpace() {},
  openTicket() {},
  openTerminal() {},
  reorder() {},
  openWorktree() {},
  leave() {},
  mountTerminal: () => () => {},
  mountChanges: () => () => {},
  pickRunner() {},
  addRunner() {},
  devices() {},
  tool() {},
  startWork() {},
}

export class ShellStore {
  private state: ShellState = INITIAL
  private readonly listeners = new Set<() => void>()
  handlers: ShellHandlers = NOTHING

  readonly read = (): ShellState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /// Change some of the state. A change that changes nothing tells no one,
  /// so a poll that found nothing new renders nothing.
  set(change: Partial<ShellState>): void {
    let changed = false
    for (const key of Object.keys(change) as (keyof ShellState)[]) {
      if (!same(this.state[key], change[key])) changed = true
    }
    if (!changed) return
    this.state = { ...this.state, ...change }
    for (const listener of [...this.listeners]) listener()
  }

  /// Change one nav item or tool, keeping the rest.
  command(kind: 'nav', id: ShellTab, change: Partial<Command>): void
  command(kind: 'tools', id: ShellTool, change: Partial<Command>): void
  command(kind: 'nav' | 'tools', id: string, change: Partial<Command>): void {
    const group = this.state[kind] as Record<string, Command>
    this.set({ [kind]: { ...group, [id]: { ...group[id], ...change } } })
  }

  /// Install the handlers for the shell's controls; any not given do nothing.
  handle(handlers: Partial<ShellHandlers>): void {
    this.handlers = { ...this.handlers, ...handlers }
  }

  /// Back to the start for a runner's workspaces: nothing to handle, and
  /// nothing but the screen and the runner's connection kept.
  reset(): void {
    this.handlers = NOTHING
    const { screen, runner, linkLost, linking, local, passkeyRefusals, passkeyStep } = this.state
    this.set({ ...INITIAL, screen, runner, linkLost, linking, local, passkeyRefusals, passkeyStep })
  }
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

/// The page's one shell.
export const shell = new ShellStore()
