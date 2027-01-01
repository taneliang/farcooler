#if targetEnvironment(macCatalyst)
import ObjectiveC
import UIKit

/// Puts the app's key commands where a press is asked for before the system's own (ov-2323), on a Mac. UIKit goes from what has the
/// keyboard outwards, and the tab bar, a stack of pages and a text view are all nearer than the AppDelegate. They are the
/// libraries' classes and not ours to subclass, so each is given a `keyCommands` of its own as the app runs, over what it had.
/// Which commands, Keys.swift says (`ahead`).
enum KeysAhead {
  /// react-native-screens' tab bar and its stack of pages, and React Native's text view. test/mac-chain.test.mjs holds that the libraries
  /// still have them.
  static let classes = ["RNSTabBarController", "RNSNavigationController", "RCTUITextView"]
  private static var done = false

  /// On the main thread, as FcKeys is.
  static func install() {
    if done { return }
    done = true
    let name = #selector(getter: UIResponder.keyCommands)
    for each in classes {
      guard let owner = NSClassFromString(each), let was = class_getInstanceMethod(owner, name) else { continue }
      // Its own, or the one it has from UIKit's class: it is asked as before.
      let theirs = unsafeBitCast(method_getImplementation(was), to: (@convention(c) (AnyObject, Selector) -> NSArray?).self)
      let both: @convention(block) (AnyObject) -> NSArray? = { responder in
        let had = theirs(responder, name)
        guard let responder = responder as? UIResponder else { return had }
        return FcKeys.shared.ahead(at: responder, of: had as? [UIKeyCommand] ?? []) as NSArray
      }
      class_replaceMethod(owner, name, imp_implementationWithBlock(both), method_getTypeEncoding(was))
    }
  }
}
#endif
