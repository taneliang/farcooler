import CryptoKit
import ExpoModulesCore
import Foundation
#if os(iOS)
import UIKit
#endif

/// The device module on Apple platforms (ov-1945, ov-2053): passkeys through
/// Apple's own sheet (Passkeys.swift), and a session key that never leaves the
/// Secure Enclave.
///
/// The session key's rules (ov-2026, N-6):
/// - It signs only while the device is unlocked, and only on this device.
/// - A device with no Secure Enclave gets no session key: the passkey signs in
///   each time. Only the Simulator may use a software key, and that code is
///   not in a device build.
/// - `signBytes` is the one way to ask it for a signature, so its blob is kept where no other app reads it (SessionKeys.swift).
public class FcDeviceModule: Module {
  private let network = NetworkReturn()

  public func definition() -> ModuleDefinition {
    Name("FcDevice")

    #if os(iOS)
    /// Where the window's fold is (FoldView.swift, ov-2216).
    View(FoldView.self) { Events("onFold") }
    Constant("folds") { () -> Bool in true }
    /// Puts a page's title on its content's edge (TitleEdge.swift, ov-2233).
    View(TitleEdge.self) {
      Prop("edge") { (view: TitleEdge, edge: Double) in view.edge = edge }
      Prop("column") { (view: TitleEdge, column: Bool) in view.column = column }
    }
    Constant("edges") { () -> Bool in true }
    /// What a column of the system's split view needs of UIKit (SplitColumn.swift, ov-2285).
    View(SplitColumn.self) {
      Prop("two") { (view: SplitColumn, two: Bool) in view.two = two }
      Prop("foot") { (view: SplitColumn, foot: Double) in view.foot = foot }
      Prop("fold") { (view: SplitColumn, fold: Double) in view.fold = fold }
      Prop("bar") { (view: SplitColumn, bar: Bool) in view.bar = bar }
      Prop("back") { (view: SplitColumn, back: Bool) in view.back = back }
      Prop("keys") { (view: SplitColumn, keys: Bool?) in view.keys = keys }
      Prop("turns") { (view: SplitColumn, turns: Int) in view.turns = turns }
      Events("onSwipe")
      OnViewDidUpdateProps { (view: SplitColumn) in view.settle() }
    }
    /// Beside a split view, which it gives its columns in a tab.
    View(SplitSeat.self) {}
    /// Whether react-native-screens was built with its split view (split-plugin.js).
    Constant("splits") { () -> Bool in NSClassFromString("RNSSplitHostComponentView") != nil }
    /// SplitColumn has what Workspaces beside the chat needs of it (ov-2370).
    Constant("splitsFront") { () -> Bool in true }
    /// Keeps a conversation and its box on the keyboard (KeyboardFollow.swift, ov-2314). A build from before then has one that
    /// follows a finger alone, and says `follows`.
    View(KeyboardFollow.self) {
      Events("onCover")
      Prop("lifted") { (view: KeyboardFollow, lifted: Double) in view.lifted = lifted }
    }
    Constant("rises") { () -> Bool in true }
    /// Keeps a field over the keyboard in a page that scrolls.
    View(KeyboardReveal.self) {
      Prop("gap") { (view: KeyboardReveal, gap: Double) in view.gap = gap }
      Prop("fade") { (view: KeyboardReveal, fade: Double) in view.fade = fade }
    }
    Constant("reveals") { () -> Bool in true }
    /// Measures how a box goes with the keyboard, for a test build (RiseCheck.swift).
    View(RiseCheck.self) {
      Events("onRose", "onTyped")
      Prop("of") { (view: RiseCheck, of: String) in view.of = of }
    }
    Constant("measuresRise") { () -> Bool in true }
    /// A bar over the conversation, for the system's scroll edge effect (ScrollEdge.swift, ov-2255).
    View(ScrollEdge.self) {
      Prop("end") { (view: ScrollEdge, end: String) in view.end = end }
      Prop("thread") { (view: ScrollEdge, thread: Int) in view.thread = thread }
    }
    Constant("scrollEdges") { () -> Bool in true }
    /// The chat over the work, and what a finger takes it by (ChatSlide.swift, ov-2271).
    View(ChatSlide.self) {
      Events("onSlide")
      Prop("up") { (view: ChatSlide, up: Bool) in view.up = up }
      Prop("still") { (view: ChatSlide, still: Bool) in view.still = still }
      Prop("counts") { (view: ChatSlide, counts: Bool) in view.counts = counts }
      OnViewDidUpdateProps { (view: ChatSlide) in view.settle() }
    }
    View(ChatGrip.self) {
      Prop("up") { (view: ChatGrip, up: Bool) in view.up = up }
      Prop("on") { (view: ChatGrip, on: Bool) in view.on = on }
    }
    Constant("slides") { () -> Bool in true }
    #if targetEnvironment(macCatalyst)
    /// The window's name, which the Window menu and Mission Control say (ov-2280). The title bar doesn't draw it: each
    /// column's own bar has its title (TitleEdge.swift, ov-2288).
    Function("nameWindow") { (name: String) in
      DispatchQueue.main.async {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
          scene.title = name
          scene.titlebar?.titleVisibility = .hidden
        }
      }
    }
    /// What the pointer, the trackpad and the clipboard do (MacHand.swift, ov-2263).
    View(MacHand.self) {
      Events("onPick", "onFiles", "onBack")
      Prop("menu") { (view: MacHand, menu: [[String: String]]) in view.entries = menu }
      Prop("hover") { (view: MacHand, on: Bool) in view.hover = on }
      Prop("drop") { (view: MacHand, on: Bool) in view.drop = on }
      Prop("box") { (view: MacHand, on: Bool) in view.box = on }
      Prop("back") { (view: MacHand, on: Bool) in view.back = on }
    }
    Constant("hands") { () -> Bool in true }
    #else
    /// The room round a message box's words, and the pictures pasted into them (WordsRoom.swift, ov-2385).
    View(WordsRoom.self) {
      Events("onFiles")
      Prop("takes") { (view: WordsRoom, takes: Bool) in view.takes = takes }
    }
    Constant("rooms") { () -> Bool in true }
    #endif
    /// The key commands there are now, as JSON (Keys.swift, ov-2262).
    Function("setKeys") { (json: String) in DispatchQueue.main.async { FcKeys.shared.set(json) } }
    /// A Mac, where this is the Mac's build or the iPad's app run there.
    Constant("onMac") { () -> Bool in ProcessInfo.processInfo.isMacCatalystApp || ProcessInfo.processInfo.isiOSAppOnMac }
    #endif

    /// This phone's crashes, each as its signature alone (Crashes.swift, ov-2103).
    Events("onCrash", "onNetwork", "onKey")
    OnCreate {
      #if os(iOS)
      FcKeys.shared.heard = { [weak self] id in self?.sendEvent("onKey", ["id": id]) }
      #endif
      #if targetEnvironment(macCatalyst)
      DispatchQueue.main.async { MacUpdates.start() }
      #endif
      Crashes.shared.start { [weak self] in self?.sendEvent("onCrash", [:]) }
      self.network.start { [weak self] in self?.sendEvent("onNetwork", [:]) }
    }
    OnDestroy { self.network.stop() }
    Function("crashes") { () -> String in Crashes.shared.kept() }
    Function("forgetCrashes") { (count: Int) in Crashes.shared.forget(count) }

    /// Whether this is the Simulator, whose 127.0.0.1 is the computer's.
    Constant("simulator") { () -> Bool in
      #if targetEnvironment(simulator)
      return true
      #else
      return false
      #endif
    }

    /// `account` is Android's to use: its key's own certificate names the phone.
    Function("sessionKey") { (alias: String, account: String?) -> [String: Any] in
      if SecureEnclave.isAvailable {
        let (key, made) = try enclaveKey(alias)
        return ["publicKey": key.publicKey.derRepresentation.base64EncodedString(), "securityLevel": "secure-enclave", "hardware": true, "made": made]
      }
      #if targetEnvironment(simulator)
      let (key, made) = softwareKey(alias)
      return ["publicKey": key.publicKey.derRepresentation.base64EncodedString(), "securityLevel": "software", "hardware": false, "made": made]
      #else
      throw NoSecureKeyException()
      #endif
    }

    /// The session key's signature over raw bytes (base64 in, base64 DER
    /// out): what an SSH login asks it to sign (ov-1965).
    Function("signBytes") { (alias: String, data: String) -> String in
      guard let bytes = Data(base64Encoded: data) else { throw DeviceException("Not base64") }
      if let blob = try SessionKeys.find(alias) {
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob)
        return try key.signature(for: bytes).derRepresentation.base64EncodedString()
      }
      #if targetEnvironment(simulator)
      if let raw = UserDefaults.standard.data(forKey: softwareName(alias)) {
        return try P256.Signing.PrivateKey(rawRepresentation: raw).signature(for: bytes).derRepresentation.base64EncodedString()
      }
      #endif
      throw DeviceException("No session key named \(alias)")
    }

    /// What shows a runner that the key named `alias` is in this Secure
    /// Enclave (PhoneKeys.swift, ov-2167). Only a name is taken: a key or a hash
    /// from JavaScript would have Apple vouch for one kept anywhere.
    AsyncFunction("provePhoneKey") { (alias: String, account: String) async throws -> String in
      guard let blob = try SessionKeys.find(alias) else { throw DeviceException("No enclave key named \(alias)") }
      let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob)
      return try await PhoneKeys.prove(key, named: alias, account: account)
    }

    /// Deletes the session key: the runner refused it, or the person signed out.
    Function("forgetSessionKey") { (alias: String) -> Bool in
      PhoneKeys.forget(alias)
      let had = try SessionKeys.forget(alias)
      #if targetEnvironment(simulator)
      let soft = UserDefaults.standard.data(forKey: softwareName(alias)) != nil
      UserDefaults.standard.removeObject(forKey: softwareName(alias))
      return had || soft
      #else
      return had
      #endif
    }

    /// A key for the notices a runner seals to the session key `fingerprint`
    /// (NoticeKeys.swift): its public point, base64url as the runner takes it.
    Function("makeNoticeKey") { (fingerprint: String, runner: String) -> String in
      do {
        return try NoticeKeys.make(fingerprint, runner: runner).base64EncodedString()
          .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
      } catch {
        throw DeviceException("No notice key: \(error)")
      }
    }

    Function("forgetNoticeKey") { (fingerprint: String) in NoticeKeys.forget(fingerprint) }
    /// Every one: the person signed out.
    Function("forgetNoticeKeys") { () in NoticeKeys.forgetAll() }

    /// An answer pressed, and one refused (ov-2095). UIKit plays them only where the person's settings and the device do.
    Function("feel") { (what: String) -> Void in
      #if os(iOS)
      DispatchQueue.main.async {
        if what == "refused" {
          UINotificationFeedbackGenerator().notificationOccurred(.error)
        } else {
          UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        }
      }
      #endif
    }

    AsyncFunction("passkeyCreate") { (requestJson: String) async throws -> String in
      return try await Passkeys.create(requestJson)
    }

    AsyncFunction("passkeyGet") { (requestJson: String) async throws -> String in
      return try await Passkeys.get(requestJson)
    }
  }
}

/// The Secure Enclave key named `alias`, and whether it was made now. What is
/// stored is the enclave's own sealed blob, which opens on no other device.
private func enclaveKey(_ alias: String) throws -> (SecureEnclave.P256.Signing.PrivateKey, Bool) {
  if let blob = try SessionKeys.find(alias),
     let found = try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob) {
    return (found, false)
  }
  var error: Unmanaged<CFError>?
  guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, &error) else {
    throw DeviceException("No access rule for the session key: \(String(describing: error?.takeRetainedValue()))")
  }
  let key = try SecureEnclave.P256.Signing.PrivateKey(compactRepresentable: true, accessControl: access)
  // A blob that didn't open is from a backup of another device, or the device
  // is locked. A locked one can't sign either, so this throws and keeps it.
  _ = try key.signature(for: Data(alias.utf8))
  try SessionKeys.keep(alias, key.dataRepresentation)
  return (key, true)
}

#if targetEnvironment(simulator)
private func softwareName(_ alias: String) -> String { "fc.session.sw.\(alias)" }

/// The Simulator's stand-in for the enclave. Never in a device build.
private func softwareKey(_ alias: String) -> (P256.Signing.PrivateKey, Bool) {
  let defaults = UserDefaults.standard
  if let raw = defaults.data(forKey: softwareName(alias)), let found = try? P256.Signing.PrivateKey(rawRepresentation: raw) {
    return (found, false)
  }
  let key = P256.Signing.PrivateKey()
  defaults.set(key.rawRepresentation, forKey: softwareName(alias))
  return (key, true)
}
#endif

/// Its code, ERR_NO_SECURE_KEY, is what the app reads (src/signin/device.ts).
internal final class NoSecureKeyException: Exception, @unchecked Sendable {
  override var code: String { "ERR_NO_SECURE_KEY" }
  override var reason: String { "This device has no Secure Enclave, so it keeps no session key" }
}

internal final class DeviceException: GenericException<String>, @unchecked Sendable {
  override var reason: String { param }
}
