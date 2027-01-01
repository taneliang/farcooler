// Runs the app's own sums of a page's way with the keyboard (modules/fc-device/ios/KeyboardCurve.swift) against the
// Simulator test's own judge (RiseLook.swift), for test/keyboard-curve.test.mjs. Each argument is
// `<how>:<under the page>:<up|down|back>:<curve>`. `uikit` moves the page in the keyboard's animation, as it was, and `app`
// as the app does.
import Foundation

let window = 874.0, tall = 328.0, margin = 8.0
let curves: [String: (KeyboardMove.Spring?, Double, (x1: Double, y1: Double, x2: Double, y2: Double)?)] = [
  // UIKit's keyboard, one that swings, and the system's ease in and out.
  "keyboard": (.init(mass: 3, stiffness: 1000, damping: 500, velocity: 0), 0.5, nil),
  "loose": (.init(mass: 1, stiffness: 300, damping: 30, velocity: 2), 0.6, nil),
  "ease": (nil, 0.25, (0.42, 0, 0.58, 1)),
]

for argument in CommandLine.arguments.dropFirst() {
  let asked = argument.split(separator: ":").map(String.init), ours = asked[0] == "app", under = Double(asked[1])!, way = asked[2]
  let (spring, duration, bend) = curves[asked[3]]!
  let foot = window - under, high = window - tall, turn = 0.1
  func move(_ from: Double, _ elapsed: Double) -> KeyboardMove { KeyboardMove(from: from, to: 0, additive: true, elapsed: elapsed, duration: duration, spring: spring, bend: bend) }
  /// The animations at a time, each added to the last, as UIKit's are, and where the keyboard ends up.
  func moves(_ at: Double) -> (top: Double, [KeyboardMove]) {
    switch way {
    case "up": (high, [move(tall, at)])
    case "down": (window, [move(-tall, at)])
    // Up, and down again before it is there.
    default: at < turn ? (high, [move(tall, at)]) : (window, [move(tall, at), move(-tall, at - turn)])
    }
  }
  // Down, the page was laid out higher while the keyboard was up.
  let lifted = way == "down" ? foot - high : 0
  /// What was set last: at the start, and as the keyboard turns back.
  func page(_ at: Double) -> Double {
    let set = way == "back" && at >= turn ? turn : 0, (top, all) = moves(set)
    if ours, let (by, seconds) = pageMoves(foot: foot, lifted: lifted, top: top, all) {
      let step = min(1, (at - set) / seconds) * Double(by.count - 1), low = Int(step), next = min(by.count - 1, low + 1)
      return foot - lifted + by[low] + (by[next] - by[low]) * (step - Double(low))
    }
    return foot - (foot - high) * (way == "down" ? 1 - all[0].gone(in: at) : all[0].gone(in: at))
  }
  // At 60 a second, from a little after it began.
  var looks: [RiseLook] = []
  for frame in 0...60 {
    let at = frame == 0 ? 0 : Double(frame) / 60 - 0.005, (top, all) = moves(at), box = page(at) - margin
    looks.append(RiseLook(at: at, top: CGFloat(keyboardTop(top, all, in: 0)), foot: CGFloat(box), newest: CGFloat(box - 60)))
  }
  let low = CGFloat(foot - margin)
  // One that turns back ends where it began, so there is no way to judge: only how far off it was.
  let said: [String: Any] = way == "back"
    ? ["off": looks.map { abs(Double($0.foot - min(low, $0.top - CGFloat(margin)))) }.max()!, "by": looks.map { Double(low - $0.foot) }.max()!] : riseOf(looks)
  print(String(decoding: try! JSONSerialization.data(withJSONObject: said, options: .sortedKeys), as: UTF8.self))
}
