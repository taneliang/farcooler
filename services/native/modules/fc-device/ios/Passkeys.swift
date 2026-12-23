import AuthenticationServices
import ExpoModulesCore
import Foundation

/// Passkeys through Apple's own API (ov-2053). The request and the answer are
/// WebAuthn's JSON forms, as Credential Manager's are on Android, so
/// src/signin reads both.
///
/// iOS shows its sheet only if this app is signed with the Associated Domains
/// entitlement for the RP ID (`webcredentials:<app host>`, app.json) and that
/// host's `apple-app-site-association` names the app (services/web,
/// apple-association.ts). iOS writes the client data itself, with the origin
/// `https://<RP ID>`: the web page's own, so no list on the runner changes.
///
/// It asks for a passkey on this device or a nearby one, never a security key.
internal enum Passkeys {
  @MainActor
  static func create(_ json: String) async throws -> String {
    let o = try JSONDecoder().decode(CreateOptions.self, from: Data(json.utf8))
    let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: o.rp.id)
      .createCredentialRegistrationRequest(challenge: try bytes(o.challenge), name: o.user.name, userID: try bytes(o.user.id))
    request.attestationPreference = ASAuthorizationPublicKeyCredentialAttestationKind.none
    request.userVerificationPreference = preference(o.authenticatorSelection?.userVerification)
    let exclude = try (o.excludeCredentials ?? []).map { try descriptor($0) }
    if !exclude.isEmpty {
      guard #available(iOS 17.4, macOS 14.4, *) else {
        // It would replace the passkey this account already has here.
        throw DeviceException("Checking for an earlier passkey needs iOS 17.4 or later")
      }
      request.excludedCredentials = exclude
    }
    guard let made = try await ask(request) as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
          let attestation = made.rawAttestationObject else {
      throw DeviceException("iOS answered with no new passkey")
    }
    // No `publicKey` here: iOS gives it only inside the attestation object,
    // which src/signin/webauthn.ts reads.
    return try answer(id: made.credentialID, [
      "clientDataJSON": base64url(made.rawClientDataJSON),
      "attestationObject": base64url(attestation),
    ])
  }

  @MainActor
  static func get(_ json: String) async throws -> String {
    let o = try JSONDecoder().decode(GetOptions.self, from: Data(json.utf8))
    let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: o.rpId)
      .createCredentialAssertionRequest(challenge: try bytes(o.challenge))
    request.allowedCredentials = try (o.allowCredentials ?? []).map { try descriptor($0) }
    request.userVerificationPreference = preference(o.userVerification)
    guard let signed = try await ask(request) as? ASAuthorizationPlatformPublicKeyCredentialAssertion else {
      throw DeviceException("iOS answered with no passkey signature")
    }
    var response = [
      "clientDataJSON": base64url(signed.rawClientDataJSON),
      "authenticatorData": base64url(signed.rawAuthenticatorData),
      "signature": base64url(signed.signature),
    ]
    if let user = signed.userID, !user.isEmpty { response["userHandle"] = base64url(user) }
    return try answer(id: signed.credentialID, response)
  }

  /// Shows the sheet for `request`. An Apple error goes up as
  /// `ASAuthorizationError <code>`: device.ts reads the number, since the
  /// words after it are in the person's language.
  @MainActor
  private static func ask(_ request: ASAuthorizationRequest) async throws -> ASAuthorizationCredential {
    guard let window = frontWindow() else { throw DeviceException("No window to show the passkey sheet over") }
    do {
      return try await PasskeySheet(over: window).ask(request)
    } catch let error as ASAuthorizationError {
      throw DeviceException("ASAuthorizationError \(error.code.rawValue): \(error.localizedDescription)")
    }
  }

  @MainActor
  private static func frontWindow() -> ASPresentationAnchor? {
    #if os(macOS)
    return NSApplication.shared.keyWindow
    #else
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
    return windows.first { $0.isKeyWindow } ?? windows.first
    #endif
  }

  // MARK: WebAuthn's JSON

  private struct CreateOptions: Decodable {
    struct Party: Decodable { let id: String }
    struct User: Decodable { let id: String; let name: String }
    struct Selection: Decodable { let userVerification: String? }
    let rp: Party
    let user: User
    let challenge: String
    let excludeCredentials: [Listed]?
    let authenticatorSelection: Selection?
  }

  private struct GetOptions: Decodable {
    let rpId: String
    let challenge: String
    let allowCredentials: [Listed]?
    let userVerification: String?
  }

  private struct Listed: Decodable { let id: String }

  private static func descriptor(_ listed: Listed) throws -> ASAuthorizationPlatformPublicKeyCredentialDescriptor {
    ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: try bytes(listed.id))
  }

  private static func preference(_ asked: String?) -> ASAuthorizationPublicKeyCredentialUserVerificationPreference {
    switch asked {
    case "required": return .required
    case "discouraged": return .discouraged
    default: return .preferred
    }
  }

  private static func answer(id: Data, _ response: [String: String]) throws -> String {
    let all: [String: Any] = ["id": base64url(id), "rawId": base64url(id), "type": "public-key", "authenticatorAttachment": "platform", "response": response]
    return String(decoding: try JSONSerialization.data(withJSONObject: all), as: UTF8.self)
  }

  private static func base64url(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }

  private static func bytes(_ text: String) throws -> Data {
    let standard = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    let padded = standard + String(repeating: "=", count: (4 - standard.count % 4) % 4)
    guard let data = Data(base64Encoded: padded) else { throw DeviceException("Not base64url") }
    return data
  }
}

/// One showing of Apple's sheet, from the request to its one answer.
@MainActor
private final class PasskeySheet: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
  private let window: ASPresentationAnchor
  private var controller: ASAuthorizationController?
  private var waiting: CheckedContinuation<ASAuthorizationCredential, Error>?
  /// The controller holds its delegate weakly, so this holds itself until the answer.
  private var held: PasskeySheet?

  init(over window: ASPresentationAnchor) {
    self.window = window
    super.init()
  }

  func ask(_ request: ASAuthorizationRequest) async throws -> ASAuthorizationCredential {
    try await withCheckedThrowingContinuation { continuation in
      let controller = ASAuthorizationController(authorizationRequests: [request])
      controller.delegate = self
      controller.presentationContextProvider = self
      self.controller = controller
      waiting = continuation
      held = self
      controller.performRequests()
    }
  }

  private func finish(_ result: Result<ASAuthorizationCredential, Error>) {
    waiting?.resume(with: result)
    waiting = nil
    controller = nil
    held = nil
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { window }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
    finish(.success(authorization.credential))
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
    finish(.failure(error))
  }
}
