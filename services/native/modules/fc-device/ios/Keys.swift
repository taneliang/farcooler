import Foundation
#if os(iOS)
import UIKit
import WebKit

/// The app's key commands (ov-2262), as the system's own: in the menu bar on a Mac and on iPadOS, and listed on an iPad
/// while ⌘ is held. JavaScript says which there are now (glacier-core's select/keys.ts); this puts them in the menu and
/// says which was pressed. The AppDelegate hands on the three things UIKit asks it (keys-plugin.js).
///
/// A command with no ⌘ is the page's before it is ours: a terminal or a page of changes keeps it, and a text field does
/// too (not words that can only be selected) unless the command is for typing, as Return to send is. Nothing is taken from an input method that is composing.
public final class FcKeys: NSObject {
  public static let shared = FcKeys()

  private struct Key: Decodable {
    let id: String
    let input: String
    let mods: [String]
    let menu: String
    let title: String
    let enabled: Bool
    let typing: Bool
  }

  static let action = Selector(("fcKeyCommand:"))

  private var keys: [Key] = []
  var heard: ((String) -> Void)?
  fileprivate weak var first: UIResponder?

  func set(_ json: String) {
    keys = (try? JSONDecoder().decode([Key].self, from: Data(json.utf8))) ?? []
    UIMenuSystem.main.setNeedsRebuild()
  }

  public func build(_ builder: UIMenuBuilder) {
    guard builder.system == .main else { return }
    // The system's own have keys of ours (⌘F, ⌘J, ⌘[, ⌘,), and a menu takes each key once.
    builder.remove(menu: .format)
    builder.remove(menu: .preferences)
    if #available(iOS 16.0, *) { builder.remove(menu: .find) }
    #if targetEnvironment(macCatalyst)
    if MainActor.assumeIsolated({ MacUpdates.on }) {
      let check = UICommand(title: "Check for Updates…", action: FcKeys.action, propertyList: MacUpdates.command)
      builder.insertSibling(UIMenu(title: "", options: .displayInline, children: [check]), afterMenu: .about)
    }
    #endif
    var after = UIMenu.Identifier.view
    for (name, title) in [("go", "Go"), ("workspace", "Workspace"), ("message", "Message")] {
      let children = commands(in: name)
      if children.isEmpty { continue }
      let identifier = UIMenu.Identifier("dev.farcooler.menu.\(name)")
      builder.insertSibling(UIMenu(title: title, identifier: identifier, children: children), afterMenu: after)
      after = identifier
    }
    let edit = commands(in: "edit")
    if !edit.isEmpty { builder.insertChild(UIMenu(title: "", options: .displayInline, children: edit), atEndOfMenu: .edit) }
  }

  /// ⌃⌘↓ and ⌃⌘↑, asked for by the last responder too (ov-2311). In the first run on a Mac the menu's ⌃⌘↓ never came,
  /// while its ⌃⌘1 to ⌃⌘5 did and so did a plain ↓. macOS has ⌃⌘↓ as a key of its text system's (a paragraph's
  /// writing direction). A press goes one way or the other, so it acts once.
  public var beside: [UIKeyCommand] {
    #if targetEnvironment(macCatalyst)
    return commands { $0.enabled && $0.mods.contains("cmd") && ["up", "down"].contains($0.input) }
    #else
    return []
    #endif
  }

  private func commands(in menu: String) -> [UIKeyCommand] { commands { $0.menu == menu } }

  private func commands(_ which: (Key) -> Bool) -> [UIKeyCommand] {
    keys.filter(which).map { key in
      var flags: UIKeyModifierFlags = []
      if key.mods.contains("cmd") { flags.insert(.command) }
      if key.mods.contains("ctrl") { flags.insert(.control) }
      if key.mods.contains("alt") { flags.insert(.alternate) }
      if key.mods.contains("shift") { flags.insert(.shift) }
      let command = UIKeyCommand(title: key.title, action: FcKeys.action, input: input(key.input), modifierFlags: flags,
                                 propertyList: key.id, discoverabilityTitle: key.title,
                                 attributes: key.enabled ? [] : .disabled)
      // Before the system's own use of the key: the arrows' focus and scrolling, and a text view's Return.
      command.wantsPriorityOverSystemBehavior = true
      return command
    }
  }

  private func input(_ named: String) -> String {
    switch named {
    case "up": return UIKeyCommand.inputUpArrow
    case "down": return UIKeyCommand.inputDownArrow
    case "return": return "\r"
    case "escape": return UIKeyCommand.inputEscape
    default: return named
    }
  }

  /// Whether the command acts, asked as its key is pressed and as its menu is drawn. False leaves the key to whatever
  /// has the keys.
  public func can(_ sender: Any?) -> Bool {
    #if targetEnvironment(macCatalyst)
    if (sender as? UICommand)?.propertyList as? String == MacUpdates.command { return true }
    #endif
    guard let id = (sender as? UICommand)?.propertyList as? String, let key = keys.first(where: { $0.id == id }) else { return false }
    if !key.enabled { return false }
    if key.mods.contains("cmd") { return true }
    first = nil
    UIApplication.shared.sendAction(#selector(UIResponder.fcFindFirst(_:)), to: nil, from: nil, for: nil)
    guard let first else { return true }
    if inWeb(first) { return false }
    // A Mac's selectable words are a text view that takes no typing (shared/selectable.tsx), and it keeps the keyboard
    // once clicked: the plain keys stay ours there. ⌘C still copies what is selected.
    if let words = first as? UITextView, !words.isEditable { return true }
    guard let text = first as? UITextInput else { return true }
    return key.typing && text.markedTextRange == nil
  }

  private func inWeb(_ responder: UIResponder) -> Bool {
    var view = responder as? UIView
    while let at = view {
      if at is WKWebView { return true }
      view = at.superview
    }
    return false
  }

  public func perform(_ sender: UICommand) {
    guard let id = sender.propertyList as? String else { return }
    #if targetEnvironment(macCatalyst)
    if id == MacUpdates.command { return MainActor.assumeIsolated { MacUpdates.check() } }
    #endif
    heard?(id)
  }
}

extension UIResponder {
  /// Sent to nil, this reaches the first responder, which says who it is.
  @objc func fcFindFirst(_ sender: Any?) { FcKeys.shared.first = self }
}
#endif
