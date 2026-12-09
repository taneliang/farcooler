/// The keyboard map (ov-1746 §4, drawn in ov-1751 §4) as one pure function
/// of a key press, so it is tested without a browser. ⌘ is Ctrl on Windows
/// and Linux.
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

import type { Screen } from '../route/route'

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

/// Where a key press came from: a text field, a terminal, or the page.
export function contextOf(target: EventTarget | null): Context {
  const node = target instanceof Element ? target : null
  if (!node) return 'page'
  if (node.closest('.xterm')) return 'terminal'
  if (node.closest(['input', 'textarea', 'select', '[contenteditable=""]', '[contenteditable="true"]'].join(','))) return 'field'
  return 'page'
}

/// A chord as it reads on `mac`: ⌘K, or Ctrl+K elsewhere.
export function chord(mac: boolean, key: string, shift = false): string {
  const shown = key.length === 1 ? key.toUpperCase() : key
  return mac ? ['⌘', shift ? '⇧' : '', shown].join('') : ['Ctrl+', shift ? 'Shift+' : '', shown].join('')
}
