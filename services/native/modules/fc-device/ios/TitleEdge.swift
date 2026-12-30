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
  /// The page is in one of the app's two columns (ov-2234).
  var column = false { didSet { setNeedsLayout() } }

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
    guard let window = window, let stack = navigation else { return }
    keepToColumn(stack, in: window) // and, full width again, gives it back
    let bar = stack.navigationBar
    // What UIKit adds to a view's margins by itself is in what it says they are, and not in what it is told.
    let safe = bar.safeAreaInsets
    let added = bar.insetsLayoutMarginsFromSafeArea ? safe : .zero
    let now = bar.layoutMargins
    let left = safe.left + CGFloat(edge), right = safe.right + CGFloat(edge)
    guard abs(now.left - left) > 0.5 || abs(now.right - right) > 0.5 else { return }
    bar.layoutMargins = UIEdgeInsets(top: now.top - added.top, left: left - added.left, bottom: now.bottom - added.bottom, right: right - added.right)
  }

  /// iOS gives a column the whole window's edges, so the list's bar kept clear of the system's column across the display,
  /// and its search field stopped that far short of the column (ov-2234). A column keeps clear only of a side it reaches.
  private func keepToColumn(_ stack: UINavigationController, in window: UIWindow) {
    let at = stack.view.convert(stack.view.bounds, to: window)
    let safe = stack.view.safeAreaInsets
    var own = stack.additionalSafeAreaInsets
    // What the system gave, without what was taken off it before.
    own.left = at.minX > 1 ? own.left - safe.left : 0
    own.right = at.maxX < window.bounds.width - 1 ? own.right - safe.right : 0
    let now = stack.additionalSafeAreaInsets
    if abs(own.left - now.left) > 0.5 || abs(own.right - now.right) > 0.5 { stack.additionalSafeAreaInsets = own }
  }

  /// Both columns' titles start at the leading edge, where iOS puts the second's on an iPhone Duo's open display, rather
  /// than one centred and one not (ov-2234). `browser` is UIKit's style with a leading title.
  private func leads(_ item: UINavigationItem) {
    if #available(iOS 16.0, *) { item.style = column ? .browser : .navigator }
  }

  private var navigation: UINavigationController? {
    var responder: UIResponder? = self
    while let at = responder {
      if let page = at as? UIViewController, let stack = page.navigationController {
        if page.parent === stack {
          leads(page.navigationItem)
          return stack
        }
      }
      responder = at.next
    }
    return nil
  }
}
#endif
