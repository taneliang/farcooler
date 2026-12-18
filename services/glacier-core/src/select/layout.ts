/// The window's frame as pure functions (ov-1751 §2 and §4), so the widths,
/// the pane's four modes and the keyboard's meaning for them are unit-tested
/// without a browser. The shell reads the window's width and everything
/// else follows from these. glacier.css draws the same widths with media
/// queries.

import type { PaneMode, State, UiState } from '../store/store'

/// 1280 and up: the full sidebar. 1100 to 1279: the sidebar folds to its
/// 72 px rail. Above 680 and below 1100: the rail, and the pane starts
/// collapsed (ov-1746's rule). 680 and below: a phone, with a tab bar.
export type Viewport = 'phone' | 'compact' | 'rail' | 'full'

export const PHONE_MAX = 680
export const COMPACT_MAX = 1099
export const RAIL_MAX = 1279

export function viewportOf(width: number): Viewport {
  if (width <= PHONE_MAX) return 'phone'
  if (width <= COMPACT_MAX) return 'compact'
  if (width <= RAIL_MAX) return 'rail'
  return 'full'
}

/// Above this a ticket draws its Brief beside its Activity (ov-1751 §4).
export const BRIEF_BESIDE_MIN = 1441

/// How the sidebar is drawn: whole, or folded to icons (the tab bar replaces
/// it on a phone).
export type SidebarMode = 'full' | 'rail' | 'none'

export function sidebarMode(viewport: Viewport, folded = false): SidebarMode {
  if (viewport === 'phone') return 'none'
  return viewport === 'full' && !folded ? 'full' : 'rail'
}

/// What the pane is right now. A phone and a first run give the pane the
/// whole panel. A sheet is open over the page. Otherwise the pane is as the
/// person left it, docked unless they folded it, except where it can't be:
/// under 1100 px there is no room beside the page, and a screen that holds
/// the width (the Terminal tab) has it folded while it is shown.
export function paneMode(ui: Pick<UiState, 'paneHome' | 'sheet' | 'paneHold'>, viewport: Viewport, firstRun: boolean): PaneMode {
  if (firstRun || viewport === 'phone') return 'takeover'
  if (ui.sheet) return 'overlay'
  if ((ui.paneHome ?? 'docked') === 'docked' && (viewport === 'compact' || ui.paneHold)) return 'collapsed'
  return ui.paneHome ?? 'docked'
}

export const paneModeOf = (viewport: Viewport, firstRun: boolean) => (state: State): PaneMode => paneMode(state.ui, viewport, firstRun)
