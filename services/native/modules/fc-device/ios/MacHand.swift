#if targetEnvironment(macCatalyst)
import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers
import WebKit

/// What a Mac's pointer, trackpad and clipboard do to a view (ov-2263). One view, and each part of it is off until its
/// prop turns it on:
///
/// - `menu`: a right-click shows these entries. `copy` in one is put on the clipboard here, and nothing is sent.
/// - `hover`: it is shaded while the pointer is over it.
/// - `drop`: files dropped on it are copied and said by `onFiles`.
/// - `box`: with `drop`, it holds one message box: so are files pasted while the keyboard is inside it, and ones dropped on
///   the box's own text view. A whole chat is without it, takes what is dropped anywhere on it but its box (ov-2311), through
///   the window (`WindowDrop`, ov-2352), and is marked while a file is held over it or its box (ov-2336).
/// - `back`: a two-finger swipe to the right says `onBack`.
public class MacHand: ExpoView, UIContextMenuInteractionDelegate, UIDropInteractionDelegate, UIGestureRecognizerDelegate, UITextDropDelegate {
  let onPick = EventDispatcher()
  let onFiles = EventDispatcher()
  let onBack = EventDispatcher()

  var entries: [[String: String]] = [] { didSet { menuInteraction.map(removeInteraction); menuInteraction = nil; if !entries.isEmpty { let added = UIContextMenuInteraction(delegate: self); addInteraction(added); menuInteraction = added } } }
  var hover = false { didSet { hovering.isEnabled = hover } }
  var drop = false { didSet { wire() } }
  var box = false { didSet { wire(); setNeedsLayout() } }
  var back = false { didSet { swipe.isEnabled = back } }

  private var menuInteraction: UIContextMenuInteraction?
  private var dropInteraction: UIDropInteraction?
  /// What answered for the message box's text view before this did: React Native's own.
  private weak var textsOwn: UITextDropDelegate?
  /// What in this chat a file is held over now: the chat is marked while there is any.
  private var held = Set<ObjectIdentifier>() { didSet { if held.isEmpty != oldValue.isEmpty { mark() } } }
  private lazy var hovering = UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:)))
  private lazy var swipe = UIPanGestureRecognizer(target: self, action: #selector(swiped(_:)))

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // Scrolls of a trackpad alone: a drag with the button down stays a drag.
    swipe.allowedScrollTypesMask = .continuous
    swipe.allowedTouchTypes = []
    for recognizer in [hovering, swipe] as [UIGestureRecognizer] {
      recognizer.delegate = self
      recognizer.isEnabled = false
      addGestureRecognizer(recognizer)
    }
  }

  /// A file dropped on the message box would else be taken by its text view, as its name. The text view keeps its drop,
  /// for words dragged into it, and asks here first.
  public override func layoutSubviews() {
    super.layoutSubviews()
    if drop, box { askFirst(in: self) }
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    wire()
  }

  /// A box takes drops itself. A whole chat's come through its window: run 53183716963 let a file go over a question row
  /// of a chat that had an interaction and a text view of its own, and nothing took it.
  private func wire() {
    if drop, box {
      if dropInteraction == nil { let added = UIDropInteraction(delegate: self); addInteraction(added); dropInteraction = added }
    } else {
      dropInteraction.map(removeInteraction)
      dropInteraction = nil
    }
    if drop, let window { WindowDrop.shared.watch(window) }
    if !drop || box { held = [] }
  }

  /// And a text view made since, or a `drop` turned on since, in a box lays nothing out here.
  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    if drop, box { askFirst(in: self) }
    return super.hitTest(point, with: event)
  }

  /// A file is held over `view`, or no longer is. The chat it is in shows that it will be taken. `anything`: whatever is
  /// held, as the window can't tell yet what it is.
  fileprivate func hold(_ view: AnyObject, _ session: UIDropSession, _ over: Bool, anything: Bool = false) {
    var at: UIView? = self
    while let here = at {
      if let chat = here as? MacHand, chat.drop, !chat.box {
        if !over { chat.held.remove(ObjectIdentifier(view)) } else if anything || Self.mayHoldFile(session) { chat.held.insert(ObjectIdentifier(view)) }
        return
      }
      at = here.superview
    }
  }

  private func mark() {
    let over = !held.isEmpty
    layer.borderWidth = over ? 2 : 0
    layer.borderColor = over ? tintColor.cgColor : nil
    layer.backgroundColor = over ? tintColor.withAlphaComponent(0.08).cgColor : nil
  }

  private func askFirst(in view: UIView) {
    if let text = view as? UITextView, text.textDropDelegate !== self {
      textsOwn = text.textDropDelegate
      text.textDropDelegate = self
    }
    view.subviews.forEach(askFirst)
  }

  /// The files of a drop on a text view under this one. None: the drop is the text view's own.
  private func files(on view: UIView, _ request: UITextDropRequest) -> [NSItemProvider] {
    guard drop, view.isDescendant(of: self) else { return [] }
    return request.dropSession.items.map(\.itemProvider).filter(Self.isFile)
  }

  public func textDroppableView(_ textDroppableView: UIView & UITextDroppable, proposalForDrop request: UITextDropRequest) -> UITextDropProposal {
    let dropped = files(on: textDroppableView, request)
    DropLog.say("\(type(of: textDroppableView)) asked of a held \(dropped.isEmpty ? "thing that is no file for it" : "file")")
    if dropped.isEmpty {
      return textsOwn?.textDroppableView?(textDroppableView, proposalForDrop: request) ?? request.suggestedProposal
    }
    let proposal = UITextDropProposal(operation: .copy)
    // Nothing is put into the words.
    proposal.dropPerformer = .delegate
    return proposal
  }

  public func textDroppableView(_ textDroppableView: UIView & UITextDroppable, willPerformDrop request: UITextDropRequest) {
    let dropped = files(on: textDroppableView, request)
    DropLog.say("\(type(of: textDroppableView)) was let go on, with \(dropped.count) files")
    if dropped.isEmpty { textsOwn?.textDroppableView?(textDroppableView, willPerformDrop: request) } else { take(dropped) }
  }

  public func textDroppableView(_ textDroppableView: UIView & UITextDroppable, dropSessionDidEnter session: UIDropSession) {
    hold(textDroppableView, session, true)
    textsOwn?.textDroppableView?(textDroppableView, dropSessionDidEnter: session)
  }

  public func textDroppableView(_ textDroppableView: UIView & UITextDroppable, dropSessionDidExit session: UIDropSession) {
    hold(textDroppableView, session, false)
    textsOwn?.textDroppableView?(textDroppableView, dropSessionDidExit: session)
  }

  public func textDroppableView(_ textDroppableView: UIView & UITextDroppable, dropSessionDidEnd session: UIDropSession) {
    hold(textDroppableView, session, false)
    textsOwn?.textDroppableView?(textDroppableView, dropSessionDidEnd: session)
  }

  // MARK: The pointer

  @objc private func hovered(_ recognizer: UIHoverGestureRecognizer) {
    switch recognizer.state {
    case .began, .changed: layer.backgroundColor = UIColor.label.withAlphaComponent(0.06).cgColor
    default: layer.backgroundColor = nil
    }
  }

  public func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    let entries = self.entries
    // Now, and once the click under way has reached everyone: which of them hears of it first isn't said.
    takeBackPress(from: self)
    DispatchQueue.main.async { [weak self] in if let self { takeBackPress(from: self) } }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      UIMenu(children: entries.map { entry in
        UIAction(title: entry["label"] ?? "") { _ in
          if let text = entry["copy"] { UIPasteboard.general.string = text } else { self?.onPick(["id": entry["id"] ?? ""]) }
        }
      })
    }
  }

  // MARK: The trackpad

  public func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

  /// A swipe to the right, more across than down, and not over something that can still scroll that way itself.
  public override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === swipe else { return super.gestureRecognizerShouldBegin(gestureRecognizer) }
    let speed = swipe.velocity(in: self)
    guard speed.x > 0, speed.x > 2 * abs(speed.y) else { return false }
    var under = hitTest(swipe.location(in: self), with: nil)
    while let view = under, view !== self {
      // A page's own scrolling parts can't be asked from here, so none of a page goes back.
      if view is WKWebView { return false }
      if let scroll = view as? UIScrollView, scroll.contentSize.width > scroll.bounds.width + 1, scroll.contentOffset.x > 0.5 - scroll.adjustedContentInset.left { return false }
      under = view.superview
    }
    return true
  }

  @objc private func swiped(_ pan: UIPanGestureRecognizer) {
    if pan.state == .ended, pan.translation(in: self).x > 80 { onBack([:]) }
  }

  // MARK: Files

  public func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
    let takes = session.items.contains { Self.isFile($0.itemProvider) }
    DropLog.say("a message box's view asked whether it can take it: \(takes)")
    return takes
  }

  public func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
    UIDropProposal(operation: .copy)
  }

  public func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: UIDropSession) { hold(self, session, true) }
  public func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) { hold(self, session, false) }
  public func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) { hold(self, session, false) }

  public func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
    take(session.items.map(\.itemProvider).filter(Self.isFile))
  }

  /// A file, or a picture that isn't beside words: text copied from a page with pictures in it is pasted as text.
  private func pasted() -> [NSItemProvider] {
    let board = UIPasteboard.general
    let files = board.itemProviders.filter { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }
    if !files.isEmpty { return files }
    return board.hasStrings ? [] : board.itemProviders.filter { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }
  }

  /// For the message box's views: whether a held drag holds a file, or can't yet be told not to. Before the drop, Mac Catalyst can give an item provider
  /// no type identifiers at all, which come with the drop (FB21911058: https://developer.apple.com/forums/thread/814720).
  fileprivate static func mayHoldFile(_ session: UIDropSession) -> Bool {
    session.items.isEmpty || session.items.contains { $0.itemProvider.registeredTypeIdentifiers.isEmpty || isFile($0.itemProvider) }
  }

  fileprivate static func isFile(_ provider: NSItemProvider) -> Bool {
    provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) || provider.suggestedName != nil
  }

  /// For a drop on the window, where names and types are as good as they get. A file may still have no name, and be
  /// offered by its content's type alone (run 53255765857: `public.plain-text` for a .txt), so that is tried as one. The
  /// system makes a file of words and links too when asked: words come as UTF-8 text, and a link is a URL.
  fileprivate static func isDroppedFile(_ provider: NSItemProvider) -> Bool {
    if isFile(provider) { return true }
    let types = provider.registeredTypeIdentifiers
    guard !types.contains(UTType.utf8PlainText.identifier), let first = types.first, let type = UTType(first) else { return false }
    return type.conforms(to: .data) && !type.conforms(to: .url)
  }

  /// ⌘V while the keyboard is in a view under this one, ahead of the text view's own, but only for files.
  public override var keyCommands: [UIKeyCommand]? {
    guard drop, box, !pasted().isEmpty else { return super.keyCommands }
    let command = UIKeyCommand(input: "v", modifierFlags: .command, action: #selector(pasteFiles))
    command.wantsPriorityOverSystemBehavior = true
    return [command]
  }

  /// And the Edit menu's Paste, which a text view passes on when there is only a picture.
  public override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(UIResponderStandardEditActions.paste(_:)) { return drop && box && !pasted().isEmpty }
    return super.canPerformAction(action, withSender: sender)
  }

  public override func paste(_ sender: Any?) { pasteFiles() }

  @objc private func pasteFiles() { take(pasted()) }

  fileprivate func take(_ providers: [NSItemProvider]) {
    guard !providers.isEmpty else { return }
    let taken = TakenFiles()
    for provider in providers { taken.add(provider) }
    taken.tell { [weak self] in self?.onFiles($0) }
  }
}

/// A file held over a chat, taken by the window and handed to the chat under it (ov-2352). The window is round every row,
/// whatever the row is made of. A drop interaction is any view's to have, a window's too ("Any instance or subclass of
/// UIView can act as a drop destination":
/// https://developer.apple.com/documentation/uikit/making-a-view-into-a-drop-destination), and on Mac Catalyst a window's
/// is how Shiny's controls take files (https://shinylib.net/controls/file-drop/). Shiny, a third party, also says UIKit
/// gives a drop to the deepest view willing to take it, which would be why the message box's text view still has its own.
/// Apple doesn't confirm that (it says nothing on nested views), so don't rely on it as documented behaviour.
private final class WindowDrop: NSObject, UIDropInteractionDelegate {
  static let shared = WindowDrop()
  /// The chat the file is over now.
  private weak var over: MacHand?

  func watch(_ window: UIWindow) {
    guard !window.interactions.contains(where: { ($0 as? UIDropInteraction)?.delegate === self }) else { return }
    window.addInteraction(UIDropInteraction(delegate: self))
    DropLog.say("the window takes drops")
  }

  /// The chat on show under the file, found as a press there would be: one put away, or under something else, isn't hit.
  private func chat(_ interaction: UIDropInteraction, _ session: UIDropSession, _ asked: String) -> MacHand? {
    guard let window = interaction.view else { return nil }
    let point = session.location(in: window), hit = window.hitTest(point, with: nil)
    var at = hit
    while let view = at, (view as? MacHand)?.drop != true { at = view.superview }
    DropLog.say("the window, \(asked), over \(DropLog.chain(hit)): \(at == nil ? "no chat there" : "a chat's"); \(DropLog.items(session))")
    return at as? MacHand
  }

  private func mark(_ chat: MacHand?, _ session: UIDropSession) {
    if over !== chat { over?.hold(self, session, false) }
    over = chat
    chat?.hold(self, session, true, anything: true)
  }

  func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
    // Nothing is refused by its type: this is asked once, and before the drop Mac Catalyst may give a Finder file only its
    // content's type, or no type (FB21911058: https://developer.apple.com/forums/thread/814720). `performDrop` judges.
    DropLog.say("the window asked whether it can take it: true; \(DropLog.items(session))")
    return true
  }

  func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
    let found = chat(interaction, session, "sessionDidUpdate")
    mark(found, session)
    return UIDropProposal(operation: found == nil ? .cancel : .copy)
  }

  func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) { mark(nil, session) }
  func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) { mark(nil, session) }

  func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
    guard let found = chat(interaction, session, "performDrop") else { return }
    let files = session.items.map(\.itemProvider).filter(MacHand.isDroppedFile)
    DropLog.say("the window handed \(files.count) files to the chat")
    found.take(files)
  }
}

/// Which views were asked about a held file, on standard error, where a launch says `-fcDrops 1`: the Mac's walk does, and
/// says them of a drop that failed (scripts/mac-hands.mjs). Class names and type identifiers, and no file's name.
private enum DropLog {
  static var last = ""

  static func say(_ words: @autoclosure () -> String) {
    guard UserDefaults.standard.bool(forKey: "fcDrops") else { return }
    let line = words()
    // A held file is asked of again at each move.
    guard line != last else { return }
    last = line
    FileHandle.standardError.write(Data("fc-drop: \(line)\n".utf8))
  }

  /// How many items a drag has, what types each says it is, and whether it has a name.
  static func items(_ session: UIDropSession) -> String {
    let each = session.items.map { "[\($0.itemProvider.registeredTypeIdentifiers.joined(separator: " "))]\($0.itemProvider.suggestedName == nil ? "" : " named")" }
    return "\(each.count) items \(each.joined(separator: ", "))"
  }

  /// A view and what is round it, and which of them take drops.
  static func chain(_ view: UIView?) -> String {
    var at = view, names = [String]()
    while let here = at, names.count < 12 {
      let takes = here.interactions.contains { $0 is UIDropInteraction }
      names.append("\(type(of: here))\(takes ? "+drop" : "")\(here is UITextView ? "+text" : "")")
      at = here.superview
    }
    return names.isEmpty ? "no view" : names.joined(separator: " < ")
  }
}
#endif
