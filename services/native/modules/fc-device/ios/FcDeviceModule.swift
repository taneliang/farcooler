import CryptoKit
import ExpoModulesCore
import Foundation

/// The spike's device module on Apple platforms (ov-1945): a session key in the
/// Secure Enclave, where there is one. The Simulator has none, so there the key
/// is a software key kept in the app's defaults and says so. Passkeys are not
/// in the iOS spike.
public class FcDeviceModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FcDevice")

    Function("sessionKey") { (alias: String) -> [String: Any] in
      let defaults = UserDefaults.standard
      if SecureEnclave.isAvailable {
        var made = false
        let key: SecureEnclave.P256.Signing.PrivateKey
        if let blob = defaults.data(forKey: "fc.session.se.\(alias)"),
           let found = try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob) {
          key = found
        } else {
          // The blob is sealed to this device's enclave: it is no key anywhere else.
          key = try SecureEnclave.P256.Signing.PrivateKey()
          defaults.set(key.dataRepresentation, forKey: "fc.session.se.\(alias)")
          made = true
        }
        return ["publicKey": key.publicKey.derRepresentation.base64EncodedString(), "securityLevel": "secure-enclave", "hardware": true, "made": made]
      }
      var made = false
      let key: P256.Signing.PrivateKey
      if let raw = defaults.data(forKey: "fc.session.sw.\(alias)"), let found = try? P256.Signing.PrivateKey(rawRepresentation: raw) {
        key = found
      } else {
        key = P256.Signing.PrivateKey()
        defaults.set(key.rawRepresentation, forKey: "fc.session.sw.\(alias)")
        made = true
      }
      return ["publicKey": key.publicKey.derRepresentation.base64EncodedString(), "securityLevel": "software", "hardware": false, "made": made]
    }

    Function("sign") { (alias: String, data: String) -> String in
      let defaults = UserDefaults.standard
      if let blob = defaults.data(forKey: "fc.session.se.\(alias)") {
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob)
        return try key.signature(for: Data(data.utf8)).derRepresentation.base64EncodedString()
      }
      if let raw = defaults.data(forKey: "fc.session.sw.\(alias)") {
        let key = try P256.Signing.PrivateKey(rawRepresentation: raw)
        return try key.signature(for: Data(data.utf8)).derRepresentation.base64EncodedString()
      }
      throw SpikeException("No session key named \(alias)")
    }

    Function("signBytes") { (alias: String, data: String) -> String in
      guard let bytes = Data(base64Encoded: data) else { throw SpikeException("Not base64") }
      let defaults = UserDefaults.standard
      if let blob = defaults.data(forKey: "fc.session.se.\(alias)") {
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob)
        return try key.signature(for: bytes).derRepresentation.base64EncodedString()
      }
      if let raw = defaults.data(forKey: "fc.session.sw.\(alias)") {
        let key = try P256.Signing.PrivateKey(rawRepresentation: raw)
        return try key.signature(for: bytes).derRepresentation.base64EncodedString()
      }
      throw SpikeException("No session key named \(alias)")
    }

    Function("forgetSessionKey") { (alias: String) -> Bool in
      let defaults = UserDefaults.standard
      let had = defaults.data(forKey: "fc.session.se.\(alias)") != nil || defaults.data(forKey: "fc.session.sw.\(alias)") != nil
      defaults.removeObject(forKey: "fc.session.se.\(alias)")
      defaults.removeObject(forKey: "fc.session.sw.\(alias)")
      return had
    }

    AsyncFunction("passkeyCreate") { (_: String) -> String in
      throw SpikeException("Passkeys are not in the iOS spike (reports/ov-1945)")
    }

    AsyncFunction("passkeyGet") { (_: String) -> String in
      throw SpikeException("Passkeys are not in the iOS spike (reports/ov-1945)")
    }
  }
}

internal final class SpikeException: GenericException<String> {
  override var reason: String { param }
}
