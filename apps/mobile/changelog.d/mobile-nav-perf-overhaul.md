### Changed

- Deduplicate stack routes with `getId` and centralized guarded navigation so rapid taps never open duplicate chats or screens.
- Move to a 3-tier navigation model with full-screen swipe-back from anywhere outside a message bubble, while keeping swipe-right on a bubble to reply and 1 swipe back to return to the main tabs.
- Speed up conversation opening and 152-agent navigation by staging initial iOS chat rows, switching chat queue restoration to async storage, rendering plain text by default with on-demand selection, caching rasterized Atelier avatar thumbnails, enabling Expo Router `<Activity>` on background tabs and occluded screens, deduplicating workspace/decision/unread selectors, and virtualizing long lists across tabs, sheets, and Business screens.
- Improve header fade clearance behind the Motion ticket chip in agent chats.
