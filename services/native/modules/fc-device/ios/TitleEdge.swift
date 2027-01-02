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

  /// How far the system puts the title past the bar's margin, as learned from where it landed (ov-2343).
  private var titleOff: CGFloat = 0
  /// Where the title and the field were when each was last moved. One that doesn't move is left alone.
  private var titleWas: CGFloat?
  private var fieldWas: CGRect?

  public override func layoutSubviews() {
    super.layoutSubviews()
    titleWas = nil
    fieldWas = nil
    place()
    settle(4)
    // A title that is read from the runner, and a search field, may come after this.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { [weak self] in self?.settle(4) }
  }

  private func place() {
    guard let window = window, let stack = navigation?.0 else { return }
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
    let left = safe.left + CGFloat(edge) - titleOff, right = safe.right + CGFloat(edge)
    guard abs(now.left - left) > 0.5 || abs(now.right - right) > 0.5 else { return }
    bar.layoutMargins = UIEdgeInsets(top: now.top - added.top, left: left - added.left, bottom: now.bottom - added.bottom, right: right - added.right)
  }

  /// The margins alone don't put the title and the search field on the edge (ov-2343): the system starts a title a few
  /// points past its margin in one column and not in another, and a Mac puts the field at the column's side. So each is
  /// read where it landed, once the bar has laid itself out, and moved by the difference.
  private func settle(_ passes: Int) {
    guard passes > 0 else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self = self, self.window != nil, let found = self.navigation else { return }
      let (stack, page) = found
      // The bar is the top page's.
      guard stack.topViewController === page else { return }
      let bar = stack.navigationBar
      bar.layoutIfNeeded()
      let start = bar.safeAreaInsets.left + CGFloat(self.edge), end = bar.bounds.width - bar.safeAreaInsets.right - CGFloat(self.edge)
      var moved = self.settleTitle(page, in: stack, at: start)
      if let search = page.navigationItem.searchController?.searchBar, self.settleField(search, in: bar, from: start, to: end) { moved = true }
      if moved { self.settle(passes - 1) }
    }
  }

  /// A title with a button before it is the button's to place.
  private func settleTitle(_ page: UIViewController, in stack: UINavigationController, at start: CGFloat) -> Bool {
    let item = page.navigationItem, bar = stack.navigationBar
    guard stack.viewControllers.first === page || item.hidesBackButton, (item.leftBarButtonItems ?? []).isEmpty,
      let words = item.title ?? page.title, let title = label(words, in: bar) else { return false }
    let x = title.convert(title.bounds, to: bar).minX
    let off = x - start
    guard abs(off) > 0.5, abs(off) <= 24, titleWas.map({ abs($0 - x) > 0.25 }) ?? true else { return false }
    titleWas = x
    titleOff = min(24, max(-24, titleOff + off))
    place()
    return true
  }

  private func settleField(_ search: UISearchBar, in bar: UINavigationBar, from start: CGFloat, to end: CGFloat) -> Bool {
    let field = search.searchTextField
    guard field.window != nil, !field.isHidden else { return false }
    let at = field.convert(field.bounds, to: bar)
    let before = at.minX - start, after = end - at.maxX
    // Further off than this is a field that Cancel has made room beside.
    let left = abs(before) <= 32 ? before : 0, right = abs(after) <= 32 ? after : 0
    guard abs(left) > 0.5 || abs(right) > 0.5, fieldWas != at else { return false }
    fieldWas = at
    // What UIKit adds of itself is taken out again, as for the bar's.
    let added = search.insetsLayoutMarginsFromSafeArea ? search.safeAreaInsets : .zero
    var margins = search.layoutMargins
    margins.left -= added.left + left
    margins.right -= added.right + right
    search.layoutMargins = margins
    search.setNeedsLayout()
    return true
  }

  /// The label on show that says `words`: the bar's title.
  private func label(_ words: String, in view: UIView) -> UILabel? {
    if view.isHidden || view.alpha < 0.05 { return nil }
    if let found = view as? UILabel, found.text == words { return found }
    for child in view.subviews {
      if let found = label(words, in: child) { return found }
    }
    return nil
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
    // A Mac's titles start at the leading edge at every width.
    #if targetEnvironment(macCatalyst)
    let leading = true
    #else
    let leading = column
    #endif
    if #available(iOS 16.0, *) { item.style = leading ? .browser : .navigator }
  }

  private var navigation: (UINavigationController, UIViewController)? {
    var responder: UIResponder? = self
    while let at = responder {
      if let page = at as? UIViewController, let stack = page.navigationController {
        if page.parent === stack {
          leads(page.navigationItem)
          return (stack, page)
        }
      }
      responder = at.next
    }
    return nil
  }
}
#endif
