/// The commands a person may give a key to (ov-769): which keys do what, and
/// the Keyboard Shortcuts dialog that rebinds them. What each command is and
/// when it is offered is the core's (`crates/client/src/shortcuts.rs`); this
/// keeps the bindings, reads the keys and does the effect.

import type { WorkTerminal } from './work-screen'

export type Page = 'needs' | 'board' | 'plan' | 'landings' | 'ticket' | 'terminal' | 'workflow'
export type Tab = 'needs' | 'board' | 'plan'
type TerminalCommand = 'rename_terminal' | 'close_terminal' | 'recover_terminal'
export type WorkCommand = 'start_work' | TerminalCommand
export type Command = WorkCommand | 'shortcuts' | 'needs' | 'board' | 'plan' | 'workflow' | 'close_page' | 'tickets'
type Action = { id: Command; label: string; key: string | null; enabled: boolean }
type Intent = { kind: 'present' } | { kind: 'run'; command: Command } | { kind: 'bind'; command: Command; key: string } |
  { kind: 'key'; key: string; alt: boolean; shift: boolean; ctrl: boolean; meta: boolean; editing: boolean; terminal: boolean; modal: boolean }
export type Effect = { kind: 'none' | 'shortcuts' | 'close_page' | 'tickets' } |
  { kind: 'navigate'; page: Tab | 'workflow' } | { kind: 'work'; command: WorkCommand }
export type ShortcutsView = {
  bindings: unknown
  actions: Action[]
  effect: Effect
  handled: boolean
  problem: string
  close_label: string
  shortcut_prefix: string
  shortcut_help: string
}

/// Where the page is, as the core asks about it.
export interface Context {
  page: Page
  workspace: boolean
  start_work: string | null
  /// A terminal's screen is being drawn.
  screen: boolean
  /// The terminal whose own page is open.
  terminal: Pick<WorkTerminal, 'rename' | 'close' | 'recover'> | null
}

export function readLocal(key: string): string {
  try { return localStorage.getItem(key) ?? '' } catch { return '' }
}

export function writeLocal(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch {}
}

export class Shortcuts {
  private view: ShortcutsView | undefined
  private bindings: unknown
  private readonly disposeListeners = new AbortController()

  constructor(
    private readonly scope: string,
    private readonly dialog: HTMLDialogElement,
    private readonly present: (request: string) => string,
    private readonly context: () => Context,
    private readonly draw: (view: ShortcutsView) => void,
    private readonly act: (effect: Effect) => void,
  ) {
    try { this.bindings = JSON.parse(readLocal(this.key)) } catch { this.bindings = undefined }
    // Ahead of the terminal, which would send an Alt chord to the runner: the
    // core says which one command it gives up (Tickets on Screen).
    document.addEventListener('keydown', event => this.pressed(event), { signal: this.disposeListeners.signal, capture: true })
  }

  private get key(): string { return `${this.scope}:shortcuts` }

  /// Say again what is offered where the page now is.
  refresh(): void { this.dispatch({ kind: 'present' }) }

  run(command: Command): void { this.dispatch({ kind: 'run', command }) }

  stop(): void {
    this.disposeListeners.abort()
    this.dialog.close()
  }

  private pressed(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.repeat || !event.altKey || !event.shiftKey) return
    if (document.getElementById('work')?.hidden) return
    const target = event.target instanceof Element ? event.target : null
    const key = /^(?:Key|Digit)([A-Z0-9])$/.exec(event.code)?.[1] ?? event.key
    this.dispatch({
      kind: 'key', key, alt: event.altKey, shift: event.shiftKey, ctrl: event.ctrlKey, meta: event.metaKey,
      editing: !!target?.closest('input,textarea,select,[contenteditable]'),
      terminal: !!target?.closest('.xterm'),
      modal: !!document.querySelector('dialog:modal'),
    }, event)
  }

  private dispatch(intent: Intent, event?: KeyboardEvent): void {
    const view: ShortcutsView = JSON.parse(this.present(JSON.stringify({ bindings: this.bindings ?? {}, context: this.context(), intent })))
    if (event && !view.handled) return
    event?.preventDefault()
    event?.stopPropagation()
    this.view = view
    this.bindings = view.bindings
    if (intent.kind === 'bind') writeLocal(this.key, JSON.stringify(view.bindings))
    this.draw(view)
    if (view.effect.kind === 'shortcuts') this.settings()
    else this.act(view.effect)
  }

  private settings(): void {
    const dialog = this.dialog
    const view = this.view!
    const title = document.createElement('h2')
    title.textContent = view.actions.find(a => a.id === 'shortcuts')!.label
    const close = document.createElement('button')
    close.textContent = view.close_label
    close.onclick = () => dialog.close()
    dialog.setAttribute('aria-label', title.textContent)
    const help = document.createElement('p')
    help.textContent = view.shortcut_help
    const problem = document.createElement('p')
    problem.setAttribute('role', 'status')
    dialog.replaceChildren(title, help, problem)
    for (const action of view.actions) {
      const row = document.createElement('label')
      const input = document.createElement('input')
      input.setAttribute('aria-label', action.label)
      input.size = 3
      input.value = action.key?.toUpperCase() ?? ''
      input.onchange = () => {
        this.dispatch({ kind: 'bind', command: action.id, key: input.value })
        problem.textContent = this.view!.problem
        input.value = this.view!.actions.find(a => a.id === action.id)?.key?.toUpperCase() ?? ''
      }
      row.append(action.label, view.shortcut_prefix, input)
      dialog.append(row)
    }
    dialog.append(close)
    if (!dialog.open) dialog.showModal()
  }
}
