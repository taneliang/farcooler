/// The window's frame as pure functions (ov-2025, ov-1910's five bands), so
/// the widths, the height rule, the pane's modes and the row heights are
/// unit-tested without a window. services/native's shared Frame draws them on
/// the web, Android and iOS; nothing else decides a width.
///
/// | Band | Window | Navigation | The orchestrator |
/// |---|---|---|---|
/// | a | under 560 | tabs at the foot | full screen |
/// | b | 560–759 | tabs; the rail from 744, or under 480 tall | full screen; docked from 744, 340 wide |
/// | c | 760–1023 | the 72 px rail | docked, 340 wide, 360 from 952 |
/// | d | 1024–1279 | the rail | docked, 360 wide, 400 from 1100 |
/// | e | 1280 and up | the full sidebar | docked, 456 wide |

import type { PaneMode, UiState } from '../store/store'

export type Band = 'a' | 'b' | 'c' | 'd' | 'e'

export interface Layout {
  readonly band: Band
  /// Tabs at the foot, a rail of icons at the side, or the full sidebar.
  readonly nav: 'tabs' | 'rail' | 'full'
  /// The width of the orchestrator docked beside the page, or null where it opens full screen.
  readonly dock: number | null
  /// The page is a phone's width (under 560) while the orchestrator is docked beside it.
  readonly tight: boolean
}

/// The narrowest window the orchestrator is docked in: the smallest iPad, upright.
export const DOCK_MIN = 744
/// A shorter window than this has no height for tabs at the foot (a phone on its side).
export const SHORT_MAX = 479

/// How wide the navigation at the side is: tokens.css's --sidebar-rail-w and --sidebar-w, which the web draws (a test holds them equal).
export const NAV_WIDTH = Object.freeze({ rail: 72, full: 232 } as const)

/// Each layout and the width it starts at. The same object for every size
/// that draws the same, so a window being dragged draws only at an edge.
const STEPS: readonly (readonly [from: number, layout: Layout])[] = Object.freeze([
  [1280, Object.freeze({ band: 'e', nav: 'full', dock: 456, tight: false })],
  [1100, Object.freeze({ band: 'd', nav: 'rail', dock: 400, tight: false })],
  [1024, Object.freeze({ band: 'd', nav: 'rail', dock: 360, tight: false })],
  [1000, Object.freeze({ band: 'c', nav: 'rail', dock: 360, tight: false })],
  [952, Object.freeze({ band: 'c', nav: 'rail', dock: 360, tight: true })],
  [760, Object.freeze({ band: 'c', nav: 'rail', dock: 340, tight: true })],
  [DOCK_MIN, Object.freeze({ band: 'b', nav: 'rail', dock: 340, tight: true })],
  [560, Object.freeze({ band: 'b', nav: 'tabs', dock: null, tight: false })],
  [0, Object.freeze({ band: 'a', nav: 'tabs', dock: null, tight: false })],
] as const)
const SHORT_B: Layout = Object.freeze({ band: 'b', nav: 'rail', dock: null, tight: false })

export function layoutOf(width: number, height: number): Layout {
  const layout = (STEPS.find(([from]) => width >= from) ?? STEPS[STEPS.length - 1])[1]
  // The height rule is for a phone on its side, which is never under 560 wide; a narrower short window is a split.
  return layout.nav === 'tabs' && layout.band === 'b' && height <= SHORT_MAX ? SHORT_B : layout
}

/// Whether the page's lists draw a phone's rows (48 px, no id): a phone, or a page as narrow as one beside the pane.
export const narrowPage = (layout: Layout, mode: PaneMode): boolean => layout.dock === null || (layout.tight && mode === 'docked')

/// A list row's height: 48 on a narrow page, 44 under a finger, else 36.
export const rowHeight = (narrow: boolean, touch: boolean): number => (narrow ? 48 : touch ? 44 : 36)

/// Above this a ticket draws its Brief beside its Activity (ov-1751 §4).
export const BRIEF_BESIDE_MIN = 1441

/// How the sidebar is drawn: whole, or folded to icons (the tab bar replaces
/// it on a phone).
export type SidebarMode = 'full' | 'rail' | 'none'

export function sidebarMode(layout: Layout, folded = false): SidebarMode {
  if (layout.nav === 'tabs') return 'none'
  return layout.nav === 'full' && !folded ? 'full' : 'rail'
}

/// What the pane is right now. Under 744 px, and on a first run, it has the
/// whole panel. From 744 it is docked beside the page, unless the person
/// folded it or the page needs the width (the Terminal tab); folded, it can
/// be opened as a sheet over the page.
export function paneMode(ui: Pick<UiState, 'paneHome' | 'sheet' | 'paneHold'>, layout: Layout, firstRun: boolean): PaneMode {
  if (firstRun || layout.dock === null) return 'takeover'
  if (ui.sheet) return 'overlay'
  return ui.paneHold ? 'collapsed' : ui.paneHome ?? 'docked'
}
