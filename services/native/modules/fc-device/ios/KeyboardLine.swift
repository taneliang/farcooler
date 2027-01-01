#if os(iOS)
import UIKit

/// Where the keyboard's top is in a window, by UIKit's own keyboard layout guide (ov-2314). UIKit moves that guide in the
/// keyboard's animation, so what `moved` sets is in the same one: no duration, no curve and no frame of it is ours. Under a
/// finger the guide moves with no animation, and so does that. A keyboard that floats or is split, or none, leaves it at
/// the window's foot, as a hardware keyboard does.
///
/// A view of its own over the whole window, behind all there is: the window's own guide stops at the system's edge, which
/// would read as a keyboard to a page that reaches further.
final class KeyboardLine: UIView {
  private let edge = UIView()
  private let moved: () -> Void
  private var was: CGFloat?

  init(in window: UIWindow, moved: @escaping () -> Void) {
    self.moved = moved
    super.init(frame: window.bounds)
    autoresizingMask = [.flexibleWidth, .flexibleHeight]
    isUserInteractionEnabled = false
    accessibilityElementsHidden = true
    if #available(iOS 17.0, *) { keyboardLayoutGuide.usesBottomSafeArea = false }
    edge.translatesAutoresizingMaskIntoConstraints = false
    addSubview(edge)
    window.insertSubview(self, at: 0)
    NSLayoutConstraint.activate([
      edge.topAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor),
      edge.leadingAnchor.constraint(equalTo: leadingAnchor),
      edge.widthAnchor.constraint(equalToConstant: 0),
      edge.heightAnchor.constraint(equalToConstant: 0),
    ])
    layoutIfNeeded()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  /// Where it is, or is going.
  var top: CGFloat {
    let top = edge.center.y
    if #available(iOS 17.0, *) { return top }
    return top < bounds.maxY - safeAreaInsets.bottom - 1 ? top : bounds.maxY
  }
  /// The animations it is in, which go on from here to `top`: none at rest or under a finger, and nil for one that isn't
  /// known. Before iOS 17 the guide rests over the system's edge and not at the window's foot, so its way isn't the keyboard's.
  /// "Here" is `instant`, by `CACurrentMediaTime`: what is made of them has to begin at that one too (ov-2338).
  func moves(at instant: Double) -> [KeyboardMove]? {
    guard #available(iOS 17.0, *) else { return nil }
    let layer = edge.layer, now = layer.convertTime(instant, from: nil)
    var moves: [KeyboardMove] = []
    for key in layer.animationKeys() ?? [] {
      guard let any = layer.animation(forKey: key) else { continue }
      guard let of = any as? CAPropertyAnimation else { return nil }
      guard let path = of.keyPath, path.hasPrefix("position") else { continue }
      if path == "position.x" { continue }
      guard let move = of as? CABasicAnimation, move.speed == 1, move.timeOffset == 0, move.repeatCount == 0, !move.autoreverses else { return nil }
      func y(_ value: Any?) -> Double? { path == "position" ? (value as? NSValue).map { Double($0.cgPointValue.y) } : (value as? NSNumber)?.doubleValue }
      guard let from = y(move.fromValue) else { return nil }
      let spring = (move as? CASpringAnimation).map { KeyboardMove.Spring(mass: Double($0.mass), stiffness: Double($0.stiffness), damping: Double($0.damping), velocity: Double($0.initialVelocity)) }
      let bend = move.timingFunction.map { timing in
        var first: [Float] = [0, 0], second: [Float] = [0, 0]
        timing.getControlPoint(at: 1, values: &first)
        timing.getControlPoint(at: 2, values: &second)
        return (x1: Double(first[0]), y1: Double(first[1]), x2: Double(second[0]), y2: Double(second[1]))
      }
      // One that was added just now begins as this turn of the main thread ends.
      moves.append(KeyboardMove(from: from, to: y(move.toValue) ?? (move.isAdditive ? 0 : Double(top)), additive: move.isAdditive,
        elapsed: move.beginTime > 0 ? now - move.beginTime : 0, duration: move.duration, spring: spring, bend: bend))
    }
    return moves
  }
  /// The same in words, for RiseCheck.swift: what a Simulator's run is to say if the box doesn't keep to its place.
  var kinds: String {
    let layer = edge.layer
    let all = (layer.animationKeys() ?? []).compactMap { layer.animation(forKey: $0) }.map { "\(type(of: $0)) of \(($0 as? CAPropertyAnimation)?.keyPath ?? "?"), \($0.duration) s" }
    return all.isEmpty ? "no animation" : all.joined(separator: " + ") + (moves(at: CACurrentMediaTime()) == nil ? ", not known" : "")
  }
  /// Where it is drawn this moment.
  var shown: CGFloat { edge.layer.presentation()?.position.y ?? top }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard top != was else { return }
    was = top
    moved()
  }
}

extension UIView {
  /// Where its foot is laid out in the window, whatever moves it or what it is in meanwhile: no transform counts.
  var laidOutFoot: CGFloat {
    var y = center.y + bounds.height * (1 - layer.anchorPoint.y)
    var box = superview
    while let at = box, !(at is UIWindow) {
      y += at.center.y - at.bounds.height * at.layer.anchorPoint.y - at.bounds.minY
      box = at.superview
    }
    return y
  }

  var hasFirstResponder: Bool { isFirstResponder || subviews.contains { $0.hasFirstResponder } }
}
#endif
