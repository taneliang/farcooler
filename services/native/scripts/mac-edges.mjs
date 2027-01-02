// One edge for a column's title, search field and rows, as the Mac run measures it (ov-2343): scripts/mac-shoot.mjs, on
// what scripts/mac-window.swift `read` says, which is in the screen's points.

/// A small title's words are no taller than this. A large one's are over 30.
export const SMALL = 28
const ROW = /^ticket:t-\d+$/, SEARCH = /^Search tickets$/, META = /^ov-\d+ · /

const saying = (held, what) => held.filter(line => line.frame && line.role !== 'AXWindow' && line.words.some(word => what.test(word)))
const highest = lines => lines.sort((a, b) => a.frame[1] - b.frame[1])[0]
const apart = (faults, called, at, from, edge) => { if (Math.abs(at - from) > 1) faults.push(`${called} at ${at}, and ${edge} at ${from}`) }

/// The Board's: `measured` is what was read, for the log.
export function boardEdges(held) {
  const faults = [], rows = saying(held, ROW), search = saying(held, SEARCH)[0]
  if (!search || !rows.length) return { faults: [`no ${search ? 'row' : 'search field'} to measure`], measured: null }
  const [x, y, wide, tall] = search.frame
  // The sidebar has a "Board" too, which is not over the field.
  const title = highest(saying(held, /^Board$/).filter(({ frame }) => frame[1] < y && Math.abs(frame[0] - x) <= 60))
  const row = Math.min(...rows.map(({ frame }) => frame[0])), end = Math.max(...rows.map(({ frame }) => frame[0] + frame[2]))
  if (!title) faults.push('no title over the search field')
  else {
    apart(faults, 'the title starts', title.frame[0], row, 'the rows')
    if (title.frame[3] > SMALL) faults.push(`the title is a large one, ${title.frame[3]} tall`)
  }
  apart(faults, 'the search field starts', x, row, 'the rows')
  apart(faults, 'the search field ends', x + wide, end, 'the rows')
  return { faults, measured: { title: title?.frame, search: search.frame, rows: [row, end], field: tall } }
}

/// An opened ticket's title, and the line under it.
export function ticketEdges(held, title) {
  const head = highest(saying(held, title)), under = highest(saying(held, META))
  if (!head || !under) return { faults: [`no ${head ? 'line under the ticket\'s title' : 'ticket title'} to measure`], measured: null }
  const faults = []
  apart(faults, 'the ticket\'s title starts', head.frame[0], under.frame[0], 'the line under it')
  return { faults, measured: { title: head.frame, under: under.frame } }
}
