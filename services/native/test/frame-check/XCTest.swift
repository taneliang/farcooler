// A stand-in for the parts of XCTest and UIKit that scripts/ios-frame/FrameTests.swift
// uses (ov-2060), so its check of turning the device can be compiled and run with
// no Mac, against the pane in Pane.swift. Written by hand: that FrameTests.swift
// builds on this doesn't say that it builds in Xcode.

@_exported import Foundation

#if !canImport(CoreGraphics)
public struct CGVector {
  public static let zero = CGVector(dx: 0, dy: 0)
  public var dx, dy: CGFloat
  public init(dx: CGFloat, dy: CGFloat) { self.dx = dx; self.dy = dy }
}
#endif

// MARK: XCTest

open class XCTestCase {
  public init() {}
  public var continueAfterFailure = true
  public var name: String { "-[Frame.FrameTests \(CommandLine.arguments[1])]" }
  public var testRun: XCTestRun? { nil }
  open func tearDown() async throws {}
}
public struct XCTestRun { public var totalFailureCount = 0 }

/// A failure ends the process, so what the test does after one is called here and not by `tearDown`.
@MainActor public var afterFailure: () -> Void = {}

/// A test ends at its first failure: FrameTests asks for that, and each test has a process of its own here.
public func XCTFail(_ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
  print("\(file):\(line): error: \(message)")
  MainActor.assumeIsolated { afterFailure() }
  exit(65)
}
public func XCTAssertTrue(_ value: Bool, _ message: @autoclosure () -> String = "", file: StaticString = #filePath, line: UInt = #line) {
  if !value { XCTFail("XCTAssertTrue failed - \(message())", file: file, line: line) }
}
public func XCTAssertNotNil(_ value: Any?, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
  if value == nil { XCTFail("XCTAssertNotNil failed - \(message)", file: file, line: line) }
}
public func XCTAssertEqual<T: Equatable>(_ a: T, _ b: T, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
  if a != b { XCTFail("XCTAssertEqual failed: \(a) is not \(b) - \(message)", file: file, line: line) }
}
public func XCTAssertEqual<T: FloatingPoint>(_ a: T, _ b: T, accuracy: T, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
  if abs(a - b) > accuracy { XCTFail("XCTAssertEqual failed: \(a) is not \(b), give or take \(accuracy) - \(message)", file: file, line: line) }
}
public func XCTUnwrap<T>(_ value: T?, _ message: @autoclosure () -> String = "", file: StaticString = #filePath, line: UInt = #line) throws -> T {
  if value == nil { XCTFail("XCTUnwrap failed - \(message())", file: file, line: line) }
  return value!
}

/// In place of Foundation's: the modelled pane has settled by the time it is asked.
public enum Thread { public static func sleep(forTimeInterval: TimeInterval) { usleep(2000) } }

/// In place of Foundation's, which Linux's can't make from a format. The one format that is asked for is modelled.
public struct NSPredicate {
  let format: String
  public init(format: String) { self.format = format }
}

/// FC_HANG=<what>:<size>[:<nth>] never comes back from a turn, or from the nth picture of a run (ov-2137).
@MainActor private var asked: [String: Int] = [:]
@MainActor func hang(_ what: String) {
  asked[what, default: 0] += 1
  let parts = (ProcessInfo.processInfo.environment["FC_HANG"] ?? "").split(separator: ":").map(String.init)
  guard parts.count >= 2, parts[0] == what, parts[1] == pane.size, asked[what]! >= (parts.count > 2 ? Int(parts[2])! : 1) else { return }
  while true { sleep(60) }
}

// MARK: The device

public enum UIDeviceOrientation: Int {
  case unknown, portrait, portraitUpsideDown, landscapeLeft, landscapeRight
  public var isLandscape: Bool { self == .landscapeLeft || self == .landscapeRight }
}

@MainActor public final class XCUIDevice {
  public static let shared = XCUIDevice()
  public var orientation = UIDeviceOrientation.portrait { didSet {
    hang("turn")
    // iPhone Duo's Simulator takes no notice of a test (ov-2230).
    if pane.size != "duo" { pane.turn(to: orientation.isLandscape) }
  } }
}

// MARK: The app

public protocol XCUIElementSnapshot {
  var elementType: XCUIElement.ElementType { get }
  var identifier: String { get }
  var label: String { get }
  var frame: CGRect { get }
  var children: [XCUIElementSnapshot] { get }
}
struct Node: XCUIElementSnapshot {
  var elementType: XCUIElement.ElementType
  var identifier = ""
  var label = ""
  var frame: CGRect
  var children: [XCUIElementSnapshot] = []
}

@MainActor public class XCUIElement {
  public enum ElementType: UInt { case any, other, scrollView, staticText, textView, searchField }
  let id: String
  init(id: String) { self.id = id }
  public var isHittable: Bool { split?.shows(id) ?? true }
  public func waitForExistence(timeout: TimeInterval) -> Bool { id == "ticket-box" && pane.fault == .cramped && pane.wide && pane.risen ? false : Pane.edged.contains(id) ? exists : split != nil || ["pane-box", "column-list", "chat", "rows-said", "tabs-made", "slide-said", "ticket-box"].contains(id) || id == "Paste" && pane.menu || id.hasSuffix("-send") && (!pane.typed.isEmpty || pane.waiting > 0) || id.hasPrefix("That file") && pane.refused && pane.fault != .unsaid || id == "Nothing is waiting on you." && pane.nothing }
  public var exists: Bool { if Pane.edged.contains(id) { return pane.opened == "board" }; if split == nil, id == "keyboard" { return pane.risen }; return split.map { $0.shows(id) } ?? (id == "Nothing is waiting on you." ? pane.nothing : id == "pane-thread" ? pane.fault != .bare : id != "pane-box" || pane.tab == 0 || pane.fault == .over) }
  public var label: String { id == "tabs-made" ? "made \(pane.made)" : id == "slide-said" ? pane.slideSays() : id == "rise-said" ? pane.riseSays() : id == "typed-said" ? pane.typedSays() : pane.listSays() }
  public func tap() { if let split { split.tap(id) } else if id == "pane-box" || id == "ticket-box" { pane.keys(true) } else if id == "Paste" { pane.paste() } else if id.hasSuffix("-send") { pane.send() } else if id == "strip-chat" { pane.choose(0) } else if id == "to-work", pane.slides { pane.choose(1) } else if let tab = Int(id) { pane.choose(tab + 1) } }
  public func typeText(_ text: String) { pane.type(text) }
  public func typeKey(_ key: String, modifierFlags: KeyModifierFlags) { if pane.fault != .keyless { pane.paste() } }
  public struct KeyModifierFlags: Sendable { public static let command = KeyModifierFlags() }
  public var value: Any? { id.hasSuffix("-box") ? pane.typed : nil }
  public func snapshot() throws -> XCUIElementSnapshot { pane.sync(); if id == "ticket-activity", let split { return split.ticket() }; return id == "pane-thread" ? pane.list() : pane.snapshot() }
  public var debugDescription: String { "what XCTest saw" }
  public var frame: CGRect { pane.sync(); return split?.frame(id) ?? pane.edge(id) ?? (id.hasSuffix("-box") ? CGRect(x: pane.box.minX, y: pane.box.maxY - pane.boxTall, width: pane.box.width, height: pane.boxTall) : id.hasSuffix("-field") ? CGRect(x: pane.box.minX, y: pane.box.maxY - pane.boxTall - 12, width: pane.box.width, height: pane.boxTall + 24) : id == "rows-said" ? pane.rowsSaid : id == "column-list" ? pane.column : pane.screen) }
  /// Where a finger takes the chat by is its foot, and its head.
  public func coordinate(withNormalizedOffset: CGVector) -> XCUICoordinate { XCUICoordinate(at: CGPoint(x: pane.screen.midX, y: id.hasSuffix("-box") ? frame.midY : id == "strip-chat" ? pane.screen.maxY - 40 : id == "chat-title" ? 40 : 0)) }
  public func descendants(matching: ElementType) -> XCUIElementQuery { XCUIElementQuery(id: "") }
}
@MainActor public struct XCUIElementQuery {
  let id: String
  public func matching(identifier: String) -> XCUIElementQuery { XCUIElementQuery(id: identifier) }
  public var allElementsBoundByIndex: [XCUIElement] { [firstMatch] }
  public var firstMatch: XCUIElement { XCUIElement(id: id) }
  public func matching(_ predicate: NSPredicate) -> XCUIElementQuery {
    if predicate.format == "label BEGINSWITH 'Remove '" { return XCUIElementQuery(id: "waiting") }
    precondition(predicate.format == "identifier BEGINSWITH 'ticket:'", "not modelled: \(predicate.format)")
    return XCUIElementQuery(id: "ticket-row")
  }
  public var count: Int { id == "waiting" ? pane.waiting : 1 }
  public var staticTexts: XCUIElementQuery { self }
  /// A navigation bar's title, by its words.
  public subscript(_ label: String) -> XCUIElementQuery { XCUIElementQuery(id: "\(id):\(label)") }
  public var buttons: XCUIElementQuery { self }
  public func element(boundBy: Int) -> XCUIElement { XCUIElement(id: String(boundBy)) }
}
@MainActor public final class XCUIApplication: XCUIElement {
  public init(bundleIdentifier: String) { super.init(id: "") }
  public var launchArguments: [String] = []
  public func launch() {
    // It ends one that is running first, and fails the test where it can't.
    if pane.runs != nil, pane.running, [.lingers, .stubborn, .unkillable, .hangs, .wedged].contains(pane.fault) { XCTFail("Failed to terminate dev.farcooler.spike.test:79897") }
    pane.launched = true
    if let runs = pane.runs { FileManager.default.createFile(atPath: runs, contents: nil) }
    let said = { (name: String) in self.launchArguments.firstIndex(of: name).map { self.launchArguments[$0 + 1] } }
    pane.launch(said("-fcRun") ?? "", quiet: said("-fcQuiet") != nil)
    pane.measured = said("-fcRise") ?? ""
    split = (said("-fcSplit") ?? (ProcessInfo.processInfo.environment["FC_SPLIT"].flatMap { ["app", "system"].contains($0) ? $0 : nil })).map(SplitPane.init)
  }
  public var keyboards: XCUIElementQuery { XCUIElementQuery(id: "keyboard") }
  public var tabBars: XCUIElementQuery { XCUIElementQuery(id: "") }
  public var navigationBars: XCUIElementQuery { XCUIElementQuery(id: "navigation-bar") }
  public var searchFields: XCUIElementQuery { XCUIElementQuery(id: "search-field") }
  public override func coordinate(withNormalizedOffset by: CGVector) -> XCUICoordinate { XCUICoordinate(at: CGPoint(x: frame.width * by.dx, y: frame.height * by.dy)) }
  public override var frame: CGRect {
    let real = super.frame
    return pane.fault == .stale ? CGRect(x: 0, y: 0, width: min(real.width, real.height), height: max(real.width, real.height)) : real
  }
  public enum State { case notRunning, runningForeground }
  public var state: State { pane.running ? .runningForeground : .notRunning }
  /// Only for one that is to end: a little of the time that is given.
  public func wait(for wanted: State, timeout: TimeInterval) -> Bool {
    if pane.runs == nil { pane.launched = false }
    let end = Date().addingTimeInterval(min(timeout, 2))
    while state != wanted, Date() < end { usleep(20000) }
    return state == wanted
  }
}

/// Its key for deleting is a letter that a person can't type.
public struct XCUIKeyboardKey: Sendable { public static let delete = XCUIKeyboardKey(rawValue: "\u{8}"); public let rawValue: String }
@MainActor public final class UIPasteboard { public static let general = UIPasteboard(); public var string: String? { didSet { picture = nil } }; var picture: Data?; public func setData(_ data: Data, forPasteboardType: String) { picture = data } }

public struct XCUIGestureVelocity: Sendable { public static let `default` = XCUIGestureVelocity(), fast = XCUIGestureVelocity() }
@MainActor public final class XCUICoordinate {
  let at: CGPoint
  init(at: CGPoint) { self.at = at }
  public func tap() { pane.keys(false) }
  public func press(forDuration: TimeInterval) { pane.press(at: at) }
  public func withOffset(_ by: CGVector) -> XCUICoordinate { XCUICoordinate(at: CGPoint(x: at.x + by.dx, y: at.y + by.dy)) }
  public func press(forDuration: TimeInterval, thenDragTo to: XCUICoordinate) { split?.drag(from: at, to: to.at) }
  public func press(forDuration: TimeInterval, thenDragTo to: XCUICoordinate, withVelocity: XCUIGestureVelocity, thenHoldForDuration: TimeInterval) {
    if let split { split.drag(from: at, to: to.at) } else { pane.drag(from: at, to: to.at) }
  }
}

// MARK: Pictures: each is a file that says its size, which the sips stand-in reads, and what the app showed

nonisolated(unsafe) private var drawn = ""
public struct UIImage {
  public var size: CGSize
  public var scale: CGFloat = 1
  var shows = ""
  init(size: CGSize, shows: String) { self.size = size; self.shows = shows }
  public func draw(in: CGRect) { drawn = shows }
}
@MainActor public final class XCUIScreen {
  public static let main = XCUIScreen()
  /// iPhone Duo's two, the cover first, as `main` always is. The one not in use is black.
  public static var screens: [XCUIScreen] { [main, XCUIScreen(inner: true)] }
  let inner: Bool
  init(inner: Bool = false) { self.inner = inner }
  public struct Shot { public let image: UIImage }
  public func screenshot() -> Shot {
    pane.sync()
    split?.say()
    if pane.fault == .late, !pane.late, !pane.wide { pane.late = true; pane.wide = true }
    guard pane.size == "duo", inner == pane.folded else {
      hang("picture")
      return Shot(image: UIImage(size: pane.screen.size, shows: "\(pane.opened) \(pane.said.answers.count - pane.answered) \(Pane.told("\(pane.size).look") ?? "light")"))
    }
    return Shot(image: UIImage(size: inner ? CGSize(width: 669, height: 951) : Pane.cover, shows: "black"))
  }
}
public final class UIGraphicsImageRendererFormat { public init() {}; public var scale: CGFloat = 1 }
public final class UIGraphicsImageRenderer {
  let size: CGSize
  public init(size: CGSize, format: UIGraphicsImageRendererFormat) { self.size = size }
  public func pngData(_ draw: (UIGraphicsImageRenderer) -> Void) -> Data { draw(self); return Data("\(Int(size.width)) \(Int(size.height)) \(drawn)".utf8) }
}
