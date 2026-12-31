import Foundation
import Security

/// Where the session key's sealed blob is kept (ov-2264). The blob opens on this device alone, but for any program there
/// that holds it: the enclave asks which device, never which app. So it has to be kept where only this app reads.
///
/// - **On an iPhone or iPad,** the app's own defaults, which are in its container.
/// - **On a Mac,** the Keychain, in the app's own group. The app has no container there, so its defaults are a file that
///   every program of the same person reads. A Keychain that refuses is an error, and nothing is then kept elsewhere.
enum SessionKeys {
  #if targetEnvironment(macCatalyst)
  private static let service = "fc.session-key"

  struct Failure: LocalizedError, CustomStringConvertible {
    let description: String
    /// What the app is told of it. Without this it was "Failure error 1", and not why.
    var errorDescription: String? { description }
  }

  /// Nil only for nothing kept there: from a Keychain that can't be read now, a second key would be made.
  static func find(_ alias: String) throws -> Data? {
    var found: CFTypeRef?
    let status = SecItemCopyMatching(try item(alias).merging([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]) { $1 } as CFDictionary, &found)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let blob = found as? Data else { throw Failure(description: "The Keychain wasn’t readable (\(status))") }
    return blob
  }

  static func keep(_ alias: String, _ blob: Data) throws {
    _ = try forget(alias)
    let status = SecItemAdd(try item(alias).merging([kSecValueData: blob, kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]) { $1 } as CFDictionary, nil)
    guard status == errSecSuccess else { throw Failure(description: "The Keychain didn’t keep the session key (\(status))") }
  }

  /// Whether there was one.
  static func forget(_ alias: String) throws -> Bool {
    let status = SecItemDelete(try item(alias) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(description: "The Keychain didn’t delete the session key (\(status))") }
    return status == errSecSuccess
  }

  /// The group is said, so it is never the one the notification extension reads too (NoticeKeys.swift).
  private static func item(_ alias: String) throws -> [CFString: Any] {
    [kSecClass: kSecClassGenericPassword, kSecUseDataProtectionKeychain: true, kSecAttrAccessGroup: try NoticeKeys.ownGroup(),
     kSecAttrService: service, kSecAttrAccount: alias]
  }
  #else
  static func find(_ alias: String) throws -> Data? { UserDefaults.standard.data(forKey: name(alias)) }

  static func keep(_ alias: String, _ blob: Data) throws { UserDefaults.standard.set(blob, forKey: name(alias)) }

  /// Whether there was one.
  static func forget(_ alias: String) throws -> Bool {
    let had = UserDefaults.standard.data(forKey: name(alias)) != nil
    UserDefaults.standard.removeObject(forKey: name(alias))
    return had
  }

  private static func name(_ alias: String) -> String { "fc.session.se.\(alias)" }
  #endif
}
