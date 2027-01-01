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
