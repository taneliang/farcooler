/// Glacier's frame for a browser check's harness page (ov-1510, ov-1742): the
/// page's views are parked until the frame mounts them in its page slot, so
/// every harness built on index.html mounts it first, then sets what the
/// sidebar and header say. No runner is connected: the Agents list is empty.

/// The core's words for the frame (crates/client glacier_shell), as the wasm
/// would answer.
export const FRAME_WORDS = JSON.stringify({
  sidebar: 'Workspace', page: 'Page', pane: 'Orchestrator', skip: 'Skip to the page',
  screens: { home: 'Home', needs: 'Needs you', board: 'Board', plan: 'Plan', landings: 'Landings' },
  search: 'Search', agents: 'Agents', settings: 'Settings', keyboard: 'Keyboard map',
  orchestrator: 'Orchestrator', foldPane: 'Fold the orchestrator', openPane: 'Open the orchestrator', dockPane: 'Dock the orchestrator',
  closePane: 'Close', hideSidebar: 'Hide the sidebar', showSidebar: 'Show the sidebar', switchWorkspace: 'Switch workspace',
  back: 'Back', tabBar: 'Sections',
  palette: { go: 'Go to', agents: 'Agents', workspaces: 'Workspaces', window: 'Window', openWorkspace: 'Open', focusComposer: 'Message the orchestrator' },
  help: { title: 'Keyboard map', close: 'Done' },
  keys: { palette: 'Search', composer: 'Composer', pane: 'Pane', sidebar: 'Sidebar', workspace: 'Workspace', back: 'Back', settings: 'Settings', help: 'Help', region: 'Region', go: 'Go' },
  count: '{n} waiting',
})


import { mountFrame } from '../../src/client/glacier-host'
import { shell, type ShellState } from '../../src/client/shell/store'

export function harnessShell(state: Partial<ShellState> = {}) {
  const none = () => '{"changes":{}}'
  mountFrame(document.getElementById('shell')!, { projections: { agents: none, needs: none }, words: () => FRAME_WORDS })
  shell.set({ screen: 'work', ...state })
  // As app.ts's show() does: the chosen screen, and no other, is showing.
  const screen = shell.read().screen
  for (const id of ['status', 'enroll', 'compare', 'join', 'work']) document.getElementById(id)?.toggleAttribute('hidden', id !== screen)
  return shell
}

export const runnerNamed = (label: string, id = label) => ({ id, label, health: '', runtime: '' })
