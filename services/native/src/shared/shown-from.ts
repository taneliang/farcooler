/// How much of a ticket's Activity is under its question on the page (ov-2362): the newest lines, with the newest not far
/// down, and the older ones once they are asked for. Nothing here is React: the Node tests load it.

export const SHOWN = 20

/// The first of `lines`, oldest first, that is there. `from` is the line it started at before, so what arrives takes none away,
/// or null for all of them. `had` is a line the page is to come back to, which has to be there.
export function shownFrom(lines: readonly string[], from: string | null | undefined, had: string | undefined): number {
  if (from === null) return 0
  const newest = Math.max(0, lines.length - SHOWN), was = from === undefined ? -1 : lines.indexOf(from), back = had === undefined ? -1 : lines.indexOf(had)
  return Math.min(was < 0 ? newest : was, back < 0 ? Infinity : back)
}
