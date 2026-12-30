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
/// `appLayoutOf`): from 620 wide and 744 tall, with the tabs at the foot.
///
/// Where docking would leave its page a phone's width (`tight`), the app has two
/// columns instead (ov-2216): a tab's list, and beside it what was opened from
/// it, or the orchestrator while nothing is (`list`, `columnsOf`). A window too
/// short for tabs at its foot is a phone on its side, and stays as it was.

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
  /// The app's two columns: how wide the list's is where no fold says. What was opened, or the orchestrator, has the
  /// rest. Undefined where the page has one column.
  readonly list?: number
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

/// The smallest window the app has two columns in with the tabs at the foot, and the least of its width that the
/// system's column may leave: there each is 280 wide. Shorter than this is a phone, or half of a turned one.
export const UPRIGHT_DOCK = Object.freeze({ width: 620, room: 560, height: DOCK_MIN } as const)
const UPRIGHT: Layout = Object.freeze({ band: 'b', nav: 'tabs', dock: 300, tight: true, list: 300 })
const UPRIGHT_SLIM: Layout = Object.freeze({ ...UPRIGHT, dock: 280, list: 280 })
/// The shared table's tight layouts, as the app has them. A list is as wide as an iPad's own; from 952 there is more to share.
const COLUMNS: readonly (readonly [shared: Layout, app: Layout])[] = Object.freeze(STEPS.filter(([, { tight }]) => tight)
  .map(([, layout]) => [layout, Object.freeze({ ...layout, list: layout.dock === 360 ? 360 : 320 })] as const))

/// How much more of one side the system has than of the other. A turned iPhone has the same inset on both, one of them
/// empty; iPhone Duo keeps its status bar and camera on one side alone, and that column is no room for the app.
const more = (one: number, other: number): number => Math.max(0, one - other)

/// Whether the system has such a column: iPhone Duo folded either way, and open on its side. Its header has a title's room
/// in it whatever that says, so one title style serves the Duo folded and open (ov-2233).
export const sideColumn = ({ left, right }: Pick<Insets, 'left' | 'right'>): boolean => Math.abs(left - right) >= 1

/// The app's layout: the shared table, by the width the system's one-sided column leaves, and the upright Duo's.
export function appLayoutOf(width: number, height: number, insets: Pick<Insets, 'left' | 'right'>): Layout {
  const room = width - Math.abs(insets.left - insets.right)
  if (width < UPRIGHT_DOCK.width || room < UPRIGHT_DOCK.room || room >= DOCK_MIN || height < UPRIGHT_DOCK.height) {
    const layout = layoutOf(room, height)
    return height > SHORT_MAX ? COLUMNS.find(([shared]) => shared === layout)?.[1] ?? layout : layout
  }
  return room < UPRIGHT_DOCK.width ? UPRIGHT_SLIM : UPRIGHT
}

/// The fold of a display that folds, in the window: the system's own reserved region (screens/fold.ts), with the margin
/// it asks for. `active` while the display is partly folded; open flat, the system lets content cross it.
export interface Fold { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly active: boolean }

/// Where the two columns are. `list` and `gap` are widths from the room's left. `stack` is set while the display is
/// folded across them, as a laptop is: what was opened is then `top` tall over the fold, and the list is under it, with
/// the tabs, where a hand is and a keyboard covers no message box.
export interface Columns { readonly list: number; readonly gap: number; readonly stack: { readonly top: number; readonly gap: number } | null }

/// The least a side of the fold has for it to part the columns: the app's narrowest page.
const SIDE_MIN = 280

/// `room` is what the system's bars leave of the window's width. A fold that runs down it parts the columns. Open flat they
/// meet on its middle, so each has the same margin on both its sides (ov-2228): the region with its margins is 40 wide on an
/// iPhone Duo, and all of it was on the conversation's one side. Partly folded, each ends where the region starts.
export function columnsOf(list: number, room: { readonly left: number; readonly width: number; readonly height: number }, fold: Fold | null): Columns {
  if (fold && fold.height > fold.width) {
    const before = fold.x - room.left, after = room.left + room.width - fold.x - fold.width
    if (before >= SIDE_MIN && after >= SIDE_MIN) return fold.active ? { list: before, gap: fold.width, stack: null } : { list: before + fold.width / 2, gap: 0, stack: null }
  } else if (fold?.active && fold.y >= SIDE_MIN && room.height - fold.y - fold.height >= SIDE_MIN) {
    return { list: room.width, gap: 0, stack: { top: fold.y, gap: fold.height } }
  }
  return { list: Math.min(list, Math.floor(room.width / 2)), gap: 0, stack: null }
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
  const docked = layout.dock !== null && layout.list === undefined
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
  // The two columns are in the page, whose bars reach the window's sides.
  if (layout.dock === null || layout.list !== undefined) return { page, pane: { left: 0, right: 0, grow: 0 } }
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
