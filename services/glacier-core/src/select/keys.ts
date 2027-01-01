/// The keyboard map (ov-1746 §4, drawn in ov-1751 §4) as one pure function
/// of a key press, so it is tested without a browser. ⌘ is Ctrl on Windows
/// and Linux.
///
/// The web's presses are read here (`Keymap`), and the app's system key commands are listed from the same table
/// (`appKeys`, ov-2262), so the chords the two share can't drift apart.
///
/// - F6 and ⇧F6 cycle the three regions (sidebar, page, pane).
/// - ⌘K palette · ⌘J the orchestrator's composer, and back · ⌘⇧J fold or
///   dock the pane · ⌘\ the full sidebar over the page · ⌘O switch workspace
///   · ⌘[ back · ⌘, settings.
/// - G then I / B / P / L: Needs you, Board, Plan, Landings. G arms the
///   next key for 1.5 s; the clock is the key event's own time stamp, so
///   nothing here needs a timer.
/// - ? shows the map. Bare letters are for the page: they do nothing while
///   focus is in a text field or a terminal.
/// - Inside a focused terminal every key goes to the terminal except the
///   Alt+Shift layer, which stays the universal escape hatch: Ctrl+K, Ctrl+J
///   and Ctrl+O belong to a shell there, so off a Mac they are not taken.

/// The screens a key can go to: the web's (route/route.ts), by name.
export type Screen = 'home' | 'needs' | 'board' | 'plan' | 'landings'

export type Context = 'page' | 'field' | 'terminal'

export type Do =
  | { do: 'palette' }
  | { do: 'composer' }
  | { do: 'pane' }
  | { do: 'sidebar' }
  | { do: 'workspace' }
  | { do: 'back' }
  | { do: 'settings' }
  | { do: 'help' }
  | { do: 'region'; step: 1 | -1 }
  | { do: 'go'; screen: Screen }
  /// G was pressed: the next key picks the screen.
  | { do: 'armed' }

export interface Press {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  isComposing?: boolean
  repeat?: boolean
  /// The event's own clock, in ms.
  timeStamp: number
}

/// How long G waits for its second key.
export const G_WINDOW_MS = 1500

/// G then this key.
export const GO_KEYS: Readonly<Record<string, Screen>> = Object.freeze({
  i: 'needs',
  b: 'board',
  p: 'plan',
  l: 'landings',
})

/// The chords, by the key after ⌘: what each does. One table, so the
/// palette's and the help's hints are these keys and cannot drift from them.
export const CHORDS: Readonly<Record<string, { do: Do; shift?: boolean }>> = Object.freeze({
  k: { do: { do: 'palette' } },
  j: { do: { do: 'composer' } },
  o: { do: { do: 'workspace' } },
  '\\': { do: { do: 'sidebar' } },
  '[': { do: { do: 'back' } },
  ',': { do: { do: 'settings' } },
})

/// ⌘⇧J folds the pane: the same letter as ⌘J, with Shift.
const PANE_KEY = 'j'

/// The Alt+Shift layer that works inside a terminal (today's bindings, kept).
const ALT_SHIFT: Readonly<Record<string, Do>> = Object.freeze({
  k: { do: 'palette' },
  o: { do: 'composer' },
})

export class Keymap {
  private armedAt: number | null = null

  constructor(private readonly mac: boolean) {}

  /// What `press` means in `context`, or null when it is not ours (the page
  /// or the terminal gets it).
  handle(press: Press, context: Context): Do | null {
    if (press.isComposing) return null
    const armed = this.armedAt
    this.armedAt = null
    const key = press.key.length === 1 ? press.key.toLowerCase() : press.key

    if (key === 'F6') return { do: 'region', step: press.shiftKey ? -1 : 1 }

    if (press.altKey && press.shiftKey && !press.metaKey && !press.ctrlKey) return ALT_SHIFT[key] ?? null

    const mod = this.mac ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey
    if (mod && !press.altKey) {
      // Off a Mac a terminal keeps its Ctrl keys.
      if (context === 'terminal' && !this.mac) return null
      if (key === PANE_KEY && press.shiftKey) return { do: 'pane' }
      if (press.shiftKey) return null
      return CHORDS[key]?.do ?? null
    }

    if (press.metaKey || press.ctrlKey || press.altKey || context !== 'page') return null
    if (armed !== null && press.timeStamp - armed <= G_WINDOW_MS) {
      const screen = GO_KEYS[key]
      return screen && !press.shiftKey ? { do: 'go', screen } : null
    }
    if (press.repeat) return null
    if (key === 'g' && !press.shiftKey) {
      this.armedAt = press.timeStamp
      return { do: 'armed' }
    }
    if (press.key === '?') return { do: 'help' }
    return null
  }
}

/// A chord as it reads on `mac`: ⌘K, or Ctrl+K elsewhere.
export function chord(mac: boolean, key: string, shift = false): string {
  const shown = key.length === 1 ? key.toUpperCase() : key
  return mac ? ['⌘', shift ? '⇧' : '', shown].join('') : ['Ctrl+', shift ? 'Shift+' : '', shown].join('')
}

// The app's (ov-2262). docs/mac-app.md says which keys, and where they differ from a browser's: ⌘1 to ⌘9 are
// workspaces, ⌃⌘] and ⌃⌘[ the next and the one before (⌃⌘↓ and ⌃⌘↑ are the system's tab bar's, ov-2328), the lists are ⌃⌘1 to ⌃⌘5, and Return sends on a Mac alone.

export type Modifier = 'cmd' | 'ctrl' | 'alt' | 'shift'
/// The menu a command is in. `edit` is the system's own, which the command joins.
export type MenuName = 'go' | 'workspace' | 'edit' | 'message'
/// An input that is no character. The platform has its own name for each.
export type Named = 'up' | 'down' | 'return' | 'escape'

export interface AppKey {
  id: string
  /// A character, or a `Named` key.
  input: string
  mods: readonly Modifier[]
  menu: MenuName
  title: string
  /// Else it is in its menu, dimmed. One with no ⌘ is left out instead: its key is the page's own then.
  enabled: boolean
  /// It acts while a text field has the keys. Read only for one with no ⌘.
  typing: boolean
}

export interface AppState {
  /// The palette is open: it has the keys.
  palette: boolean
  workspaces: readonly { id: string; label: string }[]
  workspace: string
  canBack: boolean
  /// Something is on top that Escape closes.
  canClose: boolean
  /// A list is on show, with rows to move through.
  list: boolean
  /// A message box has the keys.
  box: boolean
  onMac: boolean
  /// The chat is in a column of its own, or the person has hidden that; null where there is no room for it (ov-2273).
  beside?: boolean | null
}

export interface AppWords { needs: string; board: string; landings: string; home: string; plan: string }

/// The lists by number, after ⌃⌘: the app's tabs in their order, and the Plan.
const NUMBERED: readonly Screen[] = Object.freeze(['needs', 'board', 'landings', 'home', 'plan'] as const)

/// The key after ⌘ that does `what` in a browser, so the app's is the same one.
function webKey(what: Do['do']): string {
  return Object.keys(CHORDS).find(key => CHORDS[key].do.do === what)!
}

/// The app's key commands as `state` has them. No two have the same keys: a system menu takes each once.
export function appKeys(state: AppState, words: AppWords): AppKey[] {
  const keys: AppKey[] = []
  const add = (id: string, menu: MenuName, title: string, input: string, mods: readonly Modifier[], enabled = true, typing = false): void => {
    if (enabled || mods.includes('cmd')) keys.push({ id, menu, title, input, mods, enabled, typing })
  }
  const { palette, workspaces, workspace } = state
  const open = !palette
  add('palette', 'go', 'Go to Anything…', webKey('palette'), ['cmd'])
  if (palette) {
    add('up', 'go', 'Previous Result', 'up', [], true, true)
    add('down', 'go', 'Next Result', 'down', [], true, true)
    add('open', 'go', 'Open Result', 'return', [], true, true)
    add('close', 'go', 'Close', 'escape', [], true, true)
  }
  add('chat', 'go', 'Chat', webKey('composer'), ['cmd'], open)
  add('beside', 'go', state.beside ? 'Hide Chat Beside' : 'Show Chat Beside', PANE_KEY, ['shift', 'cmd'], open && state.beside != null)
  add('back', 'go', 'Back', webKey('back'), ['cmd'], open && state.canBack)
  NUMBERED.forEach((screen, i) => add(`go:${screen}`, 'go', words[screen], String(i + 1), ['ctrl', 'cmd'], open))
  add('settings', 'go', 'Settings…', webKey('settings'), ['cmd'], open)
  add('workspaces', 'workspace', 'Open Workspace…', webKey('workspace'), ['cmd'], open && workspaces.length > 1)
  add('workspace:next', 'workspace', 'Next Workspace', ']', ['ctrl', 'cmd'], open && workspaces.length > 1)
  add('workspace:previous', 'workspace', 'Previous Workspace', '[', ['ctrl', 'cmd'], open && workspaces.length > 1)
  workspaces.slice(0, 9).forEach((each, i) => add(`workspace:${each.id}`, 'workspace', each.label, String(i + 1), ['cmd'], open && each.id !== workspace))
  add('find', 'edit', 'Search Tickets', 'f', ['cmd'], open)
  if (open) {
    // Return is one command at a time: it sends from a message box, and elsewhere opens a list's row.
    const send = state.box && state.onMac
    add('send', 'message', 'Send', 'return', [], send, true)
    add('up', 'go', 'Previous in List', 'up', [], state.list && !state.box)
    add('down', 'go', 'Next in List', 'down', [], state.list && !state.box)
    add('open', 'go', 'Open', 'return', [], state.list && !state.box && !send)
    add('close', 'go', 'Close', 'escape', [], state.canClose, true)
  }
  return keys
}

/// Whether a terminal that has the keys is given this one: all but those with ⌘, which the map keeps.
export const terminalGets = (key: Pick<AppKey, 'mods'>): boolean => !key.mods.includes('cmd')

/// A command's keys as they read: ⌃⌘1, ↑, Return.
export function keyLabel({ input, mods }: Pick<AppKey, 'input' | 'mods'>): string {
  const marks: Record<Modifier, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧', cmd: '⌘' }
  const named: Record<string, string> = { up: '↑', down: '↓', return: '↩', escape: 'esc' }
  return (['ctrl', 'alt', 'shift', 'cmd'] as const).filter(mod => mods.includes(mod)).map(mod => marks[mod]).join('') + (named[input] ?? input.toUpperCase())
}

/// The entries the palette shows for what is typed: every word of it in the entry's own, in the order given.
export function paletteMatch<T extends { label: string }>(entries: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return entries.filter(entry => words.every(word => entry.label.toLowerCase().includes(word)))
}

/// The row an arrow goes to: the next or previous of `keys` that can be chosen, from `from`. With nothing chosen the
/// first, and at an end it stays. -1: there is none.
export function stepRow(keys: readonly string[], from: number, by: 1 | -1, selectable: (key: string) => boolean = () => true): number {
  for (let at = from < 0 ? 0 : from + by; at >= 0 && at < keys.length; at += from < 0 ? 1 : by) if (selectable(keys[at])) return at
  return from
}
