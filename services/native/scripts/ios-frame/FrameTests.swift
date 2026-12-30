// The app's frame on an iOS Simulator (ov-2060): pictures of it upright and on
// its side, and whether turning the device keeps the orchestrator's
// conversation. A UI test because nothing else turns a Simulator with no one at
// it: simctl can't. scripts/ios-shell-shots.sh builds and runs it, on a test
// build of the app that is already installed. iPhone Duo is the exception: XCTest
// neither turns nor folds it, so the test asks the script to (`ask`, ov-2230).

import XCTest

@MainActor
final class FrameTests: XCTestCase {
  private lazy var app = XCUIApplication(bundleIdentifier: "dev.farcooler.spike.test")
  private let env = ProcessInfo.processInfo.environment

  /// The pictures that the script names, in its order: FC_SHOTS is `<screen>/<pose>/<look>` for each, with a comma
  /// between. The app is started once for a screen and then posed, so a picture also shows what folding and turning
  /// leave (ov-2230). A pose the Simulator won't take is said and passed over. A failure ends the test, and the script
  /// starts another for the pictures that are left.
  func testPictures() throws {
    let out = try XCTUnwrap(env["FC_OUT"]), size = try XCTUnwrap(env["FC_SIZE"])
    var at = "", pose = "", look = "", posed = false
    var lost: Set<String> = []
    for shot in try XCTUnwrap(env["FC_SHOTS"]).split(separator: ",") {
      let parts = shot.split(separator: "/").map(String.init)
      if parts[0] != at {
        at = parts[0]
        pose = ""
        // One column opens the first question in the list, and the next as each is answered.
        if at == "nothing", duo { _ = ask("fold closed") }
        launch(["nothing": "needs", "ticket": "ticket/t-1951"][at] ?? at)
        if at == "nothing" { answerAll() }
      }
      if parts[1] != pose {
        pose = parts[1]
        posed = !lost.contains(pose) && poses(pose)
        if !posed { lost.insert(pose) }
      }
      if posed, parts[2] != look {
        look = ask("look \(parts[2])") ? parts[2] : ""
        Thread.sleep(forTimeInterval: 1) // the app draws itself again
      }
      let name = "\(size)-\(pose)-\(at)-\(parts[2])"
      guard posed, look == parts[2] else {
        print("not taken: \(name), the Simulator is not \(pose) and \(parts[2])")
        continue
      }
      step("picture \(name)")
      let file = "\(out)/ios-\(name).png"
      try picture().write(to: URL(fileURLWithPath: file), options: .atomic)
      print("shot \(file)")
    }
  }

  /// Turned and turned back, the thread has the same line at the top of its view.
  func testTurningKeepsThePlace() throws {
    open("orchestrator")
    // It opens at its newest line, the last of the stand-in's open questions, and stays there.
    for side in [UIDeviceOrientation.portrait, .landscapeLeft, .portrait] {
      turn(side)
      let (box, pieces) = try thread()
      XCTAssertTrue(atNewest(box, pieces), "turned to \(side.rawValue), not at the newest line: \(box), \(pieces)")
    }

    let place = try scrollToALine()

    for side in [UIDeviceOrientation.landscapeLeft, .portrait, .landscapeRight, .portrait] {
      turn(side)
      // A list that lost its place is among the questions again, where there is no row to read.
      let now = try readAgain("turned to \(side.rawValue)", place)
      print("turned to \(side.rawValue): \(now), was \(place)")
      XCTAssertEqual(now.row, place.row, "turned to \(side.rawValue): \(now), was \(place)")
      XCTAssertEqual(now.through, place.through, accuracy: 0.25, "turned to \(side.rawValue)")
    }
  }

  /// What is typed stays too. Apart from the place, which a keyboard on the screen would move.
  func testTurningKeepsWhatIsTyped() {
    open("orchestrator")
    let box = found("pane-box")
    step("type")
    box.tap()
    box.typeText("half a thought")
    for side in [UIDeviceOrientation.landscapeLeft, .portrait] {
      turn(side)
      step("read what is typed")
      XCTAssertEqual(box.value as? String, "half a thought", "turned to \(side.rawValue)")
    }
  }

  /// The app's tabs (ov-2091, src/wiring/tabs.tsx) in the system's own bar, around the orchestrator: another tab and back
  /// leaves the line being read where it was, and a turn, which moves the bar or docks the pane, near it.
  func testTabsKeepThePlace() throws {
    open("tabs")
    let place = try scrollToALine(), was = try thread()
    let pixel = 1 / XCUIScreen.main.screenshot().image.scale
    for tab in [1, 2] {
      choose(tab)
      choose(0)
      let now = try readAgain("back from tab \(tab)", place)
      print("back from tab \(tab): \(now), was \(place)")
      XCTAssertEqual(now.row, place.row, "back from tab \(tab): \(now), was \(place)")
      let why = moved(from: was, to: try thread(), pixel: pixel)
      XCTAssertTrue(why == nil, "back from tab \(tab), the thread moved: \(why ?? "")")
    }
    for side in [UIDeviceOrientation.landscapeLeft, .portrait] {
      turn(side)
      let now = try readAgain("turned to \(side.rawValue)", place)
      XCTAssertEqual(now.row, place.row, "turned to \(side.rawValue): \(now), was \(place)")
    }
  }

  /// And what is typed, there and through a turn and back, with the pane still the first one made.
  func testTabsKeepWhatIsTyped() {
    open("tabs")
    let box = found("pane-box")
    box.tap()
    box.typeText("half a thought")
    // The keyboard, when there is one on the screen, is over the bar: a tap on the thread's margin puts it away.
    if app.keyboards.firstMatch.exists, let (list, _) = try? thread() {
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: list.minX + 4, dy: list.midY)).tap()
      Thread.sleep(forTimeInterval: 1)
    }
    choose(2)
    choose(0)
    XCTAssertEqual(box.value as? String, "half a thought", "back from tab 2")
    for side in [UIDeviceOrientation.landscapeLeft, .portrait] {
      turn(side)
      XCTAssertEqual(box.value as? String, "half a thought", "the tabs turned to \(side.rawValue)")
      let made = found("tabs-made").label
      print("the tabs turned to \(side.rawValue): \(made)")
      XCTAssertEqual(made, "made 1", "the tabs turned to \(side.rawValue), the pane was made again")
    }
  }

  /// The Board's 600 live rows, by our list and by SwiftUI's (ov-2088, src/test-setup/Rows.tsx): scrolled while tickets
  /// change, each keeps ov-1754's counts, as scripts/parts-walk.mjs holds Android's to. Times are printed and judge nothing.
  func testRowsStayFew() throws {
    for kit in ["list", "native"] {
      open("rows-\(kit)")
      let line = found("rows-said")
      // In the list's own column, which the line under it spans: with two it is not always in the middle (ov-2222).
      let under = line.frame, screen = app.coordinate(withNormalizedOffset: .zero)
      let at = { (part: CGFloat) in screen.withOffset(CGVector(dx: under.midX, dy: under.minY * part)) }
      for _ in 0..<15 { at(0.75).press(forDuration: 0.05, thenDragTo: at(0.3), withVelocity: .fast, thenHoldForDuration: 0) }
      Thread.sleep(forTimeInterval: 1)
      let changes = try said(line).changes
      let end = Date().addingTimeInterval(30)
      while try said(line).changes < changes + 3, Date() < end { Thread.sleep(forTimeInterval: 0.5) }
      print("rows-\(kit): \(line.label)")
      let now = try said(line)
      XCTAssertEqual(now.tickets, 600, "rows-\(kit)")
      XCTAssertTrue(now.deepest >= 100, "rows-\(kit) scrolled only to ticket \(now.deepest)")
      XCTAssertTrue(now.mostMounted <= 120, "rows-\(kit): \(now.mostMounted) rows at once, more than 120")
      XCTAssertTrue(now.changes >= changes + 3, "rows-\(kit): no change was counted after scrolling")
      XCTAssertTrue(now.leastDrawn == 1 && now.mostDrawn == 1, "rows-\(kit): one ticket's change drew \(now.leastDrawn) to \(now.mostDrawn) rows")
    }
  }

  // MARK: -

  /// Names what is about to be done, in the file that scripts/ios-shoot.mjs follows and times. A call that hangs here
  /// can't be timed here. The first word is the limit's, in LIMITS there. A file, since xcodebuild may hold back what is printed.
  private func step(_ what: String) {
    guard let path = env["FC_STEPS"], let file = FileHandle(forWritingAtPath: path) else { return }
    file.seekToEndOfFile()
    file.write(Data("\(what)\n".utf8))
    file.closeFile()
  }

  /// Asks the script for what no test can do, `fold closed` or `open`, `hold <orientation>` and `look light` or `dark`,
  /// and waits for its answer: a line for each, `ok` or why not. An ask is a step too, whose limit ends the wait.
  private func ask(_ what: String) -> Bool {
    guard let path = env["FC_STEPS"] else { return false }
    // The tests of one run share the file, so what is there already answers another ask.
    func answers() -> [Substring] { ((try? String(contentsOfFile: "\(path).answers", encoding: .utf8)) ?? "").split(separator: "\n") }
    let had = answers().count
    step(what)
    while true {
      let now = answers()
      if now.count > had { return now[had] == "ok" }
      Thread.sleep(forTimeInterval: 0.1)
    }
  }

  /// Answers every question in Needs you, as a person would, until it says that there is none. The stand-in runner
  /// forgets the answers when the app starts again.
  private func answerAll() {
    let first = "Allow cargo test"
    for _ in 0..<60 {
      step("answer")
      if found("Nothing is waiting on you.").exists { return }
      let answer = ["Approve", "Allow", "Keep it", "Frankfurt"].lazy.compactMap { self.button($0) }.first
      // With two columns none is open until its line is tapped.
      guard let next = answer ?? app.buttons.allElementsBoundByIndex.first(where: { $0.label.hasPrefix(first) && $0.isHittable }) else { break }
      next.tap()
      Thread.sleep(forTimeInterval: 0.5)
    }
    XCTAssertTrue(found("Nothing is waiting on you.").exists, "Needs you still has a question")
  }

  /// A button by its words, where a finger can reach it: the orchestrator's pane may have the same one out of sight.
  private func button(_ words: String) -> XCUIElement? {
    let all = app.buttons.matching(identifier: words)
    guard all.firstMatch.exists else { return nil }
    return all.firstMatch.isHittable ? all.firstMatch : all.allElementsBoundByIndex.first { $0.isHittable }
  }

  /// A test that failed keeps the screen as it was, and everything XCTest saw on it, beside the log (ov-2121).
  override func tearDown() async throws {
    step("finish")
    if (testRun?.totalFailureCount ?? 0) > 0 { keepFailure() }
    try await super.tearDown()
  }

  func keepFailure() {
    guard let out = env["FC_OUT"] else { return }
    // `name` is "-[Frame.FrameTests testX]". The sizes and runs of a `shoot` share a folder.
    let test = name.split(separator: " ").last.map { $0.filter { $0.isLetter || $0.isNumber } } ?? "test"
    let file = "\(out)/failed-\([env["FC_SIZE"], env["FC_PART"], test].compactMap { $0 }.joined(separator: "-"))"
    do {
      try picture().write(to: URL(fileURLWithPath: "\(file).png"))
      try Data(app.debugDescription.utf8).write(to: URL(fileURLWithPath: "\(file).txt"))
      print("kept \(file).png and .txt")
    } catch {
      print("not kept: \(file), \(error)")
    }
  }

  /// What a list says of itself, of src/test-setup/rows-board.ts's `Said`.
  private struct Said: Decodable { let tickets, mostMounted, deepest, changes, mostDrawn, leastDrawn: Int }
  private func said(_ line: XCUIElement) throws -> Said { try JSONDecoder().decode(Said.self, from: Data(line.label.utf8)) }

  /// A tab of the system's bar, by its place.
  private func choose(_ tab: Int) {
    app.tabBars.buttons.element(boundBy: tab).tap()
    Thread.sleep(forTimeInterval: 1)
    XCTAssertEqual(found("pane-box").exists, tab == 0, "tab \(tab), and the pane is \(tab == 0 ? "not there" : "still over it")")
  }

  /// Pulls the thread back until a line of the conversation can be held to, and says which.
  private func scrollToALine() throws -> Reading {
    // Back past the questions, which are all under the conversation: 28 of them, a few to a view.
    var was = try read()
    for _ in 0..<60 where was == nil {
      drag(by: try thread().box.height * 0.6)
      was = try read()
    }
    XCTAssertNotNil(was, "no line of the conversation above the questions")
    // Then until the top of the view is well inside an answer: at a row's edge, a point's rounding would change the row.
    func holds(_ at: Reading?) -> Bool { at.map { $0.row % 2 == 1 && (0.2...0.8).contains($0.through) } ?? false }
    for _ in 0..<40 where !holds(was) {
      drag(by: 40)
      was = try read()
    }
    let place = try XCTUnwrap(was)
    XCTAssertTrue(holds(place), "no line to hold: \(place)")
    return place
  }

  private func found(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

  /// Starts the app on one screen, with the device upright.
  private func open(_ screen: String) {
    step("turn upright")
    if duo { _ = ask("fold open") } else { XCUIDevice.shared.orientation = .portrait }
    launch(screen)
  }

  /// Starts the app on one screen (src/test-setup/on.tsx), and waits until it draws: the core's wasm loads first.
  private func launch(_ screen: String) {
    continueAfterFailure = false
    // Inside the script's limit for a launch, when it holds one.
    let seconds: TimeInterval = env["FC_STEPS"] == nil ? 90 : 40
    app.launchArguments = ["-fcRun", screen]
    // Launched again when nothing came, as scripts/ios-smoke.sh does.
    for _ in 1...3 {
      step("launch \(screen)")
      app.launch()
      if found(["orchestrator": "pane-box", "tabs": "pane-box", "rows-list": "rows-said", "rows-native": "rows-said"][screen] ?? "g-page").waitForExistence(timeout: seconds) {
        // `thread` says what is there in its place if it never comes.
        if ["orchestrator", "tabs"].contains(screen) {
          step("read the thread, once it is there")
          _ = found("pane-thread").waitForExistence(timeout: 20)
        }
        Thread.sleep(forTimeInterval: 2) // the lists draw after the frame
        return
      }
    }
    XCTFail("\(screen) never drew")
  }

  private var duo: Bool { env["FC_SIZE"] == "duo" }

  /// The app's box, and the last one seen, which says which of iPhone Duo's two displays it is on.
  private var shape = CGRect.zero
  private var isWide: Bool {
    shape = app.frame
    return shape.width > shape.height
  }
  /// The cover is 466 by 678 pt, and the inner display 669 by 951.
  private var isFolded: Bool {
    shape = app.frame
    return max(shape.width, shape.height) < 800
  }

  /// `side` is the shape wanted of the app: taller than wide for portrait.
  private func turn(_ side: UIDeviceOrientation) {
    XCTAssertTrue(turnsTo(side), "the app did not turn: \(app.frame)")
  }

  /// Whether the app has the pose now: `upright` or `side`, and before it on iPhone Duo `folded-` or `open-`.
  private func poses(_ pose: String) -> Bool {
    step("turn to \(pose)")
    if duo {
      let folded = pose.hasPrefix("folded")
      guard isFolded == folded || (ask(folded ? "fold closed" : "fold open") && comes(in: 15) { isFolded == folded }) else { return false }
      Thread.sleep(forTimeInterval: 1) // the other display's own turn
    }
    let wide = pose.hasSuffix("side")
    return isWide == wide || turnsTo(wide ? .landscapeLeft : .portrait)
  }

  /// Whether the app has that shape now.
  private func turnsTo(_ side: UIDeviceOrientation) -> Bool {
    let done = turned(to: side)
    if done { Thread.sleep(forTimeInterval: 2) } // the turn's animation, then the rows wrapping (SETTLE_MS, kept-list.tsx)
    return done
  }

  private func comes(in seconds: TimeInterval, _ there: () -> Bool) -> Bool {
    let end = Date().addingTimeInterval(env["FC_TURN_SECONDS"].flatMap(Double.init) ?? seconds)
    while !there(), Date() < end { Thread.sleep(forTimeInterval: 0.25) }
    return there()
  }

  /// Which way to hold iPhone Duo for a shape: its inner display is wider than tall with the phone upright, and its
  /// cover is not. Each way is tried, the one that did it last time first.
  private var held: [String: String] = [:]
  private func turned(to side: UIDeviceOrientation) -> Bool {
    let wide = side.isLandscape
    guard duo, env["FC_STEPS"] != nil else {
      step("turn to \(wide ? "landscape" : "portrait")")
      XCUIDevice.shared.orientation = side
      return comes(in: 20) { isWide == wide }
    }
    if isWide == wide { return true }
    let shape = "\(isFolded) \(wide)"
    for way in [held[shape]].compactMap({ $0 }) + ["portrait", "landscape-left", "landscape-right", "pud"] {
      guard ask("hold \(way)") else { return false }
      if comes(in: 4, { isWide == wide }) {
        held[shape] = way
        return true
      }
    }
    return false
  }

  /// The thread's box and the text in it, from one look at it. It is asked for by its own name: that iOS tells of a React
  /// Native list as a scroll view inside the pane was a guess that no Mac had tried (ov-2121).
  private func thread() throws -> (box: CGRect, pieces: [Piece]) {
    func all(_ node: XCUIElementSnapshot) -> [XCUIElementSnapshot] { [node] + node.children.flatMap(all) }
    let pane = try found("g-pane").snapshot(), named = found("pane-thread")
    let list = try XCTUnwrap(named.exists ? try named.snapshot() : nil, "no thread in the pane: \(inside(all(pane)))")
    XCTAssertTrue(pane.frame.insetBy(dx: -1, dy: -1).contains(list.frame) && list.frame.height > 0, "the thread is at \(list.frame), not in the pane: \(inside(all(pane)))")
    return (list.frame, all(list).map { Piece(text: $0.label, frame: $0.frame) })
  }

  /// What a failure says was in the pane, and how many panes there were.
  private func inside(_ nodes: [XCUIElementSnapshot]) -> String {
    let panes = app.descendants(matching: .any).matching(identifier: "g-pane").count
    let lines = nodes.prefix(40).map { "type \($0.elementType.rawValue) '\($0.identifier)' \"\($0.label.prefix(40))\" \($0.frame)" }
    return "\(panes) with that name, the first has \(nodes.count - 1) elements in it: \(lines.joined(separator: "; "))"
  }

  /// The row at the top of the view, below the list's own 12 pt of padding (PAD, thread-parts.tsx). Nil among the questions.
  private func read() throws -> Reading? {
    step("read the thread")
    let (box, pieces) = try thread()
    return reading(at: box.minY + 12, in: pieces)
  }

  /// The same, where there has to be a row. A failure says what the thread had instead, then and two seconds later, so a
  /// list back at its questions, an empty one, and one that was only read too early tell themselves apart (ov-2168).
  private func readAgain(_ when: String, _ was: Reading) throws -> Reading {
    step("read the thread")
    let (box, pieces) = try thread()
    if let now = reading(at: box.minY + 12, in: pieces) { return now }
    Thread.sleep(forTimeInterval: 2)
    step("read the thread")
    let (laterBox, later) = try thread()
    let row = reading(at: laterBox.minY + 12, in: later).map(String.init(describing:)) ?? "still none"
    let made = found("tabs-made")
    XCTFail("\(when): the conversation is gone, was \(was). \(shown(box, pieces)). Two seconds later: \(row), \(shown(laterBox, later))\(made.exists ? ". The pane: \(made.label)" : "")")
    return was
  }

  /// What can be read in the thread's box, from the top, and how far the text in the list reaches above and below it.
  private func shown(_ box: CGRect, _ pieces: [Piece]) -> String {
    let texts = pieces.filter { !$0.text.isEmpty && $0.frame.height > 0 }.sorted { $0.frame.minY < $1.frame.minY }
    let seen = texts.filter { $0.frame.maxY > box.minY && $0.frame.minY < box.maxY }
    let lines = seen.prefix(12).map { "\"\($0.text.prefix(40))\" at \(Int($0.frame.minY))" }.joined(separator: "; ")
    let reach = texts.isEmpty ? "" : ", from \(Int(texts[0].frame.minY)) to \(Int(texts.map { $0.frame.maxY }.max() ?? 0))"
    return "The thread at \(box) \(atNewest(box, pieces) ? "is at its newest line" : "is not at its newest line") and shows \(seen.count) of the \(texts.count) texts in it\(reach): \(lines)"
  }

  /// Pulls the thread down, to older lines, and lets go when it is still.
  private func drag(by points: CGFloat) {
    step("scroll the thread")
    guard let (box, _) = try? thread() else { return XCTFail("no thread to pull") }
    let screen = app.coordinate(withNormalizedOffset: .zero)
    let from = screen.withOffset(CGVector(dx: box.midX - app.frame.minX, dy: box.minY + box.height * 0.2 - app.frame.minY))
    from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: points)), withVelocity: .default, thenHoldForDuration: 0.3)
    Thread.sleep(forTimeInterval: 0.5)
  }

  /// The screen as it is seen: drawn again, since the picture of a turned device only says which way is up.
  private func picture() throws -> Data {
    // iPhone Duo's main screen is always its cover, and the one that isn't in use is black: the app's own is wanted.
    let long = max(shape.width, shape.height)
    func off(_ image: UIImage) -> CGFloat { abs(max(image.size.width, image.size.height) - long) }
    let other = duo ? XCUIScreen.screens.map { $0.screenshot().image }.min { off($0) < off($1) } : nil
    let image = other ?? XCUIScreen.main.screenshot().image
    let format = UIGraphicsImageRendererFormat()
    format.scale = image.scale
    return UIGraphicsImageRenderer(size: image.size, format: format).pngData { _ in image.draw(in: CGRect(origin: .zero, size: image.size)) }
  }
}
