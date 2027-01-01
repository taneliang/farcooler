// A press and the menu that comes up on it, for HeldPress.swift, with no UIKit: a recognizer that holds a press gives it up as
// it is turned off, and says so, as UIKit's `reset` has React Native's do. Says what each was told.

class UIGestureRecognizer {
  let name: String
  init(_ name: String) { self.name = name }
  var holds = false
  var isEnabled = true { didSet { if !isEnabled, holds { holds = false; print("\(name) cancelled") } } }
  func down() { if isEnabled { holds = true } }
  func up() { if holds { holds = false; print("\(name) pressed") } }
}
final class RCTSurfaceTouchHandler: UIGestureRecognizer {}
final class UIView {
  let superview: UIView?
  let gestureRecognizers: [UIGestureRecognizer]?
  init(in superview: UIView?, _ gestureRecognizers: [UIGestureRecognizer]? = nil) { self.superview = superview; self.gestureRecognizers = gestureRecognizers }
}

let app = RCTSurfaceTouchHandler("app"), column = RCTSurfaceTouchHandler("column"), scroll = UIGestureRecognizer("scroll")
let window = UIView(in: nil, [app]), row = UIView(in: UIView(in: UIView(in: window, [column]), [scroll]))
func click(menu: Bool) {
  let all = [app, column, scroll]
  all.forEach { $0.down() }
  if menu { MainActor.assumeIsolated { takeBackPress(from: row) } }
  all.forEach { $0.up() }
}
click(menu: true)
print("-")
click(menu: false)
