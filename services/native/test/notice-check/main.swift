// What the notification extension's Swift makes of a sealed notice, for
// notice-swift.test.mjs: a JSON list in, `{sealed, d}` or `{plain}` each, and
// for each its words and data out, or null. Compiled with modules/fc-device/notify/Notice.swift.
import CryptoKit
import Foundation

func bytes(_ text: String) -> Data {
  let plain = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  return Data(base64Encoded: plain + String(repeating: "=", count: (4 - plain.count % 4) % 4))!
}

func said(_ item: [String: String]) -> Any {
  var plain = item["plain"].map { Data($0.utf8) }
  if let sealed = item["sealed"], let d = item["d"] {
    guard let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: bytes(d)) else { return NSNull() }
    plain = try? Summary.open(sealed, with: key)
  }
  guard let opened = plain, let summary = Summary(opened) else { return NSNull() }
  let words = summary.words
  let body: Any = words.body ?? NSNull()
  return ["title": words.title, "body": body, "data": summary.data(runner: "r1"), "badge": summary.badge.map { $0 as Any } ?? NSNull()] as [String: Any]
}

let asked = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! [[String: String]]
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: asked.map(said)))
