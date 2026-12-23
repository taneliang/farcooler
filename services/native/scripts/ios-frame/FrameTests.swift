// The app's frame on an iOS Simulator (ov-2060): pictures of it upright and on
// its side, and whether turning the device keeps the orchestrator's
// conversation. A UI test because nothing else turns a Simulator with no one at
// it: simctl can't. scripts/ios-shell-shots.sh builds and runs it, on a test
// build of the app that is already installed.

import XCTest

@MainActor
final class FrameTests: XCTestCase {
  private lazy var app = XCUIApplication(bundleIdentifier: "dev.farcooler.spike.test")
  private let env = ProcessInfo.processInfo.environment

  /// Each screen upright and on its side, in the look the Simulator has now.
  /// The script passes the pictures' folder and the names' two parts.
  func testPictures() throws {
    let out = try XCTUnwrap(env["FC_OUT"]), size = try XCTUnwrap(env["FC_SIZE"]), look = try XCTUnwrap(env["FC_LOOK"])
    for screen in ["needs", "board", "orchestrator"] {
      open(screen)
      for (side, name) in [(UIDeviceOrientation.portrait, size), (.landscapeLeft, "\(size)-landscape")] {
        turn(side)
        let file = "\(out)/ios-\(name)-\(screen)-\(look).png"
        try picture().write(to: URL(fileURLWithPath: file))
        print("shot \(file)")
      }
    }
  }

  /// Turned and turned back, the thread has the same line at the top of its view.
  func testTurningKeepsThePlace() throws {
    open("orchestrator")
    // At the newest line it stays there. Those lines are also what a list that lost its place would show.
    let upright = try read()
    turn(.landscapeLeft)
    let sideways = try read()
    turn(.portrait)
    XCTAssertEqual(try read().row, upright.row, "at the newest line it stays there")

    // Back through the thread, until the top of the view is well inside an answer: at a row's edge, a point's rounding would change the row.
    var was = upright
    for pull in 0..<20 {
      drag(by: pull < 3 ? 0.5 : 0.12)
      was = try read()
      if pull >= 2, was.row % 2 == 1, ![upright.row, sideways.row].contains(was.row), (0.2...0.8).contains(was.through) { break }
    }
    XCTAssertTrue(was.row % 2 == 1 && ![upright.row, sideways.row].contains(was.row) && (0.2...0.8).contains(was.through), "no line to hold: \(was)")

    for side in [UIDeviceOrientation.landscapeLeft, .portrait, .landscapeRight, .portrait] {
      turn(side)
      let now = try read()
      print("turned to \(side.rawValue): \(now), was \(was)")
      XCTAssertEqual(now.row, was.row, "turned to \(side.rawValue): \(now), was \(was)")
      XCTAssertEqual(now.through, was.through, accuracy: 0.25, "turned to \(side.rawValue)")
    }
  }

  /// What is typed stays too. Apart from the place, which a keyboard on the screen would move.
  func testTurningKeepsWhatIsTyped() {
    open("orchestrator")
    let box = found("pane-box")
    box.tap()
    box.typeText("half a thought")
    for side in [UIDeviceOrientation.landscapeLeft, .portrait] {
      turn(side)
      XCTAssertEqual(box.value as? String, "half a thought", "turned to \(side.rawValue)")
    }
  }

  // MARK: -

  private func found(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

  /// Starts the app on one screen (src/test-setup/on.tsx), and waits until it draws: the core's wasm loads first.
  private func open(_ screen: String) {
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    app.launchArguments = ["-fcRun", screen]
    // Launched again when nothing came, as scripts/ios-smoke.sh does.
    for _ in 1...3 {
      app.launch()
      if found(screen == "orchestrator" ? "pane-box" : "nav-Needs").waitForExistence(timeout: 90) {
        Thread.sleep(forTimeInterval: 2) // the lists draw after the frame
        return
      }
    }
    XCTFail("\(screen) never drew")
  }

  private func turn(_ side: UIDeviceOrientation) {
    XCUIDevice.shared.orientation = side
    let wide = side.isLandscape
    let end = Date().addingTimeInterval(20)
    while (app.frame.width > app.frame.height) != wide, Date() < end { Thread.sleep(forTimeInterval: 0.25) }
    XCTAssertEqual(app.frame.width > app.frame.height, wide, "the app did not turn: \(app.frame)")
    Thread.sleep(forTimeInterval: 2) // the turn's animation, then the rows wrapping (SETTLE_MS in NativeOrchestrator.tsx)
  }

  /// The thread's box and the text in it, from one look at the screen.
  private func thread() throws -> (box: CGRect, pieces: [Piece]) {
    func all(_ node: XCUIElementSnapshot) -> [XCUIElementSnapshot] { [node] + node.children.flatMap(all) }
    let pane = all(try found("g-pane").snapshot())
    let list = try XCTUnwrap(pane.first { $0.elementType == .scrollView }, "no thread in the pane")
    return (list.frame, all(list).map { Piece(text: $0.label, frame: $0.frame) })
  }

  /// The row at the top of the view, below the list's own 12 pt of padding (PAD in NativeOrchestrator.tsx).
  private func read() throws -> Reading {
    let (box, pieces) = try thread()
    return try XCTUnwrap(reading(at: box.minY + 12, in: pieces), "none of the stand-in's lines at the top of \(box): \(pieces.map(\.text))")
  }

  /// Pulls the thread down by a part of its height, to older lines, and lets go when it is still.
  private func drag(by part: CGFloat) {
    guard let (box, _) = try? thread() else { return XCTFail("no thread to pull") }
    let screen = app.coordinate(withNormalizedOffset: .zero)
    let from = screen.withOffset(CGVector(dx: box.midX - app.frame.minX, dy: box.minY + box.height * 0.3 - app.frame.minY))
    from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: box.height * part)), withVelocity: .slow, thenHoldForDuration: 0.3)
    Thread.sleep(forTimeInterval: 0.5)
  }

  /// The screen as it is seen: drawn again, since the picture of a turned device only says which way is up.
  private func picture() throws -> Data {
    let image = XCUIScreen.main.screenshot().image
    let format = UIGraphicsImageRendererFormat()
    format.scale = image.scale
    return UIGraphicsImageRenderer(size: image.size, format: format).pngData { _ in image.draw(in: CGRect(origin: .zero, size: image.size)) }
  }
}
