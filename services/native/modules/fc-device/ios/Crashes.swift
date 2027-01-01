import Foundation
import MetricKit

/// This phone's crashes, from MetricKit (ov-2103). It tells whoever is
/// subscribed of each once, on a launch after, whether or not the app's
/// JavaScript is up yet. So each is read down to its signature at once
/// (CrashSignature.swift) and only that is kept, until the JavaScript has it
/// (src/faults/native.ts) and says so.
///
/// MetricKit doesn't say where an Objective-C exception was thrown, and may not
/// say its name (ov-2312). So as one ends the app, those two alone are written
/// to a file, and the launch after puts them in the crash's signature.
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
    if first {
      Self.before = NSGetUncaughtExceptionHandler()
      NSSetUncaughtExceptionHandler { exception in
        Crashes.wrote(exception)
        Crashes.before?(exception)
      }
      MXMetricManager.shared.add(self)
    }
  }

  /// The handler there was, which still runs.
  private static var before: (@convention(c) (NSException) -> Void)?

  /// A file, as the app's defaults are written by another process, which this one may not live to hear from. In a folder
  /// of the app's own name, as a Mac's apps share the one round it.
  private static var file: URL? {
    guard let app = Bundle.main.bundleIdentifier,
          let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
    return support.appendingPathComponent(app).appendingPathComponent("fc.thrown.json")
  }

  private static func thrown() -> [CrashSignature.Throw] {
    file.flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode([CrashSignature.Throw].self, from: $0) } ?? []
  }

  private static func keep(_ thrown: [CrashSignature.Throw]) {
    guard let file, let data = try? JSONEncoder().encode(Array(thrown.suffix(limit))) else { return }
    try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? data.write(to: file, options: .atomic)
  }

  /// The app ends after this. It takes no lock, which the thread that threw may hold.
  private static func wrote(_ exception: NSException) {
    keep(thrown() + [CrashSignature.Throw(
      name: exception.name.rawValue, addresses: exception.callStackReturnAddresses.map(\.uintValue), ownBinary: own,
      pid: ProcessInfo.processInfo.processIdentifier, appBuild: Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "")])
  }

  private static var own: String { Bundle.main.executableURL?.lastPathComponent ?? "" }

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    let crashes = payloads.flatMap { $0.crashDiagnostics ?? [] }
    let thrown = Self.thrown()
    let read = crashes.compactMap {
      CrashSignature.read(diagnostic: $0.jsonRepresentation(), exceptionName: Self.exceptionName($0), ownBinary: Self.own, pid: Self.pid($0), thrown: thrown)
    }
    guard !read.isEmpty else { return }
    lock.lock()
    save(Array((all() + read).suffix(Self.limit)))
    let told = Set(crashes.compactMap(Self.pid))
    if thrown.contains(where: { told.contains($0.pid) }) { Self.keep(thrown.filter { !told.contains($0.pid) }) }
    let heard = self.heard
    lock.unlock()
    heard()
  }

  /// The Objective-C exception's name and nothing else of it. iOS 16's MetricKit has none.
  private static func exceptionName(_ crash: MXCrashDiagnostic) -> String? {
    guard #available(iOS 17.0, macOS 14.0, *) else { return nil }
    return crash.exceptionReason?.exceptionName
  }

  /// The process that crashed. iOS 16's MetricKit doesn't say, so a crash there is told without its throw.
  private static func pid(_ crash: MXCrashDiagnostic) -> Int32? {
    guard #available(iOS 17.0, macOS 14.0, *) else { return nil }
    return crash.metaData.pid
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
