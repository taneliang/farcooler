// What the Mac's own Swift uses of UIKit (test/mac-swift.test.mjs). Each name says the Mac Catalyst it came with, where that is
// after 13.1, as Apple's documentation has it on Dec 31, 2026: that is what the test is for. Add it with each name.
@_exported import Foundation

public struct UIKeyModifierFlags: OptionSet {
  public let rawValue: Int
  public init(rawValue: Int) { self.rawValue = rawValue }
  public static let shift = Self(rawValue: 1), control = Self(rawValue: 2), alternate = Self(rawValue: 4), command = Self(rawValue: 8)
}

@preconcurrency @MainActor open class UIResponder: NSObject { }
@preconcurrency @MainActor open class UIView: UIResponder { open var superview: UIView? { nil } }
@preconcurrency @MainActor open class UIWindow: UIView {
  open var isKeyWindow: Bool { false }
  open var rootViewController: UIViewController?
}
@preconcurrency @MainActor open class UIViewController: UIResponder { open var children: [UIViewController] { [] } }
@preconcurrency @MainActor open class UISplitViewController: UIViewController {
  public enum Column { case primary, secondary }
  public enum DisplayMode { case secondaryOnly, oneBesideSecondary }
  open var displayMode: DisplayMode { .oneBesideSecondary }
  open func show(_ column: Column) {}
  open func hide(_ column: Column) {}
}
@preconcurrency @MainActor open class UITabBarController: UIViewController {
  @available(iOS 18.0, macCatalyst 18.0, *)
  @preconcurrency @MainActor public class Sidebar {
    @available(iOS 18.0, macCatalyst 18.0, *)
    public var isHidden: Bool { get { false } set {} }
  }
  @available(iOS 18.0, macCatalyst 18.0, *)
  open var sidebar: Sidebar { fatalError() }
}
@preconcurrency @MainActor open class UIScene: UIResponder {}
@preconcurrency @MainActor open class UIWindowScene: UIScene { open var windows: [UIWindow] { [] } }
public class UIEvent {}
@preconcurrency @MainActor open class UIApplication: UIResponder {
  public static var shared: UIApplication { fatalError() }
  open var connectedScenes: [UIScene] { [] }
  @discardableResult open func sendAction(_ action: Selector, to target: Any?, from sender: Any?, for event: UIEvent?) -> Bool { false }
}
public class UITextRange {}
@preconcurrency @MainActor public protocol UITextInput: AnyObject { var markedTextRange: UITextRange? { get } }
@preconcurrency @MainActor open class UITextView: UIView, UITextInput {
  open var isEditable = true
  open var markedTextRange: UITextRange? { nil }
}

@preconcurrency @MainActor open class UIMenuElement: NSObject {
  public struct Attributes: OptionSet {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let disabled = Self(rawValue: 1)
  }
}
@preconcurrency @MainActor open class UIMenu: UIMenuElement {
  public struct Identifier: Sendable {
    public init(_ name: String) {}
    public static let about = Self(""), edit = Self(""), format = Self(""), preferences = Self(""), view = Self("")
    @available(iOS 15.0, macCatalyst 15.0, *) public static let sidebar = Self("")
    @available(iOS 16.0, macCatalyst 16.0, *) public static let find = Self("")
  }
  public struct Options: OptionSet {
    public let rawValue: UInt
    public init(rawValue: UInt) { self.rawValue = rawValue }
    public static let displayInline = Self(rawValue: 1)
  }
  public init(title: String = "", identifier: Identifier? = nil, options: Options = [], children: [UIMenuElement] = []) {}
  public required init() {}
}
@preconcurrency @MainActor open class UICommand: UIMenuElement {
  open var title = ""
  open var propertyList: Any? { nil }
  public required init() {}
  public convenience init(title: String, action: Selector, propertyList: Any? = nil) { self.init() }
}
@preconcurrency @MainActor open class UIKeyCommand: UICommand {
  public static let inputUpArrow = "", inputDownArrow = "", inputEscape = ""
  @available(iOS 15.0, macCatalyst 15.0, *) open var wantsPriorityOverSystemBehavior: Bool { get { false } set {} }
  public convenience init(title: String = "", action: Selector, input: String, modifierFlags: UIKeyModifierFlags = [], propertyList: Any? = nil,
                          discoverabilityTitle: String? = nil, attributes: UIMenuElement.Attributes = []) { self.init() }
}
@preconcurrency @MainActor open class UIMenuSystem: NSObject, Equatable {
  public static var main: UIMenuSystem { fatalError() }
  open func setNeedsRebuild() {}
  nonisolated public static func == (a: UIMenuSystem, b: UIMenuSystem) -> Bool { a === b }
}
@preconcurrency @MainActor public protocol UIMenuBuilder {
  var system: UIMenuSystem { get }
  func remove(menu: UIMenu.Identifier)
  func insertSibling(_ menu: UIMenu, afterMenu: UIMenu.Identifier)
  func insertChild(_ menu: UIMenu, atStartOfMenu: UIMenu.Identifier)
  func insertChild(_ menu: UIMenu, atEndOfMenu: UIMenu.Identifier)
}
