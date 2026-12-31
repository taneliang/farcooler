#if os(iOS)
import UIKit

/// Counts the frames of one move of the chat (ov-2271), for a test build's walk: how many the app was ready for, how many
/// it missed, the longest it went without one, and what the main thread was busy with in its longest three
/// (MainStacks.h, ov-2287). By UIKit's display link on the main thread, where React Native lays out
/// and draws. A move that iOS's render server makes goes on without that thread (ChatSlide.swift), so it can only look
/// worse here than it is. What is shown at more than 60 a second only a phone can say: a Simulator has no more.
@MainActor
final class Frames: NSObject {
  static let shared = Frames()
  private var link: CADisplayLink?
  private var last = 0.0, period = 0.0, longest = 0.0
  private var frames = 0, missed = 0
  /// The three longest waits for a frame, longest first, and when each was.
  private var worst: [(from: CFTimeInterval, to: CFTimeInterval)] = []

  /// `since` is when the move was asked for: what comes before its first frame is part of it.
  func start(since: CFTimeInterval = CACurrentMediaTime()) {
    link?.invalidate()
    (last, period, longest, frames, missed, worst) = (since, 0, 0, 0, 0, [])
    fc_stacks_start()
    link = CADisplayLink(target: self, selector: #selector(tick(_:)))
    link?.add(to: .main, forMode: .common)
  }

  func stop() -> [String: Any] {
    guard link != nil else { return [:] }
    link?.invalidate()
    link = nil
    let end = CACurrentMediaTime()
    fc_stacks_stop() // which waits for its thread, and that is no part of the move
    waited(until: end)
    return ["frames": Double(frames), "missed": Double(missed), "longestMs": longest * 1000, "hz": period > 0 ? (1 / period).rounded() : 0, "busy": worst.map(busy)]
  }

  @objc private func tick(_ link: CADisplayLink) {
    period = link.targetTimestamp - link.timestamp
    // The first may be of a frame that began before the move did.
    guard link.timestamp > last else { return }
    waited(until: link.timestamp)
    frames += 1
    last = link.timestamp
  }

  private func waited(until now: CFTimeInterval) {
    let time = now - last
    longest = max(longest, time)
    if period > 0 { missed += max(0, Int((time / period).rounded()) - 1) }
    worst.append((last, now))
    worst.sort { $0.to - $0.from > $1.to - $1.from }
    if worst.count > 3 { worst.removeLast() }
  }

  private func busy(_ wait: (from: CFTimeInterval, to: CFTimeInterval)) -> String {
    var line = [CChar](repeating: 0, count: 2000)
    fc_stacks_say(wait.from, wait.to, &line, line.count)
    let said = String(decoding: line.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
    return "\(((wait.to - wait.from) * 10000).rounded() / 10) ms: \(said)"
  }
}
#endif
