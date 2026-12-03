### Changed

- Store the cached Signal address in app storage and clear it on sign-out so opening the app connects to Signal while the session is prepared.
- Check for a frozen connection on every return to active state before resuming, and send small unread and list reads right after the open chat while larger panels wait.
