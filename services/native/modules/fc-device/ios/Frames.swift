#if os(iOS)
import UIKit

/// Counts the frames of one move of the chat (ov-2271), for a test build's walk: how many the app was ready for, how many
/// it missed, and the longest it went without one. By UIKit's display link on the main thread, where React Native lays out
/// and draws. A move that iOS's render server makes goes on without that thread (ChatSlide.swift), so it can only look
/// worse here than it is. What is shown at more than 60 a second only a phone can say: a Simulator has no more.
@MainActor
final class Frames: NSObject {
  static let shared = Frames()
  private var link: CADisplayLink?
  private var last = 0.0, period = 0.0, longest = 0.0
  private var frames = 0, missed = 0

  /// `since` is when the move was asked for: what comes before its first frame is part of it.
  func start(since: CFTimeInterval = CACurrentMediaTime()) {
    link?.invalidate()
    (last, period, longest, frames, missed) = (since, 0, 0, 0, 0)
    link = CADisplayLink(target: self, selector: #selector(tick(_:)))
    link?.add(to: .main, forMode: .common)
  }

  func stop() -> [String: Double] {
    guard link != nil else { return [:] }
    link?.invalidate()
    link = nil
    waited(CACurrentMediaTime() - last)
    return ["frames": Double(frames), "missed": Double(missed), "longestMs": longest * 1000, "hz": period > 0 ? (1 / period).rounded() : 0]
  }

  @objc private func tick(_ link: CADisplayLink) {
    period = link.targetTimestamp - link.timestamp
    // The first may be of a frame that began before the move did.
    guard link.timestamp > last else { return }
    waited(link.timestamp - last)
    frames += 1
    last = link.timestamp
  }

  private func waited(_ time: CFTimeInterval) {
    longest = max(longest, time)
    if period > 0 { missed += max(0, Int((time / period).rounded()) - 1) }
  }
}
#endif
