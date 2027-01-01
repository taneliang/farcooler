import ExpoModulesCore
#if os(iOS)
import UIKit

/// Measures how a message box goes with the keyboard, for a test build's walk (ov-2314, src/test-setup/RiseCheck.tsx): at
/// each frame, where the keyboard's top, the box's foot and the conversation's newest end are drawn. It asks what is on the
/// screen (the layers' presentation) and nothing of what moves it, so it would judge any way of moving it.
///
/// A move begins as either the keyboard or the box does, and is over once both have been still for a while: a box that
/// starts late, or jumps once the keyboard is there, is in it.
///
/// It also says how long the box took to be as tall as its words after the last key (`onTyped`, ov-2333). A test can't tell:
/// XCTest's `typeText` can be done before the app has all the keys, and each of its looks at the box takes time of its own.
public class RiseCheck: ExpoView {
  let onRose = EventDispatcher()
  let onTyped = EventDispatcher()
  /// The message box itself, by its testID, and not the text in it.
  var of = ""
  private var line: KeyboardLine?
  private var link: CADisplayLink?
  private weak var box: UIView?
  private var looks: [RiseLook] = []
  private var still: CFTimeInterval = 0
  /// The animations the keyboard was in as the move began.
  private var kinds = ""
  /// The keys since the box was last still: how many, when the first and the last came, and how many characters are left.
  private var keys: (count: Int, first: CFTimeInterval, last: CFTimeInterval, left: Int)?
  /// How tall the box was last drawn, and when that last changed.
  private var tall: (now: CGFloat, since: CFTimeInterval) = (0, 0)

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    line?.removeFromSuperview()
    link?.invalidate()
    link = nil
    line = window.map { KeyboardLine(in: $0) {} }
    NotificationCenter.default.removeObserver(self, name: UITextView.textDidChangeNotification, object: nil)
    guard window != nil else { return }
    NotificationCenter.default.addObserver(self, selector: #selector(typed(_:)), name: UITextView.textDidChangeNotification, object: nil)
    link = CADisplayLink(target: self, selector: #selector(tick(_:)))
    link?.add(to: .main, forMode: .common)
  }

  @objc private func tick(_ link: CADisplayLink) {
    guard let window, let line else { return }
    if box?.window == nil { box = Self.named(of, in: window) }
    guard let box else { return }
    grows(box, link.timestamp)
    let list = Self.conversation(of: box)
    let look = RiseLook(at: link.timestamp, top: line.shown, foot: shown(box, box.bounds.maxY, in: window), newest: list.map { shown($0, 0, in: window) },
      moving: Self.moving(box, since: looks.first?.at ?? link.timestamp))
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

  /// What came from the keyboard: UIKit doesn't say this of words that the app puts there.
  @objc private func typed(_ said: Notification) {
    guard let text = said.object as? UITextView, let box, text.isDescendant(of: box) else { return }
    let now = CACurrentMediaTime()
    keys = ((keys?.count ?? 0) + 1, keys?.first ?? now, now, text.text.utf16.count)
  }

  private func grows(_ box: UIView, _ now: CFTimeInterval) {
    let height = (box.layer.presentation() ?? box.layer).bounds.height
    if abs(height - tall.now) > 0.25 { tall = (height, now) }
    guard let typed = keys, now - max(typed.last, tall.since) > 0.6 else { return }
    keys = nil
    onTyped(["keys": typed.count, "typing": typed.last - typed.first, "after": max(0, tall.since - typed.last), "left": typed.left, "tall": Double(height)])
  }

  /// Each animation on the box and on every view over it, from the box out, and where the page that goes with the keyboard is
  /// laid out. Times are from `since`, the move's first frame, so that one that is begun again shows.
  private static func moving(_ box: UIView, since: CFTimeInterval) -> String {
    func points(_ value: Any?) -> String {
      switch value {
      case nil: return "where it is"
      case let value as NSNumber: return String(format: "%.1f", value.doubleValue)
      case let value as NSValue:
        switch String(cString: value.objCType) {
        case let type where type.hasPrefix("{CGPoint"): return String(format: "(%.1f, %.1f)", value.cgPointValue.x, value.cgPointValue.y)
        case let type where type.hasPrefix("{CGRect"): return String(format: "%.1f by %.1f", value.cgRectValue.width, value.cgRectValue.height)
        case let type where type.hasPrefix("{CATransform3D"): return String(format: "%.1f down", value.caTransform3DValue.m42)
        default: return "?"
        }
      default: return "?"
      }
    }
    var said: [String] = [], at: UIView? = box
    while let view = at {
      let layer = view.layer
      let all = (layer.animationKeys() ?? []).compactMap { key -> String? in
        guard let move = layer.animation(forKey: key) else { return nil }
        var way = ""
        if let keyed = move as? CAKeyframeAnimation { way = ", \(points(keyed.values?.first)) to \(points(keyed.values?.last)) in \(keyed.values?.count ?? 0) steps" }
        else if let basic = move as? CABasicAnimation { way = ", \(points(basic.fromValue)) to \(points(basic.toValue))" }
        let path = move as? CAPropertyAnimation, begins = move.beginTime > 0 ? String(format: "%.3f s", layer.convertTime(move.beginTime, to: nil) - since) : "the end of this turn"
        return "\(type(of: move)) '\(key)' of \(path?.keyPath ?? "?")\(way)\(path?.isAdditive == true ? ", added" : ""), \(String(format: "%.3f", move.duration)) s from \(begins)"
      }
      let page = view as? KeyboardFollow
      if !all.isEmpty || page != nil {
        let name = "\(type(of: view))\(view.accessibilityIdentifier.map { " \($0)" } ?? "")"
        let laid = page.map { String(format: " laid out to %.1f and moved %.1f", $0.laidOutFoot, $0.transform.ty) } ?? ""
        said.append("\(name)\(laid) [\(all.joined(separator: "; "))]")
      }
      at = view.superview
    }
    return said.joined(separator: " in ")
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
