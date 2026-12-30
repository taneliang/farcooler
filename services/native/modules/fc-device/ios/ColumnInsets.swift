/// What a column's stack of pages adds to its safe area (ov-2234, ov-2240). iOS gives a column the whole window's edges,
/// and every scrolling part in it sets its bar, and its content, in by them. So a list beside the system's column across
/// the display had its bar 84 points in from its own edge. A column keeps clear only of a side it reaches.
///
/// Set on the stack (TitleEdge.swift), so it is said once for all that a column draws. Foundation alone, so
/// test/column-insets.test.mjs can run it off a Mac.
///
/// `minX` and `maxX` are the column's in a window `width` wide, `safe` is its safe area as it is, with `own` in it, and
/// `own` what it added before. The answer is what to add from now on: what takes the system's off a side the column
/// doesn't reach, and nothing on one it does.
func columnInsets(minX: Double, maxX: Double, width: Double, safe: (left: Double, right: Double), own: (left: Double, right: Double)) -> (left: Double, right: Double) {
  (minX > 1 ? own.left - safe.left : 0, maxX < width - 1 ? own.right - safe.right : 0)
}
