// Which line of the orchestrator's thread is at the top of its view (ov-2060),
// from what a screen reader is told: each piece of text and where it is. Apart
// from FrameTests.swift, so it needs no Simulator to be tried.

import Foundation

struct Piece: Equatable {
  let text: String
  let frame: CGRect
}

struct Reading: Equatable, CustomStringConvertible {
  /// The thread's row, by its place among the stand-in's eight (src/fixture.ts, SAID and ASKED), which come again and again:
  /// row 0 is the next one after row 7, and not the thread's top.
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

/// Whether words are the conversation's: a row's, or a question's under it. A list's scroll bar and its controls say
/// things too, and go nowhere with the words (ov-2330).
func ofThread(_ text: String) -> Bool {
  rowOf(text) != nil || text.contains(" agent asks: ") || text.contains(" needs your decision: ")
}

/// Whether the thread is at its newest line: its last question is in view, as the one line that a ticket's question has
/// in the chat (src/fixture.ts, `n-permission`).
func atNewest(_ box: CGRect, _ pieces: [Piece]) -> Bool {
  pieces.contains {
    $0.text.contains("agent asks: Allow cargo test") && $0.frame.height > 0 && $0.frame.minY >= box.minY && $0.frame.maxY <= box.maxY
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

/// How the thread in view differs between two looks at the thread, or nil where it is in its place. One pixel is
/// rounding, where every piece is off by the same (ov-2176).
/// Under the conversation, a question's words are held to it too where they are in the thread once: an age may change meanwhile.
func moved(from was: (box: CGRect, pieces: [Piece]), to now: (box: CGRect, pieces: [Piece]), pixel: CGFloat) -> String? {
  guard was.box == now.box else { return "the thread was at \(was.box) and is at \(now.box)" }
  var moves: [CGFloat] = []
  for piece in was.pieces where ofThread(piece.text) && piece.frame != was.box && piece.frame.height > 0 && piece.frame.maxY > was.box.minY && piece.frame.minY < was.box.maxY {
    // The same words come again eight rows on.
    let same = now.pieces.filter { $0.text == piece.text && $0.frame.height > 0 }
    if rowOf(piece.text) == nil, same.count != 1 || was.pieces.filter({ $0.text == piece.text }).count != 1 { continue }
    guard let at = same.min(by: { abs($0.frame.minY - piece.frame.minY) < abs($1.frame.minY - piece.frame.minY) }) else { return "\"\(piece.text.prefix(40))\" is gone" }
    moves += [at.frame.minY - piece.frame.minY, at.frame.maxY - piece.frame.maxY]
  }
  guard let least = moves.min(), let most = moves.max() else { return "no line of the conversation was in view" }
  // Fractions of a point don't add up exactly.
  let slack = pixel / 4
  return most - least <= slack && max(-least, most) <= pixel + slack ? nil : "its lines moved by \(least) to \(most) pt, and a pixel is \(pixel)"
}
