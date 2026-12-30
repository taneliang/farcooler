import ExpoModulesCore
#if os(iOS)
import UIKit

/// Moves its content down with the keyboard while a finger drags that away (ov-2236), as Messages' field goes with it.
///
/// React Native lays the page out by the keyboard's notifications, and UIKit posts none during a drag: only the window's
/// keyboard layout guide moves. So this has a view of no size on that guide, and as it goes down under a finger that is on
/// the conversation, everything here is moved by as much. When the finger lets go UIKit posts where the keyboard ends up;
/// this goes back to its place by that animation while the page is laid out by it, and the two add up to one move.
///
/// Nothing moves here without such a drag: not as the keyboard comes or goes by itself, nor for one that floats.
public class KeyboardFollow: ExpoView {
  private let edge = KeyboardEdge()
  /// Where the keyboard's top is at rest in the window; nil with none.
  private var rest: CGFloat?
  /// The guide has been at that place, as it never is for a keyboard that floats.
  private var met = false
  private weak var conversation: UIScrollView?

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    edge.isHidden = true
    edge.isUserInteractionEnabled = false
    edge.translatesAutoresizingMaskIntoConstraints = false
    edge.moved = { [weak self] in self?.follow() }
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(settle(_:)), name: UIResponder.keyboardWillShowNotification, object: nil)
    center.addObserver(self, selector: #selector(settle(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    center.addObserver(self, selector: #selector(settle(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    edge.removeFromSuperview()
    transform = .identity
    guard let window else { return }
    window.addSubview(edge)
    NSLayoutConstraint.activate([
      edge.topAnchor.constraint(equalTo: window.keyboardLayoutGuide.topAnchor),
      edge.leadingAnchor.constraint(equalTo: window.leadingAnchor),
      edge.widthAnchor.constraint(equalToConstant: 0),
      edge.heightAnchor.constraint(equalToConstant: 0),
    ])
  }

  private func follow() {
    guard let rest, window != nil else { return }
    let down = edge.center.y - rest
    if abs(down) < 1 {
      met = true
      // Dragged back up to its place.
      if transform != .identity { transform = .identity }
      return
    }
    guard met, down > 0, dragged() else { return }
    UIView.performWithoutAnimation { self.transform = CGAffineTransform(translationX: 0, y: min(down, below())) }
  }

  @objc private func settle(_ note: Notification) {
    guard let window, let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
    let frame = window.convert(end, from: window.screen.coordinateSpace)
    let up = note.name != UIResponder.keyboardWillHideNotification && frame.height > 0 && frame.minY < window.bounds.maxY - 1
    let now = up ? frame.minY : nil
    if now != rest {
      rest = now
      met = now.map { abs(edge.center.y - $0) < 1 } ?? false
    }
    guard transform != .identity else { return }
    let duration = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
    let curve = note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 0
    UIView.animate(withDuration: duration, delay: 0, options: [UIView.AnimationOptions(rawValue: curve << 16), .beginFromCurrentState, .allowUserInteraction]) {
      self.transform = .identity
    }
  }

  /// A finger is on the conversation in here, which lets a drag take the keyboard.
  private func dragged() -> Bool {
    if conversation?.isDescendant(of: self) != true { conversation = Self.conversation(in: self) }
    return conversation?.isTracking == true
  }

  private static func conversation(in view: UIView) -> UIScrollView? {
    // The message box is a scroll view too, but not one of this kind.
    if let found = view as? UIScrollView, found.keyboardDismissMode == .interactive { return found }
    for child in view.subviews {
      if let found = conversation(in: child) { return found }
    }
    return nil
  }

  /// How far down the page goes without a keyboard: the room that was left under this for it. The first box round this that
  /// reaches further has that room. Further down are a tab bar and the system's own edge.
  private func below() -> CGFloat {
    guard let superview else { return 0 }
    let foot = superview.convert(CGPoint(x: 0, y: center.y + bounds.height / 2), to: nil).y
    var box: UIView? = superview
    while let at = box, !(at is UIWindow) {
      let end = at.convert(CGPoint(x: 0, y: at.bounds.maxY), to: nil).y
      if end > foot + 1 { return end - foot }
      box = at.superview
    }
    return 0
  }
}

/// Says each time Auto Layout moves it.
private final class KeyboardEdge: UIView {
  var moved: (() -> Void)?
  override var center: CGPoint { didSet { if center != oldValue { moved?() } } }
  override var frame: CGRect { didSet { if frame != oldValue { moved?() } } }
}
#endif
