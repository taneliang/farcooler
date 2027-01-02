// The Mac app's window, for scripts/mac-shoot.mjs (ov-2260): what a shell can't ask macOS. Each command prints JSON.
//
//   mac-window display <points wide>          the display put in a mode at least that wide, if it has one
//   mac-window size <pid> <width> <height>    the app's window at the display's corner in that size: its ID, and the size it took
//   mac-window read <pid>                     every identifier and text the window holds, one JSON value on a line, with where
//   mac-window where <pid> <name>             {"frame": [x, y, width, height]} in the window, of the first thing on show with
//                                             that identifier, or that label or title, as a system's own button has; or null
//   mac-window texts <pid> <name>             every text in that thing, one JSON value on a line: {"text", "top", "height"}, in its points
//   mac-window scroll <pid> <name> <points>   the mouse's wheel over the middle of it, towards its start
//   mac-window click <pid> <name>             the mouse, on the middle of it
//   mac-window drag <pid> <x> <y> <to x>      the mouse, from a point of the window's across it
//   mac-window key <pid> <code> [modifiers]   a key by its virtual code, with command, control, option or shift
//   mac-window blob                           a new Secure Enclave key's sealed blob, in hex (ov-2264)
//   mac-window mouse <pid> <left|right|control|double> <x> <y>   a press at a point of the screen (ov-2306)
//   mac-window menu <pid>                     the items of the menu that is up, which is not the menu bar's
//   mac-window windows <pid>                  how many windows the app has
//   mac-window focus <pid>                    what has the keyboard, in words
//   mac-window commands <pid>                 every command of the menu bar: {"title", "enabled", "key"}, its key as macOS has it (ov-2311)
//   mac-window drop <pid> <file> <x> <y>      a real drag of the file, from a window of this tool's to a point of the screen
//   mac-window pasteboard <read | text <words> | picture <file.png>>   what ⌘V would paste, or ⌘C copied
//
// All but `display`, `blob` and `pasteboard` need Accessibility for whatever runs them, and say so without it. `where`, `texts`, `scroll`, `click`,
// `drag` and `key` are ov-2274's and ov-2285's.

import AppKit
import ApplicationServices
import CryptoKit

func fail(_ text: String) -> Never {
  FileHandle.standardError.write(Data((text + "\n").utf8))
  exit(1)
}

func say(_ value: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { fail("not JSON: \(value)") }
  print(String(decoding: data, as: UTF8.self))
}

func display(_ wide: Int) {
  let id = CGMainDisplayID()
  let modes = (CGDisplayCopyAllDisplayModes(id, nil) as? [CGDisplayMode]) ?? []
  if CGDisplayBounds(id).width < CGFloat(wide),
     let mode = modes.filter({ $0.width >= wide && $0.isUsableForDesktopGUI() }).min(by: { $0.width < $1.width }) {
    var change: CGDisplayConfigRef?
    CGBeginDisplayConfiguration(&change)
    CGConfigureDisplayWithDisplayMode(change, id, mode, nil)
    // For the session: a change made without one ends with this process.
    let done = CGCompleteDisplayConfiguration(change, .forSession)
    if done != .success { fail("the display stayed as it was (\(done.rawValue))") }
  }
  let bounds = CGDisplayBounds(id)
  say(["width": Int(bounds.width), "height": Int(bounds.height), "modes": Array(Set(modes.map { "\($0.width)x\($0.height)" })).sorted()])
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func window(_ pid: pid_t) -> AXUIElement {
  guard AXIsProcessTrusted() else { fail("no Accessibility: allow the terminal in System Settings, Privacy & Security") }
  let app = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(app, 10)
  guard let first = (attribute(app, "AXWindows") as? [AXUIElement])?.first else { fail("the app has no window") }
  return first
}

func size(_ pid: pid_t, _ width: Double, _ height: Double) {
  let main = window(pid)
  var corner = CGPoint(x: 0, y: 0)
  var wanted = CGSize(width: width, height: height)
  guard let at = AXValueCreate(.cgPoint, &corner), let to = AXValueCreate(.cgSize, &wanted) else { fail("no AXValue") }
  NSRunningApplication(processIdentifier: pid)?.activate(options: [])
  AXUIElementSetAttributeValue(main, "AXPosition" as CFString, at)
  let set = AXUIElementSetAttributeValue(main, "AXSize" as CFString, to)
  // Its frame settles after the call.
  Thread.sleep(forTimeInterval: 1)
  let all = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
  let own = all.compactMap { info -> (Int, CGRect)? in
    guard (info[kCGWindowOwnerPID as String] as? Int) == Int(pid), (info[kCGWindowLayer as String] as? Int) == 0,
          let id = info[kCGWindowNumber as String] as? Int, let bounds = info[kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
    return (id, frame)
  }
  guard let (id, frame) = own.max(by: { $0.1.width * $0.1.height < $1.1.width * $1.1.height }) else { fail("the app has no window on the screen") }
  say(["id": id, "width": Int(frame.width), "height": Int(frame.height), "set": Int(set.rawValue)])
}

func read(_ pid: pid_t) {
  var left = [window(pid)], seen = 0
  while !left.isEmpty, seen < 6000 {
    let element = left.removeFirst()
    seen += 1
    let words = ["AXIdentifier", "AXTitle", "AXValue", "AXDescription", "AXPlaceholderValue"].compactMap { attribute(element, $0) as? String }.filter { !$0.isEmpty }
    if !words.isEmpty {
      var line: [String: Any] = ["role": attribute(element, "AXRole") as? String ?? "", "words": words]
      // On its own too: what a text view holds, apart from its identifier and label.
      if let value = attribute(element, "AXValue") as? String { line["value"] = value }
      if let box = frame(element) { line["frame"] = numbers(box) }
      say(line)
    }
    left += (attribute(element, "AXChildren") as? [AXUIElement]) ?? []
  }
}

func frame(_ element: AXUIElement) -> CGRect? {
  guard let at = attribute(element, "AXPosition"), let size = attribute(element, "AXSize"),
        CFGetTypeID(at) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
  var point = CGPoint.zero, box = CGSize.zero
  guard AXValueGetValue(at as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &box) else { return nil }
  return CGRect(origin: point, size: box)
}

func numbers(_ box: CGRect) -> [Int] { [box.minX, box.minY, box.width, box.height].map { Int($0) } }

func post(_ event: CGEvent?) {
  guard let event = event else { fail("no event") }
  event.post(tap: .cghidEventTap)
  Thread.sleep(forTimeInterval: 0.03)
}

func mouse(_ type: CGEventType, _ point: CGPoint) {
  let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
  // A new event has the modifiers of the last one posted: after ⌃⌘S a click was a right-click (run 53034492277).
  event?.flags = []
  post(event)
}

func find(_ pid: pid_t, _ name: String) -> (box: CGRect, window: CGRect, element: AXUIElement)? {
  let main = window(pid)
  guard let shown = frame(main) else { fail("the window has no frame") }
  var left = [main], seen = 0
  while !left.isEmpty, seen < 6000 {
    let element = left.removeFirst()
    seen += 1
    if ["AXIdentifier", "AXDescription", "AXTitle"].contains(where: { attribute(element, $0) as? String == name }), let box = frame(element), box.width > 1, box.height > 1,
       shown.contains(CGPoint(x: box.midX, y: box.midY)) {
      return (box, shown, element)
    }
    left += (attribute(element, "AXChildren") as? [AXUIElement]) ?? []
  }
  return nil
}

func whereIs(_ pid: pid_t, _ name: String) {
  let found = find(pid, name)
  say(["frame": found.map { [Int($0.box.minX - $0.window.minX), Int($0.box.minY - $0.window.minY), Int($0.box.width), Int($0.box.height)] as Any } ?? NSNull()])
}

func texts(_ pid: pid_t, _ name: String) {
  guard let (box, _, element) = find(pid, name) else { fail("nothing on show is \(name)") }
  var left = [element], seen = 0
  while !left.isEmpty, seen < 6000 {
    let element = left.removeFirst()
    seen += 1
    if let text = ["AXValue", "AXDescription", "AXTitle"].compactMap({ attribute(element, $0) as? String }).first(where: { !$0.isEmpty }), let own = frame(element) {
      say(["text": text, "top": Int(own.minY - box.minY), "height": Int(own.height), "of": Int(box.height)])
    }
    left += (attribute(element, "AXChildren") as? [AXUIElement]) ?? []
  }
}

func scroll(_ pid: pid_t, _ name: String, _ points: Int) {
  guard let (box, _, _) = find(pid, name) else { fail("nothing on show is \(name)") }
  NSRunningApplication(processIdentifier: pid)?.activate(options: [])
  mouse(.mouseMoved, CGPoint(x: box.midX, y: box.midY))
  // As a wheel does, a little at a time.
  for _ in 0..<10 {
    let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(points / 10), wheel2: 0, wheel3: 0)
    event?.flags = []
    post(event)
  }
  say(["scrolled": points])
}

func click(_ pid: pid_t, _ name: String) {
  guard let (box, _, _) = find(pid, name) else { fail("nothing on show is \(name)") }
  NSRunningApplication(processIdentifier: pid)?.activate(options: [])
  let middle = CGPoint(x: box.midX, y: box.midY)
  mouse(.mouseMoved, middle)
  mouse(.leftMouseDown, middle)
  mouse(.leftMouseUp, middle)
  say(["x": Int(middle.x), "y": Int(middle.y)])
}

func drag(_ pid: pid_t, _ x: Double, _ y: Double, _ to: Double) {
  guard let shown = frame(window(pid)) else { fail("the window has no frame") }
  NSRunningApplication(processIdentifier: pid)?.activate(options: [])
  let row = shown.minY + CGFloat(y)
  mouse(.mouseMoved, CGPoint(x: shown.minX + CGFloat(x), y: row))
  mouse(.leftMouseDown, CGPoint(x: shown.minX + CGFloat(x), y: row))
  for part in 1...20 { mouse(.leftMouseDragged, CGPoint(x: shown.minX + CGFloat(x + (to - x) * Double(part) / 20), y: row)) }
  mouse(.leftMouseUp, CGPoint(x: shown.minX + CGFloat(to), y: row))
  say(["from": Int(x), "to": Int(to)])
}

func key(_ pid: pid_t, _ code: Int, _ with: [String]) {
  _ = window(pid)
  NSRunningApplication(processIdentifier: pid)?.activate(options: [])
  let flags: [String: CGEventFlags] = ["command": .maskCommand, "control": .maskControl, "option": .maskAlternate, "shift": .maskShift]
  var held = with.reduce(into: CGEventFlags()) { all, name in if let flag = flags[name] { all.insert(flag) } }
  // As a keyboard's own arrows are sent.
  if (123...126).contains(code) { held.formUnion([.maskNumericPad, .maskSecondaryFn]) }
  for down in [true, false] {
    let event = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: down)
    event?.flags = held
    post(event)
  }
  // And the modifiers let go, as a hand does.
  let codes: [String: CGKeyCode] = ["command": 55, "shift": 56, "option": 58, "control": 59]
  for name in with {
    guard let code = codes[name] else { continue }
    let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
    up?.flags = []
    post(up)
  }
  say(["key": code])
}

func press(_ pid: pid_t, _ kind: String, _ x: Double, _ y: Double) {
  _ = window(pid)
  NSRunningApplication(processIdentifier: pid)?.activate(options: [])
  let at = CGPoint(x: x, y: y)
  let right = kind == "right"
  func send(_ type: CGEventType, _ count: Int64) {
    let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: at, mouseButton: right ? .right : .left)
    event?.flags = kind == "control" ? .maskControl : []
    event?.setIntegerValueField(.mouseEventClickState, value: count)
    post(event)
  }
  mouse(.mouseMoved, at)
  for count in 1...(kind == "double" ? 2 : 1) {
    send(right ? .rightMouseDown : .leftMouseDown, Int64(count))
    send(right ? .rightMouseUp : .leftMouseUp, Int64(count))
  }
  say(["x": Int(x), "y": Int(y)])
}

/// The menu up over the window, wherever Accessibility hangs it: under the app, or under what has the keyboard.
func menu(_ pid: pid_t) {
  _ = window(pid)
  let app = AXUIElementCreateApplication(pid)
  var left = [app]
  if let focused = attribute(app, "AXFocusedUIElement"), CFGetTypeID(focused) == AXUIElementGetTypeID() { left.append(focused as! AXUIElement) }
  var seen = 0, said = Set<String>()
  while !left.isEmpty, seen < 8000 {
    let element = left.removeFirst()
    seen += 1
    let role = attribute(element, "AXRole") as? String ?? ""
    if role == "AXMenuBar" { continue }
    if role == "AXMenuItem", let title = attribute(element, "AXTitle") as? String, !title.isEmpty, let box = frame(element), box.width > 1,
       said.insert("\(title) \(numbers(box))").inserted {
      say(["title": title, "frame": numbers(box)])
    }
    left += (attribute(element, "AXChildren") as? [AXUIElement]) ?? []
  }
}

/// What an element is, for a person to read.
func named(_ element: AXUIElement) -> String {
  let words = ["AXIdentifier", "AXTitle", "AXDescription"].compactMap { attribute(element, $0) as? String }.filter { !$0.isEmpty }
  return ([attribute(element, "AXRole") as? String ?? "something"] + words).joined(separator: " ")
}

/// What is on show at a point of the screen, and whose.
func under(_ point: CGPoint) -> String {
  var found: AXUIElement?
  guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &found) == .success, let element = found else { return "nothing" }
  var owner: pid_t = 0
  AXUIElementGetPid(element, &owner)
  return "\(named(element)) of \(NSRunningApplication(processIdentifier: owner)?.localizedName ?? "process \(owner)")"
}

func focus(_ pid: pid_t) {
  _ = window(pid)
  let found = attribute(AXUIElementCreateApplication(pid), "AXFocusedUIElement")
  say(["text": found.map { CFGetTypeID($0) == AXUIElementGetTypeID() ? named($0 as! AXUIElement) : "" } ?? "nothing"])
}

/// AXMenuItemCmdModifiers: Command is there unless 8 is.
func commands(_ pid: pid_t) {
  _ = window(pid)
  guard let bar = attribute(AXUIElementCreateApplication(pid), "AXMenuBar"), CFGetTypeID(bar) == AXUIElementGetTypeID() else { fail("the app has no menu bar") }
  let arrows = [123: "←", 124: "→", 125: "↓", 126: "↑"]
  var left = [bar as! AXUIElement], seen = 0
  while !left.isEmpty, seen < 4000 {
    let element = left.removeFirst()
    seen += 1
    if attribute(element, "AXRole") as? String == "AXMenuItem", let title = attribute(element, "AXTitle") as? String, !title.isEmpty {
      let mods = attribute(element, "AXMenuItemCmdModifiers") as? Int ?? 0
      let code = attribute(element, "AXMenuItemCmdVirtualKey") as? Int
      let char = attribute(element, "AXMenuItemCmdChar") as? String ?? ""
      // An arrow is told by its glyph where it has no code (Menus.h).
      let glyph = [100: "←", 101: "→", 104: "↑", 106: "↓"][attribute(element, "AXMenuItemCmdGlyph") as? Int ?? 0]
      let key = code.flatMap { arrows[$0] } ?? glyph ?? (char.isEmpty ? code.map { "key \($0)" } ?? "" : char)
      let marks = [(4, "⌃"), (2, "⌥"), (1, "⇧")].filter { mods & $0.0 != 0 }.map(\.1).joined() + (mods & 8 == 0 ? "⌘" : "")
      say(["title": title, "enabled": attribute(element, "AXEnabled") as? Bool ?? false, "key": key.isEmpty ? "" : marks + key])
    }
    left += (attribute(element, "AXChildren") as? [AXUIElement]) ?? []
  }
}

func windows(_ pid: pid_t) {
  guard AXIsProcessTrusted() else { fail("no Accessibility: allow the terminal in System Settings, Privacy & Security") }
  let app = AXUIElementCreateApplication(pid)
  say(["count": (attribute(app, "AXWindows") as? [AXUIElement])?.count ?? 0])
}

/// A file as Finder would drag it: a view that begins a drag of the file's address when the mouse is dragged from it.
final class Source: NSView, NSDraggingSource {
  let file: URL
  /// Where it is let go.
  let to: CGPoint
  private var dragging = false
  init(_ file: URL, _ to: CGPoint, _ frame: NSRect) {
    self.file = file
    self.to = to
    super.init(frame: frame)
  }
  required init?(coder: NSCoder) { nil }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {}
  override func mouseDragged(with event: NSEvent) {
    if dragging { return }
    dragging = true
    let item = NSDraggingItem(pasteboardWriter: file as NSURL)
    item.setDraggingFrame(bounds, contents: NSWorkspace.shared.icon(forFile: file.path))
    beginDraggingSession(with: [item], event: event, source: self)
  }
  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
  /// A key held turns a copy into a move or a link, which this doesn't offer: ⌘ left from the ⌘V before made every drop
  /// one that nothing takes (run 53039056040).
  func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }
  func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
    if operation == [] {
      let held = NSEvent.modifierFlags.intersection([.command, .control, .option, .shift])
      fail("nothing took the dropped file, let go over \(under(to))\(held.isEmpty ? "" : ", with a modifier key held (\(held.rawValue))")")
    }
    say(["dropped": file.lastPathComponent])
    exit(0)
  }
}

func drop(_ pid: pid_t, _ path: String, _ x: Double, _ y: Double) {
  _ = window(pid)
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  // At the display's right, clear of the app's window, which is at its left.
  let screen = CGDisplayBounds(CGMainDisplayID())
  let from = CGPoint(x: screen.width - 80, y: 300)
  let side: CGFloat = 80
  let holder = NSWindow(contentRect: NSRect(x: from.x - side / 2, y: screen.height - from.y - side / 2, width: side, height: side),
                        styleMask: .borderless, backing: .buffered, defer: false)
  holder.level = .floating
  holder.contentView = Source(URL(fileURLWithPath: path), CGPoint(x: x, y: y), NSRect(x: 0, y: 0, width: side, height: side))
  holder.orderFrontRegardless()
  app.activate(ignoringOtherApps: true)
  // The events are posted off the main thread, which has the drag's own loop.
  DispatchQueue.global().asyncAfter(deadline: .now() + 0.7) {
    let to = CGPoint(x: x, y: y)
    mouse(.mouseMoved, from)
    mouse(.leftMouseDown, from)
    for part in 1...30 {
      let done = CGFloat(part) / 30
      mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * done, y: from.y + (to.y - from.y) * done))
    }
    // What is under it says whether it takes it, before it is let go.
    Thread.sleep(forTimeInterval: 0.5)
    mouse(.leftMouseDragged, to)
    mouse(.leftMouseUp, to)
  }
  DispatchQueue.global().asyncAfter(deadline: .now() + 12) { fail("the drag never ended") }
  app.run()
}

func pasteboard(_ what: [String]) {
  let board = NSPasteboard.general
  switch (what.first ?? "", what.count) {
  case ("read", 1): say(["text": board.string(forType: .string) ?? ""])
  case ("text", 2):
    board.clearContents()
    board.setString(what[1], forType: .string)
    say(["text": what[1]])
  case ("picture", 2):
    guard let data = FileManager.default.contents(atPath: what[1]) else { fail("no file \(what[1])") }
    board.clearContents()
    board.setData(data, forType: .png)
    say(["picture": data.count])
  default: fail("usage: mac-window pasteboard <read | text <words> | picture <file.png>>")
  }
}

/// Made as the app's session key is, so that it would sign for any program on this Mac.
func blob() {
  guard SecureEnclave.isAvailable else { fail("this Mac has no Secure Enclave") }
  guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil),
        let key = try? SecureEnclave.P256.Signing.PrivateKey(compactRepresentable: true, accessControl: access) else { fail("the Secure Enclave made no key") }
  say(["blob": key.dataRepresentation.map { String(format: "%02x", $0) }.joined()])
}

let given = Array(CommandLine.arguments.dropFirst())
let counts = given.dropFirst().compactMap { Double($0) }
// The commands with words in them, then the ones with numbers.
switch (given.first ?? "", given.count) {
case ("mouse", 5): press(pid_t(given[1]) ?? 0, given[2], Double(given[3]) ?? 0, Double(given[4]) ?? 0); exit(0)
case ("menu", 2): menu(pid_t(given[1]) ?? 0); exit(0)
case ("windows", 2): windows(pid_t(given[1]) ?? 0); exit(0)
case ("focus", 2): focus(pid_t(given[1]) ?? 0); exit(0)
case ("commands", 2): commands(pid_t(given[1]) ?? 0); exit(0)
case ("drop", 5): drop(pid_t(given[1]) ?? 0, given[2], Double(given[3]) ?? 0, Double(given[4]) ?? 0); exit(0)
case ("pasteboard", _): pasteboard(Array(given.dropFirst())); exit(0)
default: break
}
switch (given.first ?? "", counts.count) {
case ("display", 1): display(Int(counts[0]))
case ("size", 3): size(pid_t(counts[0]), counts[1], counts[2])
case ("read", 1): read(pid_t(counts[0]))
case ("where", _) where given.count == 3 && !counts.isEmpty: whereIs(pid_t(counts[0]), given[2])
case ("texts", _) where given.count == 3 && !counts.isEmpty: texts(pid_t(counts[0]), given[2])
case ("scroll", 2) where given.count == 4: scroll(pid_t(counts[0]), given[2], Int(counts[1]))
case ("click", _) where given.count == 3 && !counts.isEmpty: click(pid_t(counts[0]), given[2])
case ("drag", 4): drag(pid_t(counts[0]), counts[1], counts[2], counts[3])
case ("key", 2): key(pid_t(counts[0]), Int(counts[1]), Array(given.dropFirst(3)))
case ("blob", 0): blob()
default: fail("usage: mac-window display <wide> | size <pid> <width> <height> | read <pid> | where <pid> <name> | texts <pid> <name> | scroll <pid> <name> <points> | click <pid> <name> | drag <pid> <x> <y> <to x> | key <pid> <code> [modifiers] | blob | mouse | menu | windows | focus | commands | drop | pasteboard")
}
