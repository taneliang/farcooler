// A model of the trial's split view (ov-2274), for FrameTests.swift's testSplitView: folded it is one column at a time, and
// its chat is a modal, under which a test finds nothing. That the modal hides the rest from XCTest is assumed and not
// measured. What it does is a guess at UIKit, so the walk's table from it is no result.

import Foundation

@MainActor var split: SplitPane?

@MainActor final class SplitPane {
  let bars: String
  var open = false
  /// The person has hidden the list, which a swipe across it does in the app. FC_PANE=stripless: the strip went with it.
  private var hidden = false, wide = 320.0
  /// The note at the top of a long ticket, of 60. FC_PANE=rewound: folding or opening makes the ticket again at its newest.
  private var note = 57, was: Bool?
  /// What is still to be read of a scroll under way (FC_PANE=trailing).
  private var trail: [Int] = []
  /// The chat over the work, which is the model's, and in its column; and whether it had one when last looked at.
  private var over = false, kept = true, beside = false

  /// Workspaces and the chat over the lists, which the chat's arrow leads to (ov-2370): hidden by the system's button, and folded which of the two shows.
  private var front = false, hides = false, up = false
  private var spaces: Bool { front && (collapsed ? up : !hides) }

  init(_ bars: String) { self.bars = bars }

  private var collapsed: Bool { pane.size == "phone" || pane.folded }
  /// The app itself, and not the trial's window.
  private var shipped: Bool { ["app", "system"].contains(bars) }
  /// Room for a chat beside the rest, which only the trial has.
  private var four: Bool { !shipped && pane.screen.width >= 1300 }
  private var chat: Bool { four ? kept : over }
  private var modal: Bool { over && !four }
  private var list: Bool { !modal && !(collapsed && open) }

  /// An open chat stays open as the window narrows or widens, as src/test-setup/Split.tsx has it.
  private func sync() {
    pane.sync()
    if let was, was != collapsed, pane.fault == .rewound { note = 57 }
    if let was, was != collapsed, front, pane.fault == .unkept { pane.typed = "" }
    if let was, was != collapsed { up = false }
    was = collapsed
    if !four, beside, kept { over = true }
    if four, over { kept = true; over = false }
    beside = four
  }

  func shows(_ id: String) -> Bool {
    sync()
    if pane.fault == .empty, id != "shell" { return false }
    if front {
      return switch id {
      case "workspace-kitchen", "workspace-w": spaces
      case "pane-box", "pane-thread": !collapsed || !up
      case "to-workspaces": !spaces
      case "ToggleSidebar": spaces && !collapsed && pane.fault != .unbuttoned
      case "chat": true
      default: false
      }
    }
    return switch id {
    case "to-workspaces": shipped && modal
    case "shell", "split-said": !modal
    case "ticket:t-1960", "split-list", "column-list": list && !hidden
    case "strip-chat": list && !chat && !(hidden && pane.fault == .stripless)
    case "Show the list": hidden && !modal
    case "ticket-activity": open && !modal
    case "split-back": bars == "one" && collapsed && open && !modal
    case "BackButton": shipped && collapsed && open && !modal
    case "pane-box", "pane-thread", "split-chat", "split-chat-away": chat
    case "chat": shipped && chat
    default: false
    }
  }

  func tap(_ id: String) {
    switch id {
    case "to-workspaces": front = true; hides = false; up = collapsed
    case "ToggleSidebar": hides = true
    case "workspace-w": up = false
    case "ticket:t-1960": open = pane.fault != .unopened; note = 57
    case "strip-chat": if four { kept = true } else { over = true }
    case "split-chat-away": if four { kept = false } else { over = false }
    case "split-back", "BackButton": open = false
    case "Show the list": hidden = false
    default: break
    }
  }

  func frame(_ id: String) -> CGRect? { id == "ticket-activity" ? activity : ["split-list", "column-list"].contains(id) ? CGRect(x: 0, y: 0, width: collapsed ? pane.screen.width : wide, height: pane.screen.height) : nil }

  private var activity: CGRect { CGRect(x: collapsed ? 0 : wide, y: 200, width: 300, height: 300) }
  func ticket() -> XCUIElementSnapshot {
    let box = activity, note = trail.isEmpty ? self.note : trail.removeFirst()
    return Node(elementType: .scrollView, frame: box, children: (note - 1..<note + 4).map { Node(elementType: .staticText, label: "Note \($0): words", frame: CGRect(x: box.minX, y: 200 + 80 * CGFloat($0 - note), width: 300, height: 80)) })
  }

  /// The system's swipe back is off where its bar is hidden, as an assumption: the walk then needs our own Back. The app's own
  /// pages, folded, are a phone's, with the system's bar.
  func drag(from: CGPoint, to: CGPoint) {
    if front { if from.x < 10, to.x > 100 { if collapsed { up = true } else { hides = false } }; return }
    if !modal, open, from.x == to.x, to.y > from.y {
      if pane.fault == .trailing { trail = [trail.first ?? note, trail.first ?? note, note - 2] }
      note -= 4
      return
    }
    if modal, pane.fault == .dropped, from.x < 10, from.y == to.y { front = true; hides = false; return }
    // The edge is taken a little past it, as an assumption.
    if !modal, !collapsed, !hidden, from.y == to.y, abs(from.x - wide - 6) < 1 { wide += to.x - from.x; return }
    if shipped, !modal, !collapsed, from.x > 300, to.x < 100 { hidden = true; return }
    if modal { if to.y > from.y + 200 { over = false } } else if collapsed, to.x > from.x + 100, shipped ? pane.fault != .unswiped && !(pane.fault == .unedged && from.x < 10) : from.x < 10 && bars == "both" { open = false }
  }

  /// To the local log, as src/test-setup/note.ts sends it.
  func say() {
    sync()
    guard pane.fault != .mute, let port = ProcessInfo.processInfo.environment["FC_LOCAL_PORT"] else { return }
    let size = pane.screen.size
    let said = #"{"what":"split","said":{"bars":"\#(bars)","width":\#(Int(size.width)),"height":\#(Int(size.height)),"folded":\#(collapsed),"chat":\#(chat),"open":\#(open),"item":\#(open ? #"{"kind":"ticket","id":"t-1960"}"# : "null"),"place":"board","columns":{},"native":{"window":true,"collapsed":\#(collapsed),"display":2,"behavior":1,"bars":[]}}}"#
    let curl = Process()
    curl.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
    curl.arguments = ["-s", "-o", "/dev/null", "-H", "content-type: application/json", "--data-binary", said, "http://127.0.0.1:\(port)/note"]
    try? curl.run()
    curl.waitUntilExit()
  }
}
