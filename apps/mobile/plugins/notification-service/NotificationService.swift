import CryptoKit
import Foundation
import UserNotifications

/// Opens a notification that an OpenBot host sealed, before iOS shows it. The host sends the agent
/// name and the text through the OpenBot relay and Apple, sealed with keys that only this phone and
/// the host know, so the relay and Apple see the app name only. The app writes the keys of each
/// server into the App Group (`push-notification-keys.ts`). A notification that no key opens keeps
/// the app name, so a host credential alone cannot make the phone show its own text.
///
/// The seal is the one of `live-activity-seal.ts` in `@openbot/team-client`: a keystream of
/// HMAC-SHA256 blocks over a 16-byte nonce and a 32-bit counter, then a 16-byte HMAC-SHA256 tag
/// over the nonce and the ciphertext, as base64url.
final class NotificationService: UNNotificationServiceExtension {
  private let lock = NSLock()
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttempt: UNMutableNotificationContent?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      contentHandler(request.content)
      return
    }
    lock.lock()
    self.contentHandler = contentHandler
    bestAttempt = content
    lock.unlock()
    var userInfo = content.userInfo
    let sealed = userInfo.removeValue(forKey: "sealed") as? String
    content.userInfo = userInfo
    if let sealed, let notification = SealedNotification.open(sealed) {
      if notification.kind == NeedsYouReminders.resolvedKind {
        NeedsYouReminders.cancel(for: notification) { [weak self] in
          self?.finish(with: UNNotificationContent())
        }
        return
      }
      if notification.kind == "reply", notification.hasPreview {
        PushInbox.store(id: request.identifier, serverId: notification.serverId, sealed: sealed)
      }
      content.title = notification.title
      content.body = notification.body
      if let serverName = notification.serverName { content.subtitle = serverName }
      // iOS groups the notifications of one conversation.
      content.threadIdentifier = notification.threadGroup
      // `expo-notifications` gives the app this dictionary as the notification data.
      userInfo["body"] = notification.data
      content.userInfo = userInfo
      // A request that waits for the owner (a question, a chat card, an approval, a browser step)
      // gets an Open button and reminders until the app runs again and plans its own from the host's
      // list (`needs-you-reminders.ts`), which replaces these.
      if NeedsYouReminders.waitsForOwner(notification.kind) {
        content.categoryIdentifier = NeedsYouReminders.category
        NeedsYouReminders.schedule(for: notification, sound: content.sound)
      }
    }
    finish(with: content)
  }

  override func serviceExtensionTimeWillExpire() {
    lock.lock()
    let handler = contentHandler
    let attempt = bestAttempt
    contentHandler = nil
    lock.unlock()
    if let handler, let attempt { handler(attempt) }
  }

  private func finish(with content: UNNotificationContent) {
    lock.lock()
    let handler = contentHandler
    contentHandler = nil
    lock.unlock()
    handler?(content)
  }
}

/// Reminders for a Needs you item that a push announced while the app did not run. The app removes them
/// (ids that start with `native-needs-you:`) once it has the host's list, and schedules its own.
enum NeedsYouReminders {
  static let category = "atelier.needs-you"
  static let resolvedKind = "resolved"
  private static let prefix = "native-needs-you:"
  private static let appPrefix = "needs-you:"
  /// The same steps as the app's first reminders, in seconds after the push.
  private static let offsets: [TimeInterval] = [5 * 60, 15 * 60, 30 * 60, 60 * 60, 2 * 3600, 4 * 3600, 6 * 3600]
  private static let quietFile = "needs-you-quiet.json"

  static func waitsForOwner(_ kind: String) -> Bool {
    kind == "input" || kind == "approval" || kind == "browser"
  }

  static func cancel(for resolved: OpenedNotification, completion: @escaping () -> Void) {
    let center = UNUserNotificationCenter.current()
    let group = DispatchGroup()
    group.enter()
    center.getPendingNotificationRequests { requests in
      let matching = requests.compactMap { request in
        matchesResolved(identifier: request.identifier, userInfo: request.content.userInfo, resolved: resolved)
          ? request.identifier
          : nil
      }
      if !matching.isEmpty { center.removePendingNotificationRequests(withIdentifiers: matching) }
      group.leave()
    }
    group.enter()
    center.getDeliveredNotifications { notifications in
      let matching = notifications.compactMap { notification in
        matchesResolved(
          identifier: notification.request.identifier,
          userInfo: notification.request.content.userInfo,
          resolved: resolved
        )
          ? notification.request.identifier
          : nil
      }
      if !matching.isEmpty { center.removeDeliveredNotifications(withIdentifiers: matching) }
      group.leave()
    }
    group.notify(queue: .global(qos: .userInitiated), execute: completion)
  }

  private static func matchesResolved(
    identifier: String,
    userInfo: [AnyHashable: Any],
    resolved: OpenedNotification
  ) -> Bool {
    if let data = userInfo["body"] as? [String: Any],
       data["serverId"] as? String == resolved.serverId {
      let dataRequestId = data["requestId"] as? String
      if let resolvedRequestId = resolved.requestId, let dataRequestId {
        return dataRequestId == resolvedRequestId
      }
      let dataKind = data["kind"] as? String ?? ""
      if dataRequestId == nil && !resolved.agentId.isEmpty && data["agentId"] as? String == resolved.agentId {
        return waitsForOwner(dataKind)
      }
    }
    guard let requestId = resolved.requestId, !requestId.isEmpty else { return false }
    if identifier.hasPrefix("\(appPrefix)\(resolved.serverId):") && identifier.contains(":\(requestId):") {
      return true
    }
    if identifier.hasPrefix("\(prefix)\(resolved.serverId):\(resolved.agentId):\(requestId):") {
      return true
    }
    return false
  }

  static func schedule(for notification: OpenedNotification, sound: UNNotificationSound?) {
    let center = UNUserNotificationCenter.current()
    let base: String
    if let requestId = notification.requestId, !requestId.isEmpty {
      base = "\(prefix)\(notification.serverId):\(notification.agentId):\(requestId)"
    } else {
      base = "\(prefix)\(notification.serverId):\(notification.agentId):\(notification.kind)"
    }
    let quiet = QuietHours.load(fileName: quietFile)
    var used = Set<Int>()
    for (index, offset) in offsets.enumerated() {
      var fireAt = Date().addingTimeInterval(offset)
      if let quiet { fireAt = quiet.after(fireAt) }
      let minute = Int(fireAt.timeIntervalSince1970 / 60)
      if used.contains(minute) { continue }
      used.insert(minute)
      let reminder = UNMutableNotificationContent()
      reminder.title = notification.title
      reminder.body = notification.body
      reminder.sound = sound
      reminder.categoryIdentifier = category
      reminder.threadIdentifier = notification.threadGroup
      if #available(iOS 15.0, *), offset >= 3600 { reminder.interruptionLevel = .timeSensitive }
      reminder.userInfo = ["body": notification.data]
      let interval = max(60, fireAt.timeIntervalSinceNow)
      let trigger = UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)
      center.add(UNNotificationRequest(identifier: "\(base):\(index)", content: reminder, trigger: trigger))
    }
  }
}

/// The owner's quiet hours, as the app writes them into the App Group (`needs-you-quiet.json`).
struct QuietHours {
  let start: Int
  let end: Int
  let timeZone: TimeZone

  static func load(fileName: String) -> QuietHours? {
    guard
      let group = Bundle.main.object(forInfoDictionaryKey: "OpenBotAppGroup") as? String,
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
      let data = try? Data(contentsOf: container.appendingPathComponent(fileName)),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      json["enabled"] as? Bool == true,
      let start = (json["start"] as? String).flatMap(minutes),
      let end = (json["end"] as? String).flatMap(minutes),
      start != end
    else { return nil }
    let zone = (json["timeZone"] as? String).flatMap(TimeZone.init(identifier:)) ?? TimeZone.current
    return QuietHours(start: start, end: end, timeZone: zone)
  }

  private static func minutes(_ clock: String) -> Int? {
    let parts = clock.split(separator: ":").compactMap { Int($0) }
    guard parts.count == 2, parts[0] < 24, parts[1] < 60 else { return nil }
    return parts[0] * 60 + parts[1]
  }

  /// `date`, or the end of the quiet hours that hold it.
  func after(_ date: Date) -> Date {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let parts = calendar.dateComponents([.hour, .minute], from: date)
    let minute = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    let inside = start < end ? (minute >= start && minute < end) : (minute >= start || minute < end)
    guard inside else { return date }
    let wait = (end - minute + 24 * 60) % (24 * 60)
    return date.addingTimeInterval(TimeInterval(wait * 60))
  }
}

struct OpenedNotification {
  let serverId: String
  let agentId: String
  let threadId: String?
  let kind: String
  let title: String
  let body: String
  let hasPreview: Bool
  /// Set when the phone has more than one server, so the notification says which one it is.
  let serverName: String?
  let channelId: String?
  let messageId: String?
  let requestId: String?

  var data: [String: Any] {
    var payload: [String: Any] = [
      "serverId": serverId,
      "agentId": agentId,
      "threadId": threadId as Any? ?? NSNull(),
      "kind": kind,
    ]
    if let channelId { payload["channelId"] = channelId }
    if let messageId { payload["messageId"] = messageId }
    if let requestId { payload["requestId"] = requestId }
    return payload
  }

  var threadGroup: String {
    if let channelId, !channelId.isEmpty { return "\(serverId)/channel/\(channelId)" }
    if !agentId.isEmpty { return "\(serverId)/\(agentId)" }
    return serverId
  }
}

/// Stores sealed reply pushes with previews in the App Group so the app can render them immediately on open.
enum PushInbox {
  private static let folder = "push-notification-inbox"
  private static let maxEntries = 20
  private static let maxAgeMs: Int64 = 24 * 60 * 60 * 1000

  static func store(id: String, serverId: String, sealed: String) {
    guard
      let group = Bundle.main.object(forInfoDictionaryKey: "OpenBotAppGroup") as? String,
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    else { return }
    let directory = container.appendingPathComponent(folder, isDirectory: true)
    let fm = FileManager.default
    do {
      try fm.createDirectory(at: directory, withIntermediateDirectories: true)
      let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
      let safeId = id.unicodeScalars.map { CharacterSet.alphanumerics.contains($0) ? String($0) : "_" }.joined()
      let trimmedId = String(safeId.prefix(48))
      let fileName = "\(nowMs)-\(trimmedId.isEmpty ? UUID().uuidString : trimmedId).json"
      let payload: [String: Any] = [
        "version": 1,
        "id": id,
        "serverId": serverId,
        "sealed": sealed,
        "receivedAt": nowMs,
      ]
      let data = try JSONSerialization.data(withJSONObject: payload)
      let fileURL = directory.appendingPathComponent(fileName)
      try data.write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      prune(in: directory, nowMs: nowMs)
    } catch {
      return
    }
  }

  private static func prune(in directory: URL, nowMs: Int64) {
    let fm = FileManager.default
    guard let files = try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else { return }
    let jsonFiles = files.filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    let cutoff = nowMs - maxAgeMs
    var kept: [URL] = []
    for file in jsonFiles {
      let stamp = file.deletingPathExtension().lastPathComponent.split(separator: "-").first.flatMap { Int64($0) }
      if let stamp, stamp < cutoff {
        try? fm.removeItem(at: file)
      } else {
        kept.append(file)
      }
    }
    if kept.count > maxEntries {
      for file in kept.prefix(kept.count - maxEntries) {
        try? fm.removeItem(at: file)
      }
    }
  }
}

enum SealedNotification {
  private static let nonceBytes = 16
  private static let tagBytes = 16
  private static let blockBytes = 32
  private static let keysFile = "push-notifications.json"

  static func open(_ sealed: String) -> OpenedNotification? {
    let servers = loadServers()
    guard let bytes = decodeBase64URL(sealed), bytes.count > nonceBytes + tagBytes else { return nil }
    let body = Array(bytes[0..<(bytes.count - tagBytes)])
    let tag = Array(bytes[(bytes.count - tagBytes)...])
    let nonce = Array(body[0..<nonceBytes])
    let cipher = Array(body[nonceBytes...])
    for server in servers {
      let expected = Array(HMAC<SHA256>.authenticationCode(for: body, using: server.tag)).prefix(tagBytes)
      guard constantTimeEqual(Array(expected), tag) else { continue }
      var plain = [UInt8]()
      plain.reserveCapacity(cipher.count)
      var counter: UInt32 = 0
      var offset = 0
      while offset < cipher.count {
        let block = nonce + withUnsafeBytes(of: counter.bigEndian) { Array($0) }
        let stream = Array(HMAC<SHA256>.authenticationCode(for: block, using: server.seal))
        for index in 0..<min(blockBytes, cipher.count - offset) {
          plain.append(cipher[offset + index] ^ stream[index])
        }
        offset += blockBytes
        counter += 1
      }
      guard
        let json = try? JSONSerialization.jsonObject(with: Data(plain)) as? [String: Any],
        // A host seals with the keys of its own server only, so it cannot speak for another one.
        json["serverId"] as? String == server.serverId,
        let agentId = json["agentId"] as? String,
        let kind = json["kind"] as? String,
        let title = json["title"] as? String,
        let text = json["body"] as? String
      else { return nil }
      let previewText = json["previewText"] as? String
      return OpenedNotification(
        serverId: server.serverId,
        agentId: agentId,
        threadId: json["threadId"] as? String,
        kind: kind,
        title: title,
        body: text,
        hasPreview: previewText != nil && !(previewText?.isEmpty ?? true),
        serverName: servers.count > 1 ? server.name : nil,
        channelId: json["channelId"] as? String,
        messageId: json["messageId"] as? String,
        requestId: json["requestId"] as? String
      )
    }
    return nil
  }

  private struct ServerKeys {
    let serverId: String
    let name: String
    let seal: SymmetricKey
    let tag: SymmetricKey
  }

  private static func loadServers() -> [ServerKeys] {
    guard
      let group = Bundle.main.object(forInfoDictionaryKey: "OpenBotAppGroup") as? String,
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group),
      let data = try? Data(contentsOf: container.appendingPathComponent(keysFile)),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      json["version"] as? Int == 1,
      let servers = json["servers"] as? [[String: Any]]
    else { return [] }
    return servers.compactMap { server in
      guard
        let serverId = server["serverId"] as? String,
        let name = server["name"] as? String,
        let seal = (server["seal"] as? String).flatMap(decodeBase64URL),
        let tag = (server["tag"] as? String).flatMap(decodeBase64URL)
      else { return nil }
      return ServerKeys(serverId: serverId, name: name, seal: SymmetricKey(data: seal), tag: SymmetricKey(data: tag))
    }
  }

  private static func decodeBase64URL(_ value: String) -> [UInt8]? {
    var base64 = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while base64.count % 4 != 0 { base64.append("=") }
    return Data(base64Encoded: base64).map { Array($0) }
  }

  private static func constantTimeEqual(_ left: [UInt8], _ right: [UInt8]) -> Bool {
    guard left.count == right.count else { return false }
    var difference: UInt8 = 0
    for index in 0..<left.count { difference |= left[index] ^ right[index] }
    return difference == 0
  }
}
