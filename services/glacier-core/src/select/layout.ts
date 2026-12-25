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
///
/// The app has one more, for iPhone Duo's inner display upright (ov-2098,
/// `appLayoutOf`): from 620 wide and 744 tall, the orchestrator is docked
/// beside the page with the tabs at the foot, 300 wide, or 280 where a column
/// of the system's leaves under 620.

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

/// The system's own edges of a window: the status bar, the home indicator, the camera.
export interface Insets { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number }

/// The smallest window the app docks the orchestrator in with the tabs at the foot, and the least of its width that the
/// system's column may leave: there the page is 280 wide, as the orchestrator is. Shorter than this is a phone, or
/// half of a turned one.
export const UPRIGHT_DOCK = Object.freeze({ width: 620, room: 560, height: DOCK_MIN } as const)
const UPRIGHT: Layout = Object.freeze({ band: 'b', nav: 'tabs', dock: 300, tight: true })
const UPRIGHT_SLIM: Layout = Object.freeze({ ...UPRIGHT, dock: 280 })

/// How much more of one side the system has than of the other. A turned iPhone has the same inset on both, one of them
/// empty; iPhone Duo keeps its status bar and camera on one side alone, and that column is no room for the app.
const more = (one: number, other: number): number => Math.max(0, one - other)

/// The app's layout: the shared table, by the width the system's one-sided column leaves, and the upright Duo's.
export function appLayoutOf(width: number, height: number, insets: Pick<Insets, 'left' | 'right'>): Layout {
  const room = width - Math.abs(insets.left - insets.right)
  if (width < UPRIGHT_DOCK.width || room < UPRIGHT_DOCK.room || room >= DOCK_MIN || height < UPRIGHT_DOCK.height) return layoutOf(room, height)
  return room < UPRIGHT_DOCK.width ? UPRIGHT_SLIM : UPRIGHT
}

/// What each of the app's boxes leaves to the system on its own sides. The one at a window's edge has that side's
/// inset, and no other does; the bottom is the tabs' where they are at the foot. A docked pane is wider by `grow`, so the Duo's column isn't taken from its words.
export interface Edges {
  readonly page: { readonly left: number; readonly right: number; readonly bottom: number }
  readonly pane: { readonly left: number; readonly right: number; readonly grow: number }
  /// The docked pane is at the window's left, not its right.
  readonly paneFirst?: true
}
export function edgesOf(layout: Layout, insets: Omit<Insets, 'top'>): Edges {
  // Navigation at the side has the left edge.
  const left = layout.nav === 'tabs' ? insets.left : 0
  const docked = layout.dock !== null
  return {
    page: { left, right: docked ? 0 : insets.right, bottom: layout.nav === 'tabs' ? 0 : insets.bottom },
    pane: { left: docked ? 0 : left, right: insets.right, grow: docked ? more(insets.right, insets.left) : 0 },
  }
}

/// The same where the system draws the bars (iOS, ov-2091): each page is inside the system's own safe area, its bars'
/// included, so the page's box leaves nothing itself, and neither does a pane laid in the room between the bars. iPhone
/// Duo has its bars in the column at one side, under the status bar. The docked pane goes to the other side, so the tabs
/// reach the edge that column is at.
export function systemEdgesOf(layout: Layout, insets: Pick<Insets, 'left' | 'right'>): Edges {
  const page = { left: 0, right: 0, bottom: 0 }
  if (layout.dock === null) return { page, pane: { left: 0, right: 0, grow: 0 } }
  return insets.right > insets.left
    ? { page, pane: { left: insets.left, right: 0, grow: 0 }, paneFirst: true }
    : { page, pane: { left: 0, right: insets.right, grow: 0 } }
}

/// Whether the page's lists draw a phone's rows (48 px, no id): a phone, or a page as narrow as one beside the pane.
export const narrowPage = (layout: Layout, mode: PaneMode): boolean => layout.dock === null || (layout.tight && mode === 'docked')

/// A list row's height: 48 on a narrow page, 44 under a finger, else 36.
export const rowHeight = (narrow: boolean, touch: boolean): number => (narrow ? 48 : touch ? 44 : 36)
/// The Board's, whose rows are all one height, so each has room for two lines of its title (ov-2092), and Landings' (ov-2093).
export const boardRowHeight = (narrow: boolean, touch: boolean): number => Math.max(40, rowHeight(narrow, touch))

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
