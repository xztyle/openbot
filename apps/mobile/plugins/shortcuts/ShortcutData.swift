import Foundation
import UIKit

/// What the app wrote for the shortcuts (`src/features/shortcuts/model/shortcut-directory.ts`): the
/// agents, the agent that gets shortcut calls and messages, the app lock, and the text of the cards
/// in the app's language. The intents read it, because they run without JavaScript.
struct ShortcutDirectory: Decodable {
  struct Agent: Decodable, Identifiable {
    let serverId: String
    let id: String
    let name: String
    /// The name of the agent's server, which the list shows under the agent.
    let server: String
    /// The agent's picture, a file in the shortcut avatar folder of the App Group.
    let avatar: String?
  }

  let version: Int
  let apiUrl: String
  let userId: String
  /// The app lock is on. A shortcut then opens the app, which asks for the lock.
  let locked: Bool
  /// The agent that gets the actions of the shortcuts. Null until the user chooses one.
  let agent: Agent?
  let agents: [Agent]
  let text: [String: String]
  /// The app's accent color, as `#rrggbb`.
  let accent: String

  private static let appGroup = "group.com.delynith.atelier"
  private static let directoryFile = "shortcuts.json"
  private static let avatarFolder = "shortcut-avatars"

  private static var container: URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)
  }

  /// Nil when the app wrote no file: no session, or the app has not opened since it got shortcuts.
  static func read() -> ShortcutDirectory? {
    guard let file = container?.appendingPathComponent(directoryFile),
      let data = try? Data(contentsOf: file),
      let directory = try? JSONDecoder().decode(ShortcutDirectory.self, from: data),
      directory.version == 2
    else { return nil }
    return directory
  }

  func agent(id: String, serverId: String) -> Agent? {
    ([agent].compactMap { $0 } + agents).first { $0.id == id && $0.serverId == serverId }
  }

  static func avatar(_ name: String?) -> UIImage? {
    guard let name, !name.isEmpty, let folder = container?.appendingPathComponent(avatarFolder) else { return nil }
    return UIImage(contentsOfFile: folder.appendingPathComponent(name).path)
  }
}

/// The text of the cards. The app writes these keys in its language. English shows only when the
/// app wrote no file, so there is no language to read.
enum ShortcutText {
  static let fallback: [String: String] = [
    "mobile.settings.shortcuts.card.agents": "Agents",
    "mobile.settings.shortcuts.card.noAgents": "No agents yet",
    "mobile.settings.shortcuts.card.setUp.title": "Open Atelier to set up shortcuts",
    "mobile.settings.shortcuts.card.setUp.action": "Open Atelier",
    "mobile.settings.shortcuts.card.noAgent.title": "Choose an agent for shortcuts",
    "mobile.settings.shortcuts.card.noAgent.detail": "Shortcuts send to one agent.",
    "mobile.settings.shortcuts.card.noAgent.action": "Choose agent",
    "mobile.settings.shortcuts.card.locked.title": "Atelier is locked",
    "mobile.settings.shortcuts.card.locked.action": "Open Atelier",
    "mobile.settings.shortcuts.card.message": "Message {name}",
    "mobile.settings.shortcuts.card.messagePrompt": "Message to {name}",
    "mobile.settings.shortcuts.card.talk": "Talk to {name}",
    "mobile.settings.shortcuts.send.sent": "Sent",
    "mobile.settings.shortcuts.send.failed": "Could not send in the background",
    "mobile.settings.shortcuts.send.unconfirmed": "Could not confirm delivery",
    "mobile.settings.shortcuts.send.inApp": "Send in Atelier",
    "mobile.settings.shortcuts.send.openChat": "Open chat",
    "mobile.settings.shortcuts.voice.failed": "Atelier could not start the voice conversation.",
    "mobile.settings.shortcuts.voice.noVoice": "Set up the voice conversation in Atelier Settings > Voice.",
    "mobile.chat.liveVoice.phase.starting": "Starting",
    "mobile.chat.liveVoice.ended": "Voice conversation ended",
  ]

  static func text(_ key: String, in directory: ShortcutDirectory?) -> String {
    if let value = directory?.text[key], !value.isEmpty { return value }
    return fallback[key] ?? ""
  }

  static func text(_ key: String, in directory: ShortcutDirectory?, name: String) -> String {
    text(key, in: directory).replacingOccurrences(of: "{name}", with: name)
  }
}

/// Makes the JSON text of a request to JavaScript.
func shortcutPayload(_ value: [String: String]) -> String {
  guard let data = try? JSONSerialization.data(withJSONObject: value),
    let text = String(data: data, encoding: .utf8)
  else { return "{}" }
  return text
}
