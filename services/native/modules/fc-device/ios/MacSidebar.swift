import Foundation
#if targetEnvironment(macCatalyst)
import UIKit

/// The sidebar's ⌃⌘S, on a Mac (ov-2285). The system's own hid the sidebar and never brought it back, in both runs on a Mac
/// (53034492277 and 53054066605), and the app opened without it from then on. There is no button for it. The system looks for
/// whoever answers `toggleSidebar:` from what has the keys, and a tab's split view is on the way there. This asks the tab bar.
/// While Workspaces is beside the chat, over all of the app's tabs, the key is that split view's (ov-2370): its first column is the sidebar on show.
/// A tab bar says so from macOS 15 (Mac Catalyst 18), and the app opens from macOS 13.3: before 15 the system's command stays.
@MainActor
enum MacSidebar {
  /// The command's name, beside the app's own in Keys.swift.
  nonisolated static let command = "mac.sidebar"

  /// Whether this Mac has what it takes. Only then does ours replace the system's (Keys.swift).
  nonisolated static var works: Bool { if #available(macCatalyst 18.0, *) { return true } else { return false } }

  /// Workspaces and the chat, while they are over the window (SplitColumn.swift).
  private(set) static weak var front: UISplitViewController?

  /// A column of `split` says whether the key is that split view's. Null is a column with no say: both columns are told of every change,
  /// and the second took the key from the first.
  static func give(_ keys: Bool?, to split: UISplitViewController?) {
    guard let keys = keys, let split = split else { return }
    if keys { front = split } else if front === split { front = nil }
  }

  /// Null where there is none to show, as before the app has signed in.
  static var hidden: Bool? {
    if let front = front { return front.displayMode == .secondaryOnly }
    guard #available(macCatalyst 18.0, *) else { return nil }
    return tabs?.sidebar.isHidden
  }

  static func toggle() {
    if let front = front { return front.displayMode == .secondaryOnly ? front.show(.primary) : front.hide(.primary) }
    guard #available(macCatalyst 18.0, *), let sidebar = tabs?.sidebar else { return }
    sidebar.isHidden = !sidebar.isHidden
  }

  /// The app's one tab bar, in the window that has the keys.
  private static var tabs: UITabBarController? {
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
    guard let root = (windows.first { $0.isKeyWindow } ?? windows.first)?.rootViewController else { return nil }
    var left = [root]
    while !left.isEmpty {
      let at = left.removeFirst()
      if let found = at as? UITabBarController { return found }
      left += at.children
    }
    return nil
  }
}
#endif
