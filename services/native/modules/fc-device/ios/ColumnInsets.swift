/// What a column's stack of pages adds to its safe area (ov-2234, ov-2240, ov-2284). iOS gives a column the whole window's
/// edges, and every scrolling part in it sets its bar, and its content, in by them. So a list beside the system's column
/// across the display had its bar 84 points in from its own edge. A column keeps clear only of a side it reaches.
///
/// Set on the stack (TitleEdge.swift), so it is said once for all that a column draws. Foundation alone, so
/// test/column-insets.test.mjs can run it off a Mac.
///
/// `minX` and `maxX` are the column's in a window `width` wide, `window` is that window's safe area, `safe` is the stack's
/// own as it reads now, and `own` what it added before. The answer is what to add from now on: on a side the column doesn't
/// reach, what takes off the window's, and nothing on a side it does.
///
/// The window's is what is taken off, since the stack's own reading can't be counted on (ov-2284): read before the stack
/// has been given its insets it says 0, the answer was to add nothing, and the bar and the search field stayed set in.
/// Where the window has nothing at a side, what the stack reads there is all the system's to take off, as before.
func columnInsets(minX: Double, maxX: Double, width: Double, window: (left: Double, right: Double), safe: (left: Double, right: Double), own: (left: Double, right: Double)) -> (left: Double, right: Double) {
  func added(_ reaches: Bool, _ window: Double, _ safe: Double, _ own: Double) -> Double {
    reaches ? 0 : window > 0 ? -window : min(0, own - safe)
  }
  return (added(minX <= 1, window.left, safe.left, own.left), added(maxX >= width - 1, window.right, safe.right, own.right))
}
