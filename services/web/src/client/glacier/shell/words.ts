/// Every word the frame says, in the core's voice (R-112): the client draws
/// them and holds none of its own. The app layer gets them from the shared
/// core; the budget check's fixture and the gallery stand in until
/// crates/client carries them.

import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { Screen } from '../route/route'
import type { NeedsWords } from '@farcooler/glacier-core/select/needs'

export type { NeedsWords }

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
  /// The tab bar's fifth item, and the sheet it opens: Plan, Agents, the runner and Settings.
  more: string
  /// The palette's headings and its commands.
  palette: { go: string; tickets: string; agents: string; workspaces: string; window: string; openWorkspace: string; focusComposer: string; tools: string }
  help: { title: string; close: string; rebind: string }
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
