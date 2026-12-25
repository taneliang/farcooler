/// Where a list is, by its rows (ov-1981, ov-2169): the sums of kept-list.tsx. Nothing here is React: the Node tests load it.
///
/// A row is named by its key, and an offset is from the start of the list's content, `before` of which is over the first row.

/// A place in a list: a row, and how far through it (0 to 1, and `into` in points). `lines` are the rows it was among, for
/// when its own goes, or moves away from them.
export interface Place { line: string; through: number; into: number; lines: readonly string[] }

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
    if (height > 0 && edge < at + height) {
      const into = Math.max(0, edge - at)
      return { line, through: into / height, into, lines: rows.lines }
    }
    at += height
  }
  return null
}

/// The most of `lines` that are still in the order they were in: those that stayed, where the others came from elsewhere.
function stayed(lines: readonly string[], now: Map<string, number>): string[] {
  // The longest rising run of where they are now: `ends[n]` is the lowest end of one of n + 1 rows, `under` the row before each.
  const at = lines.flatMap(line => now.get(line) ?? []), ends: number[] = [], under: number[] = []
  at.forEach((place, i) => {
    let low = 0, high = ends.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (at[ends[middle]] < place) low = middle + 1
      else high = middle
    }
    under[i] = low ? ends[low - 1] : -1
    ends[low] = i
  })
  const here = lines.filter(line => now.has(line)), kept: string[] = []
  for (let i = ends.at(-1) ?? -1; i >= 0; i = under[i]) kept.push(here[i])
  return kept.reverse()
}

/// The row that says where `place` is now. Its own, while that is where it was among the others. One that has gone, or has
/// itself moved among them (a ticket that changes group), is stood for by the next that stayed, else by the `end` of the one
/// before: what was read round it is still there. Null with none of them left.
function markOf({ lines }: Rows, { line, lines: were }: Place): { line: string; own?: true; end?: true } | null {
  if (lines === were) return { line, own: true }
  const now = new Map(lines.map((each, i) => [each, i]))
  const others = stayed(were.filter(each => each !== line), now)
  // Where it could as well be the other row that moved, as when two change places, the list stays still.
  if (now.has(line) && (!others.length || stayed(were, now).length > others.length)) return { line, own: true }
  const was = new Map(were.map((each, i) => [each, i])), from = was.get(line) ?? -1
  const next = others.find(each => was.get(each)! > from)
  if (next !== undefined) return { line: next }
  return others.length ? { line: others.at(-1)!, end: true } : null
}

/// How a row was drawn: its height, at the width its words had.
export interface Drawn { width: number; height: number }

/// `place` as its own row is laid out again, `was` to `is`. A row that opens, closes or is written in at the width it had
/// does so under its title, so what is read in it stays as far from its top as it was. At a new width its words wrap anew, and
/// the place is as far through them. In an `inverted` list a place counts from the row's foot, and its top is the far edge.
/// Not for a row that is stood for by another: its height says nothing of where the place is.
export function resized(rows: Rows, place: Place, was: Drawn | undefined, is: Drawn, inverted: boolean): Place {
  if (!is.height || !markOf(rows, place)?.own) return place
  const into = !was?.height || Math.abs(was.width - is.width) > 1 ? place.through * is.height
    : inverted ? Math.max(0, is.height - (was.height - place.into)) : Math.min(is.height, place.into)
  return { ...place, into, through: into / is.height }
}

/// Whether every row before `place` has been drawn, so where it is now is known and no guess.
export function drawnTo(rows: Rows, place: Place): boolean {
  const mark = markOf(rows, place)
  if (!mark) return true
  for (const line of rows.lines) {
    if (line === mark.line && !mark.end) return true
    if (rows.height(line) === undefined) return false
    if (line === mark.line) return true
  }
  return true
}

/// Whether the rows before `line` are the ones that were there. What comes after it doesn't move it.
export function sameBefore(line: string, were: readonly string[], lines: readonly string[]): boolean {
  if (were === lines) return true
  for (let i = 0; i < lines.length && lines[i] === were[i]; i++) if (lines[i] === line) return true
  return false
}

/// Where `place` is now, from the start of the content. Stood for by another row, it is as far into that as it was into its own,
/// so a list whose row went from under the reader doesn't scroll. Null with none of its rows left.
export function edgeOf(rows: Rows, place: Place): number | null {
  const mark = markOf(rows, place)
  if (!mark) return null
  const guess = usual(rows) ?? 0
  let at = rows.before
  for (const line of rows.lines) {
    const tall = rows.height(line) ?? guess
    if (line === mark.line) return at + (mark.own ? place.through * tall : (mark.end ? tall : 0) + place.into)
    at += tall
  }
  return null
}
