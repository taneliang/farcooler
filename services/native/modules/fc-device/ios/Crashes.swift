import Foundation
import MetricKit

/// This phone's crashes, from MetricKit (ov-2103). It tells whoever is
/// subscribed of each once, on a launch after, whether or not the app's
/// JavaScript is up yet. So each is read down to its signature at once
/// (CrashSignature.swift) and only that is kept, until the JavaScript has it
/// (src/faults/native.ts) and says so.
final class Crashes: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
  static let shared = Crashes()

  private static let name = "fc.crashes"
  /// A crash loop with no JavaScript to take them keeps the latest.
  private static let limit = 20
  private let lock = NSLock()
  private var heard: () -> Void = {}
  private var subscribed = false

  func start(_ heard: @escaping () -> Void) {
    lock.lock()
    self.heard = heard
    let first = !subscribed
    subscribed = true
    lock.unlock()
    if first { MXMetricManager.shared.add(self) }
  }

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    let own = Bundle.main.executableURL?.lastPathComponent ?? ""
    let read = payloads.flatMap { $0.crashDiagnostics ?? [] }.compactMap {
      CrashSignature.read(diagnostic: $0.jsonRepresentation(), exceptionName: Self.exceptionName($0), ownBinary: own)
    }
    guard !read.isEmpty else { return }
    lock.lock()
    save(Array((all() + read).suffix(Self.limit)))
    let heard = self.heard
    lock.unlock()
    heard()
  }

  /// The Objective-C exception's name and nothing else of it. iOS 16's MetricKit has none.
  private static func exceptionName(_ crash: MXCrashDiagnostic) -> String? {
    guard #available(iOS 17.0, macOS 14.0, *) else { return nil }
    return crash.exceptionReason?.exceptionName
  }

  /// Every one kept, oldest first, as JSON.
  func kept() -> String {
    lock.lock()
    defer { lock.unlock() }
    return (try? JSONEncoder().encode(all())).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
  }

  func forget(_ count: Int) {
    lock.lock()
    defer { lock.unlock() }
    save(Array(all().dropFirst(max(0, count))))
  }

  private func all() -> [CrashSignature] {
    UserDefaults.standard.data(forKey: Self.name).flatMap { try? JSONDecoder().decode([CrashSignature].self, from: $0) } ?? []
  }

  private func save(_ signatures: [CrashSignature]) {
    UserDefaults.standard.set(try? JSONEncoder().encode(signatures), forKey: Self.name)
  }
}
