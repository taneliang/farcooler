// A model of the trial's split view (ov-2274), for FrameTests.swift's testSplitView: folded it is one column at a time, and
// its chat is a modal, under which a test finds nothing. That the modal hides the rest from XCTest is assumed and not
// measured. What it does is a guess at UIKit, so the walk's table from it is no result.

import Foundation

@MainActor var split: SplitPane?

@MainActor final class SplitPane {
  let bars: String
  var open = false, chat = false

  init(_ bars: String) { self.bars = bars }

  private var collapsed: Bool { pane.size == "phone" || pane.folded }
  /// Room for a chat beside the rest.
  private var four: Bool { pane.screen.width >= 1300 }
  private var modal: Bool { chat && !four }
  private var list: Bool { !modal && !(collapsed && open) }

  func shows(_ id: String) -> Bool {
    pane.sync()
    return switch id {
    case "shell", "split-said": !modal
    case "ticket:t-1960", "split-list", "column-list": list
    case "strip-chat": list && !four
    case "split-back": bars == "one" && collapsed && open && !modal
    case "pane-box", "pane-thread", "split-chat": modal || four
    default: false
    }
  }

  func tap(_ id: String) {
    switch id {
    case "ticket:t-1960": open = pane.fault != .unopened
    case "strip-chat": chat = true
    case "split-back": open = false
    default: break
    }
  }

  func frame(_ id: String) -> CGRect? { id == "split-list" ? CGRect(x: 0, y: 0, width: collapsed ? pane.screen.width : 320, height: pane.screen.height) : nil }

  /// The system's swipe back is off where its bar is hidden, as an assumption: the walk then needs our own Back.
  func drag(from: CGPoint, to: CGPoint) {
    if modal { if to.y > from.y + 200 { chat = false } } else if collapsed, from.x < 10, to.x > 100, bars == "both" { open = false }
  }

  /// To the local log, as src/test-setup/note.ts sends it.
  func say() {
    guard pane.fault != .mute, let port = ProcessInfo.processInfo.environment["FC_LOCAL_PORT"] else { return }
    let chat = modal || four, size = pane.screen.size
    let said = #"{"what":"split","said":{"bars":"\#(bars)","width":\#(Int(size.width)),"height":\#(Int(size.height)),"folded":\#(collapsed),"chat":\#(chat),"open":\#(open),"item":\#(open ? #"{"kind":"ticket","id":"t-1960"}"# : "null"),"place":"board","columns":{},"native":{"window":true,"collapsed":\#(collapsed),"display":2,"behavior":1,"bars":[]}}}"#
    let curl = Process()
    curl.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
    curl.arguments = ["-s", "-o", "/dev/null", "-H", "content-type: application/json", "--data-binary", said, "http://127.0.0.1:\(port)/note"]
    try? curl.run()
    curl.waitUntilExit()
  }
}
