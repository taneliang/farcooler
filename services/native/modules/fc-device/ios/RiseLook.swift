import Foundation

/// One frame of a move (RiseCheck.swift): where the keyboard's top, the box's foot and the conversation's newest end were
/// drawn. Foundation alone, so test/frame-check can run it off a Mac.
struct RiseLook {
  let at: Double
  let top: CGFloat
  let foot: CGFloat
  let newest: CGFloat?
  /// The animations on the box and on every view over it, in words (RiseCheck.swift, ov-2333).
  var moving = ""
  /// How long the looks at all three took, in seconds. What moves goes on meanwhile, so they part by that much at most in the
  /// reading alone: 2.2 points a millisecond at the keyboard's fastest (ov-2338).
  var took = 0.0
}

/// What a move was like, in points. `off` is the most that the box's foot was from its place on the keyboard: over it by as
/// much as it is at rest, and no lower than it is with no keyboard. So `off` says nothing of where that place is: `rest` is how
/// far over the keyboard the box is at rest, less than 0 behind it, and `far` the most that its foot was from the keyboard's
/// top, over or behind it, while the keyboard had it up. `back` is the most it went the other way, and `apart` the most that
/// the conversation moved against the box. The frames are those that the main thread was free to look at.
///
/// `parted` has a line for each frame in which the box was more than 8 points off, or went back by more than 1, which is what
/// testTheBoxRises fails, or more than 1 off and 8.5 from a keyboard that had it up, as it fails too: when it was, how long it took to read,
/// where both were, and what moved the box and all it is in, where that isn't as in the
/// line before (ov-2333).
func riseOf(_ looks: [RiseLook]) -> [String: Any] {
  guard let first = looks.first, let last = looks.last else { return [:] }
  let up = last.top < first.top, high = up ? last : first, low = up ? first : last
  let rest = high.top - high.foot
  var off: CGFloat = 0, far: CGFloat = 0, back: CGFloat = 0, furthest = first.foot
  var parted: [String] = [], moving: String?
  for look in looks {
    let from = look.foot - min(low.foot, look.top - rest), behind = up ? look.foot - furthest : furthest - look.foot
    let held = look.top - rest <= low.foot, over = abs(look.top - look.foot)
    if abs(from) > 8 || behind > 1 || (held && over > 8.5 && abs(from) > 1) {
      func said(_ points: CGFloat) -> String { String(format: "%.1f", Double(points)) }
      parted.append("at \(String(format: "%.3f", look.at - first.at)) s, read in \(String(format: "%.2f", look.took * 1000)) ms, the keyboard's top is at \(said(look.top)) and the box's foot at \(said(look.foot)), \(said(from)) off and \(said(max(0, behind))) back\(look.moving == moving ? "" : ": \(look.moving)")")
      moving = look.moving
    }
    off = max(off, abs(from))
    if held { far = max(far, over) }
    back = max(back, behind)
    furthest = up ? min(furthest, look.foot) : max(furthest, look.foot)
  }
  let between = looks.compactMap { look in look.newest.map { $0 - look.foot } }
  let apart = (between.max() ?? 0) - (between.min() ?? 0)
  return ["up": up, "off": Double(off), "far": Double(far), "back": Double(back), "apart": Double(apart), "rest": Double(rest), "by": Double(abs(last.foot - first.foot)), "frames": looks.count, "parted": parted]
}
