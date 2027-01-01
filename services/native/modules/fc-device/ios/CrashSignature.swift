import Foundation

/// A crash's signature, read out of a MetricKit diagnostic (ov-797, ov-2103),
/// and the only thing about it that is kept or leaves the phone.
///
/// MetricKit hands the app each `MXCrashDiagnostic` on the launch after, as
/// JSON (`jsonRepresentation()`). That JSON carries far more than a signature:
/// the exception's composed message and its format arguments, which can hold
/// anything the app was handling, every thread's call tree, the termination
/// reason, memory region details, the device and region. This reads a short
/// list of fields by name and nothing else, and is handed the exception's name
/// apart, from MetricKit's own property (Crashes.swift): Apple doesn't document
/// the JSON's keys, and that object's differ from the property's.
///
/// - the Mach exception type and code, and the signal;
/// - an Objective-C exception's class name (`NSInvalidArgumentException`),
///   never its message, and only when it reads as a name in code;
/// - the crashed thread's top `topFrames` frames, each a binary's file name
///   and an offset into it, and the first frame in the app's own binary when
///   none of those is (an abort's top frames are all the system's). For an
///   Objective-C exception nothing caught, the frames are where it was thrown
///   instead, which the app wrote down itself (`Throw`): the crashed thread's
///   are only the abort's, and the system may have caught the exception and
///   thrown it on, far from there (ov-2312);
/// - the app's version and build, and the OS.
///
/// Foundation alone, so the check of it runs with any Swift
/// (test/crash-swift.test.mjs). src/faults/report.ts reads what this writes,
/// and the runner holds it to the same names and numbers.
struct CrashSignature: Codable, Equatable {
  struct Frame: Codable, Equatable {
    /// The binary's file name, never a path.
    var binary: String
    /// The offset into the binary's text segment.
    var offset: UInt64
    /// Where in the stack it was: 0 is the top.
    var depth: Int
    /// In the app's own binary.
    var own: Bool
  }

  /// An uncaught Objective-C exception, as the app keeps it while it ends (Crashes.swift): its name and the offsets of
  /// where it was first thrown. MetricKit tells of the crash on a later launch, and says which process that was.
  struct Throw: Codable, Equatable {
    var pid: Int32
    var appBuild: String
    var exceptionName: String
    var frames: [Frame]

    /// `name` and `addresses` are the exception's `name` and `callStackReturnAddresses`, top first. Its message isn't asked for.
    init(name: String, addresses: [UInt], ownBinary: String, pid: Int32, appBuild: String) {
      self.pid = pid
      self.appBuild = appBuild
      exceptionName = CrashSignature.className(name)
      let walked = addresses.prefix(deepest).enumerated().compactMap { depth, address -> Frame? in
        var found = Dl_info()
        guard dladdr(UnsafeRawPointer(bitPattern: address), &found) != 0, let path = found.dli_fname, let base = found.dli_fbase else { return nil }
        let binary = String(cString: path).split(separator: "/").last.map(String.init) ?? ""
        return Frame(binary: clipped(binary, 128), offset: UInt64(address - UInt(bitPattern: base)), depth: depth, own: binary == ownBinary)
      }
      frames = CrashSignature.kept(throwFrames, of: walked)
    }
  }

  var kind = "crash"
  var exceptionType: Int?
  var exceptionCode: Int64?
  var signal: Int?
  var exceptionName: String
  var frames: [Frame]
  var appVersion: String
  var appBuild: String
  var os: String

  enum CodingKeys: String, CodingKey {
    case kind, signal, frames, os
    case exceptionType = "exception_type"
    case exceptionCode = "exception_code"
    case exceptionName = "exception_name"
    case appVersion = "app_version"
    case appBuild = "app_build"
  }

  /// How many of the crashed thread's frames are kept, from the top.
  static let topFrames = 10
  /// How many of a throw's. With the app's own frame, as many as the runner takes.
  static let throwFrames = 15
  /// How deep the walk looks for the app's own frame.
  static let deepest = 128

  /// The signature in one diagnostic's JSON, or nil when it has no call stack
  /// to sign. `exceptionName` is the Objective-C exception's name as MetricKit
  /// gives it, if one ended the app. `ownBinary` is the app's executable's file name. `pid` is the process that crashed,
  /// and `thrown` what the app wrote down of the exceptions that ended it.
  static func read(diagnostic json: Data, exceptionName: String?, ownBinary: String, pid: Int32? = nil, thrown: [Throw] = []) -> CrashSignature? {
    guard let root = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any] else { return nil }
    let meta = root["diagnosticMetaData"] as? [String: Any] ?? [:]
    let tree = root["callStackTree"] as? [String: Any] ?? [:]
    let stacks = tree["callStacks"] as? [[String: Any]] ?? []
    // The thread the diagnostic is about, or the first when it names none.
    guard let stack = stacks.first(where: { $0["threadAttributed"] as? Bool == true }) ?? stacks.first,
          let top = (stack["callStackRootFrames"] as? [[String: Any]])?.first else { return nil }

    var walked: [Frame] = []
    var frame: [String: Any]? = top
    while let f = frame, walked.count < deepest {
      guard let binary = f["binaryName"] as? String, let offset = number(f["offsetIntoBinaryTextSegment"]) else { break }
      let name = String(binary.split(separator: "/").last ?? "")
      walked.append(Frame(binary: clipped(name, 128), offset: UInt64(max(0, offset)), depth: walked.count, own: name == ownBinary))
      frame = (f["subFrames"] as? [[String: Any]])?.first
    }
    guard !walked.isEmpty else { return nil }
    let appBuild = clipped(meta["appBuildVersion"] as? String ?? "", 64)
    // The build too: a process's number comes round again.
    let one = thrown.last { $0.pid == pid && $0.appBuild == appBuild }

    return CrashSignature(
      exceptionType: number(meta["exceptionType"]).map { Int($0) },
      exceptionCode: number(meta["exceptionCode"]),
      signal: number(meta["signal"]).map { Int($0) },
      exceptionName: one.map(\.exceptionName).flatMap { $0.isEmpty ? nil : $0 } ?? className(exceptionName),
      frames: one.map(\.frames).flatMap { $0.isEmpty ? nil : $0 } ?? kept(topFrames, of: walked),
      appVersion: clipped(meta["appVersion"] as? String ?? "", 64),
      appBuild: appBuild,
      os: clipped(meta["osVersion"] as? String ?? "", 128))
  }

  /// The first `count`, and the first in the app's own binary when none of those is.
  private static func kept(_ count: Int, of walked: [Frame]) -> [Frame] {
    let first = Array(walked.prefix(count))
    return first.contains(where: \.own) ? first : first + walked.filter(\.own).prefix(1)
  }

  /// An integer however JSONSerialization read it.
  private static func number(_ value: Any?) -> Int64? { (value as? NSNumber)?.int64Value }

  /// `text` with no control characters, at most `max` long.
  private static func clipped(_ text: String, _ max: Int) -> String {
    String(String.UnicodeScalarView(text.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }.prefix(max)))
  }

  /// React Native raises a JavaScript error that ends the app under this name
  /// with the error's message after a colon (RCTAssert.m).
  private static let javaScript = "RCTFatalException"

  /// An exception's name when it reads as a class name, else nothing: a name
  /// never carries what the app was handling, and anything else might.
  private static func className(_ name: String?) -> String {
    guard let name, !name.isEmpty else { return "" }
    if name.hasPrefix(javaScript + ":") { return javaScript }
    guard name.count <= 128,
          name.unicodeScalars.allSatisfy({ $0.isASCII && (CharacterSet.alphanumerics.contains($0) || "_.$".unicodeScalars.contains($0)) })
    else { return "" }
    return name
  }
}
