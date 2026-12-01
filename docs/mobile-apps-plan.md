# Atelier mobile apps: plan

Status: 2026-12-01. iOS first, then Android, from one code base. The owner builds and installs both
apps from their MacBook (see [mobile-finish.md](mobile-finish.md)). Nothing is built or tested on the
server except typecheck and lint.

## Why

The owner misses approvals. Cards appear in the web client, but nothing on the phone tells them, and
sounds on the PC are easy to miss. The apps must:

- notify about agent messages, but only the ones the owner would see as unread (quiet DMs);
- remind again and again about every **Needs you item** until it is answered;
- show how many agents are working and how many items need the owner (iOS Live Activity, Android
  ongoing notification).

## Names

These names are used in the code, the docs and the owner's text:

| Name | What it is | In the code |
| --- | --- | --- |
| **Chat card** | A decision or approval card shown as a message in the conversation | `UiDecisionBlock` (web), ask_ui question prompts, tool approval cards (`chat-approval-card.tsx` on mobile) |
| **Pinned card** | The card pinned above an agent's chat, above the messages | `WorkspaceAgentWaits` (web, a Motion ticket strip); `PinnedCard` / `PinnedCards` (mobile, new) |
| **Needs you items** | Both together: everything waiting for the owner | the host's attention list (`agent-attention-changed`, `AgentAttentionItem`) |

The existing code had no fixed names: the web calls a pinned card a "ticket strip" or "wait", and a
chat card a "decision card" or "approval card". New code and comments use the names above. On the
phone, an agent's pinned cards sit at the end of its chat, above the composer: a phone chat opens at
the newest messages, so the top of the chat is old history the owner seldom sees.

## Decision: framework

Keep the existing Expo / React Native app (`apps/mobile`, Expo 58, RN 0.88). It already shares
`@openbot/contracts`, `@openbot/team-client` and `@openbot/i18n` with the web client and the host,
speaks the Team API over the same WebRTC connection (Signal plus TURN), and has working iOS push,
Android push, a Live Activity and a Notification Service Extension from upstream. Rewriting in Swift
or Kotlin would duplicate all of that and break the one-code-path rule.

Native code only where the OS requires it:

- **Swift**: the Live Activity widget (`expo-widgets`, already there) and the Notification Service
  Extension (`plugins/notification-service`), which now also adds action buttons and schedules
  reminders for Needs you items when the app is not running.
- **Kotlin**: the Firebase messaging service (`modules/android-notifications`), which does the same on
  Android. The ongoing "agents working" notification uses `expo-notifications` (sticky, Android only);
  a Kotlin foreground service is not needed while the app gets updates only when it runs (see Gaps).

## Architecture

- The app is a new frontend only: **no new backend, no new endpoint, no server change**. It uses the
  released Team API routes and events, Signal, TURN and the auth Worker as they are.
- Shared logic lives in packages, never in the app: the pinned card answers move from
  `src/renderer/src/features/workspace/workspace-ticket-answer.ts` into
  `@openbot/team-client/ticket-answers`, and both the web client and the app call that module.
  Needs you reminders are computed by `@openbot/team-client/needs-you-reminders` (pure functions,
  testable anywhere); the app only schedules what it returns.
- The Needs you list comes from the host's `agent-attention-changed` event (attention-items-v1, under
  `fork-host-v1`, which the shared client already advertises). The app keeps it per server in
  `LiveWorkspaceStore.attentionItems`.
- Answers use released routes: a chat card answers through `POST /v1/prompts/respond` (question forms)
  or the approval route; a pinned card sends the owner's message to the agent and the ticket answer
  through `respondToPrompt` with `answer` / `decision` / `verdict` fields, exactly as the web client.

## One server, log out to switch

- First screen: **server address** (prefilled `bots.delynith.com`), then the email and the code that
  the auth Worker of that address sends. The address is the account service of that server; the app
  remembers it with the session.
- The app shows that one server. Changing server is **Settings › Cambiar de servidor**: it signs out
  (ends the mobile session, removes push registrations and pending reminders) and returns to the first
  screen, where the owner types the other address. It is not a space switch.
- QR sign-in (Mobile Connect) still works: the code names its own account service.

## Notifications

### What the host already sends (no change)

The host's `PushNotificationService` relays sealed notifications through the auth Worker
(`/v2/remote/hosts/:hostId/notification` for APNs, `/android-notification` for FCM) when the phone is
away and the owner is not at a desktop or web client. Events: an agent finished, failed, asks a
question or a chat card (`prompt`), needs a tool approval (`approval`), or a browser step. The Worker
sends nothing until the APNs / FCM keys are set (see "What the owner must provide").

### Message notifications (quiet DMs)

The quiet-DMs rule says only owner-started turns are unread. The host's phone push does not know that
rule yet: at level "Everything" it would notify every finished turn, including agent-to-agent and
routine wakes. So the app registers at level **"Only what needs me"** by default (approvals, questions,
chat cards, browser steps). "Everything" stays a choice in the server's notification settings; it
includes agent-to-agent work. See Gap 1.

### Needs you reminders (repeat until answered)

- Every open Needs you item gets reminders: **5 min, 15 min, 30 min, 1 h, then every 2 h**, for up to
  24 h. Each reminder says how long the item has waited ("Lleva 1 h esperando").
- **Quiet hours**: the app reads the owner's quiet hours from `POST /v1/owner/away` (owner-away-v1)
  and moves any reminder inside them to the end of the quiet window. Focus mode is treated the same.
- Where they are scheduled:
  - while the app runs or wakes (foreground, a push tap): from the full list,
    reconciling it, so an item that is gone has its reminders removed;
  - when the app is not running: the Notification Service Extension (iOS) and the messaging service
    (Android) schedule a first series (5 min to 6 h) for an `approval`, `input` or `browser` push. The
    iOS one reads the quiet hours that the app writes into the App Group; the Android one does not
    yet (its reminders can ring in quiet hours until the app runs and replaces them).
- Answered elsewhere (web, PC): the next time the app runs, it removes reminders of items that are no
  longer in the list. Until then a reminder can still fire; tapping it opens the app, which shows that
  the item is done and removes the rest. See Gap 2.
- Reminders are local notifications, so they work with no extra server traffic, even offline.

### Action buttons

- **Pinned card** that asks for approval (`asks: "approval"`): **Aprobar** and **Rechazar**.
- **Escalated review**: **Aceptar** and **Devolver** (Devolver opens the Needs you list for the note).
- **Chat card**, tool approvals, and the first series from the extensions: **Abrir** only. A chat card can be a money decision (owner tier),
  and the phone does not know its amount before it opens, so it never answers from the lock screen.
- Every action button requires the device to be unlocked (iOS `authenticationRequired`, Android the
  same through `expo-notifications`) and opens the app, which sends the answer over its own
  connection. An answer is never sent by an extension.

### Live Activity (iOS) and ongoing notification (Android)

- The upstream Live Activity already shows the agents that work, a question or an approval with
  buttons, and replies. The app adds the **Needs you count** in its footer line ("3 esperan tu
  respuesta") while it publishes the activity itself.
- While the app is away, the host keeps updating the activity by push (`live-activity-push-v1`,
  existing). Those updates show the working agents and requests from the runtime snapshot; the Needs
  you count there is the snapshot's own, not the full list. See Gap 3.
- Android has no Live Activity. The app keeps one **ongoing (sticky, silent) notification**,
  "Agentes trabajando: N · Te necesitan: M", while it runs or is in the background with a live
  connection, and removes it when nothing works and nothing waits. It does not update after Android
  stops the app (Gap 5).

## Zero Trust

`bots.delynith.com` is one Cloudflare Access application for the whole host name: a bypass for the
server's IP and an allow policy for the owner's two emails through the identity provider. A browser
logs in to Access once and gets a cookie. A native app cannot: every request it makes to the auth
Worker would be redirected to the Access login page.

What the app calls:

| Host name | Paths | Behind Access? |
| --- | --- | --- |
| `bots.delynith.com` (auth Worker) | `/v1/auth/email/start`, `/v1/mobile-auth/*`, `/v1/me/*`, `/v2/remote/*` (directory, tickets, sessions, invites, server logo) | **Yes**: blocks the app |
| `signal.delynith.com` | `wss://…/v1/signal` (WebRTC signalling) | No |
| `turn.delynith.com` | TURN relay, UDP/TCP | No (not proxied) |
| `api.push.apple.com`, `fcm.googleapis.com` | used by the Worker, not the app | n/a |

The host also calls `/v2/remote/hosts/:hostId/notification` and `/live-activity` from the server's IP,
which the bypass policy already lets through.

**Recommendation**: keep Access for the web client, and add a second, more specific Access application
that **bypasses** only the API paths above. Access picks the most specific path, so the web client's
pages and everything else stay behind the login. These paths have their own authentication: email
code sign-in limited to `AUTH_ALLOWED_EMAILS` (the owner's two addresses), rate limits, and bearer
sessions. Service tokens are not recommended: the secret would have to ship inside the app, where
anyone with the app file can read it.

The exact change, for the owner and the operator to apply (Zero Trust › Access › Applications › Add
an application › Self-hosted):

- Name: `Atelier app API (bypass)`
- Session duration: 24 h (unused by bypass)
- Public hostnames, all on `bots.delynith.com`, one row per path:
  `v1/auth/email/*`, `v1/mobile-auth/*`, `v1/me/*`, `v2/remote/*`
- Policy: name `Atelier app`, action **Bypass**, include **Everyone**.
- Leave "Private OpenBot" as it is.
- Check afterwards: `curl -s -o /dev/null -w '%{http_code}' -X POST https://bots.delynith.com/v1/auth/email/start`
  from a phone network answers `400` (the Worker), not `302` (Access).

If the owner prefers to turn Access off for the whole host, the same paths are already protected by
the Worker; the web pages would then be public (the sign-in still needs an allowed email).

## What the owner must provide

1. **Apple Developer Program** membership (99 USD/year), for the bundle id, push and Live Activities.
2. In the Apple Developer portal: the app id `com.delynith.atelier` with Push Notifications and App
   Groups (`group.com.delynith.atelier`); the extension ids `com.delynith.atelier.ExpoWidgetsTarget`,
   `com.delynith.atelier.NotificationService` and `com.delynith.atelier.ShareExtension`, each with the
   same App Group. Xcode can make these with automatic signing.
3. An **APNs key** (.p8): Key ID, Team ID. The operator stores it as Worker secrets `APNS_PRIVATE_KEY`,
   `APNS_KEY_ID`, `APNS_TEAM_ID`, and `APNS_TOPIC=com.delynith.atelier`.
4. A **Firebase project** with an Android app `com.delynith.atelier`: its `google-services.json` goes
   to `apps/mobile/google-services.json` (public ids, not secret), and a **service account key** with
   the Firebase Cloud Messaging API enabled goes to the Worker secret `FCM_SERVICE_ACCOUNT`.
5. The Access change above.

Until 3 and 4 exist, the apps work but receive no push from the host; reminders the app schedules
itself still work.

## Gaps that need a server change (not built)

The owner asked for no server change. These are the smallest changes that would close the gaps:

1. **Quiet-DMs for phone push.** `PushNotificationService.#deliver` (`src/main/push-notifications.ts`)
   should skip a `turn-completed` that the owner did not start, with the same check the read state
   uses. ~10 lines. Until then the app defaults to "Only what needs me".
2. **"Answered elsewhere" push.** When an item leaves the attention list, the host could send a silent
   push (`content-available`) with the request key, so the phone removes its reminders even if the app
   does not run. ~30 lines in `PushNotificationService` plus a Worker relay flag. Until then, stale
   reminders are removed the next time the app runs.
3. **Pinned cards (Motion tickets) have no push.** The phone push only follows agent events; a Motion
   ticket that waits on the owner is an attention item without an event of its own. The host could send
   an `input` push when a ticket joins the attention list (web push already does this). Until then, the
   app learns about pinned cards when it connects (foreground or background refresh) and reminds from
   then on.
4. **Needs you count in host-pushed Live Activity updates.** `LiveActivityPushService` could read
   `attentionItems()` and put the count in `footer`. Until then the count shows only while the app
   publishes the activity.
5. **No background refresh.** Reading the list in the background needs the WebRTC connection, which
   iOS and Android stop soon after the app leaves the screen. A background task
   (`expo-background-task`, a new native dependency) could try at the times the OS picks; it is not
   added yet. Gaps 2 and 3 are the reliable fix.

## Status (2026-12-01)

Built on branch `mobile-apps`, merged to `main`. Typecheck and lint pass in the pre-commit hook; the
reminder plan has `scripts/needs-you-reminders-e2e.ts`; `expo prebuild` for iOS and Android was run on
the server to check the native projects (the generated folders are not committed). Nothing ran on a
device or simulator: the owner builds and tests on the Mac with [mobile-finish.md](mobile-finish.md).

| Part | State |
| --- | --- |
| Name, ids, icon, splash (Atelier, `com.delynith.atelier`) | Done |
| Sign in to one server by address; switch = sign out | Done |
| Needs you list, entry row, pinned cards in chat, shared ticket answers | Done |
| Chat cards (decisions as question forms, tool approvals) | From upstream, already in the app |
| Reminders (app plan, iOS extension, Android service), quiet hours, focus | Done (Android extension: no quiet hours) |
| Action buttons (Aprobar / Rechazar on pinned approvals) | Done |
| Live Activity with Needs you count | Done while the app publishes; host pushes: Gap 4 |
| Android ongoing notification | Done while the app has its connection |
| Push from the server | Works once the owner's APNs / FCM keys are on the Worker |
| Access change | Written above; the owner applies it |
