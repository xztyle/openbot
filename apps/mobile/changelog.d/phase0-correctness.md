### Added

- Agent chats now show system notices (model switches, received emails, Motion updates, event checks,
  memory updates, skill and site changes) and user-cancelled queued messages.
- Portfolio cards (`[card:<uuid>]`) render inline as interactive cards on supported servers, and
  member and channel mentions render cleanly instead of raw markers.
- Failed turns after reconnect, host updates, and provider or server errors now appear clearly with
  collapsed technical details.

### Fixed

- Previously silent push registration, Live Activity, and event reload failures now log to the
  support log, and remote decode errors use localized messages.
- Hardened time-zone formatting for reminders and routine calendar dates on Hermes.
