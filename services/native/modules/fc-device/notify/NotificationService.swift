import UserNotifications

/// Puts the runner's words on a push, on the phone (ov-2075). The relay sends
/// its own fixed words with what the runner sealed to this phone
/// (services/relay/src/app-push.ts), and iOS hands that here before it shows
/// anything. One this phone can't open is shown in the relay's words.
///
/// It reads one Keychain group, writes nothing and reaches no network.
final class NotificationService: UNNotificationServiceExtension {
  override func didReceive(_ request: UNNotificationRequest, withContentHandler show: @escaping (UNNotificationContent) -> Void) {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else { return show(request.content) }
    let sent = content.userInfo["fc"] as? [String: Any]
    // Only what is written here reaches the app as the notice's data (expo-notifications reads `body`).
    content.userInfo = [:]
    if let kind = sent?["kind"] as? String, let name = sent?["k"] as? String, let sealed = sent?["c"] as? String, let held = NoticeKeys.find(name),
       let plain = try? Summary.open(sealed, with: held.key), let summary = Summary(plain), Summary.kinds[summary.kind] == kind {
      let words = summary.words
      content.title = words.title
      content.body = words.body ?? content.body
      content.userInfo = ["body": summary.data(runner: held.runner)]
      if let badge = summary.badge { content.badge = NSNumber(value: badge) }
    }
    show(content)
  }
}
