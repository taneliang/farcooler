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
/// The app docks nothing this way (ov-2243): its orchestrator is a chat over everything (docs/app-navigation.md). Wherever the web
/// docks, it has two columns instead (`appLayoutOf`): a tab's list, and beside it what was opened from it (`list`,
/// `columnsOf`). It has them on iPhone Duo's inner display upright too (ov-2098), from 620 wide and 744 tall, with the
/// tabs at the foot. A window too short for tabs at its foot is a phone on its side, and has one. Where there is room for the
/// chat too, it has a column of its own after them (`besideOf`, ov-2273).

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
  /// The app's two columns: how wide the list's is where no fold says. What was opened has the rest. Undefined where the
  /// page has one column.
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
const UPRIGHT: Layout = Object.freeze({ band: 'b', nav: 'tabs', dock: null, tight: false, list: 300 })
const UPRIGHT_SLIM: Layout = Object.freeze({ ...UPRIGHT, list: 280 })
/// The shared table's layouts as the app has them. A list is as wide as an iPad's own; from 952 there is more to share.
const COLUMNS: readonly { readonly of: Layout; readonly tall: Layout; readonly short: Layout }[] = Object.freeze(STEPS.filter(([, { dock }]) => dock !== null).map(([, layout]) => {
  const short = Object.freeze({ ...layout, dock: null, tight: false })
  return Object.freeze({ of: layout, short, tall: Object.freeze({ ...short, list: layout.dock! < 360 ? 320 : layout.dock! < 400 ? 360 : 400 }) })
}))

/// Whether the system keeps a column at one side: iPhone Duo's status bar and camera, folded either way, and open on its
/// side. A turned iPhone has the same inset on both, one of them empty. Its header has a title's room
/// in it whatever that says, so one title style serves the Duo folded and open (ov-2233).
export const sideColumn = ({ left, right }: Pick<Insets, 'left' | 'right'>): boolean => Math.abs(left - right) >= 1

/// The narrowest a Mac's window has two columns in (docs/mac-app.md). Narrower it has one, as an iPhone has.
export const MAC_COLUMNS = 760

/// The app's layout: the shared table, by the width the system's one-sided column leaves, and the upright Duo's. `mac` is a
/// window on a Mac, which is dragged to any size: how tall it is has no say in its columns until it is a phone's on its side.
export function appLayoutOf(width: number, height: number, insets: Pick<Insets, 'left' | 'right'>, mac = false): Layout {
  if (mac && width < MAC_COLUMNS) return layoutOf(Math.min(width, DOCK_MIN - 1), height)
  const room = width - Math.abs(insets.left - insets.right)
  if (width < UPRIGHT_DOCK.width || room < UPRIGHT_DOCK.room || room >= DOCK_MIN || height < UPRIGHT_DOCK.height) {
    const layout = layoutOf(room, height)
    return COLUMNS.find(({ of }) => of === layout)?.[height > SHORT_MAX ? 'tall' : 'short'] ?? layout
  }
  return room < UPRIGHT_DOCK.width ? UPRIGHT_SLIM : UPRIGHT
}

/// The chat's own column (ov-2273, docs/app-navigation.md): always the last, with nothing else in it. It is there wherever
/// the navigation, a list, an item and a chat all have at least this, whatever the device. `most` is what the chat grows to.
export const BESIDE = Object.freeze({ list: 320, item: 480, chat: 360, most: 380, /** What the list has once the chat has its most, where that leaves the room. */ wide: 400 } as const)
const BESIDE_RAIL: Layout = Object.freeze({ band: 'e', nav: 'rail', dock: null, tight: false, list: BESIDE.list })
const BESIDE_FULL: Layout = Object.freeze({ ...BESIDE_RAIL, nav: 'full' })
const BESIDE_RAIL_WIDE: Layout = Object.freeze({ ...BESIDE_RAIL, list: BESIDE.wide })
const BESIDE_FULL_WIDE: Layout = Object.freeze({ ...BESIDE_FULL, list: BESIDE.wide })

/// The layout with the chat beside the lists, and how wide the chat is; null where there is no room. `own` is the window's
/// layout without it. The navigation folds to icons where that makes the room, but not a Mac's sidebar, which the person
/// hides. `nav` is what the system's own navigation takes, once it has said: never reckoned as less than the icons, so a bar
/// at the top makes no room that a rail wouldn't.
export function besideOf(own: Layout, width: number, insets: Pick<Insets, 'left' | 'right'>, { mac = false, nav = null }: { mac?: boolean; nav?: number | null } = {}): { readonly layout: Layout; readonly chat: number } | null {
  if (own.list === undefined) return null
  const room = width - insets.left - insets.right - BESIDE.list - BESIDE.item - BESIDE.chat
  const full = nav !== null ? nav > NAV_WIDTH.rail : mac || room >= NAV_WIDTH.full
  const left = room - (nav !== null ? Math.max(NAV_WIDTH.rail, nav) : NAV_WIDTH[full ? 'full' : 'rail'])
  const wide = left >= BESIDE.most - BESIDE.chat + BESIDE.wide - BESIDE.list
  return left < 0 ? null : { layout: full ? wide ? BESIDE_FULL_WIDE : BESIDE_FULL : wide ? BESIDE_RAIL_WIDE : BESIDE_RAIL, chat: Math.min(BESIDE.most, BESIDE.chat + Math.floor(left)) }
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

/// `room` is what the system's bars leave of the window's width. Only a display that is partly folded moves anything
/// (ov-2272): a fold that runs down it parts the columns, each ending where the region starts, and one across it stacks
/// them. Open flat the region is as though it weren't there, and the list is the layout's own width.
export function columnsOf(list: number, room: { readonly left: number; readonly width: number; readonly height: number }, fold: Fold | null): Columns {
  if (fold?.active && fold.height > fold.width) {
    const before = fold.x - room.left, after = room.left + room.width - fold.x - fold.width
    if (before >= SIDE_MIN && after >= SIDE_MIN) return { list: before, gap: fold.width, stack: null }
  } else if (fold?.active && fold.y >= SIDE_MIN && room.height - fold.y - fold.height >= SIDE_MIN) {
    return { list: room.width, gap: 0, stack: { top: fold.y, gap: fold.height } }
  }
  return { list: Math.min(list, Math.floor(room.width / 2)), gap: 0, stack: null }
}

/// What the app's page leaves to the system at its sides. The navigation at the side has the left edge, and the tabs at
/// the foot the bottom one. Where the system draws the bars (iOS, ov-2091) they are in the page, which leaves nothing.
export interface Edges { readonly left: number; readonly right: number; readonly bottom: number }
export const edgesOf = ({ nav }: Layout, insets: Edges): Edges => nav === 'tabs' ? { left: insets.left, right: insets.right, bottom: 0 } : { left: 0, right: insets.right, bottom: insets.bottom }

/// The widest that a chat with the window to itself is read at: Apple's readable width, about 70 letters to a line.
export const READING = 672
/// A page narrower than this is a phone's.
export const PHONE_PAGE = 560

/// Whether the page's lists draw a phone's rows (48 px, no id): a phone, or a page as narrow as one beside the pane.
export const narrowPage = (layout: Layout, mode: PaneMode): boolean => layout.dock === null || (layout.tight && mode === 'docked')

/// A list row's height: 48 on a narrow page, 44 under a finger, else 36.
export const rowHeight = (narrow: boolean, touch: boolean): number => (narrow ? 48 : touch ? 44 : 36)
/// The Board's, whose rows are all one height, so each has room for two lines of its title (ov-2092), and Landings' (ov-2093).
export const boardRowHeight = (narrow: boolean, touch: boolean): number => Math.max(40, rowHeight(narrow, touch))

/// Above this a ticket draws its Brief beside its Activity (ov-1751 §4).
export const BRIEF_BESIDE_MIN = 1441

/// The Board as a table (ov-2357, reports/ov-2318): the width of its list says which columns a row has, whatever the device.
/// Each row also has its dot, its title and its age. A Mac's row is one line at any width. Under a finger a list beside
/// what is opened from it has two: the title and, under it, the key and what the ticket does now (`said`), or a narrower
/// one's title alone, on both (`wrap`).
export interface BoardColumns { readonly key: boolean; readonly now: boolean; readonly agent: boolean; readonly two: 'said' | 'wrap' | null }
const columnsOfBoard = (key: boolean, now: boolean, agent: boolean, two: BoardColumns['two'] = null): BoardColumns => Object.freeze({ key, now, agent, two })
const WIDEST = columnsOfBoard(true, true, true), WIDE = columnsOfBoard(true, true, false), KEYED = columnsOfBoard(true, false, false), TITLED = columnsOfBoard(false, false, false)
/// Each set of columns and the width of list it starts at: where the title, and what the ticket does now, still have a
/// readable width beside the others. A list has a little less than its layout's 360 or 400, as the line at its side is in it.
const BOARD_MAC: readonly (readonly [from: number, columns: BoardColumns])[] = Object.freeze([[790, WIDEST], [670, WIDE], [380, KEYED], [0, TITLED]] as const)
const BOARD_TOUCH: readonly (readonly [from: number, columns: BoardColumns])[] = Object.freeze([
  [890, WIDEST], [726, WIDE], [454, KEYED], [350, columnsOfBoard(false, false, false, 'said')], [0, columnsOfBoard(false, false, false, 'wrap')],
] as const)

/// `scale` is how much larger than usual the person's text is: the larger, the fewer columns.
export function boardColumns(width: number, mac: boolean, scale = 1): BoardColumns {
  const steps = mac ? BOARD_MAC : BOARD_TOUCH, room = width / Math.max(1, scale)
  return (steps.find(([from]) => room >= from) ?? steps[steps.length - 1])[1]
}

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
