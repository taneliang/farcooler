// Presses keys and lets a file go, in the app's own Swift on the stand-in UIKit. Each line out is `what: what came of it`.
import Foundation

let keys = CommandLine.arguments[1], file = URL(fileURLWithPath: CommandLine.arguments[2])

/// The menu bar, as the app's delegate has Keys.swift fill it.
final class Bar: UIMenuBuilder {
  var system: UIMenuSystem { .main }
  var commands: [UIKeyCommand] = []
  func remove(menu: UIMenu.Identifier) {}
  func insertSibling(_ menu: UIMenu, afterMenu: UIMenu.Identifier) { add(menu) }
  func insertChild(_ menu: UIMenu, atStartOfMenu: UIMenu.Identifier) { add(menu) }
  func insertChild(_ menu: UIMenu, atEndOfMenu: UIMenu.Identifier) { add(menu) }
  private func add(_ menu: UIMenu) { commands += menu.children.compactMap { $0 as? UIKeyCommand } }
}
final class Around: UIResponder { let round: UIResponder; init(_ round: UIResponder) { self.round = round }; override var next: UIResponder? { round } }
func system(_ input: String, _ flags: UIKeyModifierFlags) -> UIKeyCommand { UIKeyCommand(title: "", action: "theirs", input: input, modifierFlags: flags, propertyList: "the system’s own") }
/// The tab bar's, as the runs have it: ⌃⌘↓ went from Board to Landings.
let tabs = Around(UIResponder())
tabs.theirs = [system(UIKeyCommand.inputUpArrow, [.control, .command]), system(UIKeyCommand.inputDownArrow, [.control, .command])]
let page = Around(tabs)
final class Words: UITextView { override var next: UIResponder? { page } }
func words(editable: Bool) -> Words {
  let view = Words(frame: .zero)
  view.isEditable = editable
  view.theirs = [system("c", .command)]
  return view
}
var said = "nothing"
FcKeys.shared.heard = { said = $0 }
func press(_ input: String, _ flags: UIKeyModifierFlags, on first: UIResponder) -> String {
  said = "nothing"
  UIApplication.shared.first = first
  var at: UIResponder? = first
  while let here = at {
    if (here.keyCommands ?? []).contains(where: { $0.input == input && $0.modifierFlags == flags }) { return "the system’s own" }
    at = here.next
  }
  let bar = Bar()
  FcKeys.shared.build(bar)
  for command in bar.commands where command.input == input && command.modifierFlags == flags && FcKeys.shared.can(command) { FcKeys.shared.perform(command) }
  return said
}
FcKeys.shared.set(keys)
let up = UIKeyCommand.inputUpArrow, down = UIKeyCommand.inputDownArrow, escape = UIKeyCommand.inputEscape, both: UIKeyModifierFlags = [.control, .command]
let reading = words(editable: false), writing = words(editable: true)
print("next:", press("]", both, on: page))
print("previous:", press("[", both, on: page))
print("next, reading:", press("]", both, on: reading))
print("next, writing:", press("]", both, on: writing))
print("down and up of the tab bar:", press(down, both, on: page), press(up, both, on: page))
print("back:", press("[", .command, on: page))
print("escape, reading:", press(escape, [], on: reading))
print("down, reading:", press(down, [], on: reading))
print("copy, reading:", press("c", .command, on: reading))
print("down, writing:", press(down, [], on: writing))

/// What ⌃⌘S leaves the sidebar as, and what its menu then offers.
func sidebar() -> String {
  _ = press("s", both, on: writing)
  let bar = Bar()
  FcKeys.shared.build(bar)
  let command = bar.commands.first { $0.input == "s" }!
  FcKeys.shared.name(command)
  return "\(MacSidebar.hidden.map { $0 ? "hidden" : "shown" } ?? "none"), \(command.title)"
}
print("sidebar:", sidebar(), "then", sidebar())
MacSidebar.hidden = nil
print("no sidebar:", sidebar())

// The chat: a conversation with a row in it, and under it the message box, all in a window.
UserDefaults.standard.set(true, forKey: "fcDrops")
/// The deepest view that is willing has a file: a text view through its own delegate, any other through its drop interaction.
func let_go(at point: CGPoint, of chat: MacHand, _ provider: NSItemProvider) -> String {
  let window = chat.window!
  guard let hit = window.hitTest(point, with: nil) else { return "nothing there" }
  let session = UIDropSession([UIDragItem(provider)])
  session.at = point
  if let text = hit as? UITextView, text.isEditable, let asked = text.textDropDelegate {
    let request = UITextDropRequest(session), proposal = asked.textDroppableView(text, proposalForDrop: request)
    if proposal.operation == .cancel { return "refused" }
    if proposal.dropPerformer == .view { return "the words" }
    asked.textDroppableView(text, willPerformDrop: request)
    return "taken"
  }
  var at: UIView? = hit
  while let view = at {
    for case let one as UIDropInteraction in view.interactions where one.delegate!.dropInteraction(one, canHandle: session) {
      if one.delegate!.dropInteraction(one, sessionDidUpdate: session).operation == .cancel { return "refused" }
      one.delegate!.dropInteraction(one, performDrop: session)
      one.delegate!.dropInteraction(one, sessionDidEnd: session)
      return view === window ? "taken by the window" : "taken by \(type(of: view))"
    }
    at = view.superview
  }
  return "nothing took it"
}
var windows: [UIWindow] = []
func chat(on: Bool) -> (MacHand, MacHand, UIView, UITextView) {
  let whole = MacHand(), box = MacHand(), row = UIView(frame: CGRect(x: 0, y: 0, width: 400, height: 60)), typed = UITextView(frame: CGRect(x: 10, y: 10, width: 300, height: 30))
  let wordsThere = UITextView(frame: CGRect(x: 0, y: 100, width: 400, height: 60))
  wordsThere.isEditable = false
  whole.frame = CGRect(x: 0, y: 0, width: 400, height: 600)
  box.frame = CGRect(x: 0, y: 540, width: 400, height: 60)
  box.addSubview(typed)
  for view in [row, wordsThere, box] { whole.addSubview(view) }
  whole.drop = on
  box.drop = on
  box.box = true
  // A window for each, kept as long as its chat is looked at.
  let window = UIWindow(frame: whole.frame)
  windows.append(window)
  window.addSubview(whole)
  return (whole, box, row, typed)
}
func got(_ hand: MacHand) -> String {
  RunLoop.main.run(until: Date().addingTimeInterval(0.05))
  return hand.onFiles.said.flatMap { ($0["files"] as? [[String: Any]]) ?? [] }.compactMap { $0["name"] as? String }.joined(separator: ",")
}
let touch = UIEvent(.touches)
for (name, point) in [("a row", CGPoint(x: 50, y: 30)), ("read-only words", CGPoint(x: 50, y: 130)), ("between rows", CGPoint(x: 50, y: 300))] {
  let (whole, box, _, _) = chat(on: true)
  print("file on \(name):", let_go(at: point, of: whole, NSItemProvider(file: file)), got(whole), got(box))
}
do {
  let (whole, box, row, typed) = chat(on: true)
  print("file on the box:", let_go(at: CGPoint(x: 50, y: 560), of: whole, NSItemProvider(file: file)), got(whole), got(box))
  print("words on a row:", let_go(at: CGPoint(x: 50, y: 30), of: whole, NSItemProvider(file: nil)), got(whole))
  print("words on the box:", let_go(at: CGPoint(x: 50, y: 560), of: whole, NSItemProvider(file: nil)))
  print("a click on a row:", whole.hitTest(CGPoint(x: 50, y: 30), with: touch) === row)
  print("a click on the box:", whole.hitTest(CGPoint(x: 50, y: 560), with: touch) === typed)
  // A right-click may be asked with no event: what is on the words is to be found all the same (ov-2352).
  let (other, _, _, _) = chat(on: true)
  print("a press that says no event on words:", (other.hitTest(CGPoint(x: 50, y: 130), with: nil) as? UITextView)?.isEditable == false)
  // A scroll view in a row, scrolled across: the swipe back has to find it under the chat's cover.
  let across = UIScrollView(frame: CGRect(x: 0, y: 0, width: 400, height: 60))
  across.contentSize = CGSize(width: 800, height: 60)
  across.contentOffset = CGPoint(x: 100, y: 0)
  row.addSubview(across)
  let back = MacHand()
  back.frame = whole.frame
  back.addSubview(whole)
  back.back = true
  UIPanGestureRecognizer.speed = CGPoint(x: 100, y: 0)
  let swipe = Mirror(reflecting: back).children.compactMap { $0.value as? UIPanGestureRecognizer }.first!
  print("swipe over what scrolls:", back.gestureRecognizerShouldBegin(swipe))
}
// The chat is marked while a file is held over it or its box, and no longer.
do {
  let (whole, _, _, typed) = chat(on: true)
  let window = whole.window!, over = window.interactions.compactMap { $0 as? UIDropInteraction }.first!
  let files = UIDropSession([UIDragItem(NSItemProvider(file: file))])
  func marked() -> String { whole.layer.borderWidth > 0 ? "marked" : "plain" }
  var seen = [marked()]
  files.at = CGPoint(x: 50, y: 30)
  _ = over.delegate!.dropInteraction(over, sessionDidUpdate: files)
  seen.append(marked())
  // On to the box: which is told first isn't said.
  _ = window.hitTest(CGPoint(x: 50, y: 560), with: nil)
  typed.textDropDelegate!.textDroppableView(typed, dropSessionDidEnter: files)
  over.delegate!.dropInteraction(over, sessionDidExit: files)
  seen.append(marked())
  typed.textDropDelegate!.textDroppableView(typed, dropSessionDidEnd: files)
  seen.append(marked())
  print("held over:", seen.joined(separator: " "))
  print("windows' interactions:", window.interactions.count)
}
// Before the drop a Mac may say no items, or items with no types: the window takes those, and judges when let go (ov-2352).
do {
  /// What the window says of a drag over a row, and what the chat then got: `known` is what its items are by the drop.
  func drag(_ items: [NSItemProvider], known: () -> Void = {}) -> String {
    let (whole, _, _, _) = chat(on: true)
    let window = whole.window!, one = window.interactions.compactMap { $0 as? UIDropInteraction }.first!
    let session = UIDropSession(items.map { UIDragItem($0) })
    session.at = CGPoint(x: 50, y: 30)
    guard one.delegate!.dropInteraction(one, canHandle: session) else { return "refused" }
    let operation = one.delegate!.dropInteraction(one, sessionDidUpdate: session).operation
    let mark = whole.layer.borderWidth > 0 ? "marked" : "plain"
    known()
    one.delegate!.dropInteraction(one, performDrop: session)
    one.delegate!.dropInteraction(one, sessionDidEnd: session)
    let files = got(whole)
    return "\(operation == .copy ? "copy" : "cancel") \(mark) \(files.isEmpty ? "nothing" : files)"
  }
  let late = NSItemProvider(types: [])
  print("types that come with the drop:", drag([late]) { late.file = file; late.registeredTypeIdentifiers = ["public.file-url"] })
  let words = NSItemProvider(types: [])
  print("and are words:", drag([words]) { words.registeredTypeIdentifiers = ["public.utf8-plain-text"] })
  // Run 53255765857: Finder's .txt is offered by its content's type alone, with no name, before the drop and perhaps at it.
  print("a file by its content's type alone:", drag([NSItemProvider(types: ["public.plain-text"], file: file, named: false)]))
  print("no items:", drag([]))
  print("a picture with no name:", drag([NSItemProvider(types: ["public.image"])]).split(separator: " ").prefix(2).joined(separator: " "))
  print("words known from the start:", drag([NSItemProvider(types: ["public.utf8-plain-text"], file: file, named: false)]))
  print("a link:", drag([NSItemProvider(types: ["public.url"], file: file, named: false)]))
}
do {
  let (whole, _, _, _) = chat(on: false)
  print("file where none is taken:", let_go(at: CGPoint(x: 50, y: 30), of: whole, NSItemProvider(file: file)))
}
