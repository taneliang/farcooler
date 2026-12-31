import ExpoModulesCore
import UIKit

/// The trial of the system's split view (ov-2274, src/test-setup/Split.tsx). scripts/split.sh puts this module in a trial's
/// build, and no other build has it.
public class FcSplitModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FcSplit")
    View(ColumnBar.self) {
      Prop("hidden") { (view: ColumnBar, hidden: Bool) in view.hides = hidden }
    }
    /// What UIKit itself says of the split view, its bars and the keyboard's focus.
    AsyncFunction("facts") { () -> [String: Any] in facts() }.runOnQueue(.main)
  }
}

/// Hides the navigation bar that react-native-screens' Split.Host puts over the column this is in, whose pages have bars of
/// their own. The first navigation controller above it is that column's: the pages' are beside it, not over it.
public class ColumnBar: ExpoView {
  var hides = false { didSet { settle() } }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    settle()
    // Folding and unfolding move a column to another controller, and that is done only after this is told.
    DispatchQueue.main.async { [weak self] in self?.settle() }
  }

  private func settle() {
    guard window != nil else { return }
    var responder: UIResponder? = self
    while let at = responder {
      if let column = at as? UINavigationController {
        if column.isNavigationBarHidden != hides { column.setNavigationBarHidden(hides, animated: false) }
        return
      }
      responder = at.next
    }
  }
}

private func box(_ frame: CGRect) -> [Int] { [frame.minX, frame.minY, frame.width, frame.height].map { Int($0.rounded()) } }

/// What each column holds, by the names src/test-setup/Split.tsx gives them.
private let columnNames = ["split-sidebar": "sidebar", "split-list": "list", "split-open": "open", "split-chat": "chat"]

private func facts() -> [String: Any] {
  let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
  guard let window = windows.first(where: { $0.isKeyWindow }) ?? windows.first else { return ["window": false] }
  var said: [String: Any] = [
    "window": true,
    "width": Int(window.bounds.width.rounded()),
    "wide": window.traitCollection.horizontalSizeClass == .regular,
    "idiom": window.traitCollection.userInterfaceIdiom.rawValue,
  ]

  var bars: [[String: Any]] = []
  // Where the columns are now: one that moves and keeps its size tells React Native nothing.
  var columns: [String: [Int]] = [:]
  var views: [UIView] = [window]
  while let view = views.popLast() {
    if view.isHidden || view.alpha < 0.01 { continue }
    if let bar = view as? UINavigationBar, bar.bounds.height > 0 {
      bars.append(["at": box(bar.convert(bar.bounds, to: window)), "title": bar.topItem?.title ?? ""])
    }
    if let name = view.accessibilityIdentifier.flatMap({ columnNames[$0] }) { columns[name] = box(view.convert(view.bounds, to: window)) }
    views += view.subviews
  }
  said["bars"] = bars
  said["columns"] = columns

  var controllers: [UIViewController] = [window.rootViewController].compactMap { $0 }
  while let controller = controllers.popLast() {
    if let split = controller as? UISplitViewController {
      said["collapsed"] = split.isCollapsed
      said["display"] = split.displayMode.rawValue
      said["behavior"] = split.splitBehavior.rawValue
      said["primary"] = Int(split.primaryColumnWidth.rounded())
      said["supplementary"] = Int(split.supplementaryColumnWidth.rounded())
      break
    }
    controllers += controller.children
  }

  if let focused = UIFocusSystem.focusSystem(for: window)?.focusedItem {
    said["focus"] = "\(type(of: focused))"
    if let view = focused as? UIView { said["focusAt"] = box(view.convert(view.bounds, to: window)) }
  }
  return said
}
