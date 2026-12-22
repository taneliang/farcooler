/// The ticket page's words, in the core's voice (R-112): crates/client
/// glacier_ticket.rs `words()`. `{key}` and the like mark where values go.

export interface TicketWords {
  /// The tabs' and the Activity list's accessible names.
  tabs: string
  activity: string
  stop: string
  stopTip: string
  more: string
  loading: string
  empty: string
  /// The composer's placeholder: with an agent running, and without one.
  message: string
  note: string
  send: string
  notSent: string
  retry: string
  notAdded: string
  /// What a call answered, when its line is open.
  output: string
  terminal: { none: string; bar: string; typing: string }
  /// A terminal's own page (an agent with no ticket): its tabs, its Activity before the first read and with no rows, and its composer.
  terminalPage: { activity: string; terminal: string; loading: string; empty: string; message: string; tabs: string; log: string; typingShell: string; bar: string }
  copied: string
  menu: { worktree: string; files: string; runs: string; rename: string; close: string; copy: string }
  rename: { title: string; field: string; save: string }
  close: { title: string; save: string; body: string }
  done: string
  open: string
}

export const fill = (words: string, values: Readonly<Record<string, string | number>>): string =>
  words.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : whole))
