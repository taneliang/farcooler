/// The keyboard's row is held by its key, never its index (ARCHITECTURE.md,
/// "Where state lives"): a ticket moving into a group above it, a row added
/// or dropped, or history paged in at the top moves every index below, and
/// an index would then name another entity. The list maps the key to an
/// index each render.

/// Where `key` is among `count` rows. `hint` is where it was last time:
/// checked first, so a list that didn't move costs one comparison; otherwise
/// the rows are scanned (O(rows), as the selector that made them was). A key
/// no longer in the list falls back to the nearest row, the one now at its
/// old place, so J / K go on from where you were; -1 when there is none.
export function indexOfKey(key: string | null, count: number, keyOf: (index: number) => string, hint: number): number {
  if (key === null || count === 0) return -1
  if (hint >= 0 && hint < count && keyOf(hint) === key) return hint
  for (let i = 0; i < count; i++) if (keyOf(i) === key) return i
  return hint < 0 ? -1 : Math.min(hint, count - 1)
}
