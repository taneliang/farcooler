// Workspaces and the chat over the tabs on a Mac, and ⌃⌘S after each change (ov-2370). Each line out is `what: what the key did`.
import Foundation

@MainActor func walk() {
  let window = UIWindow(), tabs = UITabBarController(), front = UISplitViewController(), scene = UIWindowScene()
  tabs.view.superview = window
  window.rootViewController = tabs
  front.view.superview = window
  scene.windows = [window]
  UIApplication.shared.connectedScenes = [scene]

  /// The two columns' own, as src/wiring/split-front.tsx has them: only the first says anything of the key.
  let first = SplitColumn(), second = SplitColumn()
  first.superview = front.first.view
  second.superview = front.second.view
  func told(two: Bool = true, keys: Bool, in order: [SplitColumn]) {
    first.keys = keys
    for column in order { column.two = two; column.turns += 1; column.settle() }
  }
  /// Presses the key twice, and says what it moved.
  func key() -> String {
    func now() -> [Bool] { [front.displayMode == .secondaryOnly, tabs.sidebar.isHidden] }
    let was = now()
    MacSidebar.toggle()
    let moved = now(), said = MacSidebar.hidden
    MacSidebar.toggle()
    guard now() == was else { return "never back" }
    return moved == [!was[0], was[1]] ? said == moved[0] ? "Workspaces" : "Workspaces, named wrong" : moved == [was[0], !was[1]] ? "the tabs’ sidebar" : "nothing"
  }

  first.keys = true
  first.two = true
  second.two = true
  for column in [first, second] { column.didMoveToWindow() }
  RunLoop.main.run(until: Date().addingTimeInterval(0.05))
  print("opened:", key())
  told(two: false, keys: false, in: [first, second])
  print("one column:", key())
  told(keys: true, in: [first, second])
  print("two again:", key())
  told(keys: true, in: [second])
  print("the chat’s column alone told:", key())
  told(keys: false, in: [second, first])
  print("the chat over the lists:", key())
  told(keys: true, in: [second, first])
  print("beside again:", key())
  // A tab's own split view, whose columns say nothing of the key.
  let board = UISplitViewController(), list = SplitColumn()
  board.view.superview = window
  list.superview = board.first.view
  list.settle()
  print("a tab’s list told:", key())
}
MainActor.assumeIsolated { walk() }
