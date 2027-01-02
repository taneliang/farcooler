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
    var wrong: [String] = []
    var measured: Set<String> = []
    var aligned: Set<String> = []
    for shot in try XCTUnwrap(env["FC_SHOTS"]).split(separator: ",") {
      let parts = shot.split(separator: "/").map(String.init)
      if parts[0] != at {
        at = parts[0]
        pose = ""
        // The stand-in is told at launch to have nothing waiting: not every item can be answered on screen (ov-2234).
        launch(["nothing": "needs", "ticket": "ticket/t-1951"][at] ?? at, quiet: at == "nothing" ? "needs" : nil)
        if at == "nothing" { XCTAssertTrue(found("Nothing is waiting on you.").waitForExistence(timeout: 10), "Needs you still has a question") }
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
      // Before the picture, which the pose is looked at again around.
      if posed, duo, at == "board", pose.hasPrefix("open"), measured.insert(pose).inserted { wrong += edges(pose) }
      if posed, at == "board", aligned.insert(pose).inserted { wrong += oneEdge(pose) }
      let name = "\(size)-\(pose)-\(at)-\(parts[2])"
      guard posed, look == parts[2], let image = try still(pose, name) else {
        print("not taken: \(name), the Simulator is not \(pose) and \(parts[2])")
        continue
      }
      let file = "\(out)/ios-\(name).png"
      try image.write(to: URL(fileURLWithPath: file), options: .atomic)
      print("shot \(file)")
    }
    XCTAssertTrue(wrong.isEmpty, "the list's column: \(wrong.joined(separator: "; "))")
  }

  /// The Board's search field and scroll bar end at its column's own edge on an open iPhone Duo (ov-2284), not the
  /// system's width short of it: as it opens, after another tab and back, held the other way up, partly folded, and
  /// after folding shut and open. It says what was wrong, and leaves the app in the pose it had.
  private func edges(_ pose: String) -> [String] {
    var wrong = keptEdges(pose)
    step("switch tabs")
    for tab in [0, 1] { app.tabBars.buttons.element(boundBy: tab).tap() }
    Thread.sleep(forTimeInterval: 2)
    wrong += keptEdges("\(pose), back from another tab")
    // The other way up from how it was last held. Unheld, the inner display is wide with the phone upright.
    let now = held["false \(isWide)"] ?? (isWide ? "portrait" : "landscape-left")
    let other = ["portrait": "pud", "pud": "portrait", "landscape-left": "landscape-right"][now] ?? "landscape-left"
    if ask("hold \(other)") {
      Thread.sleep(forTimeInterval: 3)
      wrong += keptEdges("\(pose), held \(other)")
      _ = ask("hold \(now)")
    }
    for (fold, when) in [("bent", "partly folded"), ("open", "flat again"), ("closed", ""), ("open", "folded and opened")] where ask("fold \(fold)") {
      Thread.sleep(forTimeInterval: 3)
      if !when.isEmpty { wrong += keptEdges("\(pose), \(when)") }
    }
    _ = poses(pose)
    return wrong
  }

  /// The Board's title, search field and rows start within a point of one edge (ov-2343), on every device and pose.
  private func oneEdge(_ when: String) -> [String] {
    step("read the thread")
    let title = app.navigationBars.staticTexts["Board"].firstMatch, search = app.searchFields.firstMatch
    let row = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'ticket:'")).firstMatch
    guard title.waitForExistence(timeout: 5), search.exists, row.exists else { return ["\(when): no title, search field or row to measure"] }
    let starts = [title.frame.minX, search.frame.minX, row.frame.minX]
    print("one edge, \(when): title \(starts[0]), search field \(starts[1]), rows \(starts[2])")
    guard let low = starts.min(), let high = starts.max(), high - low > 1 else { return [] }
    return ["\(when): the title starts at \(starts[0]), the search field at \(starts[1]) and the rows at \(starts[2])"]
  }

  /// Nothing where the column reaches the window's right side, where the system's own column may be.
  private func keptEdges(_ when: String) -> [String] {
    step("read the thread")
    let column = found("column-list").frame
    guard column.maxX < app.frame.maxX - 1, let tree = try? app.snapshot() else { return [] }
    func all(_ node: XCUIElementSnapshot) -> [XCUIElementSnapshot] { [node] + node.children.flatMap(all) }
    let inColumn = all(tree).filter { $0.frame.width > 0 && $0.frame.midX > column.minX && $0.frame.midX < column.maxX }
    let search = inColumn.first { $0.elementType == .searchField }
    let bar = inColumn.first { $0.label.hasPrefix("Vertical scroll bar") }
    print("edges, \(when): column \(column), search field \(String(describing: search?.frame)), scroll bar \(String(describing: bar?.frame))")
    var wrong: [String] = []
    // A search field has the page's margin past it, and a scroll bar next to none.
    for (name, part, most) in [("search field", search, CGFloat(40)), ("scroll bar", bar, CGFloat(12))] {
      guard let part else { wrong.append("\(when): no \(name)"); continue }
      let short = column.maxX - part.frame.maxX
      if short > most || short < -1 { wrong.append("\(when): the \(name) ends \(Int(short)) pt short of the column's edge") }
    }
    return wrong
  }

  /// The picture of a pose, or nil where the app won't keep it: a turn the Simulator takes late changes the app after it
  /// was found in place, and the file would say upright of a view on its side (ov-2234). So it is looked at again, before
  /// and after the picture, and posed once more.
  private func still(_ pose: String, _ name: String) throws -> Data? {
    for _ in 1...2 {
      guard shows(pose) || poses(pose) else { return nil }
      step("picture \(name)")
      let image = try picture()
      if shows(pose) { return image }
    }
    return nil
  }

  private func shows(_ pose: String) -> Bool {
    isWide == pose.hasSuffix("side") && (!duo || isFolded == pose.hasPrefix("folded"))
  }

  /// Turned and turned back, the thread has the same line at the top of its view.
  func testTurningKeepsThePlace() throws {
    open("orchestrator")
    // It opens at its newest line, the last of the stand-in's open questions, and stays there.
    for side in [UIDeviceOrientation.portrait, .landscapeLeft, .portrait] {
      turn(side)
      let (box, pieces, _) = try settled()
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

  /// The chat with the orchestrator over the app's tabs (ov-2243, src/wiring/shell.tsx): a tab of the work and back by the
  /// strip leaves the line being read where it was, and a turn near it.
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
      let after = try thread()
      let why = moved(from: (was.box, was.pieces), to: (after.box, after.pieces), pixel: pixel)
      XCTAssertTrue(why == nil, "back from tab \(tab), the thread moved: \(why ?? "")")
    }
    for side in [UIDeviceOrientation.landscapeLeft, .portrait] {
      turn(side)
      let now = try readAgain("turned to \(side.rawValue)", place)
      print("turned to \(side.rawValue): \(now), was \(place)")
      XCTAssertEqual(now.row, place.row, "turned to \(side.rawValue): \(now), was \(place)")
    }
  }

  /// And what is typed, there and through a turn and back, with the chat still the first one made. While the keyboard is up
  /// the conversation is as tall as it was and has gone up whole, past the chat's head, by all that the keyboard takes of it
  /// (ov-2314): its newest line is still there, over the box. It is back in its place with the keyboard gone, and from the tab.
  func testTabsKeepWhatIsTyped() throws {
    open("tabs")
    let rest = try settled()
    let newest = try XCTUnwrap(newest(rest), "no words in the thread: \(shown(rest.box, rest.pieces))")
    let box = found("pane-box")
    box.tap()
    box.typeText("half a thought")
    // The keyboard, when there is one on the screen, is over the bar: a tap on the thread's margin puts it away.
    if app.keyboards.firstMatch.exists {
      let up = try settled(lifted: true), by = rest.box.maxY - up.box.maxY
      print("the tabs, with the keyboard up: the thread is \(by) pt higher")
      XCTAssertTrue(by > 100 && up.box.maxY > up.line, "with the keyboard up: the thread went \(by) pt up, to \(up.box)")
      XCTAssertTrue(same(up.box, rest.box, higher: by), "with the keyboard up, the thread isn't as it was: \(up.box), was \(rest.box)")
      XCTAssertTrue(holds(up.pieces, newest, higher: by), "with the keyboard up, the newest line is gone: \(newest) is to be \(by) pt higher. \(shown(up.box, up.pieces))")
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: up.box.minX + 4, dy: (up.line + up.box.maxY) / 2)).tap()
      try isBack("with the keyboard gone")
    }
    choose(2)
    choose(0)
    XCTAssertEqual(box.value as? String, "half a thought", "back from tab 2")
    try isBack("back from tab 2")
    func isBack(_ when: String) throws {
      let now = try settled()
      XCTAssertTrue(same(now.box, rest.box) && holds(now.pieces, newest), "\(when), the thread isn't in its place: at \(now.box), was \(rest.box), and its newest line was \(newest). \(shown(now.box, now.pieces))")
    }
    for side in [UIDeviceOrientation.landscapeLeft, .portrait] {
      turn(side)
      XCTAssertEqual(box.value as? String, "half a thought", "the tabs turned to \(side.rawValue)")
      let made = found("tabs-made").label
      print("the tabs turned to \(side.rawValue): \(made)")
      XCTAssertEqual(made, "made 1", "the tabs turned to \(side.rawValue), the chat was made again")
    }
  }

  /// The lowest words of the conversation in the thread's view.
  private func newest(_ now: (box: CGRect, pieces: [Piece], line: CGFloat)) -> Piece? {
    now.pieces.filter { ofThread($0.text) && $0.frame.height > 0 && $0.frame.minY >= now.line && $0.frame.maxY <= now.box.maxY }.max { $0.frame.maxY < $1.frame.maxY }
  }
  /// Whether it is where `was` was, or that much higher, to a point.
  private func same(_ now: CGRect, _ was: CGRect, higher by: CGFloat = 0) -> Bool {
    abs(now.minX - was.minX) <= 1 && abs(now.minY + by - was.minY) <= 1 && abs(now.width - was.width) <= 1 && abs(now.height - was.height) <= 1
  }
  private func holds(_ pieces: [Piece], _ was: Piece, higher by: CGFloat = 0) -> Bool {
    pieces.contains { $0.text == was.text && same($0.frame, was.frame, higher: by) }
  }

  /// The message box grows with its words (ov-2313), in the chat and on a ticket, each way up, and folded and open on
  /// iPhone Duo: a line at a time as they are typed, at once as they are pasted, to a limit of two lines or more, and back
  /// to one line as they are deleted and as they are sent, within half a second (ov-2322). Deleting is timed by the app, from the
  /// last key it is given until it is as tall as it was empty (TypedLook.swift, ov-2333): here the time would be of the keys still to come, and of looking, too. A reply on Needs you is the same box, in test/message-field.test.mjs.
  func testTheBoxGrows() throws {
    UIPasteboard.general.string = "one\ntwo\nthree\nfour"
    for (screen, id) in [("orchestrator", "pane"), ("ticket/t-1951", "ticket")] {
      step("turn upright")
      launch(screen, more: ["-fcRise", "\(id)-field"], until: "\(id)-box")
      for pose in duo ? ["folded-upright", "folded-side", "open-side", "open-upright"] : ["upright", "side"] {
        let at = "\(id), \(pose)"
        XCTAssertTrue(poses(pose), "\(at): the app did not turn: \(app.frame)")
        let box = found("\(id)-box")
        // XCTest finds nothing that is cut off whole, as a ticket's box was on its side with the keyboard still up (ov-2338).
        step("find the message box")
        guard box.waitForExistence(timeout: 10) else {
          let others = ["\(id)-field", "ticket-head", "ticket-activity", "pane-thread"].map { name in "\(name) \(found(name).exists ? "\(found(name).frame)" : "isn't there")" }
          return XCTFail("\(at): no message box is in sight: the app is \(app.frame), and \(others.joined(separator: ", "))")
        }
        step("type")
        box.tap()
        let one = tall(box)
        var was = one, all = [one], typed = "line"
        box.typeText(typed)
        for line in 2...10 {
          step("type line \(line)")
          box.typeText("\nline")
          typed += "\nline"
          let now = tall(box), more = now - was
          all.append(now)
          // The line that meets the limit may show in part, but never the second.
          XCTAssertTrue(more > (line == 2 ? one * 0.7 : -1) && more < one * 1.3, "\(at): line \(line) made the box \(now) tall, from \(was), and one line is \(one)")
          was = now
        }
        print("the box grows, \(at): \(all)")
        XCTAssertTrue(all[8] == all[9], "\(at): the box has no limit: \(all)")
        step("type backwards")
        let (deleted, took) = try empties("\(at), deleted") { box.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: typed.count)) }
        let now = tall(box, becomes: one, "\(at), deleted")
        print("the box, \(at), deleted: \(deleted), and typeText was \(String(format: "%.1f", took)) s")
        XCTAssertEqual(now, one, accuracy: 1, "\(at): the box with its words deleted")
        XCTAssertTrue(deleted.after <= 0.5, "\(at), deleted: the box wasn't one line yet half a second after the last key: \(deleted)")
        paste(in: box)
        XCTAssertEqual(box.value as? String, "one\ntwo\nthree\nfour", "\(at): what was pasted")
        XCTAssertEqual(tall(box, becomes: all[3], "\(at), pasted"), all[3], accuracy: 1, "\(at): the box with four lines pasted, and one line is \(one)")
        step("type Send")
        found("\(id)-send").tap()
        XCTAssertEqual(tall(box, becomes: one, within: 0.5, "\(at), sent"), one, accuracy: 1, "\(at): the box with its words sent")
      }
    }
  }

  /// How tall the box is once it is the same twice.
  private func tall(_ box: XCUIElement) -> CGFloat {
    var was: CGFloat = -1, now = box.frame.height
    for _ in 0..<20 where now != was {
      Thread.sleep(forTimeInterval: 0.4)
      (was, now) = (now, box.frame.height)
    }
    return now
  }

  /// How tall the box is once it is `height`, give or take a point, or else after five seconds (ov-2321): it can stay as it
  /// was for longer than it takes to be read as the same twice. The time it took is printed, so that a slow one is seen.
  /// One that isn't there `within` fails: by a look that began later than that, as a look itself can take a Mac so long.
  private func tall(_ box: XCUIElement, becomes height: CGFloat, within: TimeInterval = 5, _ what: String) -> CGFloat {
    let start = Date()
    var now = box.frame.height, looked: TimeInterval = 0, late: TimeInterval?
    while abs(now - height) > 1, looked < 5 {
      if looked > within { late = looked }
      Thread.sleep(forTimeInterval: 0.1)
      looked = Date().timeIntervalSince(start)
      now = box.frame.height
    }
    print("the box, \(what): \(now) tall after \(String(format: "%.1f", Date().timeIntervalSince(start))) s")
    if let late, abs(now - height) <= 1 { XCTFail("\(what): the box is \(now) tall, and wasn't yet after \(String(format: "%.1f", late)) s") }
    return now
  }

  /// Deletes all there is in the box, and waits until the app says how that went; and how long `type` was itself.
  private func empties(_ what: String, _ type: () -> Void) throws -> (Typed, TimeInterval) {
    let line = found("typed-said")
    func said() -> Data { Data(line.label.utf8) }
    let before = try JSONDecoder().decode(Count.self, from: said()).n, start = Date()
    type()
    let took = Date().timeIntervalSince(start), end = Date().addingTimeInterval(10)
    while Date() < end {
      // What was typed before can be told only now, and that left words.
      if try JSONDecoder().decode(Count.self, from: said()).n > before, let typed = try? JSONDecoder().decode(Typed.self, from: said()), typed.left == 0 { return (typed, took) }
      Thread.sleep(forTimeInterval: 0.1)
    }
    return (try XCTUnwrap(nil, "\(what): the app never said that the box was empty: \(line.label)"), took)
  }

  /// What the app says of keys that came one after another, of modules/fc-device/rise-check.ts's `Typed`.
  private struct Typed: Decodable, CustomStringConvertible {
    let keys, left: Int
    let typing, after, tall: Double
    var description: String { "\(keys) keys in \(String(format: "%.2f", typing)) s, and still \(String(format: "%.2f", after)) s after the last" }
  }

  /// What is pasted in the message box goes in whole (ov-2385), of the chat and of a ticket: by the system's own menu, from a long
  /// press on the words' line and on the field's padding over it, empty and not, and by the keyboard's ⌘V. A picture waits
  /// beside the message and puts nothing into the words, and one that is none is said.
  func testTheBoxPastes() throws {
    let board = UIPasteboard.general, many = (1...200).map { "line \($0)" }.joined(separator: "\n")
    let picture = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40), format: UIGraphicsImageRendererFormat()).pngData { _ in }
    for (screen, id) in [("orchestrator", "pane"), ("ticket/t-1951", "ticket")] {
      step("turn upright")
      XCUIDevice.shared.orientation = .portrait
      launch(screen, until: "\(id)-box")
      let box = found("\(id)-box"), field = found("\(id)-field")
      func place(_ padding: Bool) -> XCUICoordinate {
        let words = box.frame
        return app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: words.minX + 20, dy: padding ? (field.frame.minY + words.minY) / 2 : words.minY + 10))
      }
      let one = tall(box), empty = box.value as? String
      for (what, words) in [("one line", "a line"), ("an emoji", "👩‍👩‍👧‍👦"), ("200 lines", many)] {
        for padding in [false, true] {
          let at = "\(id), \(what) by the \(padding ? "padding" : "words")"
          board.string = words
          paste(at: place(padding), at)
          XCTAssertEqual(box.value as? String, words, at)
          XCTAssertTrue(found("\(id)-send").waitForExistence(timeout: 5), "\(at): no Send")
          let now = tall(box)
          print("the box, \(at): \(now) tall")
          XCTAssertTrue(words == many ? now > one * 1.7 : abs(now - one) <= 2, "\(at): the box is \(now) tall, and one line is \(one)")
          // With words in it too. Where in them is the system's to say.
          board.string = "+"
          paste(at: place(padding), "\(at), once more")
          XCTAssertTrue((box.value as? String)?.contains("+") ?? false, "\(at), once more: what was pasted isn't in the words")
          step("type Send")
          found("\(id)-send").tap()
          XCTAssertEqual(tall(box, becomes: one, "\(at), sent"), one, accuracy: 1, "\(at), sent")
        }
      }
      let waiting = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Remove '"))
      func waits(_ count: Int, _ what: String) {
        let end = Date().addingTimeInterval(10)
        while waiting.count != count, Date() < end { Thread.sleep(forTimeInterval: 0.2) }
        XCTAssertEqual(waiting.count, count, "\(id), \(what): the pictures that wait")
        XCTAssertEqual(box.value as? String, empty, "\(id), \(what): the words")
      }
      board.setData(picture, forPasteboardType: "public.png")
      paste(at: place(false), "\(id), a picture by the words")
      waits(1, "a picture by the words")
      XCTAssertTrue(found("\(id)-send").exists, "\(id): no Send for a picture")
      paste(at: place(true), "\(id), a picture by the padding")
      waits(2, "a picture by the padding")
      step("type ⌘V")
      box.typeKey("v", modifierFlags: .command)
      waits(3, "a picture by the keyboard")
      board.setData(Data("no picture".utf8), forPasteboardType: "public.png")
      paste(at: place(false), "\(id), one that is no picture")
      XCTAssertTrue(found("That file couldn’t be read, so it wasn’t attached.").waitForExistence(timeout: 10), "\(id): nothing says that the picture wasn't taken")
      waits(3, "one that is no picture")
    }
  }

  /// By the system's own menu, which a long press brings.
  private func paste(in box: XCUIElement) { paste(at: box.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)), "the box") }
  private func paste(at place: XCUICoordinate, _ what: String) {
    for _ in 1...3 {
      step("type by pasting")
      place.press(forDuration: 1)
      if found("Paste").waitForExistence(timeout: 5) { return found("Paste").tap() }
    }
    XCTFail("\(what): no Paste in the box's menu")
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

  /// The chat put away and brought back, by tap and by drag, at rest and while the orchestrator writes (ov-2271,
  /// src/test-setup/SlideCheck.tsx). Judged: that it ends where it should, and that no row of the conversation is drawn as
  /// it moves. Three of each, and the one with the fewest rows drawn, then the shortest longest frame, is printed and
  /// judged. Frame times are printed and judge nothing (ov-2287): a CI Mac reads 17.7 ms for a move with no frame missed,
  /// and whether a phone's display shows 120 a second, only a phone can say. While it is written, each move also says what
  /// the main thread was busy with in its longest frames (modules/fc-device's MainStacks).
  func testTheChatSlides() throws {
    var wrong: [String] = []
    for screen in ["slide", "slide-writing"] {
      open(screen)
      var best: [String: Slid] = [:]
      for _ in 1...3 {
        for by in ["tap", "drag"] {
          for up in [false, true] {
            let slid = try slide(by, up: up), name = "\(screen), \(up ? "open" : "close") by \(by)"
            print("\(name): \(slid)")
            XCTAssertEqual(slid.up, up, name)
            if best[name].map({ (slid.drawn, slid.longestMs) < ($0.drawn, $0.longestMs) }) ?? true { best[name] = slid }
          }
        }
      }
      for (name, slid) in best.sorted(by: { $0.key < $1.key }) {
        print("slides, \(name): \(slid)")
        if screen == "slide-writing" {
          for frame in slid.busy ?? ["not said"] { print("main thread, \(name): \(frame)") }
        }
        if slid.drawn > 0 { wrong.append("\(name): \(slid)") }
      }
    }
    XCTAssertTrue(wrong.isEmpty, "the chat draws rows as it slides: \(wrong.joined(separator: "; "))")
  }

  /// The message box goes with the keyboard as one (ov-2314, src/test-setup/RiseCheck.tsx): up by a tap in it, down by a tap on
  /// the thread, up again, and down under a finger. The chat's at rest and while the orchestrator writes, and a ticket's.
  /// The app measures each frame as it is drawn, from before the move until all has been still for a while, so a box that is
  /// late, or jumps once the keyboard is there, is seen. Measured is the message box itself (`pane-field`), not the text in it
  /// (`pane-box`), which is what a finger taps. Judged: its foot rests on the keyboard, no more than 8 pt over it and not behind
  /// it; it is never more than 8 pt from the keyboard's top while that has it up, nor from its place on the way there; no frame
  /// goes back, and the conversation stays with it. One never more than 1 pt off its place is not failed for its distance from
  /// the keyboard: at rest 8 pt over it, 0.6 pt off reads 8.6 (run 53221940665). Under a finger that one scrolls too, so there it isn't.
  func testTheBoxRises() throws {
    var wrong: [String] = []
    // The box's own margin is the whole 8 pt: the rest is for the screen's rounding.
    let near = 8.5, behind = -0.5
    for (name, screen, box, more) in [("chat", "orchestrator", "pane-box", []), ("chat, writing", "orchestrator", "pane-box", ["-fcWriting", "1"]), ("ticket", "ticket/t-1951", "ticket-box", [])] {
      step("turn upright")
      XCUIDevice.shared.orientation = .portrait
      launch(screen, more: ["-fcRise", box == "pane-box" ? "pane-field" : "ticket-field"] + more, until: box)
      let list = found(box == "pane-box" ? "pane-thread" : "ticket-activity")
      for (move, up) in [("up by a tap", true), ("down by a tap", false), ("up again", true), ("down by a drag", false)] {
        let rose = try rise("\(name), \(move)") {
          if up { return found(box).tap() }
          // In the conversation that is in view over the box: the list itself goes on up, out of sight.
          let top = app.coordinate(withNormalizedOffset: .zero), y = found(box).frame.minY - 60
          if move == "down by a tap" { top.withOffset(CGVector(dx: list.frame.minX + 4, dy: y)).tap() }
          else {
            let from = top.withOffset(CGVector(dx: app.frame.midX, dy: y))
            from.press(forDuration: 0.05, thenDragTo: top.withOffset(CGVector(dx: app.frame.midX, dy: app.frame.maxY - 4)), withVelocity: .default, thenHoldForDuration: 0)
          }
        }
        print("the box, \(name), \(move): \(rose)")
        // One run is to settle why (ov-2333).
        for frame in rose.parted ?? [] { print("the box, \(name), \(move), parted \(frame)") }
        XCTAssertEqual(rose.up, up, "\(name), \(move)")
        // A hardware keyboard would leave the box where it is, and there would be nothing to judge.
        if rose.by < 100 { wrong.append("\(name), \(move): it went \(Int(rose.by)) pt, so no keyboard came or went") }
        if rose.rest < behind { wrong.append("\(name), \(move): the box rests behind the keyboard: \(rose)") }
        else if rose.rest > near { wrong.append("\(name), \(move): the box rests high over the keyboard: \(rose)") }
        else if (rose.far > near && rose.off > 1) || rose.off > 8 || rose.back > 1 || (rose.apart > 1 && move != "down by a drag") { wrong.append("\(name), \(move): \(rose)") }
      }
    }
    XCTAssertTrue(wrong.isEmpty, "the box and the keyboard part: \(wrong.joined(separator: "; "))")
  }

  /// With FC_SPLIT `app` it is the app as it ships (ov-2285), whose pictures are the answer: it says nothing of itself. With
  /// `system` it is that, asked to have the system's columns where it has ours, as on an iPad (src/test-setup/columns-on.ts).
  /// Either's ticket is a long one, read half-way as it is folded or turned: that it is read on from there is judged here.
  /// The app on the system's own split view (ov-2274, src/test-setup/Split.tsx): what its columns do as the app is folded,
  /// turned, swiped and dragged, first with a ticket open and the chat closed, then with the chat over it. The script takes
  /// what the columns say at each step from the app's log (`ask("said …")`), since the chat is a modal that hides the rest
  /// of the app from a test. It also judges whether the walk saw what it is for (SPLIT_SEEN in scripts/ios-shoot.mjs):
  /// here, what can't be done is said, and the walk goes on.
  func testSplitView() throws {
    let bars = try XCTUnwrap(env["FC_SPLIT"]), shipped = ["app", "system"].contains(bars), size = env["FC_SIZE"] ?? "size"
    let ipad = size.hasPrefix("ipad")
    let first = duo ? "open-side" : ipad ? "side" : "upright", second = duo ? "folded-upright" : ipad ? "upright" : "side"
    let row = "ticket:t-1960" // the Board's first, of src/fixture.ts
    // An iPad on its side from the start: upright, the system may keep the list out of sight.
    if duo { _ = ask("fold open") } else { XCUIDevice.shared.orientation = ipad ? .landscapeLeft : .portrait }
    drawnBox = true
    launch("board", quiet: shipped ? "long" : nil, more: bars == "system" ? ["-fcColumns", "system"] : shipped ? [] : ["-fcSplit", bars], until: "shell")
    var count = 0
    func see(_ what: String) throws {
      Thread.sleep(forTimeInterval: 2.5) // an animation, then the second at which UIKit is asked
      step("picture \(what)")
      count += 1
      if let out = env["FC_OUT"] {
        let name = "split-\(size)-\(bars)-\(count)-\(what.filter { $0 != "," }.replacingOccurrences(of: " ", with: "-")).png"
        try picture().write(to: URL(fileURLWithPath: "\(out)/\(name)"), options: .atomic)
      }
      _ = ask("said \(what)")
      XCTAssertTrue(app.state == .runningForeground, "after '\(what)' the app is gone")
    }
    func pose(_ to: String, _ what: String) throws {
      if poses(to) { try see(what) } else { miss("\(what), the Simulator is not \(to)") }
    }
    /// What the walk had to do and couldn't. The app as it ships fails for it at the end: with nothing in its columns every
    /// step was "not taken", and run 53007262125 passed.
    var missed: [String] = []
    func miss(_ what: String) {
      print("not taken: \(what)")
      if shipped { missed.append(what) }
    }
    /// A point of the window, by parts of it. Not by the app's own normalized offsets, which are of XCTest's box for it.
    func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
      let box = window
      return app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: box.minX + box.width * x, dy: box.minY + box.height * y))
    }
    /// Across the app's middle, by parts of its width.
    func across(_ from: CGFloat, _ to: CGFloat, hold: TimeInterval = 0.05) {
      step("drag")
      point(from, 0.5).press(forDuration: hold, thenDragTo: point(to, 0.5))
    }
    /// Pulls the chat down by its title, which is what the app takes a finger by, or by the trial's chat's own top.
    func chatDown() {
      let chat = found("split-chat").exists ? found("split-chat").frame : window, title = found("chat-title")
      let from = title.exists ? CGPoint(x: title.frame.midX, y: title.frame.midY) : CGPoint(x: chat.midX, y: chat.minY + 12)
      let top = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: from.x, dy: from.y))
      step("drag")
      top.press(forDuration: 0.05, thenDragTo: top.withOffset(CGVector(dx: 0, dy: chat.maxY - from.y - 30)))
    }
    func swipeBack() { across(0.005, 0.6) }
    func tap(_ id: String) -> Bool {
      step("tap \(id)")
      let at = app.descendants(matching: .any).matching(identifier: id).allElementsBoundByIndex.first { $0.isHittable }
      at?.tap()
      return at != nil
    }
    func onShow(_ id: String) -> Bool { app.descendants(matching: .any).matching(identifier: id).allElementsBoundByIndex.contains { $0.isHittable } }
    func typed(_ what: String) {
      step("read what is typed")
      let box = found("pane-box")
      print("typed: \(what), the box has '\(box.exists ? box.value as? String ?? "" : "no box")'")
    }

    /// The first of a long ticket's numbered notes (src/fixture-ticket.ts) that shows in its Activity, or nil with none.
    func note() -> Int? {
      step("read the ticket")
      let list = found("ticket-activity")
      guard shipped, list.exists, let tree = try? list.snapshot() else { return nil }
      func all(_ node: XCUIElementSnapshot) -> [XCUIElementSnapshot] { [node] + node.children.flatMap(all) }
      return all(tree).filter { $0.label.hasPrefix("Note ") && $0.frame.maxY > tree.frame.minY + 20 && $0.frame.minY < tree.frame.maxY }
        .min { $0.frame.minY < $1.frame.minY }.flatMap { Int($0.label.dropFirst(5).prefix { $0.isNumber }) }
    }
    /// The same once it has been the same twice, a second apart: a scroll goes on by itself, and run 53053690202 read the place
    /// before it had moved. `from` is what a scroll that has begun no longer says.
    func rested(from old: Int? = nil) -> Int? {
      var was = note()
      for _ in 0..<8 {
        Thread.sleep(forTimeInterval: 1)
        let now = note()
        if now == was, now == nil || now != old { return now }
        was = now
      }
      return was
    }
    /// Pulls the ticket down to older notes, and says which is then at its top.
    func half() -> Int? {
      let newest = note()
      step("drag")
      if newest != nil {
        let box = found("ticket-activity").frame
        let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: box.midX - app.frame.minX, dy: box.minY + box.height * 0.2 - app.frame.minY))
        for _ in 0..<2 { from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: box.height * 0.6)), withVelocity: .default, thenHoldForDuration: 0.3) }
      }
      let was = rested(from: newest)
      if was == nil || was == newest { miss("the ticket read half-way, its notes did not move from \(newest.map(String.init) ?? "none")") }
      return was == newest ? nil : was
    }
    // Failed at the end: the pictures after it are wanted all the same.
    var lost: [String] = []
    func reads(_ was: Int?, _ when: String) {
      guard let was else { return }
      let now = rested()
      print("typed: the ticket, \(when), is read from note \(now.map(String.init) ?? "none"), and was from \(was)")
      if !(now.map { abs($0 - was) <= 1 } ?? false) { lost.append("\(when), from note \(was) to \(now.map(String.init) ?? "none")") }
    }

    try see("the list")
    try pose(first, "the list, \(first)")

    // A ticket, with no chat over it: folded or turned, and the system's own way back to the list. A chat beside the rest
    // stays open as the window narrows, over the ticket, so it is put away first.
    if tap("split-chat-away") { try see("the chat put away") }
    if !tap(row) {
      swipeBack() // the list may be out of sight
      Thread.sleep(forTimeInterval: 1)
      if !tap(row) { miss("a tap on \(row), which is not on show") }
    }
    try see("a ticket opened")
    var place = half()
    try pose(second, "the ticket, folded or turned")
    reads(place, "folded or turned")
    swipeBack()
    try see("a swipe back")
    // The app's own has the system's swipe. The same one went back in ov-2274's trial, folded, with the system's bar
    // (run 52968823091): one that does nothing is the app's fault. Which swipes it takes is said, and the system's Back goes on.
    if shipped, !onShow(row), onShow("ticket-activity") {
      miss("a swipe from the left edge, \(duo ? "folded" : second), which left the ticket open")
      across(0.3, 0.9)
      try see("a swipe back from the middle")
      let back = onShow(row)
      print("typed: \(duo ? "folded" : second), a swipe from the page's middle \(back ? "goes back" : "does nothing either")")
      if !back, tap("BackButton") { try see("the system's Back") }
    }
    // Where the swipe did nothing, our own Back, which only the walk with one bar has.
    if tap("split-back") { try see("our own Back") }
    if !tap(row), shipped { miss("a tap on \(row) after the way back, which is not on show") }
    try see("the ticket again")
    place = half()
    try pose(first, "the ticket, opened or turned back")
    reads(place, "opened or turned back")

    // The chat, with words typed in it. A phone's ticket is over the list, which has the way to the chat.
    if !tap("pane-box") {
      if !tap("strip-chat") {
        swipeBack()
        Thread.sleep(forTimeInterval: 1)
        if !tap("strip-chat"), tap("split-back") {
          Thread.sleep(forTimeInterval: 1)
          _ = tap("strip-chat")
        }
      }
      Thread.sleep(forTimeInterval: 2)
      if !tap("pane-box") { miss("a tap on the chat's box, which is not on show") }
    }
    if found("pane-box").exists {
      step("type")
      found("pane-box").typeText("half")
      // The keyboard, when there is one on the screen, goes with a tap on the thread's margin.
      if app.keyboards.firstMatch.exists, found("pane-thread").exists {
        let thread = found("pane-thread").frame
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: thread.minX + 4, dy: thread.midY)).tap()
      }
      try see("the chat, typed in")
      typed("typed in")
      try pose(second, "the chat, folded or turned")
      typed("folded or turned")
      try pose(first, "the chat, opened or turned back")
      typed("opened or turned back")
      // Down from the chat's head, which puts a modal away. Beside the rest it is no modal, and nothing should move.
      chatDown()
      try see("a swipe down on the chat")
    }

    swipeBack()
    try see("a swipe from the leading edge")
    across(0.6, 0.05)
    try see("a swipe the other way")
    // The app's strip goes with the list, so a hidden list must leave it on what is opened (ov-2285).
    if shipped {
      if found("Show the list").exists {
        XCTAssertTrue(tap("strip-chat"), "with the list hidden there is no way to the chat")
        try see("the chat, with the list hidden")
        chatDown()
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(tap("Show the list"), "nothing brings the hidden list back")
        try see("the list shown again")
      } else { print("not taken: the strip with the list hidden, no swipe hid it") }
    }
    // The edge after the list, held first: a drag of the system's own. Where it takes a finger isn't said, so it is tried on
    // the edge and to each side of it, until the list is wider.
    let list = found(shipped ? "column-list" : "split-list")
    let box = window, edge = list.exists && box.width > 0 ? (list.frame.maxX - box.minX) / box.width : 1
    print("typed: the window is \(Int(box.width)) by \(Int(box.height)), and to XCTest the app is \(Int(app.frame.width)) by \(Int(app.frame.height))")
    if (0.05..<0.95).contains(edge) {
      let was = list.frame.width, held: [CGFloat] = [0, 6, -6, 12, -12]
      let took = held.first { off in
        let from = edge + off / box.width
        across(from, min(from + 0.1, 0.99), hold: 0.6)
        Thread.sleep(forTimeInterval: 1)
        return abs(list.frame.width - was) > 5
      }
      print("typed: the list's edge, \(took.map { "held \(Int($0)) points past it, went" } ?? "held on it and at 6 and 12 points to each side, did not go") from \(Int(was)) to \(Int(list.frame.width))")
      try see("the list's edge dragged")
    } else { miss("the list's edge dragged, there is none on show") }
    // Workspaces and the chat, the system's two columns too (ov-2370): hidden by the system's own button and brought back, and folded.
    if duo, bars == "app" {
      let space = "workspace-kitchen", own = ["ToggleSidebar", "Hide Sidebar", "Toggle Sidebar", "Show Sidebar", "Sidebar"]
      func shows(_ workspaces: Bool, _ chat: Bool, _ when: String) throws {
        try see(when)
        typed(when)
        if onShow(space) != workspaces { missed.append("\(when), Workspaces is \(workspaces ? "not " : "")on show") }
        if onShow("pane-box") != chat { missed.append("\(when), the chat is \(chat ? "not " : "")on show") }
        if chat, found("pane-box").exists, found("pane-box").value as? String != "half" { lost.append("\(when), what is typed is gone") }
      }
      if !onShow("pane-box"), !tap("strip-chat") { miss("a tap on the strip, which is not on show") }
      Thread.sleep(forTimeInterval: 2)
      // Workspaces comes from the edge only where it was hidden beside the chat. Over the lists the chat stays.
      swipeBack()
      try shows(false, true, "the chat over the lists, after a swipe from the edge")
      if !tap("to-workspaces") { miss("the chat's arrow, which is not on show") }
      try shows(true, true, "Workspaces beside the chat")
      if let button = own.first(where: { onShow($0) }) {
        print("typed: the system's button is '\(button)'")
        _ = tap(button)
        try shows(false, true, "Workspaces hidden by the system's button")
        swipeBack()
        try see("a swipe from the edge, with Workspaces hidden")
        let swiped = onShow(space)
        print("typed: with Workspaces hidden, a swipe from the edge \(swiped ? "brings it back" : "does nothing")")
        if !swiped, !tap("to-workspaces") { miss("the chat's arrow, with Workspaces hidden") }
        try shows(true, true, "Workspaces brought back")
      } else { miss("the system's button, none of \(own.joined(separator: ", ")) is on show") }
      // Folded is the chat, and a swipe from the edge goes back to Workspaces.
      if poses(second) {
        try shows(false, true, "the chat of two, folded")
        swipeBack()
        try shows(true, false, "a swipe back to Workspaces, folded")
        if !tap("workspace-w") { miss("a tap on a workspace, folded") }
        try shows(false, true, "the chat again, folded")
      } else { miss("the chat beside Workspaces, the Simulator is not \(second)") }
      if poses(first) { try shows(true, true, "Workspaces beside the chat, opened") } else { miss("the chat, the Simulator is not \(first)") }
    }
    XCTAssertTrue(lost.isEmpty && missed.isEmpty, [("what was kept is lost", lost), ("not taken", missed)].filter { !$0.1.isEmpty }.map { "\($0): \($1.joined(separator: "; "))" }.joined(separator: ". "))
  }

  // MARK: -

  /// What the app says of a move, of src/test-setup/slides.ts's `Slid`.
  private struct Slid: Decodable, CustomStringConvertible {
    let n, drawn: Int
    let up: Bool
    let frames, missed, longestMs, hz: Double
    let busy: [String]?
    /// Of the frames the display asked for, those the app wasn't ready for. Said, and judges nothing.
    var share: Double { missed / max(1, frames + missed) }
    var description: String { "\(Int(frames)) frames at \(Int(hz)), \(Int(missed)) missed (\(Int((share * 100).rounded()))%), longest \((longestMs * 10).rounded() / 10) ms, \(drawn) rows drawn" }
  }
  private struct Count: Decodable { let n: Int }

  /// What the app says of a move with the keyboard, of modules/fc-device/rise-check.ts's `Rose`, in points.
  private struct Rose: Decodable, CustomStringConvertible {
    let up: Bool
    let off, far, back, apart, rest, by: Double
    let frames: Int
    /// The animations the keyboard was in, which the box goes by (KeyboardLine.swift, ov-2322).
    let keyboard: String?
    /// Each frame that parts: when, where the two were, and every animation on the box and on what it is in (RiseLook.swift, ov-2333).
    let parted: [String]?
    var description: String {
      func said(_ points: Double) -> Double { (points * 10).rounded() / 10 }
      return "\(said(off)) pt off at most, \(said(far)) from the keyboard, \(said(back)) back, the conversation \(said(apart)) apart; \(said(by)) pt in \(frames) frames, \(said(rest)) over the keyboard\(keyboard.map { ", in \($0)" } ?? "")"
    }
  }

  /// Does what moves the keyboard, and waits until the app says how the box went with it.
  private func rise(_ what: String, _ move: () -> Void) throws -> Rose {
    let line = found("rise-said")
    func said() -> Data { Data(line.label.utf8) }
    let before = try JSONDecoder().decode(Count.self, from: said()).n
    step("type: \(what)")
    move()
    let end = Date().addingTimeInterval(10)
    while try JSONDecoder().decode(Count.self, from: said()).n == before, Date() < end { Thread.sleep(forTimeInterval: 0.1) }
    XCTAssertTrue(try JSONDecoder().decode(Count.self, from: said()).n > before, "\(what): neither the keyboard nor the box moved")
    return try JSONDecoder().decode(Rose.self, from: said())
  }

  /// Moves the chat and waits until the app says how that went.
  private func slide(_ by: String, up: Bool) throws -> Slid {
    let line = found("slide-said")
    func said() -> Data { Data(line.label.utf8) }
    let before = try JSONDecoder().decode(Count.self, from: said()).n
    step("slide the chat")
    if by == "tap" {
      found(up ? "strip-chat" : "to-work").tap()
    } else {
      let from = found(up ? "strip-chat" : "chat-title").coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5))
      from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: app.frame.height * (up ? -0.5 : 0.5))), withVelocity: .default, thenHoldForDuration: 0)
    }
    let end = Date().addingTimeInterval(10)
    while try JSONDecoder().decode(Count.self, from: said()).n == before, Date() < end { Thread.sleep(forTimeInterval: 0.1) }
    Thread.sleep(forTimeInterval: 0.5) // the conversation catches up, and the next is of one at rest
    let now = try JSONDecoder().decode(Count.self, from: said()).n
    XCTAssertTrue(now > before, "the chat didn't \(up ? "come" : "go") by a \(by)")
    return try JSONDecoder().decode(Slid.self, from: said())
  }

  /// Names what is about to be done, in the file that scripts/ios-shoot.mjs follows and times. A call that hangs here
  /// can't be timed here. The first word is the limit's, in LIMITS there. A file, since xcodebuild may hold back what is printed.
  private func step(_ what: String) { add(what, to: env["FC_STEPS"]) }

  private func add(_ line: String, to path: String?) {
    guard let path, let file = FileHandle(forWritingAtPath: path) else { return }
    file.seekToEndOfFile()
    file.write(Data("\(line)\n".utf8))
    file.closeFile()
  }

  /// Asks the script for what no test can do, or can't be relied on for, `quit` (ov-2330), `fold closed` or `open`, `hold <orientation>`, `look light` or `dark`, and `said <step>`,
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

  /// A tab of the system's bar, by its place from 1, which is reached from the chat by the work; or 0 for the chat, by the strip.
  private func choose(_ tab: Int) {
    if tab == 0 {
      found("strip-chat").tap()
    } else {
      if found("pane-box").exists {
        found("to-work").tap()
        Thread.sleep(forTimeInterval: 1)
      }
      app.tabBars.buttons.element(boundBy: tab - 1).tap()
    }
    Thread.sleep(forTimeInterval: 1)
    XCTAssertEqual(found("pane-box").exists, tab == 0, "tab \(tab), and the chat is \(tab == 0 ? "not there" : "still over it")")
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
  private func launch(_ screen: String, quiet: String? = nil, more: [String] = [], until: String? = nil) {
    continueAfterFailure = false
    // Inside the script's limit for a launch, when it holds one.
    let seconds: TimeInterval = env["FC_STEPS"] == nil ? 90 : 40
    app.launchArguments = ["-fcRun", screen] + (quiet.map { ["-fcQuiet", $0] } ?? []) + more
    // Launched again when nothing came, as scripts/ios-smoke.sh does.
    for _ in 1...3 {
      quit()
      step("launch \(screen)")
      app.launch()
      if found(until ?? ["orchestrator": "pane-box", "tabs": "pane-box", "slide": "slide-said", "slide-writing": "slide-said", "rows-list": "rows-said", "rows-native": "rows-said"][screen] ?? "column-list").waitForExistence(timeout: seconds) {
        // `thread` says what is there in its place if it never comes.
        if ["orchestrator", "tabs", "slide", "slide-writing"].contains(screen) {
          step("read the thread, once it is there")
          _ = found("pane-thread").waitForExistence(timeout: 20)
        }
        Thread.sleep(forTimeInterval: 2) // the lists draw after the frame
        return
      }
    }
    XCTFail("\(screen) never drew")
  }

  /// Ends the app before it is launched again, from outside (ov-2330). XCTest's `launch` quits one that runs by its own
  /// means, which gave up on a tired Mac ("Failed to terminate") and failed the test with it. The script is asked, which
  /// runs `simctl terminate`: ios-shoot.mjs by `ask`, or ios-shell-shots.sh's `parts` by a line in $FC_QUIT. Asked twice.
  private func quit() {
    let asks = env["FC_STEPS"] != nil
    guard asks || env["FC_QUIT"] != nil else { return } // run by hand
    for _ in 1...2 {
      if app.state == .notRunning { return }
      if asks { _ = ask("quit") } else { add("quit", to: env["FC_QUIT"]) }
      // A step of its own: the script can take most of the ask's limit to give up on simctl, and this is more.
      step("ending the app")
      if app.wait(for: .notRunning, timeout: 10) { return }
    }
    XCTFail("the Simulator was at fault: it did not end dev.farcooler.spike.test, asked twice")
  }

  private var duo: Bool { env["FC_SIZE"] == "duo" }

  /// Goes by the box that the app draws, `shell`, and not by XCTest's for the app: on an open iPhone Duo that stayed 669 wide
  /// while the window was 951 (run 53007262125), so no pose was the one asked for and every drag went by the wrong width.
  /// The split view's walk alone, as the other tests' screens don't all have one.
  private var drawnBox = false
  private var window: CGRect {
    guard drawnBox else { return app.frame }
    // The chat over the work is as large, should it hide the rest from XCTest.
    for id in ["shell", "chat"] {
      let part = found(id), drawn = part.exists ? part.frame : .zero
      if !drawn.isEmpty { return drawn }
    }
    return app.frame
  }

  /// The app's box, and the last one seen, which says which of iPhone Duo's two displays it is on.
  private var shape = CGRect.zero
  private var isWide: Bool {
    shape = window
    return shape.width > shape.height
  }
  /// The cover is 466 by 678 pt, and the inner display 669 by 951.
  private var isFolded: Bool {
    shape = window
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
      // Its inner display has turned later than 4 s after it was asked (ov-2234).
      if comes(in: 8, { isWide == wide }) {
        held[shape] = way
        return true
      }
    }
    return false
  }

  /// The thread's box and the text in it, from one look at it. It is asked for by its own name: that iOS tells of a React
  /// Native list as a scroll view inside the pane was a guess that no Mac had tried (ov-2121).
  /// `line` is the height that the list keeps its place by, over every turn: just under the chat's head, which it runs behind
  /// (ov-2255). The head is less tall on its side, so what is a fixed way down the list's own box is another line then:
  /// 12 pt down it, a list that had kept its place read as one row on (ov-2300).
  /// `lifted`, the keyboard has it up: only its foot is to be in the chat then (ov-2314).
  private func thread(lifted: Bool = false) throws -> (box: CGRect, pieces: [Piece], line: CGFloat) {
    func all(_ node: XCUIElementSnapshot) -> [XCUIElementSnapshot] { [node] + node.children.flatMap(all) }
    let chat = try found("chat").snapshot(), named = found("pane-thread")
    let list = try XCTUnwrap(named.exists ? try named.snapshot() : nil, "no thread in the chat: \(inside(all(chat)))")
    let seen = lifted ? list.frame.intersection(chat.frame) : list.frame
    XCTAssertTrue(chat.frame.insetBy(dx: -1, dy: -1).contains(seen) && seen.height > 0, "the thread is at \(list.frame), not in the chat: \(inside(all(chat)))")
    let head = try XCTUnwrap(all(chat).first { $0.identifier == "chat-head" }, "no head in the chat: \(inside(all(chat)))")
    return (list.frame, all(list).map { Piece(text: $0.label, frame: $0.frame) }, head.frame.maxY + 8) // CLEAR, behind.tsx
  }

  /// The thread once it is still: the same in looks at it over longer than its list waits for rows (SETTLE_MS, kept-list.tsx),
  /// so a slow Mac's isn't read as its rows wrap. One that never is still is judged as it was last seen.
  private func settled(lifted: Bool = false) throws -> (box: CGRect, pieces: [Piece], line: CGFloat) {
    step("read the thread")
    var now = try thread(lifted: lifted)
    for _ in 1...10 {
      Thread.sleep(forTimeInterval: 0.8)
      step("read the thread")
      let was = now
      now = try thread(lifted: lifted)
      if now.box == was.box, now.line == was.line, now.pieces == was.pieces { break }
    }
    return now
  }

  /// What a failure says was in the chat, and how many chats there were.
  private func inside(_ nodes: [XCUIElementSnapshot]) -> String {
    let chats = app.descendants(matching: .any).matching(identifier: "chat").count
    let lines = nodes.prefix(40).map { "type \($0.elementType.rawValue) '\($0.identifier)' \"\($0.label.prefix(40))\" \($0.frame)" }
    return "\(chats) with that name, the first has \(nodes.count - 1) elements in it: \(lines.joined(separator: "; "))"
  }

  /// The row at the top of what is read. Nil among the questions.
  private func read() throws -> Reading? {
    step("read the thread")
    let (_, pieces, line) = try thread()
    return reading(at: line, in: pieces)
  }

  /// The same once the thread is still, where there has to be a row. A failure says what the thread had instead, then and two seconds later, so a
  /// list back at its questions, an empty one, and one that was only read too early tell themselves apart (ov-2168).
  private func readAgain(_ when: String, _ was: Reading) throws -> Reading {
    let (box, pieces, line) = try settled()
    if let now = reading(at: line, in: pieces) { return now }
    Thread.sleep(forTimeInterval: 2)
    step("read the thread")
    let (laterBox, later, laterLine) = try thread()
    let row = reading(at: laterLine, in: later).map(String.init(describing:)) ?? "still none"
    let made = found("tabs-made")
    XCTFail("\(when): the conversation is gone, was \(was). \(shown(box, pieces)). Two seconds later: \(row), \(shown(laterBox, later))\(made.exists ? ". The chat: \(made.label)" : "")")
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
    guard let box = try? thread().box else { return XCTFail("no thread to pull") }
    let screen = app.coordinate(withNormalizedOffset: .zero)
    let from = screen.withOffset(CGVector(dx: box.midX - app.frame.minX, dy: box.minY + box.height * 0.2 - app.frame.minY))
    from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: points)), withVelocity: .default, thenHoldForDuration: 0.3)
    Thread.sleep(forTimeInterval: 0.5)
  }

  /// The screen as it is seen: drawn again, since the picture of a turned device only says which way is up.
  private func picture() throws -> Data {
    // iPhone Duo's main screen is always its cover, and the one that isn't in use is black: the app's own is wanted.
    if drawnBox || shape.isEmpty { shape = window }
    let long = max(shape.width, shape.height)
    func off(_ image: UIImage) -> CGFloat { abs(max(image.size.width, image.size.height) - long) }
    let other = duo ? XCUIScreen.screens.map { $0.screenshot().image }.min { off($0) < off($1) } : nil
    let image = other ?? XCUIScreen.main.screenshot().image
    let format = UIGraphicsImageRendererFormat()
    format.scale = image.scale
    return UIGraphicsImageRenderer(size: image.size, format: format).pngData { _ in image.draw(in: CGRect(origin: .zero, size: image.size)) }
  }
}
