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

// The chat: a conversation with a row in it, and under it the message box.
func let_go(at point: CGPoint, _ event: UIEvent, of chat: MacHand, _ provider: NSItemProvider) -> String {
  guard let hit = chat.hitTest(point, with: event) else { return "nothing there" }
  let session = UIDropSession([UIDragItem(provider)])
  // What it is over takes it, or nothing does: so the run had it, where a row was over the chat's own.
  if let text = hit as? UITextView, text.isEditable, let asked = text.textDropDelegate {
    let request = UITextDropRequest(session), proposal = asked.textDroppableView(text, proposalForDrop: request)
    if proposal.operation == .cancel { return "refused" }
    if proposal.dropPerformer == .view { return "the words" }
    asked.textDroppableView(text, willPerformDrop: request)
    return "taken"
  }
  return hit.interactions.contains { $0 is UIDropInteraction } ? "taken by \(type(of: hit))" : "nothing took it"
}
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
  return (whole, box, row, typed)
}
func got(_ hand: MacHand) -> String {
  RunLoop.main.run(until: Date().addingTimeInterval(0.05))
  return hand.onFiles.said.flatMap { ($0["files"] as? [[String: Any]]) ?? [] }.compactMap { $0["name"] as? String }.joined(separator: ",")
}
let drag = UIEvent(.drag), touch = UIEvent(.touches)
for (name, point) in [("a row", CGPoint(x: 50, y: 30)), ("read-only words", CGPoint(x: 50, y: 130)), ("between rows", CGPoint(x: 50, y: 300))] {
  let (whole, box, _, _) = chat(on: true)
  print("file on \(name):", let_go(at: point, drag, of: whole, NSItemProvider(file: file)), got(whole), got(box))
}
do {
  let (whole, box, row, typed) = chat(on: true)
  print("file on the box:", let_go(at: CGPoint(x: 50, y: 560), drag, of: whole, NSItemProvider(file: file)), got(whole), got(box))
  print("words on a row:", let_go(at: CGPoint(x: 50, y: 30), drag, of: whole, NSItemProvider(file: nil)), got(whole))
  print("words on the box:", let_go(at: CGPoint(x: 50, y: 560), drag, of: whole, NSItemProvider(file: nil)))
  print("a click on a row:", whole.hitTest(CGPoint(x: 50, y: 30), with: touch) === row)
  print("a click on the box:", whole.hitTest(CGPoint(x: 50, y: 560), with: touch) === typed)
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
// Some of the system's drags may say no event at all (ov-2336).
do {
  let (whole, box, _, _) = chat(on: true)
  guard let hit = whole.hitTest(CGPoint(x: 50, y: 30), with: nil) as? UITextView else { fatalError("no cover") }
  let session = UIDropSession([UIDragItem(NSItemProvider(file: file))])
  hit.textDropDelegate!.textDroppableView(hit, willPerformDrop: UITextDropRequest(session))
  print("file asked with no event:", got(whole), got(box))
}
// The chat is marked while a file is held over it or its box, and no longer.
do {
  let (whole, _, _, typed) = chat(on: true)
  let cover = whole.hitTest(CGPoint(x: 50, y: 30), with: drag) as! UITextView
  _ = whole.hitTest(CGPoint(x: 50, y: 560), with: drag)
  let files = UIDropSession([UIDragItem(NSItemProvider(file: file))]), words = UIDropSession([UIDragItem(NSItemProvider(file: nil))])
  func marked() -> String { cover.layer.borderWidth > 0 ? "marked" : "plain" }
  var seen = [marked()]
  cover.textDropDelegate!.textDroppableView(cover, dropSessionDidEnter: files)
  seen.append(marked())
  // On to the box: which is told first isn't said.
  typed.textDropDelegate!.textDroppableView(typed, dropSessionDidEnter: files)
  cover.textDropDelegate!.textDroppableView(cover, dropSessionDidExit: files)
  seen.append(marked())
  typed.textDropDelegate!.textDroppableView(typed, dropSessionDidEnd: files)
  seen.append(marked())
  cover.textDropDelegate!.textDroppableView(cover, dropSessionDidEnter: words)
  seen.append(marked())
  print("held over:", seen.joined(separator: " "))
}
do {
  let (whole, _, _, _) = chat(on: false)
  print("file where none is taken:", let_go(at: CGPoint(x: 50, y: 30), drag, of: whole, NSItemProvider(file: file)))
}
