// A stand-in for as much of UIKit and Core Animation as KeyboardFollow.swift and KeyboardLine.swift use, on a clock that
// main.swift turns (ov-2333). What it keeps of Core Animation is what the cause hangs on: an animation that doesn't say when it
// begins does so as its turn of the main thread ends, which is later than it was made by as long as the rest of that turn took.
import Foundation

var clock = 1000.0
/// How long the app's sums take after each time it reads the clock, which goes on meanwhile (ov-2338).
var sums = 0.0
func CACurrentMediaTime() -> Double {
  defer { clock += sums }
  return clock
}

/// What waits for its time: `asyncAfter`, and what main.swift has happen.
var waiting: [(at: Double, run: () -> Void)] = []
struct When {
  let at: Double
  static func now() -> When { When(at: clock) }
  static func + (when: When, seconds: Double) -> When { When(at: when.at + seconds) }
}
enum DispatchQueue {
  struct Main { func asyncAfter(deadline: When, execute: @escaping () -> Void) { waiting.append((deadline.at, execute)) } }
  static let main = Main()
}

struct CATransform3D { var ty: CGFloat }
func CATransform3DMakeTranslation(_ x: CGFloat, _ y: CGFloat, _ z: CGFloat) -> CATransform3D { CATransform3D(ty: y) }
func CATransform3DConcat(_ a: CATransform3D, _ b: CATransform3D) -> CATransform3D { CATransform3D(ty: a.ty + b.ty) }
struct CGAffineTransform: Equatable {
  var ty: CGFloat = 0
  init() {}
  init(translationX: CGFloat, y: CGFloat) { ty = y }
}
final class NSValue {
  var cgPointValue = CGPoint.zero, caTransform3DValue = CATransform3D(ty: 0)
  init(cgPoint: CGPoint) { cgPointValue = cgPoint }
  init(caTransform3D: CATransform3D) { caTransform3DValue = caTransform3D }
}

final class CAMediaTimingFunction { func getControlPoint(at: Int, values: UnsafeMutablePointer<Float>) { values[0] = 0; values[1] = 0 } }
class CAAnimation {
  var beginTime = 0.0, duration = 0.0, timeOffset = 0.0, speed: Float = 1, repeatCount: Float = 0, autoreverses = false
  var timingFunction: CAMediaTimingFunction?
  func copy() -> Any { self }
}
class CAPropertyAnimation: CAAnimation {
  var keyPath: String?, isAdditive = false
  init(keyPath: String?) { self.keyPath = keyPath }
}
class CABasicAnimation: CAPropertyAnimation { var fromValue, toValue: Any? }
class CASpringAnimation: CABasicAnimation { var mass: CGFloat = 1, stiffness: CGFloat = 100, damping: CGFloat = 10, initialVelocity: CGFloat = 0 }
class CAKeyframeAnimation: CAPropertyAnimation { var values: [Any]? }

final class CALayer {
  /// What each turn of the main thread touched, to be begun as it ends.
  static var begins: [CAAnimation] = []
  var anchorPoint = CGPoint(x: 0.5, y: 0.5)
  var position = CGPoint.zero
  private(set) var animations: [(key: String, animation: CAAnimation)] = []
  func add(_ animation: CAAnimation, forKey key: String?) {
    removeAnimation(forKey: key ?? "")
    animations.append((key ?? "", animation))
    if animation.beginTime == 0 { CALayer.begins.append(animation) }
  }
  func removeAnimation(forKey key: String) { animations.removeAll { $0.key == key } }
  func animationKeys() -> [String]? { animations.isEmpty ? nil : animations.map(\.key) }
  func animation(forKey key: String) -> CAAnimation? { animations.first { $0.key == key }?.animation }
  func convertTime(_ time: Double, from: CALayer?) -> Double { time }
  func convertTime(_ time: Double, to: CALayer?) -> Double { time }
  func presentation() -> CALayer? { self }
  /// One that is over is gone.
  func sweep() { animations.removeAll { $0.animation.beginTime > 0 && $0.animation.beginTime + $0.animation.duration <= clock } }
}

final class Edge {
  func constraint(equalTo: Edge) -> Int { 0 }
  func constraint(equalToConstant: CGFloat) -> Int { 0 }
}
enum NSLayoutConstraint { static func activate(_: [Int]) {} }
final class Guide { let topAnchor = Edge(); var usesBottomSafeArea = true }
struct Insets { var bottom: CGFloat = 0 }

class UIView {
  enum Resizing { case flexibleWidth, flexibleHeight }
  static var inheritedAnimationDuration = 0.0
  static func performWithoutAnimation(_ run: () -> Void) { run() }
  let layer = CALayer()
  var center: CGPoint
  var bounds: CGRect
  var transform = CGAffineTransform()
  private(set) weak var superview: UIView?
  private(set) var subviews: [UIView] = []
  var autoresizingMask: [Resizing] = [], isUserInteractionEnabled = true, accessibilityElementsHidden = false, translatesAutoresizingMaskIntoConstraints = true
  let keyboardLayoutGuide = Guide(), safeAreaInsets = Insets()
  let topAnchor = Edge(), leadingAnchor = Edge(), widthAnchor = Edge(), heightAnchor = Edge()
  var isFirstResponder: Bool { false }
  var window: UIWindow? { self as? UIWindow ?? superview?.window }
  init(frame: CGRect = .zero) {
    center = CGPoint(x: frame.midX, y: frame.midY)
    bounds = CGRect(x: 0, y: 0, width: frame.width, height: frame.height)
  }
  required init?(coder: NSCoder) { nil }
  func addSubview(_ view: UIView) { insertSubview(view, at: subviews.count) }
  func insertSubview(_ view: UIView, at: Int) {
    subviews.insert(view, at: at)
    view.superview = self
    view.didMoveToWindow()
  }
  func removeFromSuperview() { superview?.subviews.removeAll { $0 === self }; superview = nil }
  func didMoveToWindow() {}
  func layoutSubviews() {}
  func layoutIfNeeded() {}
}
final class UIWindow: UIView {}
final class UIScrollView: UIView {
  enum Dismiss { case none, interactive }
  var keyboardDismissMode = Dismiss.none, contentOffset = CGPoint.zero
}
class ExpoView: UIView {}
final class EventDispatcher {
  var heard: ([String: Any]) -> Void = { _ in }
  func callAsFunction(_ said: [String: Any]) { heard(said) }
}
