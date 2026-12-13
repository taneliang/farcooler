/// Where each row of a virtual list sits (ARCHITECTURE.md, "Lists"): rows
/// of one fixed height, or rows measured once drawn and estimated until
/// then. No DOM here; the list component (VirtualList.tsx) asks it which
/// rows a scroll position shows and where to put them.
///
/// Measured heights keep a prefix sum rebuilt from the first changed row,
/// so measuring the rows on screen near the bottom of a 10,000-row thread
/// costs the rows after them, and a fixed-height list costs nothing.

export class Extent {
  private heights: Float64Array
  private offsets: Float64Array
  /// The first row whose offset is out of date.
  private stale = 0
  private count = 0

  constructor(private readonly fixed: number | null, private readonly estimate = fixed ?? 40) {
    this.heights = new Float64Array(0)
    this.offsets = new Float64Array(1)
  }

  /// The list has `count` rows. Rows kept keep their measured heights when
  /// `shift` says how many were added at the start (history paged in).
  resize(count: number, shift = 0): void {
    if (count === this.count && shift === 0) return
    if (this.fixed === null) {
      const heights = new Float64Array(count).fill(this.estimate)
      const keep = Math.max(0, Math.min(this.count, count - shift))
      heights.set(this.heights.subarray(0, keep), shift)
      this.heights = heights
      this.offsets = new Float64Array(count + 1)
      this.stale = 0
    }
    this.count = count
  }

  /// The list's rows are now `next`, and were `was` (each by its key): every
  /// row kept keeps its measured height wherever it moved, so a row added
  /// above the last ones (a thread's new row above its live lines) doesn't
  /// leave a height at the wrong index. O(rows); called when the count changes.
  /// Rows are nearly always added or dropped in one place, so the rows before
  /// and after it are copied whole and only those between are looked up by key.
  remap(was: readonly string[], next: readonly string[]): void {
    if (this.fixed === null) {
      const count = Math.min(was.length, this.count)
      const shared = Math.min(count, next.length)
      let head = 0
      while (head < shared && was[head] === next[head]) head++
      let tail = 0
      while (tail < shared - head && was[count - 1 - tail] === next[next.length - 1 - tail]) tail++
      const heights = new Float64Array(next.length).fill(this.estimate)
      heights.set(this.heights.subarray(0, head))
      heights.set(this.heights.subarray(count - tail, count), next.length - tail)
      const held = new Map<string, number>()
      for (let i = head; i < count - tail; i++) held.set(was[i], this.heights[i])
      if (held.size) for (let i = head; i < next.length - tail; i++) heights[i] = held.get(next[i]) ?? this.estimate
      this.heights = heights
      this.offsets = new Float64Array(next.length + 1)
      this.stale = 0
    }
    this.count = next.length
  }

  get length(): number {
    return this.count
  }

  /// Row `index` measured `height` px. Returns whether anything moved.
  measure(index: number, height: number): boolean {
    if (this.fixed !== null || index >= this.count || this.heights[index] === height) return false
    this.heights[index] = height
    this.stale = Math.min(this.stale, index + 1)
    return true
  }

  heightOf(index: number): number {
    return this.fixed ?? this.heights[index]
  }

  /// The top of row `index`; `offsetOf(length)` is the whole height.
  offsetOf(index: number): number {
    if (this.fixed !== null) return index * this.fixed
    this.settle(index)
    return this.offsets[index]
  }

  get total(): number {
    return this.offsetOf(this.count)
  }

  /// The row at `y` px from the top (the last row past the end).
  indexAt(y: number): number {
    if (this.count === 0) return 0
    if (this.fixed !== null) return Math.max(0, Math.min(this.count - 1, Math.floor(y / this.fixed)))
    this.settle(this.count)
    let low = 0
    let high = this.count - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (this.offsets[mid] <= y) low = mid
      else high = mid - 1
    }
    return low
  }

  /// The rows to draw for a viewport at `top` of `height` px, with
  /// `overscan` px drawn beyond each edge: `[start, end)`.
  window(top: number, height: number, overscan: number): { start: number; end: number } {
    if (this.count === 0) return { start: 0, end: 0 }
    const start = this.indexAt(Math.max(0, top - overscan))
    const end = Math.min(this.count, this.indexAt(top + height + overscan) + 1)
    return { start, end }
  }

  /// The scroll position that shows row `index` whole, from `top` with a
  /// viewport of `height`: unchanged when it already shows.
  reveal(index: number, top: number, height: number): number {
    const at = this.offsetOf(index)
    const bottom = at + this.heightOf(index)
    if (at < top) return at
    if (bottom > top + height) return bottom - height
    return top
  }

  private settle(upTo: number): void {
    if (this.stale > upTo) return
    for (let i = Math.max(1, this.stale); i <= this.count; i++) this.offsets[i] = this.offsets[i - 1] + this.heights[i - 1]
    this.stale = this.count + 1
  }
}
