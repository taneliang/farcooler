// Which line of the orchestrator's thread is at the top of its view (ov-2060),
// from what a screen reader is told: each piece of text and where it is. Apart
// from FrameTests.swift, so it needs no Simulator to be tried.

import Foundation

struct Piece {
  let text: String
  let frame: CGRect
}

struct Reading: Equatable, CustomStringConvertible {
  /// The thread's row, by its place among the stand-in's eight (src/fixture.ts, SAID and ASKED).
  let row: Int
  /// How far through the row the top of the view is, 0 to 1.
  let through: CGFloat

  var description: String { "row \(row), \(Int((through * 100).rounded()))% through" }
}

/// How each piece of the stand-in's thread starts, by row: one answer is several pieces.
let rowStarts: [[String]] = [
  ["What landed overnight?"],
  ["Two landings overnight", "ov-1907 keeps", "ov-1931 pages", "The push notifications ticket"],
  ["What is waiting on me?"],
  ["The Keystore ticket is waiting"],
  ["Start the next two tickets."],
  ["Started ov-1954"],
  ["Anything else?"],
  ["Nothing new since the last landing"],
]

func rowOf(_ text: String) -> Int? {
  rowStarts.firstIndex { $0.contains { text.hasPrefix($0) } }
}

/// Whether the thread is at its newest line: its last question is in view. On a card that is its detail, the last
/// words before the buttons; beside Needs you the question is one line (src/fixture.ts, `n-permission`).
func atNewest(_ box: CGRect, _ pieces: [Piece]) -> Bool {
  pieces.contains {
    ($0.text.hasPrefix("The command reads and writes only") || $0.text.contains("agent asks: Allow `cargo test"))
      && $0.frame.height > 0 && $0.frame.minY >= box.minY && $0.frame.maxY <= box.maxY
  }
}

/// The row that `line` (a height on the screen) crosses, or the next one down when it falls between two.
func reading(at line: CGFloat, in pieces: [Piece]) -> Reading? {
  // A row's pieces are one after another; the same row comes again eight rows on.
  var rows: [(row: Int, top: CGFloat, bottom: CGFloat)] = []
  for piece in pieces.sorted(by: { $0.frame.minY < $1.frame.minY }) {
    guard piece.frame.height > 0, let row = rowOf(piece.text) else { continue }
    if let last = rows.last, last.row == row {
      rows[rows.count - 1].bottom = max(last.bottom, piece.frame.maxY)
    } else {
      rows.append((row, piece.frame.minY, piece.frame.maxY))
    }
  }
  guard let at = rows.first(where: { $0.bottom > line }) else { return nil }
  return Reading(row: at.row, through: max(0, line - at.top) / (at.bottom - at.top))
}
