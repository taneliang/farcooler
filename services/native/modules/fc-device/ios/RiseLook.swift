import Foundation

/// One frame of a move (RiseCheck.swift): where the keyboard's top, the box's foot and the conversation's newest end were
/// drawn. Foundation alone, so test/frame-check can run it off a Mac.
struct RiseLook {
  let at: Double
  let top: CGFloat
  let foot: CGFloat
  let newest: CGFloat?
}

/// What a move was like, in points. `off` is the most that the box's foot was from its place on the keyboard: over it by as
/// much as it is at rest, and no lower than it is with no keyboard. So `off` says nothing of where that place is: `rest` is how
/// far over the keyboard the box is at rest, less than 0 behind it, and `far` the most that its foot was from the keyboard's
/// top, over or behind it, while the keyboard had it up. `back` is the most it went the other way, and `apart` the most that
/// the conversation moved against the box. The frames are those that the main thread was free to look at.
func riseOf(_ looks: [RiseLook]) -> [String: Any] {
  guard let first = looks.first, let last = looks.last else { return [:] }
  let up = last.top < first.top, high = up ? last : first, low = up ? first : last
  let rest = high.top - high.foot
  var off: CGFloat = 0, far: CGFloat = 0, back: CGFloat = 0, furthest = first.foot
  for look in looks {
    off = max(off, abs(look.foot - min(low.foot, look.top - rest)))
    if look.top - rest <= low.foot { far = max(far, abs(look.top - look.foot)) }
    back = max(back, up ? look.foot - furthest : furthest - look.foot)
    furthest = up ? min(furthest, look.foot) : max(furthest, look.foot)
  }
  let between = looks.compactMap { look in look.newest.map { $0 - look.foot } }
  let apart = (between.max() ?? 0) - (between.min() ?? 0)
  return ["up": up, "off": Double(off), "far": Double(far), "back": Double(back), "apart": Double(apart), "rest": Double(rest), "by": Double(abs(last.foot - first.foot)), "frames": looks.count]
}
