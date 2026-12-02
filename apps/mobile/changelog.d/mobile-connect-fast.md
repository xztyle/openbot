### Changed

- The app starts from the saved session, settings, and local copy without waiting on startup checks,
  so the server list, channels, and recent channel messages show at once with a short fade.
- The app reconnects quietly in the background without showing a Reconnecting bar, and keeps
  background refreshes behind the open chat.
- Tapping a message or Needs you notification opens the chat from the local copy at once instead of
  waiting for the channel list.
