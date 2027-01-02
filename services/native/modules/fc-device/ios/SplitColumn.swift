import ExpoModulesCore
#if os(iOS)
import UIKit

/// What a column of the app's split view needs that react-native-screens doesn't say to UIKit (ov-2285,
/// src/wiring/split.tsx). It is in the column, and draws nothing.
///
/// - `two`: how many columns there are is the app's to say (glacier-core's `appLayoutOf`). A Mac's window is wide to UIKit
///   at any width: narrow, it hid the list and left no way back to it (ov-2274). So the split view is told that it is
///   compact exactly when the app has one column, and then it is one.
/// - The bar that Split.Host puts over the column is hidden: the pages have the system's own, with the search in it.
/// - The column's own stack has one page and nothing to go back to, so it takes no swipe back: the stack of the pages is
///   inside it, and has its own. Folded, a swipe from the edge did nothing (run 53053690202).
/// - `foot` is what the strip takes at the column's foot, so that its list ends clear of it.
/// - `fold` is what a display that is partly folded asks for between the columns.
///
/// Workspaces beside the chat (ov-2370, src/wiring/split-front.tsx) has no pages of its own in its columns, so there:
///
/// - `bar` keeps the system's bar over the column, for the system's own sidebar button in it.
/// - `back` has the swipe from the edge go back, with one column: the stack is the column's own. A stack whose bar is hidden takes
///   none until something else answers for it. `onSwipe` says that one has begun, and the column that appears that it went through.
/// - `keys` gives this split view the Mac's sidebar key while Workspaces is beside the chat (MacSidebar.swift). One column of the two says it,
///   and it is null in the other, which then leaves the key as it is.
public class SplitColumn: ExpoView, UIGestureRecognizerDelegate {
  var two = false
  var foot: Double = 0
  var fold: Double = 0
  var bar = false
  var back = false
  var keys: Bool?
  /// How often UIKit has made two columns of one. It is only for this to look again after each.
  var turns = 0
  let onSwipe = EventDispatcher()
  /// Kept: the column that is out of sight is in no window, and must be told all the same.
  private weak var split: UISplitViewController?
  private weak var column: UINavigationController?

  /// Every touch is the page's.
  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    settle()
    // Folding and unfolding move a column to another controller, and that is done only after this is told.
    DispatchQueue.main.async { [weak self] in self?.settle() }
  }

  func settle() {
    if window != nil { find() }
    if let column = column, !strayed {
      if column.isNavigationBarHidden == bar { column.setNavigationBarHidden(!bar, animated: false) }
      let now = column.additionalSafeAreaInsets
      if abs(now.bottom - CGFloat(foot)) > 0.5 || abs(now.left - CGFloat(fold)) > 0.5 {
        column.additionalSafeAreaInsets = UIEdgeInsets(top: now.top, left: CGFloat(fold), bottom: CGFloat(foot), right: now.right)
      }
    }
    // With one column both are in the first one's stack, whose own column may not have been in a window yet.
    for stack in stacks {
      if #available(iOS 26.0, *) { stack.interactiveContentPopGestureRecognizer?.isEnabled = false }
      guard let swipe = stack.interactivePopGestureRecognizer else { continue }
      swipe.isEnabled = back
      if back { swipe.delegate = self }
    }
    #if targetEnvironment(macCatalyst)
    MacSidebar.give(keys, to: split)
    #endif
    // On what holds the split view, which takes how wide it is from there, as from a window.
    if #available(iOS 17.0, *), let split = split {
      let holder: UIViewController = split.parent ?? split
      let size: UIUserInterfaceSizeClass = two ? .regular : .compact
      if !holder.traitOverrides.contains(UITraitHorizontalSizeClass.self) || holder.traitOverrides.horizontalSizeClass != size {
        holder.traitOverrides.horizontalSizeClass = size
      }
    }
  }

  /// With one column the second was in the first one's stack. Two again, and until this is in a window, that stack is still the one it
  /// found, and is not its to say anything of: it would hide the first column's bar.
  private var strayed: Bool {
    guard let split = split, let column = column, !split.isCollapsed else { return false }
    return column === split.viewController(for: .primary) && !isDescendant(of: column.view)
  }

  /// The stacks whose swipe back is this view's to say: the column's, and the first column's, which with one column both are in.
  private var stacks: [UINavigationController] {
    let first = split?.viewController(for: .primary) as? UINavigationController
    return [column, first === column ? nil : first].compactMap { $0 }
  }

  public override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    guard let stack = stacks.first(where: { $0.interactivePopGestureRecognizer === gesture }) else { return super.gestureRecognizerShouldBegin(gesture) }
    guard back, stack.viewControllers.count > 1 else { return false }
    onSwipe([:])
    return true
  }

  /// The first navigation controller above this is the column's: the pages' are beside it, not over it.
  private func find() {
    var responder: UIResponder? = self
    var nearest: UINavigationController?
    while let at = responder {
      if nearest == nil, let found = at as? UINavigationController { nearest = found }
      if let found = at as? UISplitViewController {
        split = found
        column = nearest
        return
      }
      responder = at.next
    }
  }
}

/// Beside a split view in the same box (ov-2285), for what react-native-screens 4.31 leaves undone in a tab: it gives a split
/// view its columns as React Native's changes end, and only if that is in a window by then. A tab's page comes into one
/// later, as the tab bar takes it. Then the split view was made with no columns, and nothing gave it any: run 53007262125
/// showed an empty Board, folded and open. How wide the columns are and whether the list is beside the ticket are given it
/// at the same moment alone, so without this they would be UIKit's own until something else in the app changed.
public class SplitSeat: ExpoView {
  /// Every touch is the page's.
  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    // After the changes under way, whose end may do it.
    if window != nil { DispatchQueue.main.async { [weak self] in self?.seat() } }
  }

  private func seat() {
    guard window != nil else { return }
    for host in superview?.subviews ?? [] {
      guard let split = host.subviews.lazy.compactMap({ $0.next as? UISplitViewController }).first else { continue }
      // The library adds its view at whatever size it was made.
      split.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      if split.view.frame != host.bounds { split.view.frame = host.bounds }
      // RNSSplitHostController's own, by name, as its header is in no module of ours. test/system-split.test.mjs holds the library to them.
      let tell = { (name: String) in
        let selector = NSSelectorFromString(name)
        if split.responds(to: selector) { _ = split.perform(selector) }
      }
      let list = split.viewController(for: .primary) as? UINavigationController
      if list?.viewControllers.isEmpty ?? true { tell("setNeedsUpdateOfChildViewControllers") }
      // What it does as React Native's changes end: the columns, then their widths, the display mode and the behavior. Even with
      // the columns there, as those wait for the next changes too, and a tab may have none. It does only what is still owed.
      tell("reactMountingTransactionDidMount")
    }
  }
}
#endif
