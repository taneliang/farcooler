import CryptoKit
import Foundation

/// What a runner sealed to this phone (crates/daemon `push::notice_seal`), and
/// how it is said. The web worker's rules, in Swift
/// (services/web/src/web-push-worker.ts): the same scheme, the same limits on
/// what is taken from a summary, and the same words. One difference: the web
/// writes one notification over every runner's items, and here each runner's
/// push is its own, since an extension is handed one push at a time.
struct Summary {
  struct Line {
    let id, line, about: String
    let ticket, terminal, workspace: String?
  }

  let kind: String
  let count: Int
  let lines: [Line]

  /// A summary's kind, and the notice it comes with.
  static let kinds = ["needs": "needs_you", "finished": "orchestrator_finished", "landed": "landed", "main_red": "main_red", "resumed": "resumed",
    "device_added": "device_added", "session_key_added": "session_key_added", "login": "login", "approval": "approval"]

  /// `sealed` (base64url), opened with this phone's `key`. Throws for anything not sealed to it.
  static func open(_ sealed: String, with key: P256.KeyAgreement.PrivateKey) throws -> Data {
    var text = sealed.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    text += String(repeating: "=", count: (4 - text.count % 4) % 4)
    guard let all = Data(base64Encoded: text), all.count > 65 + 12 + 16 else { throw CocoaError(.coderInvalidValue) }
    let ephemeral = Data(all.prefix(65))
    let shared = try key.sharedSecretFromKeyAgreement(with: P256.KeyAgreement.PublicKey(x963Representation: ephemeral))
    var hash = SHA256()
    hash.update(data: Data("farcooler-notice-v1".utf8))
    shared.withUnsafeBytes { hash.update(bufferPointer: $0) }
    hash.update(data: ephemeral)
    hash.update(data: key.publicKey.x963Representation)
    return try AES.GCM.open(AES.GCM.SealedBox(combined: Data(all.dropFirst(65))), using: SymmetricKey(data: hash.finalize()))
  }

  init?(_ plain: Data) {
    guard let raw = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], raw["v"] as? Int == 1,
          let kind = raw["kind"] as? String, Summary.kinds[kind] != nil, let count = raw["count"] as? Int, let listed = raw["lines"] as? [Any] else { return nil }
    func text(_ value: Any?, _ most: Int) -> String { String((value as? String ?? "").prefix(most)) }
    func uuid(_ value: Any?) -> String? {
      guard let id = value as? String, UUID(uuidString: id) != nil else { return nil }
      return id
    }
    var lines: [Line] = []
    for case let item as [String: Any] in listed where lines.count < 5 {
      guard item["id"] is String, !text(item["line"], 1).isEmpty else { continue }
      lines.append(Line(
        id: text(item["id"], 200), line: text(item["line"], 120), about: text(item["about"], 160),
        ticket: uuid(item["ticket"]), terminal: uuid(item["terminal"]), workspace: uuid(item["workspace"])))
    }
    guard !lines.isEmpty else { return nil }
    self.kind = kind
    self.count = max(count, lines.count)
    self.lines = lines
  }

  /// The app icon's number (ov-2210): Needs you's count, which only a `needs`
  /// summary carries. nil leaves the icon as it is.
  var badge: Int? { kind == "needs" ? count : nil }

  /// The notification's words. `body` nil: the relay's own stand.
  var words: (title: String, body: String?) {
    let first = lines[0]
    let about = first.about.isEmpty ? nil : first.about
    switch kind {
    case "needs" where count > 1: return ("\(count) things need you", list)
    case "needs": return (first.line, about ?? "Open Far Cooler to answer it.")
    case "landed" where count > 1: return ("\(count) landed", list)
    case "landed": return ("Landed: \(first.line)", about ?? "")
    case "resumed": return (first.line, lines.map(\.about).joined(separator: "\n"))
    case "main_red": return (first.line, about ?? "")
    default: return (first.line, about)
    }
  }

  private var list: String {
    let said = lines.map { $0.about.isEmpty ? $0.line : "\($0.line): \($0.about)" }
    return (count > lines.count ? said + ["and \(count - lines.count) more"] : said).joined(separator: "\n")
  }

  /// What the app needs to open it and to take it down again (src/notices/shown.ts), and none of the words.
  func data(runner: String) -> [String: Any] {
    let items = lines.map { line -> [String: String] in
      let all: [String: String?] = ["id": line.id, "ticket": line.ticket, "terminal": line.terminal, "workspace": line.workspace]
      return all.compactMapValues { $0 }
    }
    return ["kind": kind, "runner": runner, "count": count, "items": items]
  }
}
