// A model of the app's chat with the orchestrator (ov-2060, ov-2243), for FrameTests.swift to read,
// scroll and turn: the stand-in runner's own thread and questions, wrapped to the
// pane's width. Row heights and the space round the list are estimates. FC_PANE
// says what the pane does wrong when it is turned, or left for another tab and
// come back to, and what is wrong with the 600 rows (ov-2088).
// They take a swipe only in their own column (ov-2222).

import Foundation

public enum Fault: String {
  /// Nothing: the line at the top of the view stays there.
  case none
  /// It goes to its newest line.
  case newest
  /// It is put back at its place only a while after the turn.
  case settling
  /// It is 160 pt off its place.
  case adrift
  /// Its scroll offset stays as the rows wrap to another width, as a list does that nothing helps.
  case offset
  /// Its conversation isn't drawn.
  case gone
  /// It has no list, only its message box.
  case bare
  /// Its list is outside it.
  case outside
  /// What was typed is lost.
  case untyped
  /// It is made again, though its place and what was typed are put back.
  case remade
  /// Another tab and back leaves it at its newest line.
  case switched
  /// Another tab and back leaves it a pixel off, which is rounding, or two, or one of its lines alone a pixel off.
  case pixel, two, uneven
  /// Another tab and back leaves its box empty.
  case forgotten
  /// It stays over another tab's page.
  case over
  /// Its message box stays one line tall (ov-2313), or does only for what is pasted, or has no limit, or stays tall once sent.
  case short, unpasted, endless, left
  /// A long press on its padding brings no menu, or a picture no Paste, or no key pastes one, or one that can't be taken is
  /// left unsaid, or its name is put into the words (ov-2385).
  case roomless, wordsonly, keyless, unsaid, named
  /// Its message box keeps its old height for a second after its words are deleted, which is too long (ov-2321, ov-2322).
  case tardy
  /// The same, and the app had its last key only as it was one line: XCTest had typed faster than the app was told (ov-2333).
  case trickles
  /// It begins to shrink only 1.8 s after the app's last key, or never does (ov-2333).
  case dawdles, stays
  /// A list makes a row for every ticket.
  case many
  /// One ticket's change draws every row.
  case redraws
  /// The chat misses frames as it opens or closes, or a row of its conversation is drawn then (ov-2271); or that is so of one
  /// of its moves alone, as on a busy Mac; or it takes no finger.
  case slow, drawn, busy, stiff
  /// The message box starts after the keyboard, goes back on its way, jumps once it is there, or leaves the conversation; or no
  /// keyboard comes; or it goes with the keyboard all the way, and its place is 50 pt behind that, or 200 pt over it (ov-2314).
  case lags, wavers, leaps, parts, hardware, sunk, high
  /// On its side with the keyboard up, a ticket's message box is cut off whole, and XCTest finds none (ov-2338).
  case cramped
  /// The message box takes a shorter way in the keyboard's own time, and is off it until both are there (ov-2322).
  case early
  /// The message box is 0.6 pt off its place for a frame, which at rest 8 pt over the keyboard is 8.6 from it; or 3 pt.
  case jitter, drifts
  /// With the keyboard up the conversation has gone up (ov-2314) without its words; or it stays a little up once that is gone.
  case emptied, stranded
  /// The rows take no swipe.
  case still
  /// It turns on its side as its first upright picture is taken, as a turn the Simulator takes late does (ov-2234).
  case late
  /// Its list's column is given the system's width at the far side of the window too (ov-2284).
  case setin
  /// The Board's title starts inside the edge that its search field and rows start at (ov-2343).
  case ragged
  /// The trial's split view (Split.swift): a tap on a ticket opens nothing, or the columns say nothing.
  case unopened, mute
  /// XCTest can't quit the app, as on a tired Mac, and `simctl terminate` can (ov-2330); or does only when asked twice; or can't.
  /// Or `simctl terminate` hangs, the first of each two times or every time.
  case lingers, stubborn, unkillable, hangs, wedged
  /// The app's own: the strip goes out of sight with a list that is hidden (ov-2285).
  case stripless
  /// The same: a ticket read half-way is at its newest note once it is folded.
  case rewound
  /// The same: folded, a swipe from the edge leaves the ticket open; or the page takes none at all (run 53053690202).
  case unedged, unswiped
  /// The same: a ticket that is scrolled says its old place for two reads more, and then one on the way.
  case trailing
  /// The same: its split view has no columns, as in run 53007262125.
  case empty
  /// To XCTest the app is upright, whichever way its window is.
  case stale
  /// Workspaces beside the chat (ov-2370): without the system's own button; or folding takes what is typed.
  case unbuttoned, unkept
  /// A swipe from the edge takes the chat from over the lists (ov-2370).
  case dropped
}

@MainActor public final class Pane {
  typealias Piece = (text: String, top: CGFloat, height: CGFloat)
  struct Said: Decodable { let thread: [[String]]; let lines: [[String]]; let answers: [String]; let question: String }

  let fault: Fault
  /// iPhone Duo ignores being held another way.
  let stuck: Bool
  let size: String
  let said: Said
  /// iPhone Duo's inner display: wider than tall with the phone upright.
  var acrossTheFold: Bool { size == "duo" && !folded }
  var folded = false
  var wide = false
  var typed = ""
  var pasted = false
  /// How tall the text view is: iOS's own lines of 17 pt, to eight of the design's, or two where the chat is short.
  var boxTall: CGFloat {
    if let stale, Date() < stale.until { return stale.tall }
    let own: CGFloat = 61.0 / 3, lines = CGFloat(max(1, typed.split(separator: "\n", omittingEmptySubsequences: false).count))
    if fault == .short || (fault == .unpasted && pasted) { return own }
    if fault == .left, sent { return 3 * own }
    return fault == .endless ? lines * own : min(lines * own, screen.height < 500 ? 44 : 176)
  }
  var sent = false
  var stale: (tall: CGFloat, until: Date)?
  func type(_ text: String) {
    sent = false
    pasted = pasted && !typed.isEmpty
    typings += 1
    let slow: [Fault: TimeInterval] = [.tardy: 1, .trickles: 1, .dawdles: 1.8, .stays: 60]
    if let late = slow[fault], text.first == "\u{8}" { stale = (boxTall, Date().addingTimeInterval(late)) }
    for letter in text { if letter == "\u{8}" { _ = typed.popLast() } else { typed.append(letter) } }
  }
  var typings = 0
  /// What the app says of the last keys: by its own sums (modules/fc-device/ios/TypedLook.swift), of 49 keys in 0.8 s and frames
  /// made up here. A box with no words left is one line again as long after the last key as the fault has it.
  func typedSays() -> String {
    guard typings > 0 else { return #"{"n":0}"# }
    let slow: [Fault: Double] = [.tardy: 1, .dawdles: 1.8, .stays: 60], late = slow[fault] ?? 0.2, left = typed.utf16.count
    var look = TypedLook(), keys = 0
    for frame in 0...600 {
      // A while at rest and empty, and then the keys.
      let at = Double(frame) / 60, since = at - 1
      while keys < 49, Double(keys) / 60 <= since { look.key(at: 1 + Double(keys) / 60, left: left + 48 - keys); keys += 1 }
      let tall = since < 0 || (left == 0 && since > 0.8 + late) ? 44.0 : 200.0
      if var said = look.frame(at: at, height: tall, words: keys > 0 && (keys < 49 || left > 0)) {
        said["n"] = typings
        return String(decoding: try! JSONSerialization.data(withJSONObject: said), as: UTF8.self)
      }
    }
    return #"{"n":\#(typings - 1)}"#
  }
  /// A long press on the words or on the padding over them, and whether Paste was in what came.
  var menu = false
  func press(at place: CGPoint) {
    let words = box.maxY - boxTall, picture = UIPasteboard.general.picture != nil
    menu = (place.y >= words || (place.y > words - 12 && fault != .roomless)) && !(picture && fault == .wordsonly)
  }
  /// The pictures that wait, and whether the last was none.
  var waiting = 0, refused = false
  func paste() {
    menu = false
    guard let picture = UIPasteboard.general.picture else { typed += UIPasteboard.general.string ?? ""; pasted = true; sent = false; return }
    if fault == .named { typed += "picture.png" }
    refused = picture == Data("no picture".utf8)
    if !refused { waiting += 1 }
  }
  func send() { typed = ""; pasted = false; sent = true; waiting = 0 }
  var turned = false
  /// How often the pane was made.
  var made = 1
  /// How far the list is from its newest line.
  var offset: CGFloat = 0

  init() {
    let env = ProcessInfo.processInfo.environment
    fault = Fault(rawValue: env["FC_PANE"] ?? "none")!
    size = env["FC_DEVICE"]!
    stuck = size == "duo" && env["FC_STUCK"] != nil
    said = try! JSONDecoder().decode(Said.self, from: Data(contentsOf: URL(fileURLWithPath: env["FC_SAID"]!)))
    wide = acrossTheFold
  }

  /// The tab chosen, 0 for the chat over them; how often the rows were scrolled, and which list draws them.
  var tab = 0
  /// Whether it was left for another tab and come back to.
  var back = false
  var swipes = 0
  var asked = 0
  /// What the app was launched on.
  var opened = ""

  /// How many of Needs you's questions wait: none where the launch says so.
  var answered = 0
  var nothing: Bool { opened == "needs" && answered == said.answers.count }
  /// It was turned late once already.
  var late = false

  /// The app, which is left running by a test for the next: while $FC_RUNNING is there, which bin/xcrun's `simctl
  /// terminate` takes away. Without that name it runs from its launch, and quits when it is waited for.
  let runs = ProcessInfo.processInfo.environment["FC_RUNNING"]
  var launched = false
  var running: Bool { runs.map { FileManager.default.fileExists(atPath: $0) } ?? launched }

  /// Folds and turns iPhone Duo as bin/xcrun was last told to: `<hinge> <orientation>`, in $FC_POSES.
  func sync() {
    guard size == "duo", let told = Pane.told("duo")?.split(separator: " "), let hinge = Double(told[0]) else { return }
    let upright = stuck || !told[1].hasPrefix("landscape")
    pose(wide: hinge < 90 ? !upright : upright, folded: hinge < 90)
  }
  static func told(_ name: String) -> String? {
    ProcessInfo.processInfo.environment["FC_POSES"].flatMap { try? String(contentsOfFile: "\($0)/\(name)", encoding: .utf8) }?.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  func launch(_ screen: String, quiet: Bool) { answered = quiet ? said.answers.count : 0; sync(); opened = screen; typed = ""; waiting = 0; refused = false; offset = 0; turned = false; made = 1; tab = 0; back = false; swipes = 0; asked = 0; moves = 0; rises = 0; risen = false }

  /// The app says what each move of the chat was like, and how many there were.
  var slides: Bool { opened.hasPrefix("slide") }
  var moves = 0
  func slideSays() -> String {
    guard moves > 0 else { return #"{"n":0}"# }
    let late = fault == .slow || (fault == .busy && moves == 5)
    return #"{"n":\#(moves),"by":"tap","up":\#(tab == 0),"drawn":\#(fault == .drawn ? 3 : 0),"frames":30,"missed":\#(late ? 2 : 0),"longestMs":\#(late ? 50.1 : 16.7),"hz":60,"busy":["50.1 ms: 25 samples; 20 of CTLineDraw (CoreText) in -[RCTParagraphTextView drawRect:] (FarCoolerTest)"]}"#
  }

  /// The message box and the keyboard (ov-2314): how often they moved, and whether they are up. What is said of a move is made by
  /// the app's own sums (modules/fc-device/ios/RiseLook.swift) of frames made up here.
  var rises = 0
  var risen = false
  /// What is measured, by its testID (`-fcRise`).
  var measured = ""
  func keys(_ up: Bool) {
    guard up != risen, opened == "tabs" || opened == "orchestrator" || opened.hasPrefix("ticket") else { return }
    risen = up
    rises += 1
  }
  func riseSays() -> String {
    guard rises > 0 else { return #"{"n":0}"# }
    let tall: CGFloat = fault == .hardware ? 0 : 335, foot: CGFloat = 818, keyboard: CGFloat = 852
    // The message box has 8 pt under it, and the text in it 12 more.
    let rest: CGFloat = fault == .sunk ? -50 : fault == .high ? 200 : measured.hasSuffix("-field") ? 8 : 20
    // From the screen's foot, up and then down.
    let risen = risen, fault = fault
    let looks = (0...40).map { step -> RiseLook in
      func far(_ at: Int) -> CGFloat { let part = min(1, max(0, CGFloat(at) / 20)); return risen ? part : 1 - part }
      let top = keyboard - tall * far(step)
      var box = min(foot, keyboard - tall * far(fault == .lags ? step - 3 : step) - rest)
      // Its foot is 26 pt over the screen's, so its way is as much shorter.
      if fault == .early { box = foot - (tall - 26) * far(step) }
      if fault == .wavers, step == 10 { box += risen ? 25 : -25 }
      if fault == .leaps, risen, step == 30 { box -= 40 }
      if step == 10 { box -= fault == .jitter ? 0.6 : fault == .drifts ? 3 : 0 }
      return RiseLook(at: Double(step) / 60, top: top, foot: box, newest: box - 60 - (fault == .parts && step > 20 ? 12 : 0), moving: "KeyboardFollow [CAKeyframeAnimation from \(step < 10 ? 0 : 1) s]")
    }
    var said = riseOf(looks)
    if fault == .hardware { said["up"] = risen }
    said["n"] = rises
    return String(decoding: try! JSONSerialization.data(withJSONObject: said), as: UTF8.self)
  }

  func choose(_ next: Int) {
    if slides, tab != next { moves += 1 }
    if tab != 0, next == 0 {
      if fault == .switched { offset = 0 }
      if !back, fault == .pixel || fault == .two { offset += fault == .two ? 2 : 1 }
      back = true
      if fault == .forgotten { typed = "" }
    }
    tab = next
  }

  /// What the list says of itself: one more change counted each time it is asked.
  func listSays() -> String {
    asked += 1
    return #"{"kit":"list","tickets":600,"mounted":60,"mostMounted":\#(fault == .many ? 600 : 88),"deepest":\#(20 + swipes * 20),"changes":\#(asked),"mostDrawn":\#(fault == .redraws ? 88 : 1),"leastDrawn":1,"firstRowMs":40,"changeMs":2,"longestFrameMs":30}"#
  }

  /// iPhone Duo's cover.
  static let cover = CGSize(width: 466, height: 678)
  var screen: CGRect {
    if folded { return CGRect(x: 0, y: 0, width: wide ? 678 : 466, height: wide ? 466 : 678) }
    let (short, long): (CGFloat, CGFloat) = switch size {
    case "phone": (393, 852)
    case "duo": (669, 951) // open (test/layout.test.mjs)
    case "ipad-mini": (744, 1133)
    case "ipad-13": (1032, 1376)
    default: fatalError("no size \(size)")
    }
    return CGRect(x: 0, y: 0, width: wide ? long : short, height: wide ? short : long)
  }
  /// Where the 600 rows are: the whole of a phone's screen, and past the rail and Home's list the second column.
  var rowsColumn: CGRect {
    let left: CGFloat = size == "phone" ? 0 : 392
    return CGRect(x: left, y: 80, width: screen.width - left, height: screen.height - 120)
  }
  /// The line under the rows.
  var rowsSaid: CGRect { CGRect(x: rowsColumn.minX, y: rowsColumn.maxY, width: rowsColumn.width, height: 40) }
  /// The chat's head, which the list runs behind from the window's top (ov-2255): taller with the clock over it. The list
  /// keeps its place by the line 8 pt under it.
  var head: CGRect { CGRect(x: box.minX, y: 0, width: box.width, height: wide && size == "phone" ? 52 : 114) }
  var held: CGFloat { head.maxY + 8 - box.minY }
  /// The list on the screen: as wide as it, or as is comfortable to read (glacier-core's select/layout.ts).
  var box: CGRect {
    if folded { return CGRect(x: 0, y: 0, width: screen.width, height: screen.height - 90) }
    let width = min(672, screen.width)
    return CGRect(x: (screen.width - width) / 2, y: 0, width: width, height: screen.height - 90)
  }
  /// A list's column: the whole of one screen, and on iPhone Duo's inner display the first of two.
  var column: CGRect { acrossTheFold ? CGRect(x: 0, y: 0, width: wide ? 320 : 300, height: screen.height) : screen }
  /// The Board's title, search field and first row (ov-2343), which are there on the Board only.
  static let edged = ["navigation-bar:Board", "search-field", "ticket-row"]
  func edge(_ id: String) -> CGRect? {
    guard let at = Pane.edged.firstIndex(of: id) else { return nil }
    return CGRect(x: id.hasPrefix("navigation-bar") && fault == .ragged ? 20 : 16, y: [40, 80, 180][at], width: 200, height: 44)
  }
  /// The Board's search field and its list's scroll bar.
  func board() -> XCUIElementSnapshot {
    let short: CGFloat = fault == .setin ? 84 : 0
    return Node(elementType: .other, frame: screen, children: [
      Node(elementType: .searchField, frame: CGRect(x: 16, y: 80, width: column.width - 32 - short, height: 44)),
      Node(elementType: .other, label: "Vertical scroll bar, 4 pages", frame: CGRect(x: column.maxX - 9 - short, y: 180, width: 6, height: column.height - 260)),
    ])
  }

  /// The thread, then the open questions under it, a line each.
  var rows: [[String]] {
    if fault == .gone && turned { return [] }
    return said.thread + said.lines
  }

  /// Each row's pieces, by how far each is from the content's top, and the content's height.
  func laidOut() -> (rows: [[Piece]], height: CGFloat) {
    let perLine = max(1, Int((box.width - 32) / 7.5))
    var y = head.maxY + 8 // the room it keeps clear at rest
    let rows = rows.map { row in
      let pieces = row.map { text in
        let height = 22 * CGFloat((text.count + perLine - 1) / perLine)
        defer { y += height + 8 }
        return (text: text, top: y, height: height)
      }
      y += 12
      return pieces
    }
    return (rows, y)
  }
  var top: CGFloat { laidOut().height - box.height - offset }
  func scroll(to wanted: CGFloat) { offset = min(max(0, wanted), max(0, laidOut().height - box.height)) }

  func drag(from: CGPoint, to: CGPoint) {
    if risen { return keys(false) }
    if opened.hasPrefix("rows-") {
      if fault != .still, rowsColumn.contains(from), to.y < from.y { swipes += 1 }
      return
    }
    if slides {
      if fault != .stiff, abs(to.y - from.y) > screen.height / 4 { choose(to.y < from.y ? 0 : 1) }
      return
    }
    guard box.contains(from) else { return }
    let by = to.y - from.y
    scroll(to: offset + (by > 0 ? max(0, by - 10) : min(0, by + 10))) // a pull's first 10 pt only start it
  }

  private func bottom(_ row: [Piece]) -> CGFloat { row.last!.top + row.last!.height }

  func turn(to side: Bool) {
    pose(wide: side, folded: folded)
  }

  func pose(wide side: Bool, folded shut: Bool) {
    guard side != wide || shut != folded else { return }
    // The row at the top of the view, and how far through it that is.
    let line = top + held
    let before = laidOut().rows
    let at = before.firstIndex { bottom($0) > line }
    let through = at.map { (line - before[$0][0].top) / (bottom(before[$0]) - before[$0][0].top) }
    wide = side
    folded = shut
    turned = true
    if fault == .untyped { typed = "" }
    if fault == .remade { made += 1 }
    if fault == .newest { offset = 0 }
    guard offset > 0, fault != .offset, let at, let through else { return scroll(to: offset) }
    let after = laidOut()
    let row = after.rows[at]
    let place = row[0].top + through * (bottom(row) - row[0].top)
    scroll(to: after.height - box.height - (place - held) + (fault == .adrift ? 160 : 0))
    if fault == .settling { settles = offset; looks = 0; offset = 0 }
  }

  /// Where a list that is slow to settle ends up, and how often it was looked at since the turn.
  var settles: CGFloat?
  var looks = 0

  func list() -> XCUIElementSnapshot {
    looks += 1
    if let settles { offset = looks > 2 ? settles : CGFloat(looks) * 40 }
    if looks > 2 { settles = nil }
    let top = top, up: CGFloat = risen ? 294 : fault == .stranded && rises > 0 ? 40 : 0
    let box = box.offsetBy(dx: 0, dy: -up)
    var texts: [XCUIElementSnapshot] = []
    for row in fault == .emptied && risen ? [] : laidOut().rows {
      for piece in row {
        // A list draws the rows near its view and no more.
        let y = piece.top - top + (fault == .uneven && back && piece.top > top && !texts.contains { $0.frame.minY > box.minY } ? 1 : 0)
        guard y + piece.height > -box.height, y < 2 * box.height else { continue }
        let frame = CGRect(x: box.minX + 16, y: box.minY + y, width: box.width - 32, height: piece.height)
        texts.append(Node(elementType: .staticText, label: piece.text, frame: frame))
      }
    }
    // The list's scroll bar, and a control over its foot: they say things, and go nowhere with the words (ov-2330).
    let rest = self.box, bar = head.maxY + 10
    let others = [
      Node(elementType: .other, label: "Vertical scroll bar, 7 pages", frame: CGRect(x: rest.maxX - 30, y: bar, width: 30, height: rest.maxY - 10 - up - bar)),
      Node(elementType: .other, label: "Newest", frame: CGRect(x: rest.midX, y: rest.maxY - 18, width: 60, height: 16)),
    ]
    return Node(elementType: .other, identifier: "pane-thread", frame: box, children: [Node(elementType: .other, frame: box, children: texts)] + others)
  }

  func snapshot() -> XCUIElementSnapshot {
    if opened == "board" { return board() }
    let message = Node(elementType: .textView, identifier: "pane-box", label: "Message the orchestrator", frame: CGRect(x: box.minX, y: box.maxY - 50, width: box.width, height: 50))
    let at = fault == .outside ? box.offsetBy(dx: 0, dy: 62) : box
    return Node(elementType: .other, identifier: "chat", frame: at, children: [Node(elementType: .other, identifier: "chat-head", frame: fault == .outside ? head.offsetBy(dx: 0, dy: 62) : head)] + (fault == .bare ? [message] : [list(), message]))
  }
}

@MainActor let pane = Pane()
