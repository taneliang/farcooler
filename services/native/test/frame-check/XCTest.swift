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
public enum Thread { public static func sleep(forTimeInterval: TimeInterval) {} }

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
  public var orientation = UIDeviceOrientation.portrait { didSet { hang("turn"); pane.turn(to: orientation.isLandscape != pane.acrossTheFold) } }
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
  public enum ElementType: UInt { case any, other, scrollView, staticText, textView }
  let id: String
  init(id: String) { self.id = id }
  public func waitForExistence(timeout: TimeInterval) -> Bool { ["pane-box", "nav-Needs", "g-pane", "rows-said", "tabs-made"].contains(id) }
  public var exists: Bool { id == "pane-thread" ? pane.fault != .bare : id != "pane-box" || pane.tab == 0 || pane.fault == .over }
  public var label: String { id == "tabs-made" ? "made \(pane.made)" : pane.listSays() }
  public func tap() { if let tab = Int(id) { pane.choose(tab) } }
  public func typeText(_ text: String) { pane.typed += text }
  public var value: Any? { id == "pane-box" ? pane.typed : nil }
  public func snapshot() throws -> XCUIElementSnapshot { id == "pane-thread" ? pane.list() : pane.snapshot() }
  public var debugDescription: String { "what XCTest saw" }
  public func descendants(matching: ElementType) -> XCUIElementQuery { XCUIElementQuery(id: "") }
}
@MainActor public struct XCUIElementQuery {
  let id: String
  public func matching(identifier: String) -> XCUIElementQuery { XCUIElementQuery(id: identifier) }
  public var firstMatch: XCUIElement { XCUIElement(id: id) }
  public var count: Int { 1 }
  public var buttons: XCUIElementQuery { self }
  public func element(boundBy: Int) -> XCUIElement { XCUIElement(id: String(boundBy)) }
}
@MainActor public final class XCUIApplication: XCUIElement {
  public init(bundleIdentifier: String) { super.init(id: "") }
  public var launchArguments: [String] = []
  public func launch() { pane.launch(launchArguments.last ?? "") }
  public var keyboards: XCUIElementQuery { XCUIElementQuery(id: "keyboard") }
  public var tabBars: XCUIElementQuery { XCUIElementQuery(id: "") }
  public func swipeUp(velocity: XCUIGestureVelocity) { pane.swipes += 1 }
  public var frame: CGRect { pane.screen }
  public func coordinate(withNormalizedOffset: CGVector) -> XCUICoordinate { XCUICoordinate(at: .zero) }
}

public struct XCUIGestureVelocity: Sendable { public static let `default` = XCUIGestureVelocity(), fast = XCUIGestureVelocity() }
@MainActor public final class XCUICoordinate {
  let at: CGPoint
  init(at: CGPoint) { self.at = at }
  public func tap() {}
  public func withOffset(_ by: CGVector) -> XCUICoordinate { XCUICoordinate(at: CGPoint(x: at.x + by.dx, y: at.y + by.dy)) }
  public func press(forDuration: TimeInterval, thenDragTo to: XCUICoordinate, withVelocity: XCUIGestureVelocity, thenHoldForDuration: TimeInterval) {
    pane.drag(from: at, to: to.at)
  }
}

// MARK: Pictures: each is a file that says its size, which the sips stand-in reads

public struct UIImage {
  public var size: CGSize
  public var scale: CGFloat = 1
  public func draw(in: CGRect) {}
}
@MainActor public final class XCUIScreen {
  public static let main = XCUIScreen()
  public struct Shot { public let image: UIImage }
  public func screenshot() -> Shot { hang("picture"); return Shot(image: UIImage(size: pane.screen.size)) }
}
public final class UIGraphicsImageRendererFormat { public init() {}; public var scale: CGFloat = 1 }
public final class UIGraphicsImageRenderer {
  let size: CGSize
  public init(size: CGSize, format: UIGraphicsImageRendererFormat) { self.size = size }
  public func pngData(_ draw: (UIGraphicsImageRenderer) -> Void) -> Data { draw(self); return Data("\(Int(size.width)) \(Int(size.height))".utf8) }
}
