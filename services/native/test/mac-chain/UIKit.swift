// UIKit as the Mac run 53085987046 showed it, for test/mac-chain.test.mjs and test/words-room.test.mjs: as little as Keys.swift and MacHand.swift use, with
// the two things the run turned on. A key is asked of what has the keyboard, then of each thing round it, and then of the menu bar, and the
// first with a command for it has it, the system's own among them: so run 53101244585 had it too. A file let go is for what it is over.
// It is ours, so it can't show that UIKit does either: native.yml's `mac` job does.
import Foundation

typealias CGFloat = Foundation.CGFloat
typealias Selector = String
struct UIKeyModifierFlags: OptionSet { let rawValue: Int; static let shift = Self(rawValue: 1), control = Self(rawValue: 2), alternate = Self(rawValue: 4), command = Self(rawValue: 8) }

class UIResponder: NSObject {
  var next: UIResponder? { nil }
  var theirs: [UIKeyCommand] = []
  var keyCommands: [UIKeyCommand]? { theirs }
  func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool { false }
  func paste(_ sender: Any?) {}
}
enum UIResponderStandardEditActions {}

class UIGestureRecognizer: NSObject {
  enum State { case began, changed, ended, possible }
  var state = State.possible, isEnabled = true, allowedTouchTypes: [Int] = []
  weak var delegate: UIGestureRecognizerDelegate?
  init(target: Any?, action: Selector) {}
  func location(in view: UIView) -> CGPoint { .zero }
}
class UIHoverGestureRecognizer: UIGestureRecognizer {}
class UIPanGestureRecognizer: UIGestureRecognizer {
  enum Mask { case continuous }
  var allowedScrollTypesMask = Mask.continuous
  static var speed = CGPoint.zero
  func velocity(in view: UIView) -> CGPoint { Self.speed }
  func translation(in view: UIView) -> CGPoint { .zero }
}
protocol UIGestureRecognizerDelegate: AnyObject {}

final class UIEvent { enum EventType: Int { case touches, motion, remoteControl, presses, scroll = 10, hover = 11, transform = 14, drag = 9 }; let type: EventType; init(_ type: EventType) { self.type = type } }
protocol UIInteraction: AnyObject {}
class CALayer { var backgroundColor: Int?, borderColor: Int?, borderWidth: CGFloat = 0 }
class UIColor { static let label = UIColor(), clear = UIColor(); func withAlphaComponent(_ by: CGFloat) -> UIColor { self }; var cgColor: Int { 0 } }

class UIView: UIResponder {
  struct AutoresizingMask: OptionSet { let rawValue: Int; static let flexibleWidth = Self(rawValue: 2), flexibleHeight = Self(rawValue: 16) }
  var frame: CGRect
  var bounds: CGRect { CGRect(origin: .zero, size: frame.size) }
  var subviews: [UIView] = [], layer = CALayer(), backgroundColor: UIColor?, autoresizingMask: AutoresizingMask = [], accessibilityElementsHidden = false
  weak var superview: UIView?
  var isUserInteractionEnabled = true
  var interactions: [UIInteraction] = []
  var window: UIWindow? { self as? UIWindow ?? superview?.window }
  func didMoveToWindow() {}
  init(frame: CGRect) { self.frame = frame }
  override var next: UIResponder? { superview }
  var tintColor: UIColor = .label
  func addSubview(_ view: UIView) { view.superview = self; subviews.append(view); view.moved() }
  private func moved() { didMoveToWindow(); subviews.forEach { $0.moved() } }
  func bringSubviewToFront(_ view: UIView) { subviews.removeAll { $0 === view }; subviews.append(view) }
  func removeFromSuperview() { superview?.subviews.removeAll { $0 === self }; superview = nil }
  func addInteraction(_ one: UIInteraction) { interactions.append(one); (one as? UIDropInteraction)?.view = self }
  func removeInteraction(_ one: UIInteraction) { interactions.removeAll { $0 === one } }
  func addGestureRecognizer(_ one: UIGestureRecognizer) {}
  func setNeedsLayout() {}
  func layoutSubviews() {}
  func gestureRecognizerShouldBegin(_ one: UIGestureRecognizer) -> Bool { true }
  func isDescendant(of view: UIView) -> Bool { self === view || superview?.isDescendant(of: view) ?? false }
  func point(inside point: CGPoint, with event: UIEvent?) -> Bool { bounds.contains(point) }
  func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard self.point(inside: point, with: event) else { return nil }
    for view in subviews.reversed() { if let hit = view.hitTest(CGPoint(x: point.x - view.frame.minX, y: point.y - view.frame.minY), with: event) { return hit } }
    return self
  }
}
class UIWindow: UIView {}
class ExpoView: UIView { required init(appContext: AppContext? = nil) { super.init(frame: .zero) } }
class AppContext {}
class EventDispatcher { var said: [[String: Any]] = []; func callAsFunction(_ what: [String: Any]) { said.append(what) } }
class WKWebView: UIView {}
struct UIEdgeInsets { var left: CGFloat = 0 }
class UIScrollView: UIView { var contentSize = CGSize.zero, contentOffset = CGPoint.zero, adjustedContentInset = UIEdgeInsets() }
protocol UITextInput: AnyObject { var markedTextRange: Int? { get } }
class UITextView: UIScrollView, UITextInput {
  var isEditable = true, markedTextRange: Int?
  weak var textDropDelegate: UITextDropDelegate?
  var pasteConfiguration: UIPasteConfiguration?
  weak var pasteDelegate: UITextPasteDelegate?
  var isScrollEnabled = true
  var canBecomeFirstResponder: Bool { true }
  init(frame: CGRect, textContainer: NSTextContainer?) { super.init(frame: frame) }
  convenience override init(frame: CGRect) { self.init(frame: frame, textContainer: nil) }
  required init?(coder: NSCoder) { nil }
}
class NSTextContainer {}

// Menus and key commands.
class UIMenuElement: NSObject { struct Attributes: OptionSet { let rawValue: Int; static let disabled = Self(rawValue: 1) } }
class UIMenu: UIMenuElement {
  struct Identifier { let name: String; init(_ name: String) { self.name = name }; static let about = Self("about"), edit = Self("edit"), format = Self("format"), preferences = Self("preferences"), view = Self("view"), find = Self("find"), sidebar = Self("sidebar") }
  struct Options: OptionSet { let rawValue: Int; static let displayInline = Self(rawValue: 1) }
  let children: [UIMenuElement]
  init(title: String = "", identifier: Identifier? = nil, options: Options = [], children: [UIMenuElement] = []) { self.children = children }
}
class UICommand: UIMenuElement {
  var title: String
  let propertyList: Any?, attributes: Attributes
  init(title: String, action: Selector, propertyList: Any? = nil, attributes: Attributes = []) { self.title = title; self.propertyList = propertyList; self.attributes = attributes }
}
class UIKeyCommand: UICommand {
  static let inputUpArrow = "UIKeyInputUpArrow", inputDownArrow = "UIKeyInputDownArrow", inputEscape = "UIKeyInputEscape"
  let input: String?, modifierFlags: UIKeyModifierFlags
  var wantsPriorityOverSystemBehavior = false
  init(title: String = "", action: Selector, input: String, modifierFlags: UIKeyModifierFlags = [], propertyList: Any? = nil, discoverabilityTitle: String? = nil, attributes: Attributes = []) {
    self.input = input; self.modifierFlags = modifierFlags
    super.init(title: title, action: action, propertyList: propertyList, attributes: attributes)
  }
  convenience init(input: String, modifierFlags: UIKeyModifierFlags, action: Selector) { self.init(title: "", action: action, input: input, modifierFlags: modifierFlags) }
}
class UIMenuSystem: NSObject { static let main = UIMenuSystem(); func setNeedsRebuild() {} }
protocol UIMenuBuilder {
  var system: UIMenuSystem { get }
  func remove(menu: UIMenu.Identifier)
  func insertSibling(_ menu: UIMenu, afterMenu: UIMenu.Identifier)
  func insertChild(_ menu: UIMenu, atStartOfMenu: UIMenu.Identifier)
  func insertChild(_ menu: UIMenu, atEndOfMenu: UIMenu.Identifier)
}
class UIAction: UIMenuElement { init(title: String, handler: @escaping (UIAction) -> Void) {} }
class UIContextMenuConfiguration { init(identifier: Int?, previewProvider: (() -> Void)?, actionProvider: @escaping ([UIMenuElement]) -> UIMenu?) {} }
protocol UIContextMenuInteractionDelegate: AnyObject {}
class UIContextMenuInteraction: UIInteraction { init(delegate: UIContextMenuInteractionDelegate) {} }
enum MacUpdates { static let on = false, command = "updates"; static func check() {} }
/// MacSidebar.swift and HeldPress.swift have checks of their own (mac-swift and held-press).
enum MacSidebar { static let works = true, command = "mac.sidebar"; static var hidden: Bool? = false; static func toggle() { hidden = hidden.map { !$0 } } }
func takeBackPress(from view: UIView) {}
enum MainActor { static func assumeIsolated<T>(_ run: () -> T) -> T { run() } }

class UIApplication: UIResponder {
  static let shared = UIApplication()
  var first: UIResponder?
  @discardableResult func sendAction(_ action: Selector, to: Any?, from: Any?, for: UIEvent?) -> Bool { first?.fcFindFirst(nil); return first != nil }
}

// Dropping.
enum UIDropOperation { case cancel, copy }
class UIDragItem { let itemProvider: NSItemProvider; init(_ provider: NSItemProvider) { itemProvider = provider } }
class UIDropSession { let items: [UIDragItem]; var at = CGPoint.zero; init(_ items: [UIDragItem]) { self.items = items }; func location(in view: UIView) -> CGPoint { at } }
class UIDropProposal { let operation: UIDropOperation; init(operation: UIDropOperation) { self.operation = operation } }
class UITextDropProposal: UIDropProposal { enum Performer { case view, delegate }; var dropPerformer = Performer.view }
class UITextDropRequest { let dropSession: UIDropSession, suggestedProposal = UITextDropProposal(operation: .copy); init(_ session: UIDropSession) { dropSession = session } }
protocol UITextDroppable: AnyObject {}
extension UITextView: UITextDroppable {}
protocol UITextDropDelegate: AnyObject {
  func textDroppableView(_ textDroppableView: UIView & UITextDroppable, proposalForDrop request: UITextDropRequest) -> UITextDropProposal
  func textDroppableView(_ textDroppableView: UIView & UITextDroppable, willPerformDrop request: UITextDropRequest)
  func textDroppableView(_ textDroppableView: UIView & UITextDroppable, dropSessionDidEnter session: UIDropSession)
  func textDroppableView(_ textDroppableView: UIView & UITextDroppable, dropSessionDidExit session: UIDropSession)
  func textDroppableView(_ textDroppableView: UIView & UITextDroppable, dropSessionDidEnd session: UIDropSession)
}
protocol UIDropInteractionDelegate: AnyObject {
  func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool
  func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal
  func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: UIDropSession)
  func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession)
  func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession)
  func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession)
}
// Each of them is optional in UIKit.
extension UIDropInteractionDelegate {
  func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: UIDropSession) {}
}
class UIDropInteraction: UIInteraction { weak var delegate: UIDropInteractionDelegate?; weak var view: UIView?; init(delegate: UIDropInteractionDelegate) { self.delegate = delegate } }

// Pasting.
class UIPasteConfiguration { let acceptableTypeIdentifiers: [String]; init(acceptableTypeIdentifiers: [String]) { self.acceptableTypeIdentifiers = acceptableTypeIdentifiers } }
protocol UITextPasteConfigurationSupporting: AnyObject {}
extension UITextView: UITextPasteConfigurationSupporting {}
protocol UITextPasteItem: AnyObject { var itemProvider: NSItemProvider { get }; func setDefaultResult(); func setNoResult() }
protocol UITextPasteDelegate: AnyObject { func textPasteConfigurationSupporting(_ textPasteConfigurationSupporting: UITextPasteConfigurationSupporting, transform item: UITextPasteItem) }

// Files.
struct UTType: Equatable {
  /// What each is, of the few that are named here.
  static let kinds = ["public.png": ["public.image"], "public.jpeg": ["public.image"], "public.heic": ["public.image"], "public.svg-image": ["public.image", "public.text"], "public.image": ["public.data"], "public.html": ["public.text"], "public.utf8-plain-text": ["public.plain-text"], "public.plain-text": ["public.text"], "public.file-url": ["public.url"], "public.text": ["public.data"], "public.url": ["public.data"]]
  let identifier: String
  init?(_ name: String) { identifier = name }
  init?(filenameExtension: String) { identifier = ["png": "public.png", "heic": "public.heic", "jpg": "public.jpeg"][filenameExtension] ?? "public.data" }
  static let fileURL = UTType("public.file-url")!, image = UTType("public.image")!, data = UTType("public.data")!, text = UTType("public.text")!, url = UTType("public.url")!, utf8PlainText = UTType("public.utf8-plain-text")!
  static let png = UTType("public.png")!, jpeg = UTType("public.jpeg")!, gif = UTType("com.compuserve.gif")!, webP = UTType("org.webmproject.webp")!, svg = UTType("public.svg-image")!
  var preferredMIMEType: String? { ["public.png": "image/png", "public.jpeg": "image/jpeg"][identifier] ?? "text/plain" }
  func conforms(to other: UTType) -> Bool { self == other || (Self.kinds[identifier] ?? []).contains { UTType($0)!.conforms(to: other) } }
}
class NSItemProvider {
  var registeredTypeIdentifiers: [String], file: URL?
  var named = true
  var suggestedName: String? { named ? file?.lastPathComponent : nil }
  init(file: URL?, types: [String]? = nil) { self.file = file; registeredTypeIdentifiers = types ?? [file == nil ? "public.utf8-plain-text" : "public.file-url"] }
  init(types: [String], file: URL? = nil, named: Bool = true) { self.file = file; registeredTypeIdentifiers = types; self.named = named }
  func hasItemConformingToTypeIdentifier(_ name: String) -> Bool { registeredTypeIdentifiers.contains { UTType($0)!.conforms(to: UTType(name)!) } }
  func loadFileRepresentation(forTypeIdentifier: String, _ done: @escaping (URL?, Error?) -> Void) { DispatchQueue.global().async { [file] in done(file, nil) } }
  func loadDataRepresentation(forTypeIdentifier: String, _ done: @escaping (Data?, Error?) -> Void) { done(hasItemConformingToTypeIdentifier("public.file-url") ? file?.dataRepresentation : nil, nil) }
}
class UIPasteboard { static let general = UIPasteboard(); var itemProviders: [NSItemProvider] = [], hasStrings = false, string: String? }
/// A picture is a file that says so.
class UIImage { init?(contentsOfFile: String) { guard (try? String(contentsOfFile: contentsOfFile, encoding: .utf8))?.hasPrefix("a picture") == true else { return nil } }; func jpegData(compressionQuality: CGFloat) -> Data? { Data("a picture, as JPEG".utf8) } }
extension URL { func startAccessingSecurityScopedResource() -> Bool { false }; func stopAccessingSecurityScopedResource() {} }
