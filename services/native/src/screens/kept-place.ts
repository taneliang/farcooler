/// Where a list is, by its rows (ov-1981, ov-2169): the sums of kept-list.tsx. Nothing here is React: the Node tests load it.
///
/// A row is named by its key, and an offset is from the start of the list's content, `before` of which is over the first row.

/// A place in a list: a row, and how far through it (0 to 1, and `into` in points). `lines` are the rows it was among, for
/// when its own goes, or moves away from them. `past` is how far beyond the row's end it is, which only the last row's can be.
export interface Place { line: string; through: number; into: number; past: number; lines: readonly string[]
  /// How tall its row was and how far into it, as it was last read: each new width goes by that, and not by the width before it.
  read?: { tall: number; into: number } }

/// The rows' heights: `known` where every one is, before it is drawn, else as each was last drawn. `top` is where a row
/// that is drawn now starts, undefined for one that isn't.
export interface Rows { lines: readonly string[]; before: number; height(line: string): number | undefined; top?(line: string): number | undefined }

/// A row that was never drawn, passed in a jump, is as tall as those that were. Null until one is.
function usual({ lines, height }: Rows): number | null {
  let sum = 0, count = 0
  for (const line of lines) {
    const tall = height(line)
    if (tall !== undefined) { sum += tall; count++ }
  }
  return count ? sum / count : null
}

/// How far each of the rows that are drawn now is from where the heights before it put it, by the one nearest to `line`. React
/// Native keeps the room of rows it has taken away, and once others arrived before those it goes by the rows' average height,
/// so what is after them is drawn elsewhere (ov-2170). 0 with none drawn, and where it is only rounding.
function slip(rows: Rows, line: string, nearest: boolean): number {
  if (!rows.top) return 0
  const { lines } = rows, from = lines.indexOf(line)
  for (let away = 0; away < (nearest ? lines.length : 1); away++) for (const i of away ? [from - away, from + away] : [from]) {
    const top = i < 0 || i >= lines.length ? undefined : rows.top(lines[i])
    if (top === undefined) continue
    const guess = usual(rows) ?? 0
    let sum = rows.before
    for (let n = 0; n < i; n++) sum += rows.height(lines[n]) ?? guess
    return Math.abs(top - sum) > 1 ? top - sum : 0
  }
  return 0
}

/// The row at `edge` from the start of the content: the first where that is over them all, and the end of the last where it is
/// past them. An inverted list scrolled to its end is there, in the content's padding (ov-2170). Null with none drawn.
export function placeAt(rows: Rows, edge: number): Place | null {
  const place = byHeights(rows, edge)
  const off = place && slip(rows, place.line, true)
  return off ? byHeights(rows, edge - off) : place
}

function byHeights(rows: Rows, edge: number): Place | null {
  const guess = usual(rows)
  if (guess === null) return null
  let at = rows.before, last: Place | null = null
  for (const line of rows.lines) {
    const height = rows.height(line) ?? guess
    if (height > 0) {
      const into = Math.min(height, Math.max(0, edge - at))
      last = { line, through: into / height, into, past: Math.max(0, edge - at - height), lines: rows.lines }
      if (edge < at + height) return last
    }
    at += height
  }
  return last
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
function markOf({ lines }: Pick<Rows, 'lines'>, { line, lines: were }: Place): { line: string; own?: true; end?: true } | null {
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

/// Less than what is under a note's words, which is 35 points, and a line of them.
const LITTLE = 48

/// How a row was drawn: its height, at the width its words had.
export interface Drawn { width: number; height: number }

/// `place` as its own row is laid out again, `was` to `is`. A row that opens, closes or is written in at the width it had
/// does so under its title, so what is read in it stays as far from its top as it was. At a new width its words wrap anew, and
/// the place is as far through them. In an `inverted` list a place counts from the row's foot, and its top is the far edge.
/// Of a row in an inverted list that has little on show, those points stay and not the share: wrapped to more lines, more of it would
/// show, and it would be the first that is read where the next one was (ov-2341).
/// A place kept from before (spots.ts) is a share alone, with no points to go by: `tall` is 0, and it is as far through its row.
/// Not for a row that is stood for by another: its height says nothing of where the place is.
export function resized(rows: Rows, place: Place, was: Drawn | undefined, is: Drawn, inverted: boolean): Place {
  if (!is.height || !markOf(rows, place)?.own) return place
  if (was?.height && Math.abs(was.width - is.width) <= 1) {
    const into = inverted ? Math.max(0, is.height - (was.height - place.into)) : Math.min(is.height, place.into)
    return { ...place, into, through: into / is.height, read: undefined }
  }
  const read = place.read ?? { tall: place.through ? place.into / place.through : was?.height ?? 0, into: place.into }
  const into = inverted && read.tall && read.into < LITTLE && read.into <= read.tall / 2 ? Math.min(is.height, read.into) : place.through * is.height
  return { ...place, into, through: into / is.height, read: read.tall ? read : undefined }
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

/// How many of `lines` are enough to put a list at `place`, or 0 where only all of them are sure to be. Another row that stands for its
/// own comes after it, and may end before what was read, as its own does where the place is `past` it: a list cut there never got to it (ov-2351).
export function enoughFor(lines: readonly string[], place: Place): number {
  return !place.past && markOf({ lines }, place)?.own ? lines.indexOf(place.line) + 1 : 0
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
    if (line === mark.line) return slip(rows, line, false) + at + (mark.own ? place.through * tall : (mark.end ? tall : 0) + place.into) + place.past
    at += tall
  }
  return null
}

/// The offset that brings `line` into view, moving no further than it takes, or null where it is in view. `covered` is
/// what of the view's top is under a header, and `stuck` the rows of the list's sticky heads, by their place in `lines`:
/// the last one before the line stays at the top, over what is there.
export function revealAt(rows: Rows, line: string, { offset, height, covered, stuck }: { offset: number; height: number; covered: number; stuck: readonly number[] }): number | null {
  const index = rows.lines.indexOf(line)
  if (index < 0) return null
  const top = rows.lines.slice(0, index).reduce((sum, each) => sum + (rows.height(each) ?? 0), rows.before)
  const end = top + (rows.height(line) ?? 0)
  const head = stuck.filter(at => at < index).at(-1)
  const over = covered + (head === undefined ? 0 : rows.height(rows.lines[head]) ?? 0)
  if (top < offset + over) return top - over
  return end > offset + height ? end - height : null
}
