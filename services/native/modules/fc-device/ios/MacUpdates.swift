import Foundation
#if targetEnvironment(macCatalyst)
import UIKit

/// The Mac app's updates (ov-2264): loads the bundle that holds Sparkle (mac/updater/Updater.m), in a build that has one.
/// Only a build made with the owner's update key does. In any other this does nothing, and the menu has no command for it.
@MainActor
enum MacUpdates {
  /// The command's name, beside the app's own in Keys.swift.
  static let command = "mac.updates"
  private static var updater: NSObject?
  static var on: Bool { updater != nil }

  static func start() {
    guard updater == nil, Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") is String,
          let folder = Bundle.main.builtInPlugInsURL,
          let bundle = Bundle(url: folder.appendingPathComponent("FarCoolerUpdater.bundle")), bundle.load(),
          let type = bundle.principalClass as? NSObject.Type else { return }
    let made = type.init()
    _ = made.perform(NSSelectorFromString("start"))
    updater = made
    UIMenuSystem.main.setNeedsRebuild()
  }

  static func check() { _ = updater?.perform(NSSelectorFromString("check")) }
}
#endif
