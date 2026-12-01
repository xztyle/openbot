### Added

- `attention-items-v1` now preserves `decision` and `options` on decision cards for remote web and
  mobile clients without breaking older clients.
- Phone push notifications now enforce quiet hours, focus mode, per-conversation notification bells,
  per-agent noise (including hourly digests), channel mentions/DMs/followed threads, Motion waiting
  tickets, away digests, held bundles, and urgent owner alerts.
- Home Assistant relay now forwards privacy-safe (counts and category only) owner alerts and away
  summaries.
- Live Activity pushes now include the Needs you count footer, and hosts send silent
  `push-silent-clear-v1` pushes when waiting items are answered elsewhere.
