// Presses and pastes round a message box's words, in the app's own Swift on the stand-in UIKit. Each line out is `what: what came of it`.
import Foundation

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
func file(_ name: String, _ says: String) -> URL { let at = folder.appendingPathComponent(name); try! says.write(to: at, atomically: true, encoding: .utf8); return at }
let png = NSItemProvider(file: file("one.png", "a picture"), types: ["public.png"]), photo = NSItemProvider(file: file("two.heic", "a picture"), types: ["public.heic"])
let broken = NSItemProvider(file: file("three.png", "nothing"), types: ["public.png"]), gone = NSItemProvider(file: nil, types: ["public.png"])
let words = NSItemProvider(file: nil), page = NSItemProvider(file: nil, types: ["public.html", "public.png", "public.utf8-plain-text"]), link = NSItemProvider(file: nil, types: ["public.url"])

/// The field on an iPhone: 44 pt of it, with one line of 20 in its middle, over the room.
let field = UIView(frame: CGRect(x: 0, y: 0, width: 300, height: 44)), line = UIView(frame: CGRect(x: 16, y: 12, width: 284, height: 20)), text = UITextView(frame: CGRect(x: 0, y: 0, width: 284, height: 20))
let room = WordsRoom()
room.frame = field.bounds
field.addSubview(room)
// The text view is made after the room.
let window = UIWindow(frame: field.bounds)
window.addSubview(field)
room.takes = true
field.addSubview(line)
line.addSubview(text)
let before = UIPasteConfiguration(acceptableTypeIdentifiers: ["theirs"])
text.pasteConfiguration = before
room.layoutSubviews()
for (name, point) in [("the words", CGPoint(x: 50, y: 20)), ("the padding over them", CGPoint(x: 50, y: 4)), ("under", CGPoint(x: 50, y: 42)), ("before", CGPoint(x: 4, y: 20))] {
  print("a press on \(name):", field.hitTest(point, with: nil) === text)
}
print("a press outside:", field.hitTest(CGPoint(x: 50, y: 60), with: nil) == nil)
text.isUserInteractionEnabled = false
print("a press with the words off:", field.hitTest(CGPoint(x: 50, y: 4), with: nil) === room)
text.isUserInteractionEnabled = true

final class Item: UITextPasteItem { let itemProvider: NSItemProvider; var result = "unanswered"; init(_ provider: NSItemProvider) { itemProvider = provider }; func setDefaultResult() { result = "the words" }; func setNoResult() { result = "nothing" } }
/// As UIKit pastes: only what the configuration takes, each asked about in turn.
func paste(_ providers: NSItemProvider...) -> String {
  room.onFiles.said = []
  let taken = providers.filter { provider in text.pasteConfiguration!.acceptableTypeIdentifiers.contains { provider.hasItemConformingToTypeIdentifier($0) } }
  guard !taken.isEmpty else { return "no Paste" }
  let results = taken.map { provider in let item = Item(provider); text.pasteDelegate!.textPasteConfigurationSupporting(text, transform: item); return item.result }
  RunLoop.main.run(until: Date().addingTimeInterval(0.2))
  let said = room.onFiles.said.map { said in
    let files = said["files"] as! [[String: Any]]
    let kept = files.allSatisfy { FileManager.default.fileExists(atPath: URL(string: $0["uri"] as! String)!.path) }
    return "\(files.map { "\($0["name"]!) \($0["type"]!)" }) \(kept ? "kept" : "lost") \(said["unreadable"]!) unreadable"
  }
  return "\(results.joined(separator: ", ")); \(said.joined(separator: "; "))"
}
print("a picture:", paste(png))
print("an iPhone's photo:", paste(photo))
print("three, one broken:", paste(photo, broken, png))
print("one that is none:", paste(broken))
print("one that is gone:", paste(gone))
print("words:", paste(words))
print("a link:", paste(link))
print("words with a picture in them:", paste(page))
print("words, and a picture:", paste(words, png))
room.takes = false
print("taking none:", text.pasteDelegate == nil, text.pasteConfiguration === before, field.hitTest(CGPoint(x: 50, y: 4), with: nil) === text)
room.takes = true
print("taking again:", text.pasteDelegate === room)
// React Native keeps the text view for another field once this one is gone.
field.removeFromSuperview()
room.didMoveToWindow()
print("gone:", text.pasteDelegate == nil, text.pasteConfiguration === before)
