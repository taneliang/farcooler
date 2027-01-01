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
///   the box's own text view. A whole chat is without it, takes what is dropped anywhere on it but its box (ov-2311), and is
///   marked while a file is held over it or its box (ov-2336).
/// - `back`: a two-finger swipe to the right says `onBack`.
public class MacHand: ExpoView, UIContextMenuInteractionDelegate, UIDropInteractionDelegate, UIGestureRecognizerDelegate, UITextDropDelegate {
  let onPick = EventDispatcher()
  let onFiles = EventDispatcher()
  let onBack = EventDispatcher()

  var entries: [[String: String]] = [] { didSet { menuInteraction.map(removeInteraction); menuInteraction = nil; if !entries.isEmpty { let added = UIContextMenuInteraction(delegate: self); addInteraction(added); menuInteraction = added } } }
  var hover = false { didSet { hovering.isEnabled = hover } }
  var drop = false { didSet { dropInteraction.map(removeInteraction); dropInteraction = nil; if drop { let added = UIDropInteraction(delegate: self); addInteraction(added); dropInteraction = added }; cover() } }
  var box = false { didSet { cover(); setNeedsLayout() } }
  var back = false { didSet { swipe.isEnabled = back } }

  private var menuInteraction: UIContextMenuInteraction?
  private var dropInteraction: UIDropInteraction?
  /// What answered for the message box's text view before this did: React Native's own.
  private weak var textsOwn: UITextDropDelegate?
  private var catcher: Catcher?
  /// What in this chat a file is held over now: the chat is marked while there is any.
  private var held = Set<ObjectIdentifier>() { didSet { mark() } }
  /// The swipe looking for what scrolls under it, which the cover over a chat is not to answer.
  private static var looking = false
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
    cover()
  }

  /// A whole chat has a text view of its own over it, there from the start, as a file let go over a row was taken by
  /// nothing (ov-2323) and the message box's text view did take one. The box in the chat keeps its own.
  private func cover() {
    guard drop, !box else {
      catcher?.removeFromSuperview()
      catcher = nil
      held = []
      return
    }
    let catcher = self.catcher ?? Catcher(frame: bounds)
    if self.catcher == nil {
      catcher.textDropDelegate = self
      self.catcher = catcher
      addSubview(catcher)
    }
    catcher.frame = bounds
    bringSubviewToFront(catcher)
  }

  /// What is held over a whole chat is over that text view and not the row there. Asked for any other reason, it isn't there.
  ///
  /// And a text view made since, or a `drop` turned on since, in a box lays nothing out here.
  public override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    if drop, box { askFirst(in: self) }
    let hit = super.hitTest(point, with: event)
    guard let catcher, let hit, !Self.looking, Self.drags(event), !inBox(hit) else { return hit }
    return catcher
  }

  /// UIKit has no public name for a drag's event. It is one that is none of those with a name, or none is given: the
  /// Mac's runs took no file over a row while an event had to be there (ov-2336). A click, a scroll and the pointer
  /// each come with a named one.
  private static func drags(_ event: UIEvent?) -> Bool {
    guard let event else { return true }
    return ![UIEvent.EventType.touches, .motion, .remoteControl, .presses, .scroll, .hover, .transform].contains(event.type)
  }

  private func inBox(_ view: UIView) -> Bool {
    var at: UIView? = view
    while let here = at, here !== self {
      if let hand = here as? MacHand, hand.box { return true }
      at = here.superview
    }
    return false
  }

  /// A file is held over `view`, or no longer is. The chat it is in shows that it will be taken.
  private func hold(_ view: UIView, _ session: UIDropSession, _ over: Bool) {
    var at: UIView? = self
    while let here = at {
      if let chat = here as? MacHand, chat.drop, !chat.box {
        if !over { chat.held.remove(ObjectIdentifier(view)) } else if session.items.contains(where: { isFile($0.itemProvider) }) { chat.held.insert(ObjectIdentifier(view)) }
        return
      }
      at = here.superview
    }
  }

  private func mark() {
    guard let catcher else { return }
    let over = !held.isEmpty
    catcher.layer.borderWidth = over ? 2 : 0
    catcher.layer.borderColor = over ? tintColor.cgColor : nil
    catcher.backgroundColor = over ? tintColor.withAlphaComponent(0.08) : .clear
  }

  /// Over the whole of a chat, and there for a drag alone: no click finds it, no screen reader hears it, and it never has the keyboard.
  private final class Catcher: UITextView {
    override init(frame: CGRect, textContainer: NSTextContainer?) {
      super.init(frame: frame, textContainer: textContainer)
      backgroundColor = .clear
      isScrollEnabled = false
      accessibilityElementsHidden = true
    }
    required init?(coder: NSCoder) { nil }
    override var canBecomeFirstResponder: Bool { false }
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { nil }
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
    return request.dropSession.items.map(\.itemProvider).filter(isFile)
  }

  public func textDroppableView(_ textDroppableView: UIView & UITextDroppable, proposalForDrop request: UITextDropRequest) -> UITextDropProposal {
    if files(on: textDroppableView, request).isEmpty {
      // Words are for the box.
      if textDroppableView === catcher { return UITextDropProposal(operation: .cancel) }
      return textsOwn?.textDroppableView?(textDroppableView, proposalForDrop: request) ?? request.suggestedProposal
    }
    let proposal = UITextDropProposal(operation: .copy)
    // Nothing is put into the words.
    proposal.dropPerformer = .delegate
    return proposal
  }

  public func textDroppableView(_ textDroppableView: UIView & UITextDroppable, willPerformDrop request: UITextDropRequest) {
    let dropped = files(on: textDroppableView, request)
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
    Self.looking = true
    var under = hitTest(swipe.location(in: self), with: nil)
    Self.looking = false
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
    session.items.contains { isFile($0.itemProvider) }
  }

  public func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
    UIDropProposal(operation: .copy)
  }

  public func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: UIDropSession) { hold(self, session, true) }
  public func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) { hold(self, session, false) }
  public func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) { hold(self, session, false) }

  public func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
    take(session.items.map(\.itemProvider).filter(isFile))
  }

  /// A file, or a picture that isn't beside words: text copied from a page with pictures in it is pasted as text.
  private func pasted() -> [NSItemProvider] {
    let board = UIPasteboard.general
    let files = board.itemProviders.filter { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }
    if !files.isEmpty { return files }
    return board.hasStrings ? [] : board.itemProviders.filter { $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }
  }

  private func isFile(_ provider: NSItemProvider) -> Bool {
    provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) || provider.suggestedName != nil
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

  /// Copies each into the app's own temporary folder, and says what it got. A folder is left out.
  private func take(_ providers: [NSItemProvider]) {
    guard !providers.isEmpty else { return }
    let group = DispatchGroup(), lock = NSLock()
    var files = [Int: [String: Any]](), unreadable = 0
    for (index, provider) in providers.enumerated() {
      group.enter()
      let done: (URL?) -> Void = { url in
        let file = url.flatMap(Self.keep)
        lock.lock()
        if let file { files[index] = file } else { unreadable += 1 }
        lock.unlock()
        group.leave()
      }
      let type = provider.registeredTypeIdentifiers.first { $0 != UTType.fileURL.identifier && (UTType($0)?.conforms(to: .data) ?? false) }
      if let type {
        // The system's copy is gone when this returns, so ours is made inside it.
        provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in done(url) }
      } else {
        provider.loadDataRepresentation(forTypeIdentifier: UTType.fileURL.identifier) { data, _ in
          done(data.flatMap { URL(dataRepresentation: $0, relativeTo: nil) })
        }
      }
    }
    group.notify(queue: .main) { [weak self] in
      self?.onFiles(["files": files.sorted { $0.key < $1.key }.map(\.value), "unreadable": unreadable])
    }
  }

  private static func keep(_ from: URL) -> [String: Any]? {
    let scoped = from.startAccessingSecurityScopedResource()
    defer { if scoped { from.stopAccessingSecurityScopedResource() } }
    var folder: ObjCBool = false
    guard FileManager.default.fileExists(atPath: from.path, isDirectory: &folder), !folder.boolValue else { return nil }
    let room = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    var to = room.appendingPathComponent(from.lastPathComponent)
    var type = UTType(filenameExtension: from.pathExtension)
    do {
      try FileManager.default.createDirectory(at: room, withIntermediateDirectories: true)
      // No agent reads HEIC or TIFF, which a photo or a screenshot can come as: such a picture goes as JPEG.
      if let type, type.conforms(to: .image), ![UTType.png, .jpeg, .gif, .webP, .svg].contains(type), let jpeg = UIImage(contentsOfFile: from.path)?.jpegData(compressionQuality: 0.9) {
        to = to.deletingPathExtension().appendingPathExtension("jpg")
        try jpeg.write(to: to)
      } else {
        try FileManager.default.copyItem(at: from, to: to)
      }
      type = UTType(filenameExtension: to.pathExtension)
      let size = try to.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      return ["uri": to.absoluteString, "name": to.lastPathComponent, "type": type?.preferredMIMEType ?? "", "size": size]
    } catch {
      return nil
    }
  }
}
#endif
