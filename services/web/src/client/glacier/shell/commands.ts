/// The palette's commands (ov-1741's CommandPalette, ov-1751 §4: "Cmd+K
/// reaches every screen"). Pure: the shell hands in what is on screen and
/// gets back the list in the order shown, each with the key that does it.
/// Ids are `t:` + a ticket (search.ts), `g:` + a screen, `a:` + an agent, `w:` + a workspace, `h:` + one
/// of the app's own commands (`tools`), or the bare name of a window command. `commandRoute` is the other half: what running an id means.

import type { PaletteCommand } from '../../ui/palette'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { Screen } from '../route/route'
import { chord, GO_KEYS } from './keys'
import type { ShellWords } from './words'

export const SCREEN_ORDER: readonly Screen[] = Object.freeze(['needs', 'board', 'plan', 'landings'] as const)

const GO_ICONS = Object.freeze({
  home: 'house', needs: 'inbox', board: 'kanban', plan: 'route', landings: 'git-merge',
} as const)

const goKey = (screen: Screen): string | null => {
  const key = Object.keys(GO_KEYS).find(k => GO_KEYS[k] === screen)
  return key ? ['G', key.toUpperCase()].join(' ') : null
}

export interface PaletteInput {
  words: ShellWords
  mac: boolean
  /// The screens this window can show: the phone has Home too.
  screens: readonly Screen[]
  agents: readonly Entity<'agent'>[]
  workspaces: readonly { id: string; label: string }[]
  workspace: string
  /// Whether the pane is on screen beside the page, and whether ⌘[ has
  /// somewhere to go.
  paneDocked: boolean
  canGoBack: boolean
  sidebar: boolean
  /// What the app offers that has no screen (ov-1778: the old footer's
  /// Workflow Runs, Commands, Add Runner, Devices, New Terminal), by its own words.
  tools?: readonly Tool[]
}

/// One of the app's commands, run by the host (`ShellProps.onTool`).
export interface Tool {
  id: string
  label: string
  disabled?: boolean
  keys?: string
}

export function paletteCommands(input: PaletteInput): PaletteCommand[] {
  const { words, mac } = input
  const out: PaletteCommand[] = []
  for (const screen of input.screens) {
    out.push({ id: `g:${screen}`, label: words.screens[screen], key: goKey(screen), enabled: true, group: words.palette.go, icon: GO_ICONS[screen] })
  }
  for (const agent of input.agents) {
    out.push({ id: `a:${agent.id}`, label: agent.label, key: null, enabled: true, group: words.palette.agents, status: agent.glyph })
  }
  for (const space of input.workspaces) {
    out.push({ id: `w:${space.id}`, label: space.label, key: null, enabled: space.id !== input.workspace, group: words.palette.workspaces })
  }
  for (const tool of input.tools ?? []) {
    out.push({ id: `h:${tool.id}`, label: tool.label, key: tool.keys ?? null, enabled: !tool.disabled, group: words.palette.tools })
  }
  const window = words.palette.window
  out.push(
    { id: 'composer', label: words.palette.focusComposer, key: chord(mac, 'j'), enabled: true, group: window, icon: 'message-square' },
    { id: 'pane', label: input.paneDocked ? words.foldPane : words.openPane, key: chord(mac, 'j', true), enabled: true, group: window, icon: 'panel-right' },
    { id: 'sidebar', label: input.sidebar ? words.hideSidebar : words.showSidebar, key: chord(mac, '\\'), enabled: true, group: window, icon: 'panel-left' },
    { id: 'back', label: words.back, key: chord(mac, '['), enabled: input.canGoBack, group: window, icon: 'arrow-left' },
    { id: 'workspace', label: words.switchWorkspace, key: chord(mac, 'o'), enabled: input.workspaces.length > 1, group: window, icon: 'chevrons-up-down' },
    { id: 'settings', label: words.settings, key: chord(mac, ','), enabled: true, group: window, icon: 'settings-2' },
    { id: 'help', label: words.keyboard, key: '?', enabled: true, group: window, icon: 'keyboard' },
  )
  return out
}

export type Run =
  | { run: 'go'; screen: Screen }
  | { run: 'ticket'; id: string }
  | { run: 'agent'; id: string }
  | { run: 'workspace'; id: string }
  | { run: 'tool'; id: string }
  | { run: 'window'; id: string }

/// What a palette command id asks for.
export function commandRoute(id: string): Run {
  const at = id.indexOf(':')
  if (at < 0) return { run: 'window', id }
  const head = id.slice(0, at)
  const rest = id.slice(at + 1)
  if (head === 't') return { run: 'ticket', id: rest }
  if (head === 'g') return { run: 'go', screen: rest as Screen }
  if (head === 'a') return { run: 'agent', id: rest }
  if (head === 'w') return { run: 'workspace', id: rest }
  if (head === 'h') return { run: 'tool', id: rest }
  return { run: 'window', id }
}
