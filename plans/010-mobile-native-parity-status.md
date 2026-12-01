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
| 0.4 | Added shared `packages/team-client/src/chat-action-marker.ts` (`classifyConversationMarker`, `isCancelledByUser`), wired `src/renderer/src/app-message-projection.ts`, projected system markers and cancelled user queue rows in `apps/mobile/src/features/chat/model/chat-messages.ts`, and rendered them in `chat-system-marker.tsx` / `chat-message-list.tsx`. | 57bb407d1 | `scripts/mobile-phase0-correctness-e2e.ts`, pre-commit typechecks + Biome |
| 0.5 | Moved `portfolio-port.ts` (`chatCardOf`, `hostPortfolioCalls`) to `packages/team-client/src/portfolio-port.ts` (re-exported in renderer), stripped `[card:<uuid>]` into `cardId`, added `chat-portfolio-card.tsx` (batched `/cards` + `/cards/answer`, gated on `fork-host-v1`), and added `memberMention` / `channelMention` tokenizers and chips in `chat-markdown-parser.ts` / `chat-markdown.tsx`. | 57bb407d1 | `scripts/mobile-phase0-correctness-e2e.ts`, pre-commit typechecks + Biome |
| 0.9 (rest) | Added `failedTurnsByServer` in `live-workspace-store.ts`, populated from `runtime-snapshot.failedTurns` and `turn-completed`, exposed `useAgentFailedTurn`, failed badge in `agent-list-row.tsx`, and dismissible banner in `chat-error-banner.tsx` / `agent-chat-view.tsx`. | 57bb407d1 | `scripts/mobile-phase0-correctness-e2e.ts`, pre-commit typechecks + Biome |
| 0.11 | Added `hostRestartByServer`, `providerStatusByServer`, `conversationErrorsByServer`, `serverErrorsByServer`, and `inputEscalationsByServer` to `live-workspace-store.ts`; handled `host-restart`, `status`, `error`, and `agent-input-escalations-changed` in `mobile-workspace-context.tsx`; updated `connection-status.tsx` and `chat-error-banner.tsx`. | 57bb407d1 | `scripts/mobile-phase0-correctness-e2e.ts`, pre-commit typechecks + Biome |
| 0.12 (rest) | Hardened `minuteOfDay` (`needs-you-reminders.ts`) and `partsFormat`/`wallClock` (`routine-calendar-dates.ts`) for Hermes `Intl.DateTimeFormat` fallbacks (`hourCycle: "h23"` -> `hour12: false`, normalize `24 % 24`). | 57bb407d1 | `scripts/mobile-phase0-correctness-e2e.ts` (**not yet tried on a device**) |
| 0.13 | Logged swallowed failures to `supportLog.add("warn", ...)` in `use-push-notifications.ts`, `use-live-activity.ts`, and `mobile-workspace-context.tsx`; localized decode errors in `workspace-records.ts` and `conversation.ts` with `sourceText("error.remote.*")`. | 57bb407d1 | `i18n` check + pre-commit typechecks + Biome |
| 1.1 | Widened `RemoteAgent`, `MobileAgent`, `decodeAgent`, `projectAgent`, and `updateAgentPayload` (`workspace-records.ts`, `workspace-types.ts`) with `threadId`, `faceStyle`, `faceSeed`, `faceSkin`, `background`, `reportsToAgentId`, `createdBy`, `modelPolicy`, `playbookRole`, and `sleepingSince`. | 9055ade79 | pre-commit typechecks + Biome |
| 1.2 | Exposed memoized `channelsApi(serverId): TeamChannelsApi` on `MobileWorkspaceContextValue` backed by `teamChannelsApi` with live `WORKSPACE_CAPABILITY` checks. | 9055ade79 | `scripts/mobile-phase1-foundations-e2e.ts`, pre-commit typechecks |
| 1.3 | Moved pure ports (`efficiency-port`, `trust-port`, `untrusted-port`, `storage-hygiene-port`, `browser-profiles-port`) and workflow decoding (`workflow-client`) to `packages/team-client` (re-exported by renderer/main), and added `host-feature-clients.ts` and unified `provider-admin-client.ts`. | 9055ade79 | `team-client` + `renderer` + `node` typechecks, Biome |
| 1.4 | Spread 17 owner-facing i18n modules (`workspace`, `uiBlock`, `efficiency`, `insight`, `trust`, `portfolio`, `vault`, `secrets`, `storageHygiene`, `backups`, `workflow`, `agentSettings`, `connector`, `mcp`, `provider`, `billing`, `files`) into all 12 `packages/i18n/src/messages/<locale>/mobile.ts` aggregators (lazy-loaded on native). | 9055ade79 | `typecheck:i18n`, `scripts/mobile-phase1-foundations-e2e.ts` |
| 1.5 | Added `packages/team-client/src/device-storage-port.ts` (`createDeviceSeenStore`, `createMemoryKeyValuePort`) and `apps/mobile/src/shared/lib/device-seen-storage.ts` (`mobileDeviceSeenStore`, `useDeviceSeenIds`) backed by `expo-file-system`. | 9055ade79 | `scripts/mobile-phase1-foundations-e2e.ts`, Biome |
| 1.6 | Added `packages/team-client/src/foreground-poller.ts` (`createForegroundPoller`) and `apps/mobile/src/shared/lib/use-foreground-poll.ts` (`useForegroundPoll`, `POLL_INTERVALS_MS`). | 9055ade79 | `scripts/mobile-phase1-foundations-e2e.ts`, Biome |
| H4 | Updated `packages/contracts/src/team-protocol/attention-items-v1.ts` to decode and preserve optional `decision` and `options` (backward-compatible on `fork-host-v1`). | 29af19d8e | `scripts/host-mobile-push-parity-e2e.ts`, all 15 workspace typechecks |
| H1–H3 | Wired `workspace` (`notifyLevel`, `agentNoise` + hourly digests, channel mentions/DMs/followed threads) and `away` (quiet hours + focus) into `PushNotificationService`; added `notifyTicket` and `notifyOwner`; added privacy-safe `alertNotification` and `awaySummaryNotification` to `HomeAssistantRelay` and `notification.ts` in all 12 locales; widened `push-notification-seal.ts`. | 29af19d8e | `scripts/host-mobile-push-parity-e2e.ts`, all 15 workspace typechecks + Biome |
| H7 | Added Needs you count footer in `src/main/live-activity-push.ts`; added `push-silent-clear-v1` capability + `silent?: true` on APNs/FCM relays (`apps/auth-api`) + answered-elsewhere silent clear in `PushNotificationService`, Android `OpenBotMessagingService.kt`, and `apps/mobile/app.json`. | 29af19d8e | `scripts/host-mobile-push-parity-e2e.ts`, all 15 workspace typechecks + Biome (**Android Kotlin not Gradle-compiled locally**) |
| 2.1–2.8 | Added shared `workspace-spaces-state.ts` and `workspace-sidebar-state.ts` in `packages/team-client`, wired `MobileSpacesStore` and `MobileSidebarStore` into `mobile-workspace-context.tsx` (including `workspace-spaces-changed` / `workspace-sidebar-changed`, one-time local pin -> Starred migration, `hostCreateAgentInSpace`, and `place-channel` on channel create). Built `NativeTabs` (`today`, `chat`, `agents`, `inbox`, `more`), Space Switcher & Admin `formSheet` (`create`/`edit`/`reorder`/`move`/`sleep`/`delete` with `moveTo`), synced Chat tab (Starred, custom sections, Channels, DMs, sort/show, collapse, mute/notify, read/unread), non-fork fallback to `ConnectedScreen`, and updated external routing with `followConversation`. | abfab2c1f | `scripts/mobile-phase2-spaces-sidebar-e2e.ts`, pre-commit typechecks + Biome (**device UI check still open**) |
| 3.1–3.14 | Extracted `decision-queue.ts`, `owner-away.ts`, `teammate-requests.ts`, `ui-block-helpers.ts`, and `today-helpers.ts` to `packages/team-client`. Built unified 6-source `useDecisionQueue` + Today tab (`TodayDecisionCard`, working agents with Stop + `TicketChip`, briefing, shipped artifacts), native `ui-blocks` cards (`UiBlockPrompt`, `UiDecisionBlock`, `UiConfirmBlock` + Reanimated `UiHoldButton`, `UiQuickReplies`, `UiChoiceBlock`, `UiFormBlock`), approval card parity (`plainTrustAction`, collapsed tech details, Always allow, readable mail drafts), `TeammateRequestCard`, pinned-card parity (inline reply/ask, Dismiss, Open in Motion, tech details, stacked tickets), Owner Away (Focus menu, quiet hours settings sheet, active ping, Welcome back, When you're back), Decided by agents + Your interventions, app icon badge + host-only waiting rows, per-conversation bell + per-agent noise, Motion events admin sheet, MCP sign-in chat card + sign-in-blocked takeover, and Android `QuietHours.kt`. | fc098a587 | `scripts/mobile-phase3-decisions-e2e.ts`, pre-commit typechecks + Biome (**device & Android Gradle checks still open**) |
| 4.1–4.12 | Extracted `workspace-channel-model.ts`, `workspace-agent-work.ts`, `workspace-search-query.ts`, `workspace-frecency.ts`, `workspace-location.ts`, `workspace-drafts-store.ts`, and `workspace-mention-draft.ts` to `packages/team-client`. Wired in-place `channel-message`, `channel-message-removed`, `channel-typing`, `workspace-read-state-changed`, and `workspace-saved-changed`; reactions, human/external authors, edited/deleted marks, thread follow/read/`alsoToChannel`, `ChannelTypingBar`, `ChannelStepTrail`, message actions (edit/delete/unread/pin/save/copy-link), extended `@`/`#` mentions + persisted drafts, agent-chat rendering parity (`agentNote`, condensed "show original", restated result filtering, `ChatProgressFold`, `ChatSubagentsCard`, inline voice recordings), tabbed `ChannelDetailsScreen` (About/Members/Pins/Integrations/Decisions/Settings + Discord bridge), `BrowseChannelsScreen`, channel create with visibility/people/space, `NewMessageScreen` (DM/group), full `InboxTabScreen` (Activity/Unreads/Threads/Later/Drafts & sent/DMs), `WorkspaceSearchScreen`, `JumpToScreen` with frecency, and `/app/...` / `openbot://workspace/...` / `#ws=...` deep links with space switching. | 980daab3b | `scripts/mobile-phase4-channels-e2e.ts`, pre-commit typechecks + Biome (**device UI check still open**) |
| 5.1–5.10 | Built all Business views under `apps/mobile/src/features/business/` and `/business/*` routes wired from `MoreTabScreen` and workspace deep links: Money & Insight (`money-insight-screen.tsx`), simplified Loops (`loops-screen.tsx`), Fleet + Why is this slow (`fleet-screen.tsx`), Org chart tree + cycle-safe manager picker + team sleep (`org-chart-screen.tsx`), Reviews/Playbooks/Learned/Learning/Knowledge (`reviews-knowledge-screen.tsx`), Agent settings history + rollback + Forget this chat (`agent-history-screen.tsx`), Artifacts grid + Between agents read-only (`artifacts-screen.tsx`), simplified Portfolio (`portfolio-screen.tsx`), Trust read + CSV export + Guardrail resume + Failover (`trust-screen.tsx`), and simplified Untrusted / Restricted access (`untrusted-agents-screen.tsx`). | 03d1b1554 | `scripts/mobile-phase5-business-e2e.ts`, pre-commit typechecks + Biome (**device UI check still open**) |
| 6.1–6.13 | Upgraded `edit-agent-screen.tsx` (space, manager, model policy, sleep, playbook role, background, task limit, browser profile, backup models, channel defaults, weekly review, memory tidy), `add-agent-screen.tsx` (zip import + suggestions), `agent-event-checks.tsx` (edit/delete/templates), routine run history + webhook test event; added `workflows-screen.tsx` (Workflows + Routine flows), `agent-files.tsx` (workspace + space shared folders + host renditions), `server-storage-screen.tsx` (disk free/total + storage hygiene), `server-backups-screen.tsx` (local backups + owner typed-confirm restore + cloud backups), `browser-screen.tsx` (take/give back control + back/forward/stop) + `browser-profiles-screen.tsx`; fixed Bitwarden, added Google Flow, Discord roles/channels, MCP OAuth app & chat grants, `server-connector-access-screen.tsx`, `server-mailboxes-screen.tsx`, unified `providers-v8` multi-account/pool/usage-reset/MiniMax vault key; added biometric-gated `secrets-vault-screen.tsx`, `server-workspace-settings-screen.tsx` + turn limits, Members search, Invite SVG QR code, and `server-billing-screen.tsx`. | pending commit | `scripts/mobile-phase6-admin-e2e.ts`, pre-commit typechecks + Biome (**device UI check still open**) |

Release notes: `changelog.d/capability-lists.md`, `changelog.d/event-stream-skip.md`,
`changelog.d/mobile-push-parity.md`, `apps/mobile/changelog.d/capability-lists.md`,
`apps/mobile/changelog.d/channel-threads.md`, `apps/mobile/changelog.d/phase0-correctness.md`,
`apps/mobile/changelog.d/phase1-foundations.md`, `apps/mobile/changelog.d/mobile-push-parity.md`,
`apps/mobile/changelog.d/phase2-navigation-spaces.md`, `apps/mobile/changelog.d/phase3-decisions-attention.md`,
`apps/mobile/changelog.d/phase4-channels-inbox.md`, `apps/mobile/changelog.d/phase5-business-views.md`,
`apps/mobile/changelog.d/phase6-agents-automation-settings.md`.

## Left in Phases 0–6 and Host Changes (H1–H7)

None in code. Device/Gradle/relay-deploy checks remain (see Open checks below).

## Left after Phase 6

- Phase 7 of the plan (7.1 Atelier themes + fonts, 7.2 Atelier faces): starting next.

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
