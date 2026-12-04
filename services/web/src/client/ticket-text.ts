/// A terminal's cells as text, and back again (ov-1613). A key may wrap onto
/// the next row, so a line here is the whole soft-wrapped line, and each of its
/// UTF-16 units (what the Rust core counts) remembers the cells it is drawn in.
///
/// `Buffer` is the part of xterm's `IBuffer` this reads, so a test can play it.

export interface Buffer {
  readonly length: number
  getLine(y: number): {
    readonly isWrapped: boolean
    getCell(x: number): { getChars(): string; getWidth(): number } | undefined
  } | undefined
}

export interface Cell {
  /// A row of the buffer, not of the screen.
  row: number
  column: number
  width: number
}

export interface Line {
  /// The buffer row it begins on.
  row: number
  text: string
  /// One per UTF-16 unit of `text`.
  cells: Cell[]
}

/// How many rows a line is followed either way. Output wraps constantly, but
/// no key sits a screenful into one line.
const WALK = 50

export function logicalLine(buffer: Buffer, columns: number, row: number): Line | undefined {
  if (!buffer.getLine(row)) return undefined
  let first = row
  while (first > 0 && row - first < WALK && buffer.getLine(first)!.isWrapped) first--
  const line: Line = { row: first, text: '', cells: [] }
  for (let y = first; y - row < WALK; y++) {
    const at = buffer.getLine(y)
    if (!at || (y > first && !at.isWrapped)) break
    for (let x = 0; x < columns; x++) {
      const cell = at.getCell(x)
      // A wide character's second cell holds nothing of its own.
      if (!cell || cell.getWidth() === 0) continue
      const chars = cell.getChars() || ' '
      line.text += chars
      for (let unit = 0; unit < chars.length; unit++) line.cells.push({ row: y, column: x, width: cell.getWidth() })
    }
  }
  return line
}

/// The UTF-16 offset in `line` of the character drawn at a cell, or -1.
export function unitAt(line: Line, row: number, column: number): number {
  return line.cells.findIndex(c => c.row === row && column >= c.column && column < c.column + c.width)
}

/// The cells a span of `line` starts and ends in.
export function spanCells(line: Line, start: number, length: number): { first: Cell; last: Cell } {
  return { first: line.cells[start]!, last: line.cells[start + length - 1]! }
}

/// The lines showing in `rows` rows from `top`, each once.
export function visibleLines(buffer: Buffer, columns: number, top: number, rows: number): Line[] {
  const lines: Line[] = []
  for (let y = top; y < top + rows; y++) {
    // A wrapped row below the top is part of a line already listed.
    if (y > top && buffer.getLine(y)?.isWrapped) continue
    const line = logicalLine(buffer, columns, y)
    if (line) lines.push(line)
  }
  return lines
}

/// Whether `text` holds anything shaped like a key around `unit`, or anywhere
/// without one: asked before the runner's tickets are, so resting the pointer
/// on ordinary output reads nothing.
export function mayHoldKey(text: string, unit?: number): boolean {
  for (const found of text.matchAll(/[A-Za-z0-9]+-[0-9]+/g)) {
    if (unit === undefined || (unit >= found.index && unit < found.index + found[0].length)) return true
  }
  return false
}
