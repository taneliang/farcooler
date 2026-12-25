/// Where a list is, by its rows (ov-1981, ov-2169): the sums of kept-list.tsx. Nothing here is React: the Node tests load it.
///
/// A row is named by its key, and an offset is from the start of the list's content, `before` of which is over the first row.

/// A place in a list: a row, and how far through it (0 to 1). `lines` are the rows it was among, for when its own goes.
export interface Place { line: string; through: number; lines: readonly string[] }

/// The rows' heights: `known` where every one is, before it is drawn, else as each was last drawn.
export interface Rows { lines: readonly string[]; before: number; height(line: string): number | undefined }

/// A row that was never drawn, passed in a jump, is as tall as those that were. Null until one is.
function usual({ lines, height }: Rows): number | null {
  let sum = 0, count = 0
  for (const line of lines) {
    const tall = height(line)
    if (tall !== undefined) { sum += tall; count++ }
  }
  return count ? sum / count : null
}

/// The row at `edge` from the start of the content: the first where that is over them all. Null past the last, or with none drawn.
export function placeAt(rows: Rows, edge: number): Place | null {
  const guess = usual(rows)
  if (guess === null) return null
  let at = rows.before
  for (const line of rows.lines) {
    const height = rows.height(line) ?? guess
    if (height > 0 && edge < at + height) return { line, through: Math.max(0, edge - at) / height, lines: rows.lines }
    at += height
  }
  return null
}

/// Whether every row before `place` has been drawn, so where it is now is known and no guess.
export function drawnTo({ lines, height }: Rows, { line: to }: Place): boolean {
  for (const line of lines) {
    if (line === to) return true
    if (height(line) === undefined) return false
  }
  return true
}

/// How far from the start of the content `place` is now. When its row has gone, the next of its old neighbours still here
/// is where it was, or the end of the one before. Null when none of them is left.
export function edgeOf(rows: Rows, place: Place): number | null {
  const guess = usual(rows) ?? 0
  const tops = new Map<string, number>()
  let at = rows.before
  for (const line of rows.lines) {
    tops.set(line, at)
    at += rows.height(line) ?? guess
  }
  const tall = (line: string): number => rows.height(line) ?? guess
  const own = tops.get(place.line)
  if (own !== undefined) return own + place.through * tall(place.line)
  const was = place.lines.indexOf(place.line)
  for (const line of place.lines.slice(was + 1)) if (tops.has(line)) return tops.get(line)!
  for (const line of place.lines.slice(0, Math.max(0, was)).reverse()) if (tops.has(line)) return tops.get(line)! + tall(line)
  return null
}
