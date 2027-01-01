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
    #if targetEnvironment(macCatalyst)
    // In the Mac's idiom the system takes a bar into the window's toolbar, and its title becomes the window's, which
    // draws none: an opened item had no name, and the window was named for it and not for the list (ov-2288). The bar
    // of iPadOS stays in its column.
    if #available(macCatalyst 16.0, *), bar.preferredBehavioralStyle != .pad { bar.preferredBehavioralStyle = .pad }
    #endif
    // What UIKit adds to a view's margins by itself is in what it says they are, and not in what it is told.
    let safe = bar.safeAreaInsets
    let added = bar.insetsLayoutMarginsFromSafeArea ? safe : .zero
    let now = bar.layoutMargins
    let left = safe.left + CGFloat(edge), right = safe.right + CGFloat(edge)
    guard abs(now.left - left) > 0.5 || abs(now.right - right) > 0.5 else { return }
    bar.layoutMargins = UIEdgeInsets(top: now.top - added.top, left: left - added.left, bottom: now.bottom - added.bottom, right: right - added.right)
  }

  /// The list's bar, its search field (ov-2234) and every scrolling part's bar (ov-2240) keep to the column (ColumnInsets.swift).
  private func keepToColumn(_ stack: UINavigationController, in window: UIWindow) {
    let at = stack.view.convert(stack.view.bounds, to: window)
    let safe = stack.view.safeAreaInsets, now = stack.additionalSafeAreaInsets
    // A stack in a sheet isn't at the window's edges, so the window's insets say nothing of it.
    let system = stack.presentingViewController == nil ? window.safeAreaInsets : .zero
    var (left, right) = columnInsets(minX: at.minX, maxX: at.maxX, width: window.bounds.width, window: (system.left, system.right), safe: (safe.left, safe.right), own: (now.left, now.right))
    // What the split view's column has where the window has nothing is another column over it, or the fold (ov-2285).
    if let split = stack.splitViewController, !split.isCollapsed {
      if system.left == 0 { left = 0 }
      if system.right == 0 { right = 0 }
    }
    if abs(left - now.left) > 0.5 || abs(right - now.right) > 0.5 { stack.additionalSafeAreaInsets = UIEdgeInsets(top: now.top, left: left, bottom: now.bottom, right: right) }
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
