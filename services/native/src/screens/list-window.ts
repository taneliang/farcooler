/// The sums of the app's lists. Nothing here is React: the Node tests load it.
///
/// How far past its view the Board's list keeps rows (ov-2088), so that the
/// rows made at once stay within ov-1754's limit on a list of any height. A
/// FlatList keeps `windowSize` views of rows, so a fixed one that suits a phone
/// makes too many on a tablet.

/// services/web/test/browser/budget.json's `domRowsMax`.
export const MOST_ROWS = 120
/// Drawn first, and kept however far the list has scrolled: what fills a tall phone's list.
export const FIRST_ROWS = 16
/// Views of rows at most, the one on the screen among them.
const MOST_VIEWS = 7
/// A row cut by each end of the window, one for rounding, and the head held at the top.
const EXTRA = 4

/// The `windowSize` for a list `height` tall whose lowest row is `least`. Never under the one view on the screen.
export const viewsFor = (height: number, least: number): number =>
  height > 0 ? Math.max(1, Math.min(MOST_VIEWS, (MOST_ROWS - FIRST_ROWS - EXTRA) * least / height)) : 1

/// A list's view: how far it is scrolled, how tall it is, how much of its top is under the header (iOS's, ov-2089), and
/// how tall all its rows are. At rest such a list is scrolled to `-covered`, not 0, and its first row is just below the header.
export interface View { top: number; height: number; covered: number; total: number }
export interface Place { y: number; height: number }

/// Whether any of a row can be read: past the header, and above the view's foot.
export const inView = (row: Place, { top, height, covered }: View): boolean =>
  row.y + row.height > top + covered && row.y < top + height

/// Where to scroll to for a row: near the top of what the header leaves, and never past either end of the rows.
export const offsetFor = (row: Place, { height, covered, total }: View): number =>
  Math.max(-covered, Math.min(row.y - covered - 0.3 * Math.max(0, height - covered - row.height), total - height))
