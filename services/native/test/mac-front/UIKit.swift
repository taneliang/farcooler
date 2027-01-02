// UIKit as SplitColumn.swift and MacSidebar.swift use it (ov-2370), for test/mac-chain.test.mjs: a split view, its two columns, and the tab bar
// under it. It shows who has the sidebar's key after which change. What UIKit does is native.yml's `mac` job to show.
import Foundation

typealias CGFloat = Foundation.CGFloat
class UIEvent {}
struct UIEdgeInsets { var top: CGFloat = 0, left: CGFloat = 0, bottom: CGFloat = 0, right: CGFloat = 0 }
@MainActor class UIResponder: NSObject { var next: UIResponder? { nil } }
class UIGestureRecognizer: NSObject { var isEnabled = true; weak var delegate: UIGestureRecognizerDelegate? }
protocol UIGestureRecognizerDelegate: AnyObject {}
class UIView: UIResponder {
  weak var superview: UIView?
  /// Whose own view it is.
  weak var controller: UIViewController?
  override var next: UIResponder? { controller ?? superview }
  var window: UIWindow? { self as? UIWindow ?? superview?.window ?? controller?.parent?.view.window }
  func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { self }
  func didMoveToWindow() {}
  func gestureRecognizerShouldBegin(_ one: UIGestureRecognizer) -> Bool { true }
  func isDescendant(of view: UIView) -> Bool { self === view || superview?.isDescendant(of: view) ?? false }
}
class UIWindow: UIView { var isKeyWindow = true; var rootViewController: UIViewController? }
class ExpoView: UIView {}
class EventDispatcher { func callAsFunction(_ what: [String: Any]) {} }

enum UIUserInterfaceSizeClass { case compact, regular }
enum UITraitHorizontalSizeClass {}
struct UITraitOverrides { var set: UIUserInterfaceSizeClass?; func contains(_ trait: UITraitHorizontalSizeClass.Type) -> Bool { set != nil }; var horizontalSizeClass: UIUserInterfaceSizeClass { get { set! } set { set = newValue } } }
class UIViewController: UIResponder {
  let view = UIView()
  weak var parent: UIViewController?
  var children: [UIViewController] = [], traitOverrides = UITraitOverrides(), additionalSafeAreaInsets = UIEdgeInsets()
  override init() { super.init(); view.controller = self }
  override var next: UIResponder? { view.superview ?? parent }
  func add(_ child: UIViewController) { child.parent = self; child.view.superview = view; children.append(child) }
}
class UINavigationController: UIViewController {
  var isNavigationBarHidden = false, viewControllers: [UIViewController] = []
  var interactivePopGestureRecognizer: UIGestureRecognizer? = UIGestureRecognizer(), interactiveContentPopGestureRecognizer: UIGestureRecognizer? = UIGestureRecognizer()
  func setNavigationBarHidden(_ hidden: Bool, animated: Bool) { isNavigationBarHidden = hidden }
}
class UISplitViewController: UIViewController {
  enum Column { case primary, secondary }
  enum DisplayMode { case secondaryOnly, oneBesideSecondary }
  var displayMode = DisplayMode.oneBesideSecondary, isCollapsed = false
  let first = UINavigationController(), second = UINavigationController()
  override init() { super.init(); add(first); add(second) }
  func viewController(for column: Column) -> UIViewController? { column == .primary ? first : second }
  func show(_ column: Column) { displayMode = .oneBesideSecondary }
  func hide(_ column: Column) { displayMode = .secondaryOnly }
}
class UITabBarController: UIViewController { class Sidebar { var isHidden = false }; let sidebar = Sidebar() }
class UIWindowScene { var windows: [UIWindow] = [] }
@MainActor class UIApplication { static let shared = UIApplication(); var connectedScenes: [Any] = [] }
