# Plan 010 status: handover

Status on 2026-12-01. Read [010-mobile-native-parity.md](010-mobile-native-parity.md) first. This file
says what is done, how it was checked, and what is left. All commits go straight to `main` (owner's
rule); there are no feature branches.

## Owner decisions

- Host changes H1–H7: allowed.
- Defaults taken, which the owner can reverse: Needs you becomes the Today tab; Starred replaces the
  phone's local pins (move local pins into Starred once); the desktop-only list stays as written.

## Done

| Item | What changed | Commit | Checked by |
| --- | --- | --- | --- |
| Plan | Plan 010 written | 5ad4f03ca | — |
| H6 | New capability `capability-lists-v1` (`packages/contracts/src/team-protocol/capability-lists-v1.ts`). Peers that list it send up to 256 capabilities and an 8 KB header. Every other peer gets only `CLASSIC_CAPABILITIES` (the 120 of today plus the flag). Clients use `teamCapabilitiesForHost` and `decodeTeamProtocolSupportWide`. | 6bcee8024 | `scripts/team-api-capability-lists-e2e.ts` (HTTP), new step in `scripts/team-api-legacy-clients-e2e.ts` (WebRTC) |
| H5 | `readOptionalTeamEvent` in `optional-events.ts`. Phone/web (`remote-peer.ts`) and desktop (`team-webrtc-client-transport.ts`, `remote-server-event-stream.ts`) acknowledge and skip a malformed optional event instead of dropping the stream. Core events stay strict. | 2bf2b6e67 | new scenario in `scripts/remote-heartbeat-e2e.ts` |
| 0.14 | `REMOTE_PEER_PROTOCOLS` (3–8) in `remote-peer.ts`, used by the phone and the web compatibility checks. | 2bf2b6e67 | type checks |
| 0.3 | `hostRefusal` moved to `packages/team-client/src/host-refusal.ts`; the phone transport and DOM bridge show the host's reason for a 4xx. | 2bf2b6e67, 77dc465b6 | type checks |
| 0.2 | Threads on the phone: reply count under a channel message (`chat-thread-replies.tsx`), route `channel-thread/[channelId]` (same screen as the channel, with `rootId`), Reply opens the thread on hosts with `workspace-v1`, thread pages live in `MobileChannelStore` (`threads`, `observeThread`, `olderThread`), thread replies go to `WORKSPACE_ROUTES.command`, outbox keeps `threadRootId`. | 77dc465b6 | `scripts/mobile-channel-threads-e2e.ts`; simulator against the real server (bridge-test: reply posted, "1 reply" shown, thread opens) |
| 0.8 | `mergeLatestChannelPage` joins pages by overlap (thread replies leave sequence gaps); per-channel `pageErrors`. | 77dc465b6 | same E2E; proven to fail with the old rule (106 → 100 messages) |
| 0.6 | Multi-select questions: ticks and a Send button on the card; composer answer adds the ticked options. | 77dc465b6 | phone type check only; **not tried on a device** |
| 0.7 | Needs you reminders for every server, quiet hours read per server, reminders of a server whose list has not come are kept, a reminder button of another server switches to it. | 77dc465b6 | phone type check only |
| 0.9 (part) | `browser-takeover-resolved` clears the agent's "waiting" row. | 77dc465b6 | type check |
| 0.10 | An unreadable agent is left out (logged to the support log), not the whole list; model ids of a newer host are kept. | 77dc465b6 | type check |
| 0.12 (part) | `toReversed()` replaced in `composer-lists.ts`. | 77dc465b6 | — |
| 0.1 | No change needed: every host request id is a random UUID since 0875ae916 (`app-server-client.ts`, `pending-server-requests.ts`, takeovers). Approvals cannot collide on a current host. | — | code read |
| 0.4 | Added shared `packages/team-client/src/chat-action-marker.ts` (`classifyConversationMarker`, `isCancelledByUser`), wired `src/renderer/src/app-message-projection.ts`, projected system markers and cancelled user queue rows in `apps/mobile/src/features/chat/model/chat-messages.ts`, and rendered them in `chat-system-marker.tsx` / `chat-message-list.tsx`. | pending commit | `scripts/mobile-phase0-correctness-e2e.ts`, `team-client` + `renderer` + `i18n` typechecks, Biome |
| 0.5 | Moved `portfolio-port.ts` (`chatCardOf`, `hostPortfolioCalls`) to `packages/team-client/src/portfolio-port.ts` (re-exported in renderer), stripped `[card:<uuid>]` into `cardId`, added `chat-portfolio-card.tsx` (batched `/cards` + `/cards/answer`, gated on `fork-host-v1`), and added `memberMention` / `channelMention` tokenizers and chips in `chat-markdown-parser.ts` / `chat-markdown.tsx`. | pending commit | `scripts/mobile-phase0-correctness-e2e.ts`, `team-client` + `renderer` + `i18n` typechecks, Biome |
| 0.9 (rest) | Added `failedTurnsByServer` in `live-workspace-store.ts`, populated from `runtime-snapshot.failedTurns` and `turn-completed`, exposed `useAgentFailedTurn`, failed badge in `agent-list-row.tsx`, and dismissible banner in `chat-error-banner.tsx` / `agent-chat-view.tsx`. | pending commit | `scripts/mobile-phase0-correctness-e2e.ts`, Biome |
| 0.11 | Added `hostRestartByServer`, `providerStatusByServer`, `conversationErrorsByServer`, `serverErrorsByServer`, and `inputEscalationsByServer` to `live-workspace-store.ts`; handled `host-restart`, `status`, `error`, and `agent-input-escalations-changed` in `mobile-workspace-context.tsx`; updated `connection-status.tsx` and `chat-error-banner.tsx`. | pending commit | `scripts/mobile-phase0-correctness-e2e.ts`, Biome |
| 0.12 (rest) | Hardened `minuteOfDay` (`needs-you-reminders.ts`) and `partsFormat`/`wallClock` (`routine-calendar-dates.ts`) for Hermes `Intl.DateTimeFormat` fallbacks (`hourCycle: "h23"` -> `hour12: false`, normalize `24 % 24`). | pending commit | `scripts/mobile-phase0-correctness-e2e.ts` (**not yet tried on a device**) |
| 0.13 | Logged swallowed failures to `supportLog.add("warn", ...)` in `use-push-notifications.ts`, `use-live-activity.ts`, and `mobile-workspace-context.tsx`; localized decode errors in `workspace-records.ts` and `conversation.ts` with `sourceText("error.remote.*")`. | pending commit | `i18n` check + typecheck, Biome |

Release notes: `changelog.d/capability-lists.md`, `changelog.d/event-stream-skip.md`,
`apps/mobile/changelog.d/capability-lists.md`, `apps/mobile/changelog.d/channel-threads.md`,
`apps/mobile/changelog.d/phase0-correctness.md`.

## Left in Phase 0

None in code. Only device checks remain (see Open checks below).

## Left after Phase 0

- Phases 1–7 of the plan: none started, except that `teamChannelsApi`-style routing (1.2) exists
  only for thread commands in `MobileChannelStore.command`.
- Host changes H1–H4 and H7: not started. Notes for H1: phone push kinds are in
  `src/main/push-notifications.ts` (`eventSubject`, line ~358: reply, failed, input, approval,
  browser). The sealed push content is a released contract read by the iOS notification service
  extension and Android, so new kinds need a capability that the phone registers with, and the Home
  Assistant relay (`src/main/home-assistant-*.ts`) needs the same kinds.

## Open checks and loose ends

- Device check of multi-select (0.6), reminders across servers (0.7) and the takeover wait (0.9).
- Polish: the last-reply time on the reply count uses the button label size; it can be smaller.
- A test thread reply now exists in the server's `bridge-test` channel ("Prueba de hilo desde el
  simulador…"). Delete it if unwanted.
- From earlier work: the owner should delete the "Atelier test (Mac)" Home Assistant token, and
  `~/.secrets/atelier/ha-token` on the Mac should go after the live tests. The server still needs a
  deploy of `main` with the Home Assistant relay settings (`docs/home-assistant.md`). HTTP/3 on the
  server's nginx stays off until the phone is checked on it. The old remote branches
  `mobile-mac-fixes` and `home-assistant-relay` still exist.

## How to work on the phone

- Simulator build (ad-hoc signing, so the keychain works), from `apps/mobile/ios`:
  `xcodebuild -workspace Atelier.xcworkspace -scheme Atelier -configuration Release -destination
  'generic/platform=iOS Simulator' -derivedDataPath <dir> CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual
  DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= CODE_SIGNING_ALLOWED=YES build`, then install
  `<dir>/Build/Products/Release-iphonesimulator/Atelier.app`. The JS bundle is built late in the
  build: do not edit phone files while it runs.
- The simulator "iPhone 17 Pro" is signed in to the owner's server. The simulator text action
  types ASCII only.
- The phone UI runs in Hermes (no Web Crypto); the WebRTC peer runs in a hidden DOM web view.
- Repo rules: narrow checks only (one `typecheck:*` project, Biome on changed files); E2E scripts,
  not unit tests; every `*-e2e.ts` runs on each deploy by itself; text through `@openbot/i18n` keys in
  all 12 languages.
