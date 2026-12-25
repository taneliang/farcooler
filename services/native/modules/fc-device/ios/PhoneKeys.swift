import CryptoKit
import DeviceCheck
import Foundation
import Security

/// What shows a runner that a session key is in this phone's Secure Enclave
/// (ov-2167; the runner's half is crates/daemon `attest/apple.rs`).
///
/// The enclave attests no CryptoKit key, so Apple vouches for the app (App
/// Attest) and the app for the key: what Apple signs is a hash made here, of an
/// enclave key's own point and this phone's id. So:
/// - **This is the only code that may call App Attest**, and it takes an enclave
///   key, never bytes (test/phone-key.test.mjs looks for another).
/// - The Simulator's software key can't be passed to it, and there Apple attests nothing.
enum PhoneKeys {
  private static let domain = Data("farcooler-phone-key-v1\0".utf8)
  private static let service = "fc.phone-key"
  private static let secretName = "phone"

  struct Failure: Error, CustomStringConvertible {
    let description: String
  }

  /// The runner's `client.keep_session`, as fc-web's `keepSessionKey` reads it.
  static func prove(_ key: SecureEnclave.P256.Signing.PrivateKey, named alias: String, account: String) async throws -> String {
    let service = DCAppAttestService.shared
    guard service.isSupported else { throw Failure(description: "App Attest isn’t available here") }
    let phone = try phoneId(account)
    let asked = Data(SHA256.hash(data: domain + key.publicKey.x963Representation + phone))

    // One of Apple's keys attests once. When its servers don't answer, Apple asks for the same key next time; after any
    // other failure, for a new one.
    let name = "attest.\(alias)"
    let attestKey: String
    if let kept = try find(name) {
      attestKey = String(decoding: kept, as: UTF8.self)
    } else {
      attestKey = try await service.generateKey()
      try? write(name, Data(attestKey.utf8))
    }
    let object: Data
    do {
      object = try await service.attestKey(attestKey, clientDataHash: asked)
    } catch {
      if (error as? DCError)?.code != .serverUnavailable { remove(name) }
      throw error
    }
    remove(name)
    let said: [String: Any] = ["platform": "ios", "proof": [object.base64EncodedString()], "phone": phone.base64EncodedString()]
    return String(decoding: try JSONSerialization.data(withJSONObject: said), as: UTF8.self)
  }

  static func forget(_ alias: String) { remove("attest.\(alias)") }

  /// Which phone this is to `account`'s runners: 16 bytes, the same each time and on each of them, and nothing alike for
  /// another account. Made from a secret that is in no backup and on no other phone, and stays when the app is deleted, so
  /// the app put back takes its own old key's place.
  private static func phoneId(_ account: String) throws -> Data {
    let secret: Data
    if let kept = try find(secretName) {
      secret = kept
    } else {
      secret = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
      try write(secretName, secret)
    }
    return Data(HMAC<SHA256>.authenticationCode(for: Data(account.utf8), using: SymmetricKey(data: secret))).prefix(16)
  }

  private static func item(_ name: String) -> [CFString: Any] {
    [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: name]
  }

  /// Nil only for nothing kept there: a Keychain that can't be read now throws, or a second phone id would be made.
  private static func find(_ name: String) throws -> Data? {
    var found: CFTypeRef?
    let status = SecItemCopyMatching(item(name).merging([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]) { $1 } as CFDictionary, &found)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = found as? Data else { throw Failure(description: "The Keychain wasn’t readable (\(status))") }
    return data
  }

  private static func write(_ name: String, _ data: Data) throws {
    remove(name)
    let status = SecItemAdd(item(name).merging([kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil)
    guard status == errSecSuccess else { throw Failure(description: "The Keychain didn’t keep it (\(status))") }
  }

  private static func remove(_ name: String) { SecItemDelete(item(name) as CFDictionary) }
}
