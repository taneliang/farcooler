// A terminal's cells as text, and back again (src/client/ticket-text.ts,
// ov-1613): which line the pointer is on, soft wraps joined, and where each
// character of it sits on screen.

import { describe, expect, it } from 'vitest'

import { type Buffer, logicalLine, spanCells, unitAt, visibleLines } from '../src/client/ticket-text'

const COLUMNS = 10

/// A buffer of rows; a row starting with `+` continues the one above, and a
/// wide character takes two cells.
function buffer(...rows: string[]): Buffer {
  return {
    length: rows.length,
    getLine(y) {
      const row = rows[y]
      if (row === undefined) return undefined
      const cells: { chars: string; width: number }[] = []
      for (const c of row.replace(/^\+/, '')) {
        const wide = c.codePointAt(0)! > 0x2e80
        cells.push({ chars: c, width: wide ? 2 : 1 })
        if (wide) cells.push({ chars: '', width: 0 })
      }
      return {
        isWrapped: row.startsWith('+'),
        getCell: x => {
          const cell = cells[x] ?? { chars: '', width: 1 }
          return { getChars: () => cell.chars, getWidth: () => cell.width }
        },
      }
    },
  }
}

describe('a terminal row as text', () => {
  it('joins the rows a long line wrapped over, from any of them', () => {
    const wrapped = buffer('before', 'see the ov', '+-1613 now', 'after')
    for (const row of [1, 2]) {
      const line = logicalLine(wrapped, COLUMNS, row)!
      expect(line.text.trimEnd()).toBe('see the ov-1613 now')
      expect(line.row).toBe(1)
    }
  })

  it('finds the character under a cell, and the cells of a span, across the wrap', () => {
    const line = logicalLine(buffer('see the ov', '+-1613 now'), COLUMNS, 0)!
    expect(unitAt(line, 0, 8)).toBe(8)
    expect(unitAt(line, 1, 0)).toBe(10)
    expect(spanCells(line, 8, 7)).toEqual({ first: { row: 0, column: 8, width: 1 }, last: { row: 1, column: 4, width: 1 } })
  })

  it('counts a wide character as one character over two cells', () => {
    const line = logicalLine(buffer('漢 ov-7'), COLUMNS, 0)!
    expect(line.text.trimEnd()).toBe('漢 ov-7')
    expect(unitAt(line, 0, 1)).toBe(0)
    expect(unitAt(line, 0, 3)).toBe(2)
  })

  it('counts a character outside the basic plane as the two units Rust counts', () => {
    const line = logicalLine(buffer('😀 ov-7'), COLUMNS, 0)!
    expect(line.text.indexOf('ov-7')).toBe(3)
    expect(unitAt(line, 0, 4)).toBe(4)
  })

  it('answers nothing past the screen', () => {
    expect(logicalLine(buffer('a'), COLUMNS, 4)).toBeUndefined()
    expect(unitAt(logicalLine(buffer('a'), COLUMNS, 0)!, 0, 40)).toBe(-1)
  })

  it('lists the lines on screen once each, one begun above it included', () => {
    const rows = buffer('see the ov', '+-1613 now', 'ov-2', 'ov-3')
    expect(visibleLines(rows, COLUMNS, 1, 2).map(l => l.text.trimEnd())).toEqual(['see the ov-1613 now', 'ov-2'])
  })
})
