import Foundation

/// One of the animations that the keyboard's top is in, as Core Animation has it (KeyboardLine.swift reads them).
struct KeyboardMove {
  /// UIKit's keyboard is a spring. `velocity` is of the whole way, a second.
  struct Spring { let mass, stiffness, damping, velocity: Double }
  let from, to: Double
  /// Added to where the view is, as UIKit's own are, and not in place of it.
  let additive: Bool
  let elapsed, duration: Double
  let spring: Spring?
  /// The timing's two control points; none is even.
  let bend: (x1: Double, y1: Double, x2: Double, y2: Double)?

  var left: Double { max(0, duration - elapsed) }

  /// How much of the way it has gone `seconds` from now.
  func gone(in seconds: Double) -> Double {
    let at = elapsed + seconds
    if at >= duration { return 1 }
    let part = bent(max(0, at) / duration)
    guard let spring else { return part }
    let t = part * duration, pull = (spring.stiffness / spring.mass).squareRoot()
    let held = spring.damping / (2 * (spring.stiffness * spring.mass).squareRoot())
    // Core Animation has a spring that is held more than it needs to be as one that is held just enough.
    if held >= 1 { return 1 - (1 + (pull - spring.velocity) * t) * exp(-t * pull) }
    let swing = pull * (1 - held * held).squareRoot()
    return 1 - exp(-t * held * pull) * (cos(swing * t) + (held * pull - spring.velocity) / swing * sin(swing * t))
  }

  private func bent(_ part: Double) -> Double {
    guard let bend else { return part }
    func on(_ a: Double, _ b: Double, _ t: Double) -> Double { 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t }
    var low = 0.0, high = 1.0
    for _ in 0..<30 {
      let t = (low + high) / 2
      if on(bend.x1, bend.x2, t) < part { low = t } else { high = t }
    }
    return on(bend.y1, bend.y2, (low + high) / 2)
  }
}

/// Where the keyboard's top is `seconds` from now, of one that ends at `top`.
func keyboardTop(_ top: Double, _ moves: [KeyboardMove], in seconds: Double) -> Double {
  moves.reduce(top) { at, move in
    let own = move.from + (move.to - move.from) * move.gone(in: seconds)
    return move.additive ? at + own : own
  }
}

/// How far to move a page at each step of the keyboard's way, evenly over `seconds`, so that its foot is on the keyboard from
/// when that reaches it (ov-2322). `foot` is where the page's foot is with no keyboard, and `lifted` how much higher it was
/// laid out. Nil where nothing moves.
///
/// The foot isn't the window's: under it are the home indicator's room, and on a ticket the tab bar and the strip. So the
/// keyboard goes some way before it is there, and the page's way is shorter. In UIKit's animation the page would take as long
/// over it as the keyboard, leave before it was met, and be up to 30 points from it on the way in the chat, and 80 on a ticket.
func pageMoves(foot: Double, lifted: Double, top: Double, _ moves: [KeyboardMove]) -> (by: [Double], seconds: Double)? {
  let seconds = moves.map(\.left).max() ?? 0
  guard seconds > 0 else { return nil }
  // Sixteen for each frame of the fastest screen: between two it goes evenly, which cuts the corner where the keyboard reaches
  // it. That is at most 0.3 points, and with four it was up to 1.1 (ov-2333).
  let steps = max(1, Int((seconds * 1920).rounded(.up)))
  return ((0...steps).map { lifted - max(0, foot - keyboardTop(top, moves, in: seconds * Double($0) / Double(steps))) }, seconds)
}
