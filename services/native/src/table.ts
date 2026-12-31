/// How wide each column of a table is (ov-2268). Worked out from the words
/// rather than measured, so a table has its widths the first time it is drawn
/// and nothing moves as they come. The estimate leans wide: a column narrower
/// than its longest word would break it.

import { linkOf, type Cell, type Span, type Table } from './prose'

/// The text's size, the fixed-width one's, and how many times the phone grows both.
export interface Sizes { size: number; mono: number; scale: number }

/// A cell's side space, between it and the next column.
export const CELL_GAP = 12
/// A column of sentences is at least this wide where there is room, and this wide in a table that scrolls.
const COMFORT = 96, READ = 220

/// How wide a letter is, in ems of the system's font.
const em = (letter: string): number => {
  if (' .,:;\'’!|ijlI'.includes(letter)) return 0.3
  if ('ftr()[]{}/\\-"'.includes(letter)) return 0.4
  if ('mwMW@%—'.includes(letter)) return 0.95
  if (letter >= 'A' && letter <= 'Z') return 0.72
  // Chinese, Japanese and the like, and pictures, are square.
  if ((letter.codePointAt(0) ?? 0) >= 0x2e80) return 1.1
  return 0.6
}

/// What a span draws: its words, and after a link the host it opens.
export const drawn = (span: Span): string => {
  const host = linkOf(span)?.host
  return host ? `${span.text} (${host})` : span.text
}

/// A cell's longest line and longest word that can't be broken, in points.
export function words({ spans }: Cell, { size, mono, scale }: Sizes): { longest: number; line: number } {
  let longest = 0, line = 0, word = 0, run = 0
  const end = (): void => { longest = Math.max(longest, word); word = 0 }
  for (const span of spans) {
    for (const letter of drawn(span)) {
      if (letter === '\n') { end(); line = Math.max(line, run); run = 0; continue }
      const wide = (span.code ? 0.62 * mono : em(letter) * size * (span.strong ? 1.08 : 1)) * scale
      run += wide
      // A line may break after a space, and between two square letters.
      if (letter === ' ') end()
      else if ((letter.codePointAt(0) ?? 0) >= 0x2e80) { end(); longest = Math.max(longest, wide) }
      else word += wide
    }
  }
  end()
  return { longest: longest * 1.04, line: Math.max(line, run) * 1.04 }
}

const sum = (widths: readonly number[]): number => widths.reduce((a, b) => a + b, 0)

/// The columns' widths, each with its gap, in `room` points; `fits` is false for a table that has to scroll.
export function columnWidths(table: Table, room: number, sizes: Sizes): { widths: number[]; fits: boolean } {
  const all = [table.head, ...table.rows]
  const columns = table.head.map((_, i) => {
    const each = all.map(row => words(row[i] ?? { spans: [] }, sizes))
    const gap = i < table.head.length - 1 ? CELL_GAP : 0
    const min = Math.ceil(Math.max(...each.map(one => one.longest))) + gap
    const max = Math.max(min, Math.ceil(Math.max(...each.map(one => one.line))) + gap)
    return { min, max, comfort: Math.max(min, Math.min(max, COMFORT * sizes.scale + gap)) }
  })
  const min = columns.map(column => column.min)
  if (sum(min) > room) return { widths: columns.map(column => Math.max(column.min, Math.min(column.max, Math.ceil(READ * sizes.scale)))), fits: false }
  const max = columns.map(column => column.max)
  if (sum(max) <= room) return { widths: max, fits: true }
  const comfort = columns.map(column => column.comfort)
  // Between the two that the room is between, each column takes its share of the difference.
  const [low, high] = sum(comfort) <= room ? [comfort, max] : [min, comfort]
  const share = (room - sum(low)) / (sum(high) - sum(low))
  return { widths: low.map((width, i) => Math.floor(width + (high[i] - width) * share)), fits: true }
}
