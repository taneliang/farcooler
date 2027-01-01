import ExpoModulesCore
#if os(iOS)
import UIKit

/// Measures how a message box goes with the keyboard, for a test build's walk (ov-2314, src/test-setup/RiseCheck.tsx): at
/// each frame, where the keyboard's top, the box's foot and the conversation's newest end are drawn. It asks what is on the
/// screen (the layers' presentation) and nothing of what moves it, so it would judge any way of moving it.
///
/// A move begins as either the keyboard or the box does, and is over once both have been still for a while: a box that
/// starts late, or jumps once the keyboard is there, is in it.
public class RiseCheck: ExpoView {
  let onRose = EventDispatcher()
  /// The message box itself, by its testID, and not the text in it.
  var of = ""
  private var line: KeyboardLine?
  private var link: CADisplayLink?
  private weak var box: UIView?
  private var looks: [RiseLook] = []
  private var still: CFTimeInterval = 0
  /// The animations the keyboard was in as the move began.
  private var kinds = ""

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    line?.removeFromSuperview()
    link?.invalidate()
    link = nil
    line = window.map { KeyboardLine(in: $0) {} }
    guard window != nil else { return }
    link = CADisplayLink(target: self, selector: #selector(tick(_:)))
    link?.add(to: .main, forMode: .common)
  }

  @objc private func tick(_ link: CADisplayLink) {
    guard let window, let line else { return }
    if box?.window == nil { box = Self.named(of, in: window) }
    guard let box else { return }
    let list = Self.conversation(of: box)
    let look = RiseLook(at: link.timestamp, top: line.shown, foot: shown(box, box.bounds.maxY, in: window), newest: list.map { shown($0, 0, in: window) })
    guard let last = looks.last else { looks = [look]; return }
    let moved = abs(look.top - last.top) > 0.25 || abs(look.foot - last.foot) > 0.25
    if moved { still = look.at }
    else if looks.count == 1 { looks = [look]; return }
    if looks.count == 1 { kinds = line.kinds }
    looks.append(look)
    guard look.at - still > 0.6 else { return }
    onRose(riseOf(looks).merging(["keyboard": kinds]) { own, _ in own })
    looks = [look]
  }

  private func shown(_ view: UIView, _ y: CGFloat, in window: UIWindow) -> CGFloat {
    let layer = view.layer.presentation() ?? view.layer
    return layer.convert(CGPoint(x: 0, y: y), to: window.layer.presentation() ?? window.layer).y
  }

  /// The one that shares its place on the keyboard with the box. A reply has none.
  private static func conversation(of box: UIView) -> UIScrollView? {
    var at = box.superview
    while let view = at, !(view is KeyboardFollow) { at = view.superview }
    return at.flatMap(KeyboardFollow.conversation(in:))
  }

  private static func named(_ id: String, in view: UIView) -> UIView? {
    if view.accessibilityIdentifier == id { return view }
    for child in view.subviews {
      if let found = named(id, in: child) { return found }
    }
    return nil
  }
}
#endif
