# 010 Mobile native parity

Status: plan, 2026-12-01. Owner decision: rebuild the missing web features **natively** in
`apps/mobile` (Expo 58, React Native 0.88, HeroUI Native, Expo Router), not a WebView.

## Why

Since 2026-10-25 the web and desktop got about 670 user-facing commits; the phone got 7. The phone
has no spaces, no workspace sidebar, no Today or Inbox, sees one of six decision sources, drops
thread replies in channels, and has bugs that lose approvals. This plan lists every gap found by two
independent audits (2026-12-01) and the order to close them.

## Rules for all phases

- Native only: HeroUI Native for content, Expo Router native chrome (`NativeTabs`, `Stack`,
  `Stack.Toolbar`, `formSheet`) as `apps/mobile/AGENTS.md` and `DESIGN.md` require.
- Text: new `mobile.*` keys (or keys moved to the shared catalog), in all 12 languages; owner text in
  plain language, technical text behind a collapsed "Technical details".
- One code path: pure logic moves from `src/renderer` and `packages/ui` into `packages/team-client`
  (or `packages/contracts`), used by web and phone. Never call `crypto`, `window`, `document` or
  `localStorage` from shared code that the phone's Hermes side runs; take ids and storage as ports.
- The phone UI runs in Hermes; the WebRTC peer runs in the hidden DOM WebView
  (`remote-team-bridge.dom.tsx`). Shared code called from Hermes must not need Web Crypto.
- Gate each feature on `fork-host-v1` (and the feature capability) and on the role (owner/admin
  routes answer 403); a 404 from an older host shows the old behavior.
- Each feature: E2E script or simulator check, plus a release note in `apps/mobile/changelog.d/`.
- All commits go to `main`.

Sizes: S < 1 day, M 1–3 days, L 1–2 weeks, XL > 2 weeks, for one engineer.

## Phase 0 — Correctness (before any feature)

| # | Fix | Why | Size |
|---|---|---|---|
| 0.1 | Key approvals and browser takeovers by agentId + requestId (`workspace/model/pending-approvals.ts`, `team-events.ts`, Needs you keys) | Two agents reuse request ids: one agent's approval replaces the other's card; the second agent waits with no card | S |
| 0.2 | Show thread replies in channels: reply count on the root, thread screen via `WORKSPACE_ROUTES.thread` | Agents answer in threads; the released channel page leaves thread replies out (`src/backend/channel-store.ts` `TOP_LEVEL_MESSAGE`). Likely cause of the missing nicho-cocina reply | M–L |
| 0.3 | Show the host's refusal text for 4xx (`remote-team-transport.tsx`) as the web does (`hostRefusal`) | Every failure shows "server request failed" | S |
| 0.4 | Render system notices in agent chat (model switch, inbound email, Motion event, operator note, vault/channel change, event check, memory changes) and user-cancelled queue messages | `chat-messages.ts` drops every `author === "system"` row | M |
| 0.5 | Parse `[card:<uuid>]` portfolio cards and `member:` / `channel:` tags; at minimum hide the raw marker | Raw ids show in chats | S–M |
| 0.6 | Multi-select questions (`prompt-multi-select-v1`), or stop advertising it | The phone answers one option | S |
| 0.7 | Needs you reminders: plan for every server, not only the active one; give feedback when an action button targets another server | Reminders of other servers are cancelled | S |
| 0.8 | Channel merge: fix the sequence-gap test in `mergeLatestChannelPage`; keep load errors per channel, not per server | Loaded history is dropped; one failure marks every channel failed | S |
| 0.9 | `browser-takeover-resolved` in agent activity; `runtime-snapshot.failedTurns` | Rows stay "waiting for browser"; no failed state | S |
| 0.10 | Agent list: decode each agent and skip a bad one; keep unknown model ids | One bad agent fails the whole server load | S |
| 0.11 | Handle `error`, `status`, `host-restart`, `agent-input-escalations-changed` events | Provider failures and host updates show as a generic offline state | M |
| 0.12 | Replace `toReversed()` (`chat/model/composer-lists.ts`) unless Hermes support is confirmed; test `Intl` `formatToParts` with time zones on device (reminders, calendar) | Possible crash / quiet hours ignored | S |
| 0.13 | Log swallowed failures (push registration, Live Activity, event reloads, hidden agents); localized decode errors | Silent no-notification and stale chats | S |
| 0.14 | Compatibility check: accept a protocol range that overlaps 3–8, not only v3 | False "update required" | S |

Already fixed today on `main`: Info.plist reference (Xcode), `atelier://` cold start, pinned-card
answers (`crypto.randomUUID` in Hermes).

## Phase 1 — Foundations

| # | Work | Size |
|---|---|---|
| 1.1 | Widen the phone agent model: keep `faceStyle`, `faceSeed`, `faceSkin`, `background`, `reportsToAgentId`, `createdBy`, `modelPolicy`, `playbookRole`, `sleepingSince`; send them in `updateAgentPayload` (`workspace/model/workspace-records.ts`, `workspace-types.ts`) | S |
| 1.2 | `teamChannelsApi` per server on the phone, over its `request()` (adapter, `supportsWorkspace` from capabilities) | S |
| 1.3 | Move renderer-only clients to `packages/team-client`: efficiency, learning, trust, guardrails, untrusted, portfolio, storage hygiene, mailboxes, connector access, owner away, workspace settings, browser profiles, MCP chat, backups, cloud backups, turn limits, backup models, task limit, user control, page state, file references, renditions, create agent in space, provider admin (merge web and phone copies), workflow decoding | M–L |
| 1.4 | Shared catalog strategy: move owner-facing groups (`workspace.today`, `needsYou`, `uiBlock.decision`, `workspace.away`, `agentDecisions`, …) to shared modules, or write `mobile.*` keys; decide per group | M |
| 1.5 | Per-device storage port for "seen/kept" lists (dismissed injections, decided-by-agents OK, learned OK) | S |
| 1.6 | Polling helper: foreground + interval + single flight, for features with no events (loops 30 s, decisions 60 s, insight 2 min, alerts 10 min) | S |

## Phase 2 — Navigation and spaces

| # | Work | Size |
|---|---|---|
| 2.1 | Information architecture: `(app)/(tabs)` with `NativeTabs` — Today, Chat, Agents, Inbox (+ More); conversations and sheets stay in the parent Stack; server drawer wraps the tabs; home search moves to a search role or `Stack.SearchBar`; notification / Live Activity / quick-action / share routing retargeted; non-fork hosts keep the current home | L |
| 2.2 | Spaces store (`workspaceSpaces`, `workspace-spaces-changed`, 404 → General), scoping of every list | M |
| 2.3 | Space switcher with unread and mention counts, "elsewhere" badge, remembered space (synced sidebar `space`) | M |
| 2.4 | Space admin: create, edit (name, emoji, hue), delete with move-to, reorder, move agents/channels, sleep/wake a space, agents of a space | M |
| 2.5 | Synced workspace sidebar (`workspace-sidebar-v1` with revisions) as a shared, framework-free state machine | M |
| 2.6 | Chat tab: Starred, Channels, Direct messages (agent DMs, human DMs, groups), custom sections, sort/show, collapse, manual order, closed DMs, mute/notify level, mark read/unread, mark all read per space | L |
| 2.7 | Decide Starred vs the phone's local pins (migrate or keep both) | S |
| 2.8 | Create agent in the current space; place a new channel in the space | S |

## Phase 3 — Decisions and the owner's attention

| # | Work | Size |
|---|---|---|
| 3.1 | One decision queue (shared `buildDecisionQueue`): attention items + loop gates/budgets/questions + insight alerts + learning/review proposals + guardrail pauses + blocked injections; sort blocking → money → age; count per space | L |
| 3.2 | Answer in place: approvals (Allow/Deny), decision choices, written answers, loop decisions; dismiss with rollback; open in the right place (channel vs agent chat) | M |
| 3.3 | Today tab: decisions, working agents with Stop, briefing, shipped items | L |
| 3.4 | ui-blocks decision card (`request_decision`: options, consequences, recommended, amount, link, late answer) and the other blocks (confirm, quick replies, choice, form, hold) | L |
| 3.5 | Approval cards: plain trust action (`plainTrustAction`), collapsed technical details for commands, Always allow, readable mail draft (ask-before-every-mail), API-key form with key name | S–M |
| 3.6 | Escalations: teammate request card in the delegator's chat; escalated ticket reason | M |
| 3.7 | Pinned-card parity: inline reply that answers (or asks, for decision tickets), Dismiss, Open in Motion, technical details, stacked tickets | S |
| 3.8 | Owner away: quiet hours / time zone / urgent money / held time settings, Focus menu, "When you're back" held list with answers, `active` ping on foreground, welcome back | M |
| 3.9 | "Decided by agents" (FYI, OK, Reopen) and "Your interventions" | M |
| 3.10 | App icon badge = Needs you count; agent rows marked waiting for host-only items (tickets) | S |
| 3.11 | Per-conversation bell and per-agent noise (UI; effect needs host H2) | M |
| 3.12 | Motion: current ticket chip per agent (fleet); Motion event settings (admin) | M |
| 3.13 | MCP sign-in chat card; sign-in-blocked takeover explanation | M |
| 3.14 | Android: quiet hours in the native reminder service | S |

## Phase 4 — Channels and the workspace conversation

| # | Work | Size |
|---|---|---|
| 4.1 | Apply `channel-message` / `channel-message-removed` in place (no full re-read per frame); human authors; edited/deleted marks; channel reactions | L |
| 4.2 | Threads: thread screen, reply, also-to-channel, follow, read position | L |
| 4.3 | Typing and "thinking/working/routing" indicators | M |
| 4.4 | Edit and delete in place; mark unread; pins; save for later; copy link | M |
| 4.5 | Members (people and agents, answer mode, focus, lead, routing); browse/join/leave; channel details (topic, visibility, archive, integrations); hands-off switch and decision log; Discord bridge row | L |
| 4.6 | Live agent steps under messages | M |
| 4.7 | Mentions picker: @person, @channel, @here, #channel | M |
| 4.8 | Channel creation with visibility, people and space; new DM / group | M |
| 4.9 | Inbox tab (Activity: mentions, replies, DMs, reactions), Unreads, Threads, Later/saved, Drafts & sent (persisted drafts), DMs list | L |
| 4.10 | Workspace search (`in:`, `from:`, dates, `is:thread`, Messages/Channels/People) and Jump-to with frecency | M |
| 4.11 | Deep links: web `/app/...`, `openbot://workspace/...`, `#ws=`; open in the right space | M |
| 4.12 | Agent-chat rendering parity: agentNote summary line, condensed "show original", hide restated results and routing receipts, progress folds, subagents card, voice recordings | M |

## Phase 5 — Business views

| # | Work | Phone scope | Size |
|---|---|---|---|
| 5.1 | Money view + Insight: goals (pace, progress, form), money (totals, entries, Meta/Hotmart sync, source state in plain words), agent costs, daily briefing settings + send now, alerts | Full | L |
| 5.2 | Loops: board per space (one stage at a time), item sheet (fields, checklist, move, force with note, experiments, history), decisions, add item, create from template; editor read-only, "ask the lead" | Simplified | L |
| 5.3 | Fleet (status, step, today's cost, queue, ticket, model, Stop) + "Why is this slow" | Full | M |
| 5.4 | Org chart as a tree list; change manager (no cycles); sleep/wake a team | Simplified | M |
| 5.5 | Reviews (weekly reviews, model savings, approve instruction), playbook proposals, What agents learned (Revert), learning tab, Knowledge (decisions, memory, search, remove) | Full | L |
| 5.6 | Agent settings history + rollback; Forget this chat | Full | M |
| 5.7 | Artifacts grid (thumbnails through the team transport) + channel section; Between agents (read-only) | Full / read-only | M |
| 5.8 | Portfolio: value + rate, reality check + run, quality score + run, template Build/Stop | Simplified | M |
| 5.9 | Trust: "what this agent may do" (read), audit trail (read, filters, CSV share), guardrails (meter, pauses + Resume, events), failover chains (read) | Read + actions | M–L |
| 5.10 | Untrusted agents: mode switch, fact sheet, capabilities read-only, recent drafts | Simplified | M |

## Phase 6 — Agents, automation, files, connectors, settings

| # | Work | Scope | Size |
|---|---|---|---|
| 6.1 | Agent settings rows: space, manager, model policy, sleep, playbook role, background, task limit, browser profile, backup models/failover, performance review, memory tidy, channel defaults | Full | M–L |
| 6.2 | Agent import (zip), create suggestions | Simple / full | M |
| 6.3 | Event checks: edit name/interval/active/delivery, delete; add from template (marketplace) | Simplified | L |
| 6.4 | Routine run history; webhook "send test event" | Full | S |
| 6.5 | Workflows: list, runs, run detail, start/stop/retry, approval decisions; canvas read-only. Routine flows: read-only list | Simplified | L |
| 6.6 | Files: open file references and space shared folders; host renditions (Office → PDF, archives, thumbnails); disk free/total | Full | M |
| 6.7 | Storage cleanup (scan, apply recommended with confirm, settings); backups (overview, back up now, check; restore owner-only with typed confirm); cloud backups overview/run | Simplified | L |
| 6.8 | Browser: take/give back control, page state (stop, back/forward), browser profiles admin; device sign-in import (later) | Full | M |
| 6.9 | Connectors: fix Bitwarden (shown as local-only), Google Flow, Discord access roles and channel config, MCP own OAuth app, MCP chat grants, MCP access links + webhook senders + gateway, agent mailboxes | Full | L |
| 6.10 | Providers: v8 routes (open provider ids, API-key providers), accounts add/rename/remove, pool, usage reset; MiniMax key via the vault | Full | M–L |
| 6.11 | Secrets vault: list by scope/folder, detail (versions, audit), add/edit, reveal/copy behind device unlock, access by agent/space, trash; requests fill/approve | Full | XL |
| 6.12 | Workspace settings: appearance, default answer mode, answer gate, learning, condense replies, Motion events; turn limits | Full | L |
| 6.13 | Members extras (QR invite, search); billing status + portal (store rules) | Simple | S–M |

## Phase 7 — Look and feel

| # | Work | Size |
|---|---|---|
| 7.1 | Atelier themes (Craft Studio, Modern Atelier, Riso Press × light/dark) as native tokens, runtime switch from the workspace appearance, fonts | L |
| 7.2 | Atelier faces everywhere avatars show (`@openbot/brand/faces` via `react-native-svg`), face editor; states animated with Reanimated (SVG SMIL does not run in React Native) | L |

## Not on the phone (desktop only)

Loop editor (line syntax), org chart canvas, trust rules/budgets matrix and guardrail limits editor,
portfolio suite editor, template file import/export, playbook editor (64 000 chars), untrusted
capability editor, workflow and routine-flow canvases (editing), event-check API programming, cloud
backup connect/restore, instance transfer, remote desktop, Computer Use setup, provider power tools
(env, Claude context, prompt cache).

## Host and contract changes — need the owner's decision

The phone plan so far was "no server change". These gaps cannot close without one:

| # | Change | Why |
|---|---|---|
| H1 | Phone push (APNs/FCM and the Home Assistant relay) for loop decisions, insight alerts, guardrail pauses, proposals, Motion tickets, mentions, DMs and thread replies; push content with `channelId`/`messageId` | Today only reply, failed, input, approval and browser push (`src/main/push-notifications.ts`) |
| H2 | Phone push respects quiet hours, focus, per-conversation bells and per-agent noise (as web push does) | Phone push rings in quiet hours |
| H3 | Digests, held bundles and money/security/outage alerts to phone push | Only browsers get them |
| H4 | New capability so attention items carry `decision` / `options` | The frozen v1 decoder drops them (web remote client too) |
| H5 | One malformed optional event must not end the event stream | A newer host value loops installed phones |
| H6 | Raise or remove the 128-capability limit (120 used) | 8 more capabilities and every client fails to connect |
| H7 | Live Activity push footer with the Needs you count; "answered elsewhere" silent push | Plan gaps 2 and 4 |

## Order and size

| Phase | Size (one engineer) |
|---|---|
| 0 Correctness | 1.5–2 weeks |
| 1 Foundations | 1.5–2 weeks |
| 2 Navigation and spaces | 3–4 weeks |
| 3 Decisions and attention | 4–5 weeks |
| 4 Channels and workspace conversation | 5–6 weeks |
| 5 Business views | 5–6 weeks |
| 6 Agents, automation, files, connectors, settings | 6–8 weeks |
| 7 Look and feel | 2–3 weeks |
| Host changes H1–H7 | 2–3 weeks |

About 30–40 engineer-weeks and roughly 1 200 new text keys × 12 languages. Phases 0 and 1 come
first; 2 and 3 next (spaces and decisions are what the owner uses most); 4–7 can run in parallel
streams once 1 is done.

## Decisions

1. Host changes H1–H7: **allowed** (owner, 2026-12-01).
2. Needs you becomes the Today tab: default taken, one screen, as on the web. The owner can reverse it.
3. Starred replaces the phone's local pins: default taken. Local pins move into Starred once, on the
   first start that supports it. The owner can reverse it.
4. The desktop-only list above: default taken as written.
