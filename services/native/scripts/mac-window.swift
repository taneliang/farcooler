// The Mac app's window, for scripts/mac-shoot.mjs (ov-2260): what a shell can't ask macOS. Each command prints JSON.
//
//   mac-window display <points wide>          the display put in a mode at least that wide, if it has one
//   mac-window size <pid> <width> <height>    the app's window at the display's corner in that size: its ID, and the size it took
//   mac-window read <pid>                     every identifier and text the window holds, one JSON value on a line
//   mac-window click <pid> <identifier>       the mouse, on the middle of the first thing on show with that identifier
//   mac-window drag <pid> <x> <y> <to x>      the mouse, from a point of the window's across it
//   mac-window key <pid> <code> [modifiers]   a key by its virtual code, with command, control, option or shift
//   mac-window blob                           a new Secure Enclave key's sealed blob, in hex (ov-2264)
//
// All but `display` and `blob` need Accessibility for whatever runs them, and say so without it. `click`, `drag` and `key` are ov-2274's.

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
    let words = ["AXIdentifier", "AXTitle", "AXValue", "AXDescription"].compactMap { attribute(element, $0) as? String }.filter { !$0.isEmpty }
    if !words.isEmpty {
      say(["role": attribute(element, "AXRole") as? String ?? "", "words": words])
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

func post(_ event: CGEvent?) {
  guard let event = event else { fail("no event") }
  event.post(tap: .cghidEventTap)
  Thread.sleep(forTimeInterval: 0.03)
}

func mouse(_ type: CGEventType, _ point: CGPoint) {
  post(CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left))
}

func click(_ pid: pid_t, _ name: String) {
  let main = window(pid)
  guard let shown = frame(main) else { fail("the window has no frame") }
  var left = [main], seen = 0
  while !left.isEmpty, seen < 6000 {
    let element = left.removeFirst()
    seen += 1
    if attribute(element, "AXIdentifier") as? String == name, let box = frame(element), box.width > 1, box.height > 1,
       shown.contains(CGPoint(x: box.midX, y: box.midY)) {
      NSRunningApplication(processIdentifier: pid)?.activate(options: [])
      let middle = CGPoint(x: box.midX, y: box.midY)
      mouse(.mouseMoved, middle)
      mouse(.leftMouseDown, middle)
      mouse(.leftMouseUp, middle)
      say(["x": Int(middle.x), "y": Int(middle.y)])
      return
    }
    left += (attribute(element, "AXChildren") as? [AXUIElement]) ?? []
  }
  fail("nothing on show is \(name)")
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
  for down in [true, false] {
    let event = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(code), keyDown: down)
    event?.flags = with.reduce(into: CGEventFlags()) { all, name in if let flag = flags[name] { all.insert(flag) } }
    post(event)
  }
  say(["key": code])
}

/// Made as the app's session key is, so that it would sign for any program on this Mac.
func blob() {
  guard SecureEnclave.isAvailable else { fail("this Mac has no Secure Enclave") }
  guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil),
        let key = try? SecureEnclave.P256.Signing.PrivateKey(compactRepresentable: true, accessControl: access) else { fail("the Secure Enclave made no key") }
  say(["blob": key.dataRepresentation.map { String(format: "%02x", $0) }.joined()])
}

let given = Array(CommandLine.arguments.dropFirst())
let numbers = given.dropFirst().compactMap { Double($0) }
switch (given.first ?? "", numbers.count) {
case ("display", 1): display(Int(numbers[0]))
case ("size", 3): size(pid_t(numbers[0]), numbers[1], numbers[2])
case ("read", 1): read(pid_t(numbers[0]))
case ("click", _) where given.count == 3 && !numbers.isEmpty: click(pid_t(numbers[0]), given[2])
case ("drag", 4): drag(pid_t(numbers[0]), numbers[1], numbers[2], numbers[3])
case ("key", 2): key(pid_t(numbers[0]), Int(numbers[1]), Array(given.dropFirst(3)))
case ("blob", 0): blob()
default: fail("usage: mac-window display <wide> | size <pid> <width> <height> | read <pid> | click <pid> <identifier> | drag <pid> <x> <y> <to x> | key <pid> <code> [modifiers] | blob")
}
