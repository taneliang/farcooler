// Moves the app's own KeyboardFollow.swift with a keyboard, on the stand-ins in Stand.swift, and judges what would be drawn by
// the Simulator test's own judge (RiseLook.swift), for test/keyboard-follow.test.mjs (ov-2333). Each argument is
// `<what>:<up|down>:<ms>`. `chat` has the chat's head, which is shorter while the keyboard is up, so the page is laid out in
// the middle of the move. `ticket` has none. `ms` is how long a turn of the main thread takes from when the view is moved.
// A fourth part is how many ms the app's sums take each time, between a look at the clock and the next (ov-2338).
import Foundation

let tall: CGFloat = 874, keys: CGFloat = 328, margin: CGFloat = 8, lasts = 0.3833
/// chat.tsx's HEAD, and the touch it is as tall as with little over the keyboard, under the status bar.
let status: CGFloat = 62, heads: (rest: CGFloat, slim: CGFloat) = (54, 44)

for argument in CommandLine.arguments.dropFirst() {
  let asked = argument.split(separator: ":").map(String.init), chat = asked[0] == "chat", up = asked[1] == "up", took = Double(asked[2])! / 1000
  sums = (asked.count > 3 ? Double(asked[3])! : 0) / 1000
  waiting = []
  let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: tall))
  let foot = tall - (chat ? 34 : 139), page = KeyboardFollow()
  /// As React Native lays it out: what it is told, its place and then its size. One turn of the main thread.
  func laid(_ slim: Bool, _ lifted: CGFloat) {
    let top = status + (chat && slim ? heads.slim : heads.rest)
    page.lifted = lifted
    page.center = CGPoint(x: 201, y: (top + foot) / 2 - lifted)
    page.bounds = CGRect(x: 0, y: 0, width: 402, height: foot - top)
  }
  laid(false, 0)
  window.addSubview(page)
  let line = window.subviews[0], edge = line.subviews[0]
  let covered = foot - (tall - keys)
  var started = 0.0, rested: [Double] = []
  page.onCover.heard = { said in
    guard said["rests"] as! Bool else { return }
    rested.append(clock - started)
    let covers = said["covers"] as! Double
    // JavaScript hears of it and has the page laid out there.
    waiting.append((clock + 0.02, { laid(covers > 0, CGFloat(covers)) }))
  }

  /// What the screen has: the last turn that has ended. One that hasn't shows nothing of itself yet.
  var drawn: () -> (top: CGFloat, foot: CGFloat) = { (0, 0) }
  func ends() {
    for each in CALayer.begins { each.beginTime = clock }
    CALayer.begins = []
    let to = Double(edge.center.y), at = page.laidOutFoot, set = page.transform.ty
    let keyboard = edge.layer.animations.map { $0.animation as! CASpringAnimation }
    let ride = page.layer.animation(forKey: "keyboard") as? CAKeyframeAnimation, old = page.layer.animation(forKey: "transform")
    precondition(old == nil)
    drawn = {
      let moves = keyboard.filter { clock < $0.beginTime + $0.duration }.map { KeyboardMove(from: Double(($0.fromValue as! NSValue).cgPointValue.y), to: 0, additive: true, elapsed: clock - $0.beginTime, duration: $0.duration,
        spring: .init(mass: Double($0.mass), stiffness: Double($0.stiffness), damping: Double($0.damping), velocity: 0), bend: nil) }
      var by = set
      if let ride, clock >= ride.beginTime, clock < ride.beginTime + ride.duration {
        let values = ride.values as! [Double], step = (clock - ride.beginTime) / ride.duration * Double(values.count - 1), low = Int(step)
        by = CGFloat(values[low] + (values[min(values.count - 1, low + 1)] - values[low]) * (step - Double(low)))
      }
      return (CGFloat(keyboardTop(to, moves.map { $0 }, in: 0)), at + by - margin)
    }
  }
  func turns(to up: Bool, animated: Bool) {
    let from = edge.center.y, to = up ? tall - keys : tall
    edge.center.y = to
    if animated {
      let move = CASpringAnimation(keyPath: "position")
      (move.mass, move.stiffness, move.damping, move.duration, move.isAdditive) = (3, 1000, 500, lasts, true)
      (move.fromValue, move.toValue) = (NSValue(cgPoint: CGPoint(x: 0, y: from - to)), NSValue(cgPoint: .zero))
      edge.layer.add(move, forKey: "position")
      UIView.inheritedAnimationDuration = lasts
    }
    line.layoutSubviews()
    UIView.inheritedAnimationDuration = 0
  }
  turns(to: false, animated: false)
  if !up { turns(to: true, animated: false); laid(true, covered) }
  waiting = []
  ends()

  started = clock + 0.005
  // UIKit moves the keyboard, and JavaScript hears of that and draws the chat's head for it.
  waiting.append((started, { turns(to: up, animated: true) }))
  if chat { waiting.append((started + 0.08, { laid(up, up ? 0 : covered) })) }
  var looks: [RiseLook] = [], free = 0.0
  let first = clock
  for frame in 0...60 {
    let at = first + Double(frame) / 60
    while let next = waiting.indices.min(by: { waiting[$0].at < waiting[$1].at }), max(waiting[next].at, free) <= at {
      let turn = waiting.remove(at: next)
      clock = max(turn.at, free)
      for view in [edge, page] { view.layer.sweep() }
      let before = drawn
      turn.run()
      let ended = clock + took
      // The frames that pass before it ends show what was there.
      clock = ended
      ends()
      let after = drawn
      drawn = { clock < ended ? before() : after() }
      free = ended
    }
    clock = at
    let (top, foot) = drawn()
    looks.append(RiseLook(at: at, top: top, foot: foot, newest: foot - 60))
  }
  var said = riseOf(looks)
  said["rested"] = rested
  said["lasts"] = lasts
  print(String(decoding: try! JSONSerialization.data(withJSONObject: said, options: .sortedKeys), as: UTF8.self))
}
