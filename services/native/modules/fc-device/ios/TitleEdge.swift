import ExpoModulesCore
#if os(iOS)
import UIKit

/// Puts the page's title on the edge its content has (ov-2233). UIKit starts a title at its own margin: 20 points on a wide
/// iPhone, and none past the system's column on an iPhone Duo folded on its side, where the cards are 16 from both. The
/// bar's margins say where, so this gives them the page's own `edge`, past the window's safe area.
///
/// It is in the page, covers it and draws nothing. Each page has one, since each stack of pages has its own bar.
public class TitleEdge: ExpoView {
  var edge: Double = 16 { didSet { setNeedsLayout() } }

  /// Every touch is the page's under it.
  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    setNeedsLayout()
  }

  public override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsLayout()
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    guard window != nil, let bar = navigationBar else { return }
    // What UIKit adds to a view's margins by itself is in what it says they are, and not in what it is told.
    let safe = bar.safeAreaInsets
    let added = bar.insetsLayoutMarginsFromSafeArea ? safe : .zero
    let now = bar.layoutMargins
    let left = safe.left + CGFloat(edge), right = safe.right + CGFloat(edge)
    guard abs(now.left - left) > 0.5 || abs(now.right - right) > 0.5 else { return }
    bar.layoutMargins = UIEdgeInsets(top: now.top - added.top, left: left - added.left, bottom: now.bottom - added.bottom, right: right - added.right)
  }

  private var navigationBar: UINavigationBar? {
    var responder: UIResponder? = self
    while let at = responder {
      if let page = at as? UIViewController, let stack = page.navigationController { return stack.navigationBar }
      responder = at.next
    }
    return nil
  }
}
#endif
