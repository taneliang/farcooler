import Foundation

/// How long a message box took to be as tall as its words after the last key (RiseCheck.swift, ov-2333), from each key and
/// each frame. Foundation alone, so test/typed-look.test.mjs and test/frame-check can run it off a Mac.
///
/// With words left, nothing here knows how tall the box will be, so it is over once the box is still. With none left the box
/// has to be back at the height it rested at with no words before: one that only hasn't begun to shrink is still too, and isn't
/// done. One that isn't back `LONGEST` seconds after the last key is said to have taken all of that.
struct TypedLook {
  /// How long the box and the keys have to be still, and how long is waited for a box that isn't back.
  static let STILL = 0.6, LONGEST = 5.0
  /// The keys since the last were said: how many, when the first and the last came, and how many characters are left.
  private var keys: (count: Int, first: Double, last: Double, left: Int)?
  /// How tall the box was last drawn, and when that last changed.
  private var tall: (now: Double, since: Double) = (0, 0)
  /// How tall it last rested with no words in it.
  private var empty: Double?

  mutating func key(at now: Double, left: Int) {
    keys = ((keys?.count ?? 0) + 1, keys?.first ?? now, now, left)
  }

  /// One frame: how tall the box is drawn, and whether it has words. Gives what is to be said of the keys, once that is known.
  mutating func frame(at now: Double, height: Double, words: Bool) -> [String: Any]? {
    if abs(height - tall.now) > 0.25 { tall = (height, now) }
    guard let typed = keys else {
      if !words, now - tall.since > Self.STILL { empty = height }
      return nil
    }
    var after = max(0, tall.since - typed.last)
    if typed.left == 0, empty.map({ abs(height - $0) > 1 }) ?? true {
      after = now - typed.last
      guard after > Self.LONGEST else { return nil }
    } else {
      guard now - max(typed.last, tall.since) > Self.STILL else { return nil }
    }
    keys = nil
    return ["keys": typed.count, "typing": typed.last - typed.first, "after": after, "left": typed.left, "tall": height]
  }
}
