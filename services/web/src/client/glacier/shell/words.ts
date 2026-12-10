/// Every word the frame says, in the core's voice (R-112): the client draws
/// them and holds none of its own. The app layer gets them from the shared
/// core; the budget check's fixture and the gallery stand in until
/// crates/client carries them.

import type { ThreadWords } from '../components/composer/words'
import type { Screen } from '../route/route'

export interface ShellWords {
  /// Landmarks and the skip link.
  sidebar: string
  page: string
  pane: string
  skip: string
  /// The screens, by name: the sidebar's items, the tab bar's, the palette's.
  screens: Readonly<Record<Screen, string>>
  search: string
  agents: string
  settings: string
  keyboard: string
  /// The pane's title and its controls.
  orchestrator: string
  foldPane: string
  openPane: string
  dockPane: string
  closePane: string
  /// The sidebar's controls.
  hideSidebar: string
  showSidebar: string
  switchWorkspace: string
  back: string
  tabBar: string
  /// The palette's headings and its commands.
  palette: { go: string; agents: string; workspaces: string; window: string; openWorkspace: string; focusComposer: string; tools: string }
  help: { title: string; close: string }
  /// What the keyboard map's rows say, in the order they are listed.
  keys: Readonly<Record<'palette' | 'composer' | 'pane' | 'sidebar' | 'workspace' | 'back' | 'settings' | 'help' | 'region' | 'go', string>>
  /// The runner's item in the sidebar foot, and its palette command.
  runner: string
  /// The one line under Agents offering the workspace's lost terminals (ov-1778).
  lost: (n: number) => string
  /// Tooltip for the Needs you count.
  count: (n: number) => string
  /// The orchestrator pane's own (ov-1743).
  thread: ThreadWords
  /// The Needs you screen's (ov-1755).
  needs: NeedsWords
}

export interface NeedsWords {
  title: string
  /// The list's accessible name.
  label: string
  empty: string
  opening: string
  reply: string
  replyLabel: string
  send: string
  cancel: string
  openTicket: string
  answering: string
  /// Said when an answer was refused and the item came back.
  refused: string
  /// The list's keys, as its tooltip.
  keys: string
  /// An age: `{n}` is the number.
  ages: { now: string; m: string; h: string; d: string }
  /// The tab's title, and with the count in front (`{n}`) while something waits.
  tab: string
  tabCount: string
}

/// How long ago `since` was, in the core's words: "now", "6m", "3h", "2d".
export function ageIn(ages: NeedsWords['ages'], since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000)
  if (!since || minutes < 1) return since ? ages.now : ''
  if (minutes < 60) return ages.m.replace('{n}', String(minutes))
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return ages.h.replace('{n}', String(hours))
  return ages.d.replace('{n}', String(Math.floor(hours / 24)))
}
