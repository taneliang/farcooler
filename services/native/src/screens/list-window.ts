/// How far past its view the Board's list keeps rows (ov-2088), so that the
/// rows made at once stay within ov-1754's limit on a list of any height. A
/// FlatList keeps `windowSize` views of rows, so a fixed one that suits a phone
/// makes too many on a tablet. Nothing here is React: the Node tests load it.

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
