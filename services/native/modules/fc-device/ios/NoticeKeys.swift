import CryptoKit
import Foundation
import Security

/// The keys that open the notices a runner sealed to this phone (ov-2075), one
/// for each session key it enrolled, named by that key's fingerprint as the
/// relay names each ciphertext. Compiled into the app, which makes and deletes
/// them, and into its notification extension, which only reads.
///
/// - **Kept where both can read them:** a Keychain group of their own. The
///   app's sign-in and everything else it keeps stay in the app's own group,
///   which the extension isn't given (notify-extension.js).
/// - **Readable while the phone is locked,** once it has been unlocked since it
///   started: that is when notices come. In no backup, and on no other phone.
/// - **Not a Secure Enclave key.** The session key is one, since it signs in to
///   a runner. This opens a line of text, and an enclave key the extension
///   couldn't open would fail where nobody sees it.
enum NoticeKeys {
  private static let service = "fc.notices"

  struct Held {
    let key: P256.KeyAgreement.PrivateKey
    /// The runner as this phone knows it.
    let runner: String
  }

  struct Failure: LocalizedError, CustomStringConvertible {
    let description: String
    /// What the app is told of it. Without this it was "Failure error 1", and not why.
    var errorDescription: String? { description }
  }

  /// A new key for the session key `fingerprint`, and its public point (65 bytes).
  static func make(_ fingerprint: String, runner: String) throws -> Data {
    let key = P256.KeyAgreement.PrivateKey()
    let group = try sharedGroup()
    forget(fingerprint)
    let added = SecItemAdd([
      kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: fingerprint, kSecAttrAccessGroup: group,
      kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, kSecAttrGeneric: Data(runner.utf8), kSecValueData: key.rawRepresentation,
    ] as [CFString: Any] as CFDictionary, nil)
    guard added == errSecSuccess else { throw Failure(description: "The notice key wasn’t kept (\(added))") }
    return key.publicKey.x963Representation
  }

  static func find(_ fingerprint: String) -> Held? {
    var found: CFTypeRef?
    let status = SecItemCopyMatching([
      kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: fingerprint,
      kSecReturnAttributes: true, kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne,
    ] as [CFString: Any] as CFDictionary, &found)
    guard status == errSecSuccess, let item = found as? [String: Any], let raw = item[kSecValueData as String] as? Data, let runner = item[kSecAttrGeneric as String] as? Data,
          let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: raw) else { return nil }
    return Held(key: key, runner: String(decoding: runner, as: UTF8.self))
  }

  static func forget(_ fingerprint: String) {
    SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: fingerprint] as [CFString: Any] as CFDictionary)
  }

  static func forgetAll() {
    SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as [CFString: Any] as CFDictionary)
  }

  /// The group both can read, whole: `<team>.<app>.notices`.
  private static func sharedGroup() throws -> String { try ownGroup() + ".notices" }

  /// The app's own group, `<team>.<app>`, which the extension isn't given. The app can't look
  /// up its own team, so it reads which group an item of its own went to.
  static func ownGroup() throws -> String {
    let probe: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "fc.group", kSecAttrAccount: "own"]
    let read = probe.merging([kSecReturnAttributes: true]) { $1 }
    var found: CFTypeRef?
    if SecItemCopyMatching(read as CFDictionary, &found) != errSecSuccess {
      let add = read.merging([kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, kSecValueData: Data()]) { $1 }
      let added = SecItemAdd(add as CFDictionary, &found)
      guard added == errSecSuccess else { throw Failure(description: "The Keychain wasn’t readable (\(added))") }
    }
    guard let own = (found as? [String: Any])?[kSecAttrAccessGroup as String] as? String, let app = Bundle.main.bundleIdentifier, own.hasSuffix(app) else {
      throw Failure(description: "The app’s own Keychain group isn’t first among its groups")
    }
    return own
  }
}
