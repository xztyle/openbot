### Added

- You can install the iPhone app on your own phone with a free Apple ID. Such a build lasts 7 days
  and gets no notifications from the server, but the app's own reminders and the Live Activity
  still work while the app keeps them current.

### Fixed

- The iPhone app builds on a Mac. Before, Xcode could not open the project, because the Live
  Activity and the share extension shared one settings file.
- The iPhone app opens on its first screen. Before, each start and each `atelier://` link showed
  "Link unavailable", because the app knew only its old `openbot://` address.
- Approve, Decline, Accept and Send back on a pinned card send your answer. Before, each one failed
  with "Your answer was not sent", and the agent never got it.
